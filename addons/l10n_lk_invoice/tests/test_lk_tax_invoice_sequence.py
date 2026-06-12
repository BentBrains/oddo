# Part of Odoo. See LICENSE file for full copyright and licensing details.

import json

from odoo.exceptions import UserError
from odoo.tests import Form, tagged

from odoo.addons.account.tests.common import AccountTestInvoicingCommon
from odoo.addons.l10n_lk_invoice.models.account_move import LK_TAX_INVOICE_MAX_LENGTH


@tagged("post_install", "-at_install", "post_install_l10n")
class TestLkTaxInvoiceSequence(AccountTestInvoicingCommon):
    @classmethod
    @AccountTestInvoicingCommon.setup_country("lk")
    def setUpClass(cls):
        super().setUpClass()
        cls.change_company_country(cls.env.company, cls.env.ref("base.lk"))
        cls.env.company.partner_id.write({
            'vat': '12345678901237000',
            'country_id': cls.env.ref("base.lk").id,
        })
        cls.sales_journal = cls.company_data["default_journal_sale"]
        cls.sales_journal.code = "BRN01"

        cls.lk_exempt_group = cls.env["account.tax.group"].search(
            [("country_id.code", "=", "LK"), ("name", "=", "Exempt")],
            limit=1,
        )
        cls.lk_exempt_tax = cls.env["account.tax"].create(
            {
                "name": "0% Exempt (test)",
                "amount": 0,
                "amount_type": "percent",
                "tax_group_id": cls.lk_exempt_group.id,
                "country_id": cls.env.ref("base.lk").id,
                "type_tax_use": "sale",
            },
        )
        cls.lk_group_18 = cls.env["account.tax.group"].search(
            [("country_id.code", "=", "LK"), ("name", "=", "18%")],
            limit=1,
        )
        cls.lk_taxable_tax = cls.env["account.tax"].create(
            {
                "name": "18% (test)",
                "amount": 18,
                "amount_type": "percent",
                "tax_group_id": cls.lk_group_18.id,
                "country_id": cls.env.ref("base.lk").id,
                "type_tax_use": "sale",
            },
        )
        cls.lk_group_zero_rated = cls.env["account.tax.group"].search(
            [("country_id.code", "=", "LK"), ("name", "=", "Zero-rated")],
            limit=1,
        )
        cls.lk_zero_rated_tax = cls.env["account.tax"].create(
            {
                "name": "0% Zero-rated (test)",
                "amount": 0,
                "amount_type": "percent",
                "tax_group_id": cls.lk_group_zero_rated.id,
                "country_id": cls.env.ref("base.lk").id,
                "type_tax_use": "sale",
            },
        )

    def _create_lk_invoice(self, invoice_date, post=True, journal=None):
        return self._create_invoice(
            move_type="out_invoice",
            invoice_date=invoice_date,
            post=post,
            journal_id=journal or self.sales_journal,
        )

    def _open_resequence_wizard(self, invoices, first_name="26MAY_X1_00010"):
        wizard = Form(
            self.env["account.resequence.wizard"].with_context(
                active_ids=invoices.ids,
                active_model="account.move",
            ),
        )
        wizard.first_name = first_name
        return wizard

    # ── Sequence format ──

    def test_default_lk_tax_invoice_sequence_format(self):
        invoice = self._create_lk_invoice("2026-05-15")
        self.assertEqual(invoice.name, "26MAY_BRN01_00001")

    def test_consecutive_invoices_same_month(self):
        inv1 = self._create_lk_invoice("2026-05-15")
        inv2 = self._create_lk_invoice("2026-05-20")
        self.assertEqual(inv1.name, "26MAY_BRN01_00001")
        self.assertEqual(inv2.name, "26MAY_BRN01_00002")

    def test_sequence_continues_on_month_boundary(self):
        inv1 = self._create_lk_invoice("2026-05-31")
        inv2 = self._create_lk_invoice("2026-06-01")
        self.assertEqual(inv1.name, "26MAY_BRN01_00001")
        self.assertEqual(inv2.name, "26JUN_BRN01_00002")

    def test_manual_sequence_change_updates_next_numbers(self):
        invoice = self._create_lk_invoice("2026-05-15")
        invoice.name = "26MAY_R2_00500"
        next_invoice = self._create_lk_invoice("2026-05-16")
        self.assertEqual(next_invoice.name, "26MAY_R2_00501")

    def test_journal_code_used_as_qqqq(self):
        journal = self.sales_journal.copy({"code": "CUSTOM"})
        invoice = self._create_lk_invoice("2026-05-15", journal=journal)
        self.assertEqual(invoice.name, "26MAY_CUSTO_00001")

    def test_journal_code_preserves_case(self):
        journal = self.sales_journal.copy({"code": "lowcode"})
        invoice = self._create_lk_invoice("2026-05-15", journal=journal)
        self.assertEqual(invoice.name, "26MAY_lowco_00001")

    def test_qqqq_with_mixed_alphanumeric(self):
        journal = self.sales_journal.copy({"code": "BR24X1"})
        invoice = self._create_lk_invoice("2026-05-15", journal=journal)
        self.assertEqual(invoice.name, "26MAY_BR24X_00001")

    def test_refund_does_not_use_lk_sequence(self):
        self.assertFalse(
            self.env["account.move"]
            .with_context(default_move_type="out_refund")
            ._l10n_lk_use_tax_invoice_sequence(),
        )

    # ── Month abbreviations ──

    def test_all_month_abbreviations(self):
        expected_months = [
            "26JAN",
            "26FEB",
            "26MAR",
            "26APR",
            "26MAY",
            "26JUN",
            "26JUL",
            "26AUG",
            "26SEP",
            "26OCT",
            "26NOV",
            "26DEC",
        ]
        for month_num in range(1, 13):
            invoice = self._create_lk_invoice(f"2026-{month_num:02d}-15")
            self.assertTrue(
                invoice.name.startswith(expected_months[month_num - 1]),
                f"Month {month_num:02d}: {invoice.name} should start with {expected_months[month_num - 1]}",
            )

    # ── Report name ──

    def test_get_name_invoice_report_lk(self):
        invoice = self._create_lk_invoice("2026-05-15", post=False)
        self.assertEqual(
            invoice._get_name_invoice_report(),
            "l10n_lk_invoice.report_invoice_document",
        )

    def test_get_name_invoice_report_non_lk(self):
        # Create invoice with default LK company, then change fiscal country
        # and invalidate the related field to avoid chart-inconsistency errors.
        us_invoice = self._create_invoice(
            move_type="out_invoice",
            invoice_date="2026-05-15",
        )
        us_invoice.company_id.country_id = self.env.ref("base.us")
        us_invoice.company_id.account_fiscal_country_id = self.env.ref("base.us")
        us_invoice.invalidate_model(["country_code"])
        self.assertEqual(
            us_invoice._get_name_invoice_report(),
            "account.report_invoice_document",
        )

    # ── VAT registration ──

    def test_tax_invoice_vat_registration(self):
        invoice = self._create_lk_invoice("2026-05-15", post=False)

        self.env.company.l10n_lk_vat_registered = False
        invoice.partner_id.l10n_lk_vat_registered = False
        self.assertFalse(invoice._l10n_lk_is_tax_invoice_company())

        self.env.company.l10n_lk_vat_registered = True
        self.assertFalse(invoice._l10n_lk_is_tax_invoice_company())

        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertTrue(invoice._l10n_lk_is_tax_invoice_company())

    def test_vat_suffix_auto_detection(self):
        company_partner = self.env.company.partner_id
        company_partner.vat = "1234567897000"
        self.assertTrue(self.env.company.l10n_lk_vat_registered)

        company_partner.vat = "1234567890000"
        self.assertFalse(self.env.company.l10n_lk_vat_registered)

        company_partner.vat = "123456789"
        self.assertFalse(self.env.company.l10n_lk_vat_registered)

    # ── Taxable / exempt tax detection ──

    def test_no_taxes_not_tax_invoice(self):
        invoice = self._create_invoice_one_line(
            invoice_date="2026-05-15",
            product_id=self.product_a.id,
            tax_ids=[],
        )
        self.env.company.l10n_lk_vat_registered = True
        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertFalse(invoice._l10n_lk_is_tax_invoice_company())

    def test_exempt_only_not_tax_invoice(self):
        invoice = self._create_invoice_one_line(
            invoice_date="2026-05-15",
            product_id=self.product_a.id,
            tax_ids=[self.lk_exempt_tax.id],
        )
        self.env.company.l10n_lk_vat_registered = True
        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertFalse(invoice._l10n_lk_is_tax_invoice_company())

    def test_taxable_taxes_is_tax_invoice(self):
        invoice = self._create_invoice_one_line(
            invoice_date="2026-05-15",
            product_id=self.product_a.id,
            tax_ids=[self.lk_taxable_tax.id],
        )
        self.env.company.l10n_lk_vat_registered = True
        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertTrue(invoice._l10n_lk_is_tax_invoice_company())

    def test_mixed_exempt_and_taxable_taxes(self):
        invoice = self._create_invoice_one_line(
            invoice_date="2026-05-15",
            product_id=self.product_a.id,
            tax_ids=[self.lk_exempt_tax.id, self.lk_taxable_tax.id],
        )
        self.env.company.l10n_lk_vat_registered = True
        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertFalse(invoice._l10n_lk_is_tax_invoice_company())

    def test_zero_rated_only_is_tax_invoice(self):
        invoice = self._create_invoice_one_line(
            invoice_date="2026-05-15",
            product_id=self.product_a.id,
            tax_ids=[self.lk_zero_rated_tax.id],
        )
        self.env.company.l10n_lk_vat_registered = True
        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertTrue(invoice._l10n_lk_is_tax_invoice_company())

    def test_mixed_zero_rated_and_exempt(self):
        invoice = self._create_invoice_one_line(
            invoice_date="2026-05-15",
            product_id=self.product_a.id,
            tax_ids=[self.lk_zero_rated_tax.id, self.lk_exempt_tax.id],
        )
        self.env.company.l10n_lk_vat_registered = True
        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertFalse(invoice._l10n_lk_is_tax_invoice_company())

    def test_mixed_18_and_zero_rated(self):
        invoice = self._create_invoice_one_line(
            invoice_date="2026-05-15",
            product_id=self.product_a.id,
            tax_ids=[self.lk_taxable_tax.id, self.lk_zero_rated_tax.id],
        )
        self.env.company.l10n_lk_vat_registered = True
        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertTrue(invoice._l10n_lk_is_tax_invoice_company())

    def test_multi_line_taxable_and_exempt_not_tax_invoice(self):
        invoice = self._create_invoice(
            invoice_date="2026-05-15",
            invoice_line_ids=[
                self._prepare_invoice_line(
                    product_id=self.product_a.id,
                    tax_ids=[self.lk_taxable_tax.id],
                ),
                self._prepare_invoice_line(
                    product_id=self.product_b.id,
                    tax_ids=[self.lk_exempt_tax.id],
                ),
            ],
        )
        self.env.company.l10n_lk_vat_registered = True
        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertFalse(invoice._l10n_lk_is_tax_invoice_company())

    def test_multi_line_taxable_and_untaxed_not_tax_invoice(self):
        invoice = self._create_invoice(
            invoice_date="2026-05-15",
            invoice_line_ids=[
                self._prepare_invoice_line(
                    product_id=self.product_a.id,
                    tax_ids=[self.lk_taxable_tax.id],
                ),
                self._prepare_invoice_line(
                    product_id=self.product_b.id,
                    tax_ids=[],
                ),
            ],
        )
        self.env.company.l10n_lk_vat_registered = True
        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertFalse(invoice._l10n_lk_is_tax_invoice_company())

    def test_non_lk_country_not_tax_invoice(self):
        invoice = self._create_invoice_one_line(
            invoice_date="2026-05-15",
            product_id=self.product_a.id,
            tax_ids=[self.lk_taxable_tax.id],
        )
        invoice.company_id.country_id = self.env.ref("base.us")
        invoice.company_id.account_fiscal_country_id = self.env.ref("base.us")
        invoice.invalidate_model(["country_code"])
        self.env.company.l10n_lk_vat_registered = True
        invoice.partner_id.l10n_lk_vat_registered = True
        self.assertFalse(invoice._l10n_lk_is_tax_invoice_company())

    # ── Use tax invoice sequence negative conditions ──

    def test_in_invoice_does_not_use_lk_sequence(self):
        self.assertFalse(
            self.env["account.move"]
            .with_context(default_move_type="in_invoice")
            ._l10n_lk_use_tax_invoice_sequence(),
        )

    # ── Starting sequence ──

    def test_get_starting_sequence_format(self):
        invoice = self._create_lk_invoice("2026-05-15", post=False)
        self.assertEqual(
            invoice._get_starting_sequence(),
            "26MAY_BRN01_00000",
        )

    # ── Sequence date validation ──

    def test_sequence_matches_date(self):
        invoice = self._create_lk_invoice("2026-05-15")
        self.assertTrue(invoice._sequence_matches_date())

    def test_sequence_mismatches_date(self):
        invoice = self.env["account.move"].new(
            {
                "name": "26JUN_BRN01_00001",
                "date": "2026-05-15",
                "move_type": "out_invoice",
            },
        )
        self.assertFalse(invoice._sequence_matches_date())

    def test_sequence_year_mismatch(self):
        invoice = self.env["account.move"].new(
            {
                "name": "27MAY_BRN01_00001",
                "date": "2026-05-15",
                "move_type": "out_invoice",
            },
        )
        self.assertFalse(invoice._sequence_matches_date())

    # ── Sequence reset ──

    def test_sequence_number_reset_is_never(self):
        invoice = self._create_lk_invoice("2026-05-15")
        self.assertEqual(
            invoice._deduce_sequence_number_reset(invoice.name),
            "never",
        )

    # ── Resequence ──

    def test_resequence_uses_lk_month_abbr(self):
        invoices = self._create_lk_invoice("2026-05-31") + self._create_lk_invoice(
            "2026-06-01",
        )

        resequence_wizard = self._open_resequence_wizard(invoices, "26MAY_X1_00010")
        new_values = json.loads(resequence_wizard.new_values)

        self.assertEqual(
            new_values[str(invoices[0].id)]["new_by_name"],
            "26MAY_X1_00010",
        )
        self.assertEqual(
            new_values[str(invoices[1].id)]["new_by_name"],
            "26JUN_X1_00011",
        )

        resequence_wizard.save().resequence()
        self.assertEqual(invoices[0].name, "26MAY_X1_00010")
        self.assertEqual(invoices[1].name, "26JUN_X1_00011")

    def test_resequence_preserves_qqqq(self):
        journal = self.sales_journal.copy({"code": "BRANCH1"})
        invoices = self._create_lk_invoice(
            "2026-05-15",
            journal=journal,
        ) + self._create_lk_invoice("2026-05-20", journal=journal)

        resequence_wizard = self._open_resequence_wizard(
            invoices,
            "26MAY_BRANCH1_00100",
        )
        new_values = json.loads(resequence_wizard.new_values)

        self.assertEqual(
            new_values[str(invoices[0].id)]["new_by_name"],
            "26MAY_BRANCH1_00100",
        )
        self.assertEqual(
            new_values[str(invoices[1].id)]["new_by_name"],
            "26MAY_BRANCH1_00101",
        )

    def test_resequence_by_date_sorting(self):
        invoices = self._create_lk_invoice("2026-05-20") + self._create_lk_invoice(
            "2026-05-15",
        )

        resequence_wizard = self._open_resequence_wizard(invoices, "26MAY_X1_00010")
        new_values = json.loads(resequence_wizard.new_values)

        self.assertEqual(
            new_values[str(invoices[1].id)]["new_by_date"],
            "26MAY_X1_00010",
        )
        self.assertEqual(
            new_values[str(invoices[0].id)]["new_by_date"],
            "26MAY_X1_00011",
        )

    def test_resequence_with_name_false_no_crash(self):
        lk_invoice = self._create_lk_invoice("2026-05-15")
        draft = self._create_lk_invoice("2026-05-20", post=False)
        draft.name = False

        resequence_wizard = self._open_resequence_wizard(
            lk_invoice + draft,
            "26MAY_X1_00010",
        )
        new_values = json.loads(resequence_wizard.new_values)

        self.assertEqual(
            new_values[str(draft.id)]["new_by_name"],
            "26MAY_X1_00010",
        )
        self.assertEqual(
            new_values[str(lk_invoice.id)]["new_by_name"],
            "26MAY_X1_00011",
        )

    # ── Max length enforcement / format param ──

    def test_next_sequence_format_within_limits(self):
        invoice = self._create_lk_invoice("2026-05-15", post=False)
        fmt, vals = invoice._get_next_sequence_format()
        formatted = fmt.format(**vals)
        self.assertLessEqual(len(formatted), LK_TAX_INVOICE_MAX_LENGTH)

    def test_sequence_format_param_has_month_abbr(self):
        invoice = self._create_lk_invoice("2026-05-15")
        _fmt, vals = invoice._get_sequence_format_param(invoice.name)
        self.assertIn("month_abbr", vals)

    def test_constrains_l10n_lk_sequence_length(self):
        invoice = self._create_lk_invoice("2026-05-15", post=False)
        with self.assertRaises(UserError):
            invoice.write({'name': "26MAY_ABCDEFGHIJKLMNO_00000001_VERYLONGSUFFIX"})
