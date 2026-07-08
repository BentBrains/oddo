# Part of Odoo. See LICENSE file for full copyright and licensing details.
import base64
import logging
import json
import requests

from json import JSONDecodeError
from odoo import api, models, fields, _
from odoo.addons.account.tools import LegacyHTTPAdapter
from odoo.exceptions import ValidationError, UserError
from odoo.tools import float_is_zero
from odoo.tools.float_utils import json_float_round
from datetime import datetime

_logger = logging.getLogger(__name__)

ETA_DOMAINS = {
    'demo': 'https://api.preprod.invoicing.eta.gov.eg',
    'production': 'https://api.invoicing.eta.gov.eg',
    'invoice.demo': 'https://preprod.invoicing.eta.gov.eg/',
    'invoice.production': 'https://invoicing.eta.gov.eg',
    'token.demo': 'https://id.preprod.eta.gov.eg',
    'token.production': 'https://id.eta.gov.eg',
}


class AccountMove(models.Model):
    _inherit = 'account.move'

    l10n_eg_long_id = fields.Char(string='ETA Long ID', compute='_compute_eta_long_id')
    l10n_eg_qr_code = fields.Char(string='ETA QR Code', compute='_compute_eta_qr_code_str')
    l10n_eg_submission_number = fields.Char(string='Submission ID', compute='_compute_eta_response_data', store=True, copy=False, init_storage=lambda model: None)
    l10n_eg_uuid = fields.Char(string='Document UUID', compute='_compute_eta_response_data', store=True, copy=False, init_storage=lambda model: None)
    l10n_eg_eta_json_doc_file = fields.Binary(
        string='ETA JSON Document',
        attachment=True,
        copy=False,
    )
    l10n_eg_signing_time = fields.Datetime('Signing Time', copy=False)
    l10n_eg_is_signed = fields.Boolean(copy=False)
    l10n_eg_eta_submission_ids = fields.One2many('l10n_eg_edi.eta.submission', 'move_id', string='ETA Submissions', copy=False)
    l10n_eg_edi_demo_mode = fields.Boolean(related='company_id.l10n_eg_edi_demo_mode', string='ETA Mode', readonly=True)

    @api.depends('l10n_eg_eta_json_doc_file')
    def _compute_eta_long_id(self):
        for rec in self:
            response_data = rec.l10n_eg_eta_json_doc_file and json.loads(rec.l10n_eg_eta_json_doc_file.content).get('response')
            if response_data:
                rec.l10n_eg_long_id = response_data.get('l10n_eg_long_id')
            else:
                rec.l10n_eg_long_id = False

    @api.depends('invoice_date', 'l10n_eg_uuid', 'l10n_eg_long_id')
    def _compute_eta_qr_code_str(self):
        for move in self:
            if move.invoice_date and move.l10n_eg_uuid and move.l10n_eg_long_id:
                is_prod = move.company_id.l10n_eg_production_env
                base_url = self.env['account.edi.format']._l10n_eg_get_eta_qr_domain(production_enviroment=is_prod)
                qr_code_str = '%s/documents/%s/share/%s' % (base_url, move.l10n_eg_uuid, move.l10n_eg_long_id)
                move.l10n_eg_qr_code = qr_code_str
            else:
                move.l10n_eg_qr_code = ''

    @api.depends('l10n_eg_eta_json_doc_file')
    def _compute_eta_response_data(self):
        for rec in self:
            response_data = rec.l10n_eg_eta_json_doc_file and json.loads(rec.l10n_eg_eta_json_doc_file.content).get('response')
            if response_data:
                rec.l10n_eg_uuid = response_data.get('l10n_eg_uuid')
                rec.l10n_eg_submission_number = response_data.get('l10n_eg_submission_number')
            else:
                rec.l10n_eg_uuid = False
                rec.l10n_eg_submission_number = False

    def _get_fields_to_detach(self):
        fields_list = super()._get_fields_to_detach()
        fields_list.append('l10n_eg_eta_json_doc_file')
        return fields_list

    def button_draft(self):
        self.l10n_eg_is_signed = False
        return super().button_draft()

    def action_post_sign_invoices(self):
        # only sign invoices that are confirmed and not yet sent to the ETA.
        invoices = self.filtered(lambda r: r.country_code == 'EG' and r.state == 'posted' and not r.l10n_eg_submission_number and r.edi_document_ids.filtered(lambda e: e.edi_format_id.code == 'eg_eta'))
        if not invoices:
            return

        company_ids = invoices.mapped('company_id')
        # since the middleware accepts only one drive at a time, we have to limit signing to one company at a time
        if len(company_ids) > 1:
            raise UserError(_('Please only sign invoices from one company at a time'))

        company_id = company_ids[0]
        drive_id = self.env['l10n_eg_edi.thumb.drive'].search([('user_id', '=', self.env.user.id),
                                                               ('company_id', '=', company_id.id)])

        if not drive_id:
            raise ValidationError(_('Please setup a personal drive for company %s', company_id.name))

        if not drive_id.certificate:
            raise ValidationError(_('Please setup the certificate on the thumb drive menu'))

        invoices.write({'l10n_eg_signing_time': datetime.utcnow()})

        for invoice in invoices:
            eta_invoice = self.env['account.edi.format']._l10n_eg_eta_prepare_eta_invoice(invoice)
            self.env['ir.attachment'].create({
                    'name': _('ETA_INVOICE_DOC_%s', invoice.name),
                    'res_id': invoice.id,
                    'res_model': invoice._name,
                    'res_field': 'l10n_eg_eta_json_doc_file',
                    'type': 'binary',
                    'raw': json.dumps(dict(request=eta_invoice)).encode(),
                    'mimetype': 'application/json',
                    'description': _('Egyptian Tax authority JSON invoice generated for %s.', invoice.name),
                })
            invoice.invalidate_recordset(fnames=['l10n_eg_eta_json_doc_file'])
        return drive_id.action_sign_invoices(invoices)

    def action_get_eta_invoice_pdf(self):
        """ This is a pdf with the structure from the government.  While we can use our own format,
        some clients appreciate this to verify that all the data is there in case of confusion."""
        self.ensure_one()
        eta_invoice_pdf = self.env['account.edi.format']._l10n_eg_get_eta_invoice_pdf(self)
        if eta_invoice_pdf.get('error', False):
            _logger.warning('PDF Content Error:  %s.', eta_invoice_pdf.get('error'))
            return
        self.message_post(
            body=_('ETA invoice has been received'),
            attachments=[('ETA invoice of %s.pdf' % self.name, eta_invoice_pdf.get('data'))]
        )

    def _l10n_eg_edi_exchange_currency_rate(self):
        """ Calculate the rate based on the balance and amount_currency, so we recuperate the one used at the time"""
        self.ensure_one()
        from_currency = self.currency_id
        to_currency = self.company_id.currency_id
        if from_currency != to_currency and self.invoice_line_ids:
            first_product_line = self.invoice_line_ids.filtered(lambda line: line.display_type == "product")[:1]
            amount_currency = first_product_line.amount_currency
            if not float_is_zero(amount_currency, precision_rounding=from_currency.rounding):
                # The `balance` on an invoice line is a rounded value, calculated using the invoice_currency_rate.
                # To avoid rounding discrepancies, the rate is recalculated from this final rounded balance instead of
                # directly using invoice_currency_rate.
                return abs(first_product_line.balance / amount_currency)
        return 1.0

    def _l10n_eg_edi_round(self, amount, precision_digits=5):
        """
            This method is call for rounding.
            If anything is wrong with rounding then we quick fix in method
        """
        return json_float_round(amount, precision_digits)

    # ===================================================
    #   EDI Methods
    # ===================================================

    def _l10n_eg_edi_sign_and_send_invoice(self):
        """ This method is called from the account.move.send wizard. It performs three things.
        1. Generate invoice json.
        2. Sign the invoice and store signed invoice in l10n_eg_eta_json_doc_file.
        3. Send the signed invoice to ETA.
        If invoice is rejected, then l10n_eg_eta_json_doc_file is reset again since it needs to be re-signed and sent again.
        """
        self.ensure_one()
        # generate einvoice json
        einvoice_json = self._generate_l10n_eg_edi_json()
        breakpoint()
        # sign invoice
        signed_einvoice_json = self._sign_l10n_eg_edi_json(einvoice_json)
        # send the signed einvoice to ETA
        response = self._l10n_eg_edi_send_einvoice_to_eta(signed_einvoice_json)

    def _generate_l10n_eg_edi_json(self):
        self.ensure_one()
        AccountTax = self.env['account.tax']
        base_amls = self.line_ids.filtered(lambda x: x.display_type == 'product')
        base_lines = [self._prepare_product_base_line_for_taxes_computation(x) for x in base_amls]
        tax_amls = self.line_ids.filtered('tax_repartition_line_id')
        tax_lines = [self._prepare_tax_line_for_taxes_computation(x) for x in tax_amls]
        AccountTax._add_tax_details_in_base_lines(base_lines, self.company_id)
        AccountTax._round_base_lines_tax_details(base_lines, self.company_id, tax_lines=tax_lines)

        # Tax amounts per line.

        def grouping_function_base_line(base_line, tax_data):
            if not tax_data:
                return None
            tax = tax_data['tax']
            code_split = tax.l10n_eg_eta_code.split('_')
            return {
                'rate': abs(tax.amount) if tax.amount_type != 'fixed' else 0,
                'tax_type': code_split[0].upper(),
                'sub_type': code_split[1].upper(),
            }

        base_lines_aggregated_values = AccountTax._aggregate_base_lines_tax_details(base_lines, grouping_function_base_line)
        invoice_line_data, totals = self._l10n_eg_eta_prepare_invoice_lines_data(base_lines_aggregated_values)

        # Tax amounts for the whole document.

        def grouping_function_global(base_line, tax_data):
            if not tax_data:
                return None
            tax = tax_data['tax']
            code_split = tax.l10n_eg_eta_code.split('_')
            return {
                'tax_type': code_split[0].upper(),
            }

        def grouping_function_total_amount(base_line, tax_data):
            return True if tax_data else None

        base_lines_aggregated_values_total_amount = AccountTax._aggregate_base_lines_tax_details(base_lines, grouping_function_total_amount)
        values_per_grouping_key_total_amount = AccountTax._aggregate_base_lines_aggregated_values(base_lines_aggregated_values_total_amount)

        base_lines_aggregated_values = AccountTax._aggregate_base_lines_tax_details(base_lines, grouping_function_global)
        values_per_grouping_key = AccountTax._aggregate_base_lines_aggregated_values(base_lines_aggregated_values)

        date_string = self.invoice_date.strftime('%Y-%m-%dT%H:%M:%SZ')
        eta_invoice = {
            'issuer': self._l10n_eg_eta_prepare_address_data(self.journal_id.l10n_eg_branch_id, issuer=True),
            'receiver': self._l10n_eg_eta_prepare_address_data(self.partner_id, self),
            'documentType': 'i' if self.move_type == 'out_invoice' else 'c' if self.move_type == 'out_refund' else 'd' if self.move_type == 'in_refund' else '',
            'documentTypeVersion': '1.0',
            'dateTimeIssued': date_string,
            'taxpayerActivityCode': self.journal_id.l10n_eg_activity_type_id.code,
            'internalID': self.name,
            'invoiceLines': invoice_line_data,
            'taxTotals': [
                {
                    'taxType': grouping_key['tax_type'],
                    'amount': self._l10n_eg_edi_round(abs(tax_values['tax_amount'])),
                }
                for grouping_key, tax_values in values_per_grouping_key.items()
                if grouping_key
            ],
            'totalDiscountAmount': self._l10n_eg_edi_round(totals['discount_total']),
            'totalSalesAmount': self._l10n_eg_edi_round(totals['total_price_subtotal_before_discount']),
            'netAmount': self._l10n_eg_edi_round(sum(x['base_amount'] for x in values_per_grouping_key_total_amount.values())),
            'totalAmount': self._l10n_eg_edi_round(sum(x['base_amount'] + x['tax_amount'] for x in values_per_grouping_key_total_amount.values())),
            'extraDiscountAmount': 0.0,
            'totalItemsDiscountAmount': 0.0,
        }
        if self.ref:
            eta_invoice['purchaseOrderReference'] = self.ref
        if self.invoice_origin:
            eta_invoice['salesOrderReference'] = self.invoice_origin
        return eta_invoice

    def _l10n_eg_eta_prepare_invoice_lines_data(self, base_lines_aggregated_values):
        lines = []
        totals = {
            'discount_total': 0.0,
            'total_price_subtotal_before_discount' : 0.0,
        }
        for base_line, aggregated_values in base_lines_aggregated_values:
            line = base_line['record']
            tax_details = base_line['tax_details']
            price_unit = self._l10n_eg_edi_round(abs((line.balance / line.quantity) / (1 - (line.discount / 100.0)))) if line.quantity and line.discount != 100.0 else line.price_unit
            price_subtotal_before_discount = self._l10n_eg_edi_round(abs(line.balance / (1 - (line.discount / 100)))) if line.discount != 100.0 else self._l10n_eg_edi_round(price_unit * line.quantity)
            discount_amount = self._l10n_eg_edi_round(price_subtotal_before_discount - abs(line.balance))
            item_code = line.product_id.l10n_eg_eta_code or line.product_id.barcode
            lines.append({
                'description': line.name,
                'itemType': item_code.startswith('EG') and 'EGS' or 'GS1',
                'itemCode': item_code,
                'unitType': line.product_uom_id.l10n_eg_unit_code_id.code,
                'quantity': line.quantity,
                'internalCode': line.product_id.default_code or '',
                'valueDifference': 0.0,
                'totalTaxableFees': 0.0,
                'itemsDiscount': 0.0,
                'unitValue': {
                    'currencySold': self.currency_id.name,
                    'amountEGP': price_unit,
                },
                'discount': {
                    'rate': line.discount,
                    'amount': discount_amount,
                },
                'taxableItems': [
                    {
                        'taxType': grouping_key['tax_type'],
                        'amount': self._l10n_eg_edi_round(abs(tax_values['tax_amount'])),
                        'subType': grouping_key['sub_type'],
                        'rate': grouping_key['rate'],
                    }
                    for grouping_key, tax_values in aggregated_values.items()
                    if grouping_key
                ],
                'salesTotal': price_subtotal_before_discount,
                'netTotal': self._l10n_eg_edi_round(tax_details['total_excluded'] + tax_details['delta_total_excluded']),
                'total': self._l10n_eg_edi_round(tax_details['total_included']),
            })
            totals['discount_total'] += discount_amount
            totals['total_price_subtotal_before_discount'] += price_subtotal_before_discount
            if self.currency_id != self.env.ref('base.EGP'):
                lines[-1]['unitValue']['currencyExchangeRate'] = self._l10n_eg_edi_round(self._l10n_eg_edi_exchange_currency_rate())
                lines[-1]['unitValue']['amountSold'] = line.price_unit
        return lines, totals

    def _l10n_eg_eta_prepare_address_data(self, partner, issuer=False):
        address = {
            'address': {
                'country': partner.country_id.code,
                'governate': partner.state_id.name or '',
                'regionCity': partner.city or '',
                'street': ' '.join(s for s in [partner.street, partner.street2] if s),
                'buildingNumber': partner.l10n_eg_building_no or '',
                'postalCode': partner.zip or '',
            },
            'name': partner.name,
        }
        if issuer:
            address['address']['branchID'] = self.journal_id.l10n_eg_branch_identifier or ''
        individual_type = self._l10n_eg_get_partner_tax_type(partner, issuer)
        address['type'] = individual_type or ''
        if individual_type != 'P':
            address['id'] = partner.vat or ''
        return address

    def _l10n_eg_get_partner_tax_type(self, partner_id, issuer=False):
        if issuer:
            return 'B'
        if partner_id.commercial_partner_id.country_code == 'EG':
            return 'B' if partner_id.commercial_partner_id.is_company else 'P'
        return 'F'

    def _sign_l10n_eg_edi_json(self, invoice_json):
        self.ensure_one()
        thumb_drive = self.env['l10n_eg_edi.thumb.drive'].search([('user_id', '=', self.env.user.id), ('company_id', '=', self.company_id.id)])
        signed_invoice = thumb_drive.action_sign_invoices(invoice_json)
        if error := signed_invoice.get('error'):
            raise UserError(_("Error while signing invoices: %s", error))
        return signed_invoice.get('invoice_json')

    # ===================================================
    # EDI API Methods
    # ===================================================

    @api.model
    def _l10n_eg_get_eta_qr_domain(self, is_demo=False):
        return is_demo and ETA_DOMAINS['invoice.demo'] or ETA_DOMAINS['invoice.production']

    @api.model
    def _l10n_eg_get_eta_api_domain(self, is_demo=False):
        return is_demo and ETA_DOMAINS['demo'] or ETA_DOMAINS['production']

    @api.model
    def _l10n_eg_get_eta_token_domain(self, is_demo=False):
        return is_demo and ETA_DOMAINS['token.demo'] or ETA_DOMAINS['token.production']

    @api.model()
    def _l10n_eg_edi_prepare_headers(self, bearer_token):
        return {
            'Content-Type': 'application/json',
            'Authorization': f'Bearer {bearer_token}',
        }

    def _l10n_eg_edi_eta_request(self, url, method, params, headers, is_access_token_req=False, timeout=20):
        is_demo = self.company_id.l10n_eg_edi_demo_mode
        api_domain = is_access_token_req and self._l10n_eg_get_eta_token_domain(is_demo) or self._l10n_eg_get_eta_api_domain(is_demo)
        request_url = api_domain + url
        try:
            session = requests.session()
            session.mount("https://", LegacyHTTPAdapter())
            response = session.request(method, request_url, data=params, headers=headers, timeout=timeout)
        except requests.exceptions.MissingSchema:
            return {
                'error': {'code': '000', 'message': self.env._("Invalid URL schema. Please check the URL and try again.")},
            }
        except requests.exceptions.ConnectionError:
            return {
                'error': {'code': '000', 'message': self.env._("Cannot connect to the ETA server. Please try again later.")},
            }
        except requests.exceptions.Timeout:
            return {
                'error': {'code': '000', 'message': self.env._("Request to ETA timed out. Please check your internet connection and try again.")},
            }

        try:
            response_data = response.json()
        except JSONDecodeError:
            response_data = {}

        return response_data

    def _l10n_eg_eta_get_access_token(self):
        user = self.company_id.sudo().l10n_eg_client_identifier
        secret = self.company_id.sudo().l10n_eg_client_secret
        access = '%s:%s' % (user, secret)
        user_and_pass = base64.b64encode(access.encode()).decode()
        request_url = '/connect/token'
        headers = {'Authorization': f'Basic {user_and_pass}'}
        body = {'grant_type': 'client_credentials'}
        response_data = self._l10n_eg_edi_eta_request(url=request_url, method='POST', params=body, headers=headers, is_access_token_req=True)
        if response_data.get('error'):
            return response_data
        return {'access_token': response_data.get('data').get('access_token')}

    def _l10n_eg_edi_send_einvoice_to_eta(self, invoice_json):
        access_data = self._l10n_eg_eta_get_access_token()
        if access_data.get('error'):
            return access_data
        request_url = '/api/v1.0/documentsubmissions'
        body = json.dumps({'documents': [invoice_json['request']]}, ensure_ascii=False, indent=4).encode('utf-8')
        headers = self._l10n_eg_edi_prepare_headers(access_data.get('access_token'))
        response_data = self._l10n_eg_edi_eta_request(url=request_url, method='POST', params=body, headers=headers)
        return response_data.get('data')
