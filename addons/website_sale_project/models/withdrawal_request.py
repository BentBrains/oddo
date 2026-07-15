# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo import fields, models


class WithdrawalRequest(models.TransientModel):
    _inherit = "withdrawal.request"

    project_id = fields.Many2one(
        comodel_name="project.project",
        string="Project",
        domain=[("is_template", "=", False)],
    )

    def _notify_withdrawal_request(self, order):
        if not self.project_id:
            return super()._notify_withdrawal_request(order)
        return self.env["project.task"].sudo().create({
            "name": self.env._(
                "Withdrawal Request %(order_reference)s", order_reference=self.order_reference,
            ),
            "project_id": self.project_id.id,
        })
