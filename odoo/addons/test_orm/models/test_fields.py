from odoo import fields, models


class TestOrmFieldsUsers(models.Model):
    _name = 'test_orm.fields.users'
    _description = 'Test ORM Fields Users'
    _inherits = {'test_orm.partner': 'partner_id'}

    name = fields.Char(required=True)
    partner_id = fields.Many2one('test_orm.partner', required=True, ondelete='restrict')


class TestOrmFieldsCompany(models.Model):
    _name = 'test_orm.fields.company'
    _description = 'Test ORM Fields Company'

    name = fields.Char(required=True)
    parent_id = fields.Many2one('test_orm.fields.company', ondelete='restrict')
    child_ids = fields.One2many('test_orm.fields.company', 'parent_id')
    partner_id = fields.Many2one('test_orm.partner')
    country_id = fields.Many2one('test_orm.country', compute='_compute_country', inverse='_inverse_country')

    def _compute_country(self):
        for company in self:
            company.country_id = company.partner_id.country_id

    def _inverse_country(self):
        for company in self:
            company.partner_id.country_id = company.country_id
