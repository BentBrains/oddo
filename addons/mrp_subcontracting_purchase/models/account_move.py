# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo import models


class AccountMove(models.Model):
    _inherit = 'account.move'

    def _post(self, soft=True):
        posted = super()._post(soft=soft)
        # receipt-before-bill: neutralise the freshly posted subcontractor bill
        productions = self.env['mrp.production']
        for move in posted.filtered(lambda m: m.is_purchase_document()):
            mos = move.invoice_line_ids.purchase_line_id.move_ids._get_subcontract_production()
            productions |= mos.filtered(lambda p: p.state == 'done')
        productions._post_subcontract_extra_cost()
        return posted
