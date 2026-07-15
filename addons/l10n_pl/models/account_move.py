from odoo import api, fields, models

MAX_AMOUNT_MPP = 15000


class AccountMove(models.Model):
    _inherit = 'account.move'

    l10n_pl_vat_b_spv = fields.Boolean(
        string='B_SPV',
        help="Transfer of a single-purpose voucher effected by a taxable person acting on his/its own behalf",
    )
    l10n_pl_vat_b_spv_dostawa = fields.Boolean(
        string='B_SPV_Dostawa',
        help="Supply of goods and/or services covered by a single-purpose voucher to a taxpayer",
    )
    l10n_pl_vat_b_mpv_prowizja = fields.Boolean(
        string='B_MPV_Prowizja',
        help="Supply of agency and other services pertaining to the transfer of a single-purpose voucher",
    )
    l10n_pl_mpp = fields.Boolean(
        string='MPP',
        compute='_compute_l10n_pl_mpp',
        inverse='_inverse_l10n_pl_mpp',
        store=True, copy=False,
        help="Split Payment Mechanism, indicates if a split payment is necessary",
    )
    l10n_pl_mpp_mode = fields.Selection([
        ('auto', 'Automatic'),
        ('manual', 'Manual'),
    ], default='auto', copy=False,
    )
    l10n_pl_show_mpp_warning = fields.Boolean(
        compute='_compute_l10n_pl_show_mpp_warning',
    )

    @api.depends('country_code')
    def _compute_show_taxable_supply_date(self):
        super()._compute_show_taxable_supply_date()
        for move in self.filtered(lambda m: m.country_code == 'PL' and m.move_type != 'entry' and (m.state == 'draft' or m.taxable_supply_date)):
            move.show_taxable_supply_date = True

    @api.depends('country_code')
    def _compute_taxable_supply_date_placeholder(self):
        super()._compute_taxable_supply_date_placeholder()
        for move in self.filtered(lambda m: m.country_code == 'PL'):
            move.taxable_supply_date_placeholder = self.env._("Invoice Date")

    @api.depends(
        'l10n_pl_mpp_mode',
        'country_code',
        'commercial_partner_id.is_company',
        'invoice_line_ids.price_subtotal',
        'invoice_line_ids.product_id',
    )
    def _compute_l10n_pl_mpp(self):
        for move in self:
            if move.l10n_pl_mpp_mode == 'manual':
                continue
            move.l10n_pl_mpp = move._is_mpp_mandatory()

    def _inverse_l10n_pl_mpp(self):
        for move in self:
            move.l10n_pl_mpp_mode = 'manual'

    def _is_mpp_mandatory(self):
        """
        The field MPP is mandatory if those 3 conditions are satisfied:
            * The transaction is B2B
            * The gross total reaches PLN 15,000 (=MAX_AMOUNT_MPP)
            * The invoice includes at least one 'subject_to_split_payment' product
        """
        return (
            self.country_code == 'PL' and
            self.commercial_partner_id.is_company and
            sum(line.price_subtotal for line in self.invoice_line_ids) >= MAX_AMOUNT_MPP and
            any(
                line.product_id.l10n_pl_subject_to_split_payment or
                line.product_id.categ_id.l10n_pl_subject_to_split_payment
                for line in self.invoice_line_ids
            )
        )

    @api.depends('l10n_pl_mpp')
    def _compute_l10n_pl_show_mpp_warning(self):
        """
        Warning if MPP not checked when it is mandatory
        """
        for move in self:
            move.l10n_pl_show_mpp_warning = move._is_mpp_mandatory() and not move.l10n_pl_mpp

    def _get_accounting_date_source(self):
        return (self.country_code == 'PL' and self.taxable_supply_date) or super()._get_accounting_date_source()

    def _get_invoice_currency_rate_date(self):
        return (self.country_code == 'PL' and self.taxable_supply_date) or super()._get_invoice_currency_rate_date()
