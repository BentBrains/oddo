from odoo import fields, models


class BaseDocumentLayout(models.TransientModel):
    _inherit = 'base.document.layout'

    company_registry = fields.Char(related='company_id.company_registry')
    account_fiscal_country_id = fields.Many2one(related="company_id.account_fiscal_country_id")
