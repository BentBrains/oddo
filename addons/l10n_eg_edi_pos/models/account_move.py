from odoo import api, fields, models


class AccountMove(models.Model):
    _inherit = 'account.move'

    l10n_eg_edi_pos_qr_code = fields.Char(string="ETA E-Receipt QR Code", compute="_compute_l10n_eg_edi_pos_qr_code", compute_sudo=True)

    @api.depends('pos_order_ids.l10n_eg_edi_pos_qr')
    def _compute_l10n_eg_edi_pos_qr_code(self):
        for move in self:
            pos_orders = move.pos_order_ids
            move.l10n_eg_edi_pos_qr_code = pos_orders.l10n_eg_edi_pos_qr if len(pos_orders) == 1 else False
