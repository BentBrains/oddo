from odoo import models

from odoo.addons.account_edi_ubl_cii.models.account_edi_common import FloatFmt


class AccountEdiXmlPint_Ae(models.AbstractModel):
    """
    Pint is a standard for International Billing from Peppol. It is based on Peppol BIS Billing 3.
    It serves as a base for per-country specialization, while keeping a standard core for data being used
    across countries. This is not meant to be used directly, but rather to be extended by country-specific modules.

    The AE PINT format is the United Arab Emirates implementation of PINT.

    * PINT Official documentation: https://docs.peppol.eu/poac/pint/pint/
    * PINT AE Official documentation: https://docs.peppol.eu/poac/ae/v1.0.1/pint-ae/
    """
    _name = 'account.edi.xml.pint_ae'
    _inherit = ["account.edi.ubl_pint"]
    _description = "UAE implementation of Peppol International (PINT) model for Billing"

    def _export_invoice_filename(self, invoice):
        # OVERRIDE account_edi_ubl_cii
        return f"{invoice.name.replace('/', '_')}_pint_ae.xml"

    def _export_invoice(self, invoice):
        # OVERRIDE account.edi.ubl
        # account.edi.ubl's own _export_invoice/_export_document only build the vals/document_node
        # dict, they never render it to actual XML - do that final step here ourselves.
        vals = self._export_document(self._init_invoice_export_values(invoice))
        errors = [v for v in vals['constraints'].values() if v]
        return self._etree_to_string(self._vals_to_etree(vals)), set(errors)

    # -------------------------------------------------------------------------
    # EXPORT: Templates
    # -------------------------------------------------------------------------

    def _init_invoice_export_values(self, invoice):
        vals = super()._init_invoice_export_values(invoice)
        vals['l10n_ae_invoice_transaction_type'] = vals['invoice'].l10n_ae_invoice_transaction_type
        # account.edi.ubl_pint's own _ubl_add_party_tax_scheme_nodes expects this key to be set
        # (normally done by account_edi_ubl_cen_en16931, which we don't inherit).
        vals['no_party_tax_scheme'] = False
        return vals

    def _get_customization_id(self, process_type='billing'):
        if process_type == 'billing':
            return 'urn:peppol:pint:billing-1@ae-1'
        return None

    def _ubl_add_invoice_type_code_node(self, vals):
        # EXTENDS account.edi.ubl_pint
        # see https://docs.peppol.eu/poac/ae/v1.0.1/pint-ae/bis/#_tax_invoice
        super()._ubl_add_invoice_type_code_node(vals)
        if vals['_document_type']['name'] != 'invoice':
            return

        if vals['invoice'].l10n_ae_invoice_type == 'commercial':
            vals['document_node']['cbc:InvoiceTypeCode']['_text'] = 480

    def _ubl_add_credit_note_type_code_node(self, vals):
        # EXTENDS account.edi.ubl_pint
        # see https://docs.peppol.eu/poac/ae/v1.0.1/pint-ae/bis/#_tax_invoice
        super()._ubl_add_credit_note_type_code_node(vals)
        if vals['_document_type']['name'] not in ['invoice', 'credit_note']:
            return
        if vals['invoice'].l10n_ae_invoice_type == 'commercial':
            vals['document_node']['cbc:InvoiceTypeCode']['_text'] = 81

    def _ubl_add_party_endpoint_id_node(self, vals):
        # EXTENDS account.edi.ubl_pint
        #
        # By default, invoices are routed to C3 using the buyer's endpoint.
        # However, in the following cases we must override the endpoint and use
        # a predefined one instead. In these scenarios, the document is not sent
        # to the buyer via C3, but only reported to C5.
        #
        # Cases:
        # 1. Deemed Supply (InvoiceTypeCode: X1XXXXXX)
        #    → schemeID: 0235, endpoint: 9900000097
        #
        # 2. Export where the receiver is not on Peppol (InvoiceTypeCode: XXXXXXX1)
        #    → schemeID: 0235, endpoint: 9900000099
        #
        # To be added later Case 3
        # 3. Buyer not subject to UAE e-invoicing
        #    → schemeID: 0235, endpoint: 9900000098
        #
        # Ref:
        # https://docs.peppol.eu/poac/ae/v1.0.1/pint-ae/bis/#_predefined_endpoint
        super()._ubl_add_party_endpoint_id_node(vals)
        invoice_transaction_type = vals['l10n_ae_invoice_transaction_type']
        if invoice_transaction_type == "01000000":
            vals['party_node']['cbc:EndpointID']['_text'] = '9900000097'
            vals['party_node']['cbc:EndpointID']['schemeID'] = '0235'
        if invoice_transaction_type == "00000001":
            vals['party_node']['cbc:EndpointID']['_text'] = '9900000099'
            vals['party_node']['cbc:EndpointID']['schemeID'] = '0235'

    def _ubl_add_payment_means_nodes(self, vals):
        # OVERRIDE account.edi.ubl
        #
        # Current implementation follows the standard PaymentMeans structure,
        # but the UAE has it is own AE-PINT specification for payment Means.
        # Reference:
        # https://docs.peppol.eu/poac/ae/v1.0.3/pint-ae/trn-invoice/syntax/cac-PaymentMeans/
        # Codes used in UAE: https://docs.peppol.eu/poac/ae/v1.0.3/pint-ae/trn-creditnote/codelist/UNCL4461/
        # Flows identified:
        #
        # 1. PaymentMeansCode = 30 (credit transfer)
        #    See: https://docs.peppol.eu/poac/ae/v1.0.1/pint-ae/bis/#_credit_transfer
        #
        # 2. Card payments:
        #    Missing support for codes: 48, 54, 55
        #    See: https://docs.peppol.eu/poac/ae/v1.0.1/pint-ae/bis/#_card_payment
        invoice = vals['invoice']
        if invoice.partner_bank_id:
            payment_means_code, payment_means_name = 30, 'Credit transfer'
        else:
            payment_means_code, payment_means_name = 1, 'Instrument not defined'

        payment_means_node = {
            'cbc:PaymentMeansCode': {
                '_text': payment_means_code,
                'name': payment_means_name,
            },
            'cbc:PaymentID': {
                '_text': invoice.payment_reference or invoice.name,
            },
        }

        if payment_means_code == 30 and invoice.partner_bank_id:
            payment_means_node['cac:PayeeFinancialAccount'] = (
                self._ubl_get_payment_means_payee_financial_account_node_from_partner_bank(vals, invoice.partner_bank_id)
            )

        vals['document_node']['cac:PaymentMeans'] = [payment_means_node]

    def _ubl_default_base_line_item_classified_tax_category_grouping_key(self, base_line, tax_data, vals, currency):
        tax_grouping_key = super()._ubl_default_base_line_item_classified_tax_category_grouping_key(base_line, tax_data, vals, currency)
        if not tax_grouping_key or not tax_data:
            return tax_grouping_key
        tax = tax_data.get('tax')
        if exemption_code := tax.l10n_ae_exemption_reason_code:
            tax_grouping_key['tax_exemption_reason_code'] = exemption_code
            selection_labels = dict(tax._fields['l10n_ae_exemption_reason_code'].selection)
            tax_grouping_key['tax_exemption_reason'] = selection_labels.get(exemption_code)
        return tax_grouping_key

    def _ubl_get_line_item_node_classified_tax_category_node(self, vals, tax_category):
        # EXTENDS account.edi.ubl
        # For node structure https://docs.peppol.eu/poac/ae/v1.0.3/pint-ae/trn-invoice/syntax/cac-InvoiceLine/cac-ItemPriceExtension/
        node = super()._ubl_get_line_item_node_classified_tax_category_node(vals, tax_category)
        if exemption_reason_code := tax_category.get('tax_exemption_reason_code'):
            node['cbc:TaxExemptionReasonCode']['_text'] = exemption_reason_code
            node['cbc:TaxExemptionReason']['_text'] = tax_category.get('tax_exemption_reason')
        return node

    def _fill_document_values_invoice(self, vals):
        # EXTENDS account.edi.ubl
        super()._fill_document_values_invoice(vals)
        vals['document_node']['cbc:UUID'] = {'_text': vals['invoice'].l10n_ae_uuid}
        # see https://docs.peppol.eu/poac/ae/v1.0.1/pint-ae/bis/#_invoice_transaction_type_code
        vals['document_node']['cbc:ProfileExecutionID'] = {'_text': vals['l10n_ae_invoice_transaction_type'] or '00000000'}
        self._ubl_add_ae_buyer_customer_party_node(vals)

    def _fill_document_values_credit_note(self, vals):
        # EXTENDS account.edi.ubl
        super()._fill_document_values_credit_note(vals)
        vals['document_node']['cbc:UUID'] = {'_text': vals['invoice'].l10n_ae_uuid}
        # BTAE-03 Credit note reason code is mandatory (1..1) on every UAE credit note.
        # See https://docs.peppol.eu/poac/ae/v1.0.3/pint-ae/trn-creditnote/semantic-model/btae-03/
        vals['document_node']['cac:DiscrepancyResponse'] = {
            'cbc:ResponseCode': {'_text': vals['invoice'].l10n_ae_credit_note_reason},
        }
        self._ubl_add_ae_buyer_customer_party_node(vals)

    def _ubl_add_ae_buyer_customer_party_node(self, vals):
        # BTAE-01 Beneficiary ID: in case of free trade zone supply, the TRN/TIN of the beneficiary
        # of the supply, reported in its own BuyerCustomerParty block - NOT under
        # AccountingCustomerParty/PartyIdentification, which is the actual customer/buyer.
        # See https://docs.peppol.eu/poac/ae/v1.0.3/pint-ae/trn-invoice/semantic-model/btae-01/
        beneficiary_id = vals['invoice'].l10n_ae_beneficiary_id
        if beneficiary_id:
            vals['document_node']['cac:BuyerCustomerParty'] = {
                'cac:Party': {
                    'cac:PartyIdentification': {
                        'cbc:ID': {'_text': beneficiary_id},
                    },
                },
            }

    def _ubl_add_profile_id_node(self, vals):
        # EXTENDS account.edi.ubl
        super()._ubl_add_profile_id_node(vals)
        vals['document_node']['cbc:ProfileID']['_text'] = 'urn:peppol:bis:billing'

    def _ubl_add_tax_currency_code_node(self, vals):
        # EXTENDS account.edi.ubl_pint
        # BTAE-04 Currency Exchange Rate between the document currency and the tax currency.
        # See https://docs.peppol.eu/poac/ae/v1.0.3/pint-ae/trn-invoice/semantic-model/btae-04/
        super()._ubl_add_tax_currency_code_node(vals)
        invoice = vals['invoice']
        document_currency = vals['currency']
        tax_currency = vals['company'].currency_id
        if document_currency != tax_currency:
            vals['document_node']['cac:TaxExchangeRate'] = {
                'cbc:SourceCurrencyCode': {'_text': document_currency.name},
                'cbc:TargetCurrencyCode': {'_text': tax_currency.name},
                # invoice_currency_rate is company -> document; we need the inverse (document -> tax,
                # since tax_currency == company currency here) for Source/Target above.
                'cbc:CalculationRate': {'_text': invoice.invoice_currency_rate and 1 / invoice.invoice_currency_rate},
                'cbc:Date': {'_text': invoice.invoice_date},
            }

    def _ubl_add_accounting_supplier_party_identification_nodes(self, vals):
        # EXTENDS account.edi.ubl
        # BTAE-14 Principal ID: in case of disclosed agent billing, the TRN of the principal.
        # See https://docs.peppol.eu/poac/ae/v1.0.3/pint-ae/trn-invoice/semantic-model/btae-14/
        super()._ubl_add_accounting_supplier_party_identification_nodes(vals)
        invoice = vals['invoice']
        if invoice.l10n_ae_principal_id:
            vals['party_node']['cac:PartyIdentification'].append({
                'cbc:ID': {'_text': invoice.l10n_ae_principal_id},
            })

    def _ubl_add_party_legal_entity_nodes(self, vals):
        # EXTENDS account.edi.ubl_pint
        super()._ubl_add_party_legal_entity_nodes(vals)
        nodes = vals['party_node']['cac:PartyLegalEntity']
        partner = vals['party_vals']['partner']
        commercial_partner = partner.commercial_partner_id
        registration_identifier_type = commercial_partner.l10n_ae_registration_identifier_type
        # `cac:PartyLegalEntity` is empty by default on the plain BIS3 base (see e.g. xrechnung's own
        # override, which guards on `if not nodes` for the same reason) - create a node if needed.
        if not nodes and commercial_partner.l10n_ae_registration_identifier:
            nodes.append({
                'cbc:RegistrationName': {'_text': commercial_partner.name},
                'cbc:CompanyID': {'_text': None},
            })
        # See https://docs.peppol.eu/poac/ae/v1.0.3/pint-ae/trn-invoice/syntax/cac-AccountingSupplierParty/cac-Party/cac-PartyLegalEntity/cbc-CompanyID/
        # For more details about legal registration identifier
        for node in nodes:
            node['cbc:CompanyID']['_text'] = commercial_partner.l10n_ae_registration_identifier
            node['cbc:CompanyID']['schemeAgencyID'] = registration_identifier_type
            if registration_identifier_type == 'TL':
                node['cbc:CompanyID']['schemeAgencyName'] = commercial_partner.l10n_ae_authority_name
            if registration_identifier_type == 'PAS':
                node['cbc:CompanyID']['schemeAgencyName'] = commercial_partner.l10n_ae_passport_issuing_country_id.code

    def _ubl_add_customization_id_node(self, vals):
        # EXTENDS account.edi.ubl
        super()._ubl_add_customization_id_node(vals)
        vals['document_node']['cbc:CustomizationID']['_text'] = self._get_customization_id(process_type='billing')

    def _ubl_add_invoice_line_node(self, vals):
        # EXTENDS account.edi.ubl
        super()._ubl_add_invoice_line_node(vals)
        self._ubl_add_invoice_line_price_extension_nodes(vals['line_node'], {**vals, 'base_line': vals['line_vals']['base_line']})

    def _ubl_add_credit_note_line_node(self, vals):
        # EXTENDS account.edi.ubl
        super()._ubl_add_credit_note_line_node(vals)
        self._ubl_add_invoice_line_price_extension_nodes(vals['line_node'], {**vals, 'base_line': vals['line_vals']['base_line']})

    def _ubl_add_invoice_line_price_extension_nodes(self, line_node, vals):
        # Documentation: https://docs.peppol.eu/poac/ae/v1.0.1/pint-ae/bis/#_vat_line_amount_btae_08_and_amount_payable_btae_10
        # For node structure https://docs.peppol.eu/poac/ae/v1.0.3/pint-ae/trn-invoice/syntax/cac-InvoiceLine/cac-ItemPriceExtension/
        move_line = vals['base_line']['record']
        currency = move_line.currency_id
        line_node['cac:ItemPriceExtension'] = {
            'cbc:Amount': {
                '_text': FloatFmt(
                    move_line.price_subtotal,
                    min_dp=currency.decimal_places,
                ),
                'currencyID': currency.name,
            },
            'cac:TaxTotal': {
                'cbc:TaxAmount': {
                    '_text': FloatFmt(
                        move_line.l10n_gcc_invoice_tax_amount,
                        min_dp=currency.decimal_places,
                    ),
                    'currencyID': currency.name,
                },
            },
        }

    def _ubl_add_invoice_period_nodes(self, vals):
        # For node structure https://docs.peppol.eu/poac/ae/v1.0.3/pint-ae/trn-invoice/semantic-model/ibg-14/
        super()._ubl_add_invoice_period_nodes(vals)
        invoice = vals.get('invoice')

        if invoice.invoice_payment_term_id and invoice.invoice_payment_term_id.l10n_ae_billing_frequency:
            vals['document_node']['cac:InvoicePeriod'].update({
                'cbc:Description': {'_text': invoice.invoice_payment_term_id.l10n_ae_billing_frequency},
            })

    def _ubl_add_line_item_commodity_classification_nodes(self, vals):
        # EXTENDS account.edi.ubl
        nodes = super()._ubl_add_line_item_commodity_classification_nodes(vals)
        product = vals['line_vals']['base_line']['product_id']
        if product.l10n_ae_is_good_and_service:
            item_type = 'B'
        elif product.type == 'service':
            item_type = 'S'
        else:
            item_type = 'G'
        commodity_classification = {'cbc:CommodityCode': {'_text': item_type}}
        if nature_code := product.l10n_ae_goods_service_type:
            commodity_classification['cbc:NatureCode'] = {'_text': nature_code}
        nodes.append(commodity_classification)
        return nodes
