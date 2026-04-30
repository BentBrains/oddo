from freezegun import freeze_time

from odoo import Command
from odoo.tests import tagged
from odoo.tools import file_open

from odoo.addons.account.tests.common import AccountTestInvoicingCommon


@tagged('post_install_l10n', 'post_install', '-at_install')
class TestExportPintAe(AccountTestInvoicingCommon):

    @classmethod
    @AccountTestInvoicingCommon.setup_country('ae')
    def setUpClass(cls):
        super().setUpClass()

        cls.company_data['company'].partner_id.write({
            'peppol_endpoint': '9900000097',
            'peppol_eas': '0235',
            'street': 'Al Maktoum Road',
            'city': 'Dubai',
            'zip': '00000',
            'state_id': cls.env.ref('base.state_ae_du').id,
        })

        cls.partner_ae = cls.env['res.partner'].create({
            'name': 'AE Partner',
            'country_id': cls.env.ref('base.ae').id,
            'street': 'Sheikh Zayed Road',
            'city': 'Dubai',
            'zip': '11111',
            'state_id': cls.env.ref('base.state_ae_du').id,
            'email': 'partner@ae-example.com',
            'invoice_edi_format': 'pint_ae',
            'bank_ids': [Command.create({'acc_number': 'AE070331234567890123456', 'allow_out_payment': True})],
            'l10n_ae_registration_identifier': '112345678900003',
            'l10n_ae_registration_identifier_type': 'TL',
            'l10n_ae_authority_name': 'Trade License issuing Authority',
        })

        cls.tax_zero_rated = cls.env['account.tax'].create({
            'name': 'AE Zero Rated 0%',
            'amount': 0,
            'amount_type': 'percent',
            'type_tax_use': 'sale',
            'ubl_cii_tax_category_code': 'Z',
        })
        cls.tax_out_of_scope = cls.env['account.tax'].create({
            'name': 'AE Out of Scope 0%',
            'amount': 0,
            'amount_type': 'percent',
            'type_tax_use': 'sale',
            'ubl_cii_tax_category_code': 'O',
        })
        cls.tax_margin_scheme = cls.env['account.tax'].create({
            'name': 'AE Margin Scheme 5%',
            'amount': 5,
            'amount_type': 'percent',
            'type_tax_use': 'sale',
            'ubl_cii_tax_category_code': 'N',
        })
        cls.tax_reverse_charge = cls.env['account.tax'].create({
            'name': 'AE Reverse Charge 5%',
            'amount': 5,
            'amount_type': 'percent',
            'type_tax_use': 'sale',
            'ubl_cii_tax_category_code': 'AE',
        })

    def _generate_invoice_xml(self, move_type='out_invoice', tax=None, **kwargs):
        invoice = self._create_invoice(
            move_type=move_type,
            partner_id=self.partner_ae,
            invoice_line_ids=[self._prepare_invoice_line(product_id=self.product_a, tax_ids=tax or self.tax_sale_a)],
            name='INV/2025/00001',
            post=True,
            **kwargs,
        )
        xml_content, errors = self.env['account.edi.xml.pint_ae']._export_invoice(invoice)
        self.assertFalse(errors)
        return self.get_xml_tree_from_string(xml_content)

    def _assert_matches_fixture(self, xml_tree, fixture_name):
        fixture_path = f'l10n_ae_ubl_pint/tests/expected_xml/{fixture_name}.xml'
        with file_open(fixture_path, 'rb') as expected_xml_file:
            expected_xml = expected_xml_file.read()

        self.assertXmlTreeEqual(xml_tree, self.get_xml_tree_from_string(expected_xml))

    def test_export_invoice(self):
        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml()

        self._assert_matches_fixture(xml_tree, 'standard_tax_invoice')

    def test_export_credit_note_with_reason(self):
        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml(
                move_type='out_refund',
                l10n_ae_credit_note_reason='DL8.61.1.E',
            )

        self._assert_matches_fixture(xml_tree, 'credit_note')

    def test_export_credit_note_with_billing_reference(self):
        # Credit note as an actual reversal of a posted invoice, matching official_credit_note.xml:
        # BTAE-03 reason + BillingReference back to the original invoice + a line discount.
        with freeze_time('2025-03-05'):
            invoice = self._create_invoice(
                move_type='out_invoice',
                partner_id=self.partner_ae,
                invoice_line_ids=[self._prepare_invoice_line(product_id=self.product_a, tax_ids=self.tax_sale_a, discount=10)],
                name='INV/2025/00002',
                post=True,
            )
            credit_note = self._reverse_invoice(invoice, post=True, l10n_ae_credit_note_reason='DL8.61.1.A')

            xml_content, errors = self.env['account.edi.xml.pint_ae']._export_invoice(credit_note)
            self.assertFalse(errors)
            xml_tree = self.get_xml_tree_from_string(xml_content)
            uuid_node = xml_tree.find('.//{*}UUID')
            if uuid_node is not None:
                uuid_node.text = '___ignore___'

        self._assert_matches_fixture(xml_tree, 'credit_note_billing_reference')

    def test_export_commercial_invoice(self):
        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml(l10n_ae_invoice_type='commercial')

        self._assert_matches_fixture(xml_tree, 'commercial_invoice')

    def test_export_exports(self):
        # 1 USD = 3.6725 AED. Scoped to this test only (not setUpClass): a foreign-currency
        # rate anywhere in the company throws off tax-amount rounding for every other,
        # AED-only test too (some base multi-currency rounding path picks up any rate present).
        self.env['res.currency.rate'].create({
            'name': '2025-01-01',
            'rate': 1 / 3.6725,
            'currency_id': self.env.ref('base.USD').id,
            'company_id': self.company_data['company'].id,
        })

        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml(
                l10n_ae_invoice_transaction_type='00000001',
                currency_id=self.env.ref('base.USD').id,
                tax=self.tax_zero_rated,
            )

        self._assert_matches_fixture(xml_tree, 'exports')

    def test_export_margin_scheme(self):
        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml(
                l10n_ae_invoice_transaction_type='00100000',
                tax=self.tax_margin_scheme,
            )

        self._assert_matches_fixture(xml_tree, 'margin_scheme')

    def test_export_standard_invoice_mandatory_fields(self):
        self.company_data['company'].partner_id.write({
            'l10n_ae_registration_identifier_type': 'PAS',
            'l10n_ae_passport_issuing_country_id': self.env.ref('base.es').id,
        })

        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml()

        self._assert_matches_fixture(xml_tree, 'standard_invoice_mandatory_fields')

    def test_export_summary_tax_invoice(self):
        payment_term = self.env['account.payment.term'].create({
            'name': 'Monthly billing',
            'l10n_ae_billing_frequency': 'MTH',
        })

        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml(
                l10n_ae_invoice_transaction_type='00010000',
                invoice_payment_term_id=payment_term.id,
            )

        self._assert_matches_fixture(xml_tree, 'summary_tax_invoice')

    def test_export_free_trade_zone(self):
        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml(
                l10n_ae_invoice_transaction_type='10000000',
                l10n_ae_beneficiary_id='189098765401003',
            )

        self._assert_matches_fixture(xml_tree, 'free_trade_zone')

    def test_export_supply_through_e_commerce(self):
        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml(l10n_ae_invoice_transaction_type='00000010')

        self._assert_matches_fixture(xml_tree, 'e_commerce')

    def test_export_reverse_charge(self):
        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml(tax=self.tax_reverse_charge)

        self._assert_matches_fixture(xml_tree, 'reverse_charge')

    def test_export_zero_rated_supplies(self):
        with freeze_time('2025-03-05'):
            xml_tree = self._generate_invoice_xml(tax=self.tax_zero_rated)

        self._assert_matches_fixture(xml_tree, 'zero_rated_supplies')
