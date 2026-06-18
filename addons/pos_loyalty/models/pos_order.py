# -*- coding: utf-8 -*-
# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo import fields, models, api


class PosOrder(models.Model):
    _inherit = 'pos.order'

    def _process_saved_order(self, draft):
        """
        Override to update loyalty points and generate history lines
        """
        res = super()._process_saved_order(draft)
        if not draft and self.state != 'cancel':
            self._process_loyalty()

        return res

    def _process_loyalty(self):
        """Create/credit the loyalty cards involved in this order and record history.

        Every program that takes part in the order goes through a card:
        - points *issued* by the order are recomputed server-side from the rules
        - points *used* are taken from the reward lines' ``points_cost``;
        - one loyalty.history line per card records both.

        :returns: the loyalty.card records created or credited.
        """
        if not self.config_id:
            return self.env['loyalty.card']

        if self.env['loyalty.history'].sudo().search_count([
            ('order_model', '=', 'pos.order'),
            ('order_id', '=', self.id),
        ]):
            return self.env['loyalty.card']

        programs = self.config_id._get_program_ids()
        credited_cards = self.env['loyalty.card'].sudo()
        history_vals = []

        # Cards bought / topped up on this order: one card per trigger-product line, created
        # at payment validation. Each line funds its OWN card with the balance it paid for,
        # so two cards on one ticket (same or different program) never pool onto one card.
        funding_lines = self.lines.filtered(
            lambda l: not l.is_reward_line and l.card_id.program_id in programs
        )
        for line in funding_lines:
            card = line.card_id
            points_issued = card.program_id._get_pos_order_points(self, line)
            if card.program_id.program_type == 'gift_card' and not card.source_pos_order_id:
                card.source_pos_order_id = self.id
            card.points += points_issued
            credited_cards |= card
            history_vals.append({
                'card_id': card.id,
                'order_model': 'pos.order',
                'order_id': self.id,
                'issued': points_issued,
                'used': 0,
                'description': self.name,
            })

        # Everything the order earns (nominative loyalty) or spends (reward lines), per
        # program. Funding lines are excluded: their balance is handled above and must not be
        # counted again here.
        earning_lines = self.lines - funding_lines
        for program in programs:
            reward_lines = self.lines.filtered(
                lambda l: l.is_reward_line and l.reward_id.program_id == program
            )
            points_issued = program._get_pos_order_points(self, earning_lines)

            if (program.applies_on == 'current' and not reward_lines) or (not points_issued and not reward_lines):
                continue

            card = self._get_loyalty_card_to_credit(program, reward_lines)
            if not card:
                continue

            reward_lines.filtered(lambda l: not l.card_id).card_id = card
            points_used = sum(reward_lines.mapped('points_cost'))

            card.points += points_issued - points_used
            credited_cards |= card
            history_vals.append({
                'card_id': card.id,
                'order_model': 'pos.order',
                'order_id': self.id,
                'issued': points_issued,
                'used': points_used,
                'description': self.name,
            })

        if history_vals:
            self.env['loyalty.history'].sudo().create(history_vals)
        return credited_cards

    def _get_loyalty_card_to_credit(self, program, reward_lines):
        """Find or create the card that should receive/spend points.

        A reward line may already reference the card it spends from (a gift card / eWallet).
        Otherwise a nominative program reserves its card to a customer and keeps it across orders,
        while a reward applied to the current order is anonymous and just gets a throwaway per-order card,
        no partner needed.
        """
        if reward_lines.card_id:
            return reward_lines.card_id[:1]

        LoyaltyCard = self.env['loyalty.card'].with_context(action_no_send_mail=True).sudo()

        if program.is_nominative:
            if not self.partner_id:
                return
            existing = LoyaltyCard.search([
                ('program_id', '=', program.id),
                ('partner_id', '=', self.partner_id.id),
            ], limit=1)
            if existing:
                return existing

        return LoyaltyCard.create({
            'program_id': program.id,
            'partner_id': self.partner_id.id if program.is_nominative else False,
            'points': 0,
            'expiration_date': program.date_to or False,
            'source_pos_order_id': self.id,
        })
