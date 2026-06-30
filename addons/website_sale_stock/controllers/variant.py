# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo.http import request, route

from odoo.addons.website_sale.controllers.variant import WebsiteSaleVariantController


class WebsiteSaleStockVariantController(WebsiteSaleVariantController):

    @route()
    def get_combination_info_website(self, *args, **kwargs):
        request.update_context(website_sale_stock_get_quantity=True)
<<<<<<< f0c6310efd2a3860b059659dfada7df5554940d5
        return super().get_combination_info_website(*args, **kwargs)
||||||| 613f3cb7b2f4813ce6c8f53718a6cca841b081ad
        res = super().get_combination_info_website(*args, **kwargs)
        res['is_storable'] = request.env['product.product'].browse(res['product_id']).is_storable
        return res
=======
        res = super().get_combination_info_website(*args, **kwargs)
        res['is_storable'] = request.env['product.template'].browse(res['product_template_id']).is_storable
        return res
>>>>>>> eed76caba51a2631c2070c3254c83cb509b5f23a
