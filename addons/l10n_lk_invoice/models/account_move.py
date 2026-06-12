# Part of Odoo. See LICENSE file for full copyright and licensing details.

import re

from odoo import api, fields, models
from odoo.exceptions import UserError

# Month abbreviations are hardcoded rather than relying on strftime('%b')
# because the latter is locale-dependent
LK_MONTH_ABBR = {
    1: "JAN",
    2: "FEB",
    3: "MAR",
    4: "APR",
    5: "MAY",
    6: "JUN",
    7: "JUL",
    8: "AUG",
    9: "SEP",
    10: "OCT",
    11: "NOV",
    12: "DEC",
}
LK_MONTH_BY_ABBR = {v: k for k, v in LK_MONTH_ABBR.items()}

LK_TAX_INVOICE_REGEX = re.compile(
    r"^(?P<year>\d{2})(?P<month_abbr>[A-Z]{3})_(?P<journal_code>[A-Za-z0-9]{1,15})_(?P<seq>\d+)(?P<suffix>\D*?)$",
)
LK_TAX_INVOICE_FORMAT = (
    "{year:0{year_length}d}{month_abbr}_{journal_code}_{seq:0{seq_length}d}{suffix}"
)
LK_TAX_INVOICE_MAX_LENGTH = 40


class AccountMove(models.Model):
    _inherit = "account.move"

    @api.constrains(lambda self: (self._sequence_field,))
    def _constrains_l10n_lk_sequence_length(self):
        for record in self:
            if record._l10n_lk_use_tax_invoice_sequence():
                sequence = record[record._sequence_field]
                if sequence and len(sequence) > LK_TAX_INVOICE_MAX_LENGTH:
                    raise UserError(
                        self.env._(
                            "Invoice number exceeds %(max)d characters: %(name)s",
                            max=LK_TAX_INVOICE_MAX_LENGTH,
                            name=sequence,
                        ),
                    )

    def _l10n_lk_is_tax_invoice_company(self):
        """Whether this invoice qualifies as a tax invoice under LK VAT law.

        Requires both parties to be VAT-registered and all lines to be
        18%/zero-rated (gazette s.4.2).  Controls PDF-level display.
        """
        self.ensure_one()
        return bool(
            self.country_code == "LK"
            and self.company_id.l10n_lk_vat_registered
            and self.partner_id.l10n_lk_vat_registered
            and self._l10n_lk_has_taxable_taxes(),
        )

    def _get_name_invoice_report(self):
        self.ensure_one()
        if self.country_code == "LK":
            return "l10n_lk_invoice.report_invoice_document"
        return super()._get_name_invoice_report()

    def _l10n_lk_has_taxable_taxes(self):
        """All lines must carry 18% or zero-rated taxes only (gazette s.4.2)."""
        self.ensure_one()
        if any(not line.tax_ids for line in self.invoice_line_ids):
            return False
        invoice_line_taxes = self.invoice_line_ids.tax_ids
        if not invoice_line_taxes:
            return False
        group_18 = self.env["account.chart.template"].ref(
            "l10n_lk_tax_group_18",
            raise_if_not_found=False,
        )
        group_zero_rated = self.env["account.chart.template"].ref(
            "l10n_lk_tax_group_zero_rated",
            raise_if_not_found=False,
        )
        return all(
            tax.tax_group_id in (group_18, group_zero_rated)
            for tax in invoice_line_taxes
        )

    def _l10n_lk_use_tax_invoice_sequence(self):
        """Use YYMMM_QQQQ_XXXXX format for all LK sale documents from
        VAT-registered companies.  Unlike _l10n_lk_is_tax_invoice_company,
        does not check partner VAT or line taxability.
        """
        return (
            self.country_code == "LK"
            and self.company_id.l10n_lk_vat_registered
            and self.is_sale_document(include_receipts=True)
            and self.move_type != "out_refund"
        )

    def _get_last_sequence_domain(self, relaxed=False):
        """Bypass the anti-regex filter for LK sequences.

        The filter excludes prefix patterns like INV/2025/01/..., but
        journal codes with digits (e.g., BRN01) cause false positives
        on the sequence_prefix column.  Bypass via no_anti_regex."""

        if not relaxed and self._l10n_lk_use_tax_invoice_sequence():
            return super(
                AccountMove,
                self.with_context(no_anti_regex=True),
            )._get_last_sequence_domain(relaxed)
        return super()._get_last_sequence_domain(relaxed)

    def _sequence_matches_date(self):
        """LK sequences never reset, so the standard date check (which
        depends on the reset frequency) does not apply."""
        self.ensure_one()
        if self._l10n_lk_use_tax_invoice_sequence():
            match = LK_TAX_INVOICE_REGEX.match(self.name or "")
            if match:
                move_date = fields.Date.to_date(self[self._sequence_date_field])
                if not move_date:
                    return True
                month = LK_MONTH_BY_ABBR.get(match["month_abbr"])
                if not month:
                    return super()._sequence_matches_date()
                return (
                    int(match["year"])
                    == self._truncate_year_to_length(move_date.year, len(match["year"]))
                    and month == move_date.month
                )
        return super()._sequence_matches_date()

    def _get_starting_sequence(self):
        """Initial LK sequence: YYMMM_QQQQ_00000."""
        self.ensure_one()
        if not self._l10n_lk_use_tax_invoice_sequence():
            return super()._get_starting_sequence()
        move_date = self.date or self.invoice_date or fields.Date.context_today(self)
        return f"{move_date.strftime('%y')}{LK_MONTH_ABBR[move_date.month]}_{self.journal_id.code}_00000"

    def _deduce_sequence_number_reset(self, name):
        """LK sequences never reset."""
        if self._l10n_lk_use_tax_invoice_sequence() and LK_TAX_INVOICE_REGEX.match(
            name or "",
        ):
            return "never"
        return super()._deduce_sequence_number_reset(name)

    def _get_sequence_format_param(self, previous):
        """Parse an LK name into format params, extracting year/month/journal_code/seq/suffix."""
        if self._l10n_lk_use_tax_invoice_sequence() and (
            match := LK_TAX_INVOICE_REGEX.match(previous or "")
        ):
            month = LK_MONTH_BY_ABBR.get(match["month_abbr"])
            if not month:
                return super()._get_sequence_format_param(previous)
            return LK_TAX_INVOICE_FORMAT, {
                "year": int(match["year"]),
                "year_length": len(match["year"]),
                "year_end": 0,
                "year_end_length": 0,
                "month": month,
                "month_abbr": match["month_abbr"],
                "journal_code": match["journal_code"],
                "seq": int(match["seq"]),
                "seq_length": len(match["seq"]),
                "suffix": match["suffix"] or "",
            }
        return super()._get_sequence_format_param(previous)

    def _get_next_sequence_format(self):
        """Update month/year from the invoice date even though the
        sequence never resets, so the date portion stays accurate."""
        format_string, format_values = super()._get_next_sequence_format()
        if (
            self._l10n_lk_use_tax_invoice_sequence()
            and format_string == LK_TAX_INVOICE_FORMAT
        ):
            move_date = (
                self.date or self.invoice_date or fields.Date.context_today(self)
            )
            format_values["year"] = self._truncate_year_to_length(
                move_date.year,
                format_values["year_length"],
            )
            format_values["month"] = move_date.month
            format_values["month_abbr"] = LK_MONTH_ABBR[move_date.month]
        return format_string, format_values
