# Part of Odoo. See LICENSE file for full copyright and licensing details.

import logging
import traceback

from odoo import api, fields, models
from odoo.fields import Domain
from odoo.tools.sql import create_index, make_index_name

_logger = logging.getLogger(__name__)


class PaymentData(models.Model):
    _name = "payment.data"
    _description = "Pending payment data payload to process"

    def _auto_init(self):
        """Create a partial index to speed up the search of non-errored records."""
        super()._auto_init()
        create_index(
            self.env.cr,
            make_index_name(self._table, "errored"),
            self._table,
            ["id"],
            where="errored IS NOT TRUE",
        )

    transaction_id = fields.Many2one(
        string="Transaction",
        comodel_name="payment.transaction",
        ondelete="restrict",
        required=True,
        index=True,
    )
    payload = fields.Json(string="Payload", required=True)
    errored = fields.Boolean(string="Failed")
    error_traceback = fields.Text(string="Error Traceback")

    @api.model
    def _cron_process(self):
        """Run the processing of pending payment data.

        Payment data records are processed in insertion order to ensure that older transactions are
        handled first and that same-transaction operations are applied in the correct sequence.

        After successful processing, payment data records are deleted and the transactions are
        post-processed. If the processing fails, the records are marked as errored and left for
        manual intervention. If the post-processing fails, it is rolled back without affecting the
        processing and deferred to the post-processing cron.

        :rtype: None
        """
        # Keep fetching pending payment data until all remaining records have been processed
        IrCron = self.env["ir.cron"]
        while pending_payment_data := self.env["payment.data"].search(
            Domain("errored", "=", False), limit=1000
        ):
            # Update the remaining count after each fetch to keep the cron running
            IrCron._commit_progress(remaining=len(pending_payment_data))

            for payment_data in pending_payment_data:
                # Lock the records to prevent concurrent processing and restrict prefetching. The
                # source transaction is locked too, as the processing might update its state
                # (e.g., when the last partial capture confirms the source transaction).
                tx = payment_data.transaction_id
                txs_to_lock = tx | tx.source_transaction_id
                locked_txs = txs_to_lock.try_lock_for_update()
                payment_data = payment_data.try_lock_for_update()
                if locked_txs != txs_to_lock or not payment_data:  # Not all locks were acquired
                    IrCron._rollback_progress()  # Release whichever locks were acquired
                    continue  # Skip for now; will be retried on the next run

                try:
                    # Process the payment data
                    tx.with_context(
                        # Relevant records have been locked above; no concurrent write is possible
                        payment_safe_write=True
                    )._process(payment_data.payload)
                    payment_data.unlink()
                    # Commit the processing; the post-processing must not roll it back
                    IrCron._commit_progress()
                except Exception:
                    IrCron._rollback_progress()
                    payment_data.write({"errored": True, "error_traceback": traceback.format_exc()})
                    _logger.exception(
                        "Failed to process payment data %s for transaction %s.",
                        payment_data.id,
                        tx.reference,
                    )
                    # Commit the progress and get the remaining time
                    remaining_time = IrCron._commit_progress(processed=1)
                else:
                    remaining_time = self._post_process_transaction(tx)

                if not remaining_time:  # The cron job might be killed soon
                    return

    @api.model
    def _post_process_transaction(self, tx):
        """Post-process the transaction, notify the client, and commit the progress.

        In case of failure, only the post-processing is rolled back, as the processing was already
        committed by the caller, and the transaction is deferred to the post-processing cron.

        :param payment.transaction tx: The transaction whose processing was just committed.
        :return: The remaining cron time budget.
        :rtype: float
        """
        IrCron = self.env["ir.cron"]
        try:
            # Post-process the transaction, along with its source transaction whose state might
            # have been updated by the processing (e.g., when the last partial capture confirms
            # the source transaction). The processing commit released the locks; re-lock the
            # transactions to not post-process transactions that a concurrent flow is handling.
            txs_to_post_process = (tx | tx.source_transaction_id).try_lock_for_update()
            txs_to_post_process = txs_to_post_process.filtered(lambda t: not t.is_post_processed)
            if txs_to_post_process:
                txs_to_post_process.with_context(
                    # Post-processing is idempotent; it can be rolled back on failure
                    payment_safe_write=True
                )._post_process()

            # Notify the client that the transaction was processed and post-processed
            tx._bus_send("payment.notify_transaction_processed", {})

            # Commit the progress and get the remaining time
            return IrCron._commit_progress(processed=1)
        except Exception:
            # Roll back only the post-processing; the processing is committed already
            IrCron._rollback_progress()
            _logger.exception(
                "Failed to post-process transaction %s; deferring to the post-processing cron.",
                tx.reference,
            )
            self.env.ref("payment.cron_post_process_payment_tx")._trigger()

            # Notify the client that the transaction was processed; the post-processing was
            # deferred, so the status page can redirect without waiting for it
            tx._bus_send("payment.notify_transaction_processed", {})

            # Commit the progress and get the remaining time
            return IrCron._commit_progress(processed=1)
