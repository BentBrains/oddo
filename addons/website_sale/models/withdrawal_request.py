# Part of Odoo. See LICENSE file for full copyright and licensing details.

from markupsafe import Markup

from odoo import api, fields, models
from odoo.exceptions import UserError


class WithdrawalRequest(models.TransientModel):
    _name = "withdrawal.request"
    _description = "Withdrawal Request"

    email = fields.Char(string="Your Email", required=True)
    order_reference = fields.Char(string="Order Number", required=True)

    def website_form_input_filter(self, request, values):
        order_reference = values.get("order_reference")
        email = values.get("email")
        if order_reference and email:
            order = self.env["sale.order"]._find_by_reference_and_email(order_reference, email)
            if not order:
                raise UserError(
                    self.env._(
                        "We could not find any order matching this email address and order number."
                    )
                )
        return values

    @api.model_create_multi
    def create(self, vals_list):
        records = super().create(vals_list)
        for record in records:
            order = self.env["sale.order"]._find_by_reference_and_email(
                record.order_reference,
                record.email,
            )
            if order:
                order._send_withdrawal_request_confirmation_email()
                record._notify_withdrawal_request(order)
        return records

    def _notify_withdrawal_request(self, order):
        """Notify the internal team that a withdrawal request was submitted."""
        self.ensure_one()
        recipient_email = self.env.company.email or self.env.user.email
        if not recipient_email:
            return
        self.env["mail.mail"].sudo().create({
            "subject": self.env._(
                "Withdrawal Request - %(order_reference)s", order_reference=self.order_reference,
            ),
            "email_to": recipient_email,
            "email_from": self.env.company.email_formatted or self.env.user.email_formatted,
            "body_html": Markup("<p>%s</p>")
            % self.env._(
                "A withdrawal request was submitted for order %(order_reference)s by %(email)s.",
                order_reference=self.order_reference,
                email=self.email,
            ),
        }).send()
