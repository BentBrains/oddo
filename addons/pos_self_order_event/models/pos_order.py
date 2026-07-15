from odoo import Command, api, models


class PosOrder(models.Model):
    _inherit = 'pos.order'

    @api.model
    def _check_pos_order_lines(self, pos_config, order, line, fiscal_position_id):
        result = super()._check_pos_order_lines(pos_config, order, line, fiscal_position_id)

        if line[0] in (Command.CREATE, Command.UPDATE):
            if event_ticket_id := line[2].get("event_ticket_id", False):
                result[2]["event_ticket_id"] = event_ticket_id

        return result

    def _get_line_price(self, product, line):
        if line.event_ticket_id:
            return line.event_ticket_id.price
        return super()._get_line_price(product, line)

    def action_pos_order_paid(self):
        res = super().action_pos_order_paid()
        if registrations := self.mapped('lines.event_registration_ids'):
            registrations._update_available_seat()
        return res
