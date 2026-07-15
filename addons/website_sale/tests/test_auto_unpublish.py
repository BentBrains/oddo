# Part of Odoo. See LICENSE file for full copyright and licensing details.

from freezegun import freeze_time

from odoo.tests import Form, tagged

from odoo.addons.website_sale.tests.common import WebsiteSaleCommon


@tagged("post_install", "-at_install")
class TestAutoUnpublishOutOfStock(WebsiteSaleCommon):
    """Auto (un)publishing based on stock availability.

    Behaves the same whether `stock` is installed or not.
    """

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.website.unpublish_out_of_stock = True

    def _set_qty(self, variant, qty):
        """Set `qty_available`, then force `is_published` to recompute (writing `qty_available`
        doesn't cascade to it when `stock` is installed)."""
        variant.qty_available = qty
        self.env.invalidate_all()
        template = variant.product_tmpl_id
        self.env.add_to_compute(template._fields["is_published"], template)

    def _create_storable(self, qty=0.0):
        variant = self._create_product(
            is_storable=True, allow_out_of_stock_order=False, website_published=True
        )
        if qty:
            self._set_qty(variant, qty)
        return variant.product_tmpl_id

    def test_unpublish_when_out_of_stock(self):
        """A published storable with no stock must be auto-unpublished on the fly."""
        template = self._create_storable(qty=0)
        self.assertFalse(template.is_published)
        self.assertTrue(template.auto_unpublished_date)

    def test_auto_republish_when_stock_restored(self):
        """A product auto-unpublished due to OOS must republish when stock is added."""
        template = self._create_storable(qty=0)
        self.assertFalse(template.is_published)
        self._set_qty(template.product_variant_id, 5)
        self.assertTrue(template.is_published)
        self.assertFalse(template.auto_unpublished_date)

    def test_no_re_unpublish_when_merchant_manually_republished(self):
        """A merchant republishing while OOS must prevent the system unpublishing it again."""
        with freeze_time("2026-01-01 10:00:00"):
            template = self._create_storable(qty=0)
            self.assertFalse(template.is_published)
            self.assertTrue(template.auto_unpublished_date)
        with freeze_time("2026-01-01 11:00:00"):
            template.is_published = True
            template.invalidate_recordset(["is_published"])
            self.env.add_to_compute(template._fields["is_published"], template)
            self.assertTrue(template.is_published)

    def test_allow_out_of_stock_order_republishes_auto_unpublished(self):
        """Enabling Continue Selling on an auto-unpublished product must republish it."""
        template = self._create_storable(qty=0)
        self.assertFalse(template.is_published)
        self.assertTrue(template.auto_unpublished_date)
        template.allow_out_of_stock_order = True
        self.assertTrue(template.is_published)
        self.assertFalse(template.auto_unpublished_date)

    def test_new_product_form_onchange(self):
        """Editing an unsaved storable product in the form must not crash (compute skips NewId)."""
        with Form(self.env["product.template"]) as form:
            form.name = "New Storable"
            form.is_storable = True
            form.allow_out_of_stock_order = False
            form.website_published = True
