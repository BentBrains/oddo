# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo.addons.payment.tests.common import PaymentCommon


class SSLCommerzCommon(PaymentCommon):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()

        cls.provider = cls._prepare_provider(
            "sslcommerz",
            update_values={
                "sslcommerz_store_id": "test_store",
                "sslcommerz_store_passwd": "test_password",
            },
        )
        cls.payment_method = cls.provider._get_pm_from_code("card")
        cls.payment_method_id = cls.payment_method.id
        cls.currency = cls.env.ref("base.BDT")
        cls.amount = 1111.11
        cls.reference = "TestTransaction"

        cls.payment_data = {
            "tran_id": cls.reference,
            "status": "VALID",
            "bank_tran_id": "230101012345",
            "card_type": "VISA-Dutch Bangla Bank",
            "currency_amount": str(cls.amount),
            "currency_type": cls.currency.name,
        }
