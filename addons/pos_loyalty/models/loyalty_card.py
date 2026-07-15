# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo import _, api, fields, models
from odoo.exceptions import UserError

class LoyaltyCard(models.Model):
    _name = "loyalty.card"
    _inherit = ["loyalty.card", "pos.load.mixin"]

    source_pos_order_id = fields.Many2one(
        string="POS Order Reference",
        help="The POS order from which coupon is generated",
        comodel_name="pos.order",
        readonly=True,
        index="btree_not_null",
    )

    @api.model
    def _load_pos_data_domain(self, data, config):
        return False

    @api.model
    def _load_pos_data_fields(self, config):
        return ['partner_id', 'code', 'points', 'points_display', 'program_id', 'expiration_date', 'write_date']

    @api.model
    def get_card_by_code(self, code, config_id):
        """Resolve a scanned/typed code to a loyalty card and return its POS data.

        Loyalty cards are not loaded into the POS (there can be very many and they hold
        customer balances), so a code entered at the register is resolved here. The search
        is scoped to the config's currently valid programs (`_get_program_ids`), which
        already enforces program-level date/pricelist/usage validity. Returns the card's
        POS fields plus `has_source_order` (used to warn about an unpaid gift card), or
        False when no card matches the code. Card-level checks (ownership, expiry) are left
        to the client, which has the returned fields.
        """
        config = self.env['pos.config'].browse(config_id)
        card = self.search(
            [('program_id', 'in', config._get_program_ids().ids), ('code', '=', code)],
            order='partner_id, points desc',
            limit=1,
        )
        if not card:
            return False
        return {
            'loyalty.card': card.read(self._load_pos_data_fields(config_id), load=False),
            'has_source_order': card._has_source_order(),
        }

    @api.model
    def create_pos_cards(self, requests, config_id):
        """Create/resolve the loyalty cards funded by trigger-product lines at payment time.

        Each request is ``{'program_id', 'partner_id'}`` for one gift-card/eWallet line.
        A nominative program (eWallet) requires a partner and reuses their existing card;
        a gift card always gets a fresh card. Cards are created with a zero balance: the
        amount paid is credited server-side in ``pos.order._process_loyalty`` when the order
        is saved. Returns the cards' POS data plus ``card_ids`` aligned to ``requests`` so the
        client can stamp ``card_id`` on the matching line.
        """
        valid_program_ids = set(self.env['pos.config'].browse(config_id)._get_program_ids().ids)
        LoyaltyCard = self.with_context(action_no_send_mail=True).sudo()
        card_ids = []
        cards = self.env['loyalty.card'].sudo()
        for req in requests:
            program = self.env['loyalty.program'].browse(req['program_id'])
            if program.id not in valid_program_ids or program.program_type not in ('gift_card', 'ewallet'):
                raise UserError(_("This program cannot be used to create a card."))
            partner_id = req.get('partner_id') or False
            card = self.env['loyalty.card']
            if program.is_nominative:
                if not partner_id:
                    raise UserError(_("A customer is required to create a %s card.", program.name))
                card = LoyaltyCard.search([
                    ('program_id', '=', program.id),
                    ('partner_id', '=', partner_id),
                ], limit=1)
            if not card:
                card = LoyaltyCard.create({
                    'program_id': program.id,
                    'partner_id': partner_id if program.is_nominative else False,
                    'points': 0,
                    'expiration_date': program.date_to or False,
                })
            card_ids.append(card.id)
            cards |= card
        return {
            'card_ids': card_ids,
            'loyalty.card': cards.read(self._load_pos_data_fields(config_id), load=False),
        }
