# Part of Odoo. See LICENSE file for full copyright and licensing details.

from odoo.addons.payment.tests.common import PaymentCommon


class MercadoPagoCommon(PaymentCommon):
    _test_user_groups = None

    MP_PAYMENT_ID = "1234567890"

    @classmethod
    def setUpClass(cls):
        super().setUpClass()

        cls.provider = cls._prepare_provider(
            "mercado_pago",
            update_values={
                "mercado_pago_account_country_id": cls.env.ref("base.mx").id,
                "mercado_pago_access_token": "TEST-4850554046279901-TEST-TEST",
            },
        )
        cls.payment_id = "123456"
        cls.redirect_payment_data = {
            "external_reference": cls.reference,
            "payment_id": cls.payment_id,
        }
        cls.webhook_payment_data = {"action": "payment.created", "data": {"id": cls.payment_id}}
        cls.verification_data = {
            "id": cls.payment_id,
            "status": "approved",
            "external_reference": cls.reference,
        }
        cls.verification_data_for_error_state = {"id": cls.payment_id, "status": 404}

        cls.pix_payment_method = cls.env.ref("payment_mercado_pago.payment_method_pix")
        cls.order_id = "ORD01J49MMW3SSBK5PSV3DFR32959"
        cls.pix_payment_id = "PAY01J67CQQH5904WDBVZEM4JMEP3"
        cls.webhook_order_data = {
            "type": "order",
            "action": "order.processed",
            "data": {"id": cls.order_id},
        }
        cls.pix_sync_order_data = {
            "id": cls.order_id,
            "status": "action_required",
            "status_detail": "waiting_transfer",
            "transactions": {
                "payments": [
                    {
                        "id": cls.pix_payment_id,
                        "payment_method": {
                            "id": "pix",
                            "ticket_url": "https://www.mercadopago.com.br/payments/1/ticket",
                        },
                    }
                ]
            },
        }
        cls.pix_async_order_data = {
            "id": cls.order_id,
            "status": "processing",
            "status_detail": "in_process",
            "transactions": {
                "payments": [
                    {"id": cls.pix_payment_id, "payment_method": {"id": None, "ticket_url": None}}
                ]
            },
        }
        cls.order_verification_data = {
            "id": cls.order_id,
            "external_reference": cls.reference,
            "total_amount": str(cls.amount),
            "status": "processed",
            "status_detail": "accredited",
            "transactions": {"payments": [{"id": cls.pix_payment_id, "status": "processed"}]},
        }
