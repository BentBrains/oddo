# Part of Odoo. See LICENSE file for full copyright and licensing details.

import pprint

from werkzeug.exceptions import Forbidden

from odoo import http
from odoo.exceptions import ValidationError
from odoo.http import request

from odoo.addons.payment import utils as payment_utils
from odoo.addons.payment.logging import get_payment_logger
from odoo.addons.payment_paypal import const
from odoo.addons.payment_paypal import utils as paypal_utils

_logger = get_payment_logger(__name__)


class PaypalController(http.Controller):
    _complete_url = "/payment/paypal/complete_order"
    _webhook_url = "/payment/paypal/webhook/"
    _return_url = "/payment/paypal/return"

    @http.route(_complete_url, type="jsonrpc", auth="public", methods=["POST"])
    def paypal_complete_order(self, order_id, reference):
        """Make a capture request and process the payment data.

        :param string order_id: The order id provided by PayPal to identify the order.
        :param str reference: The reference of the transaction, used to generate the idempotency
                              key.
        :return: None
        """
        tx_sudo = (
            self
            .env["payment.transaction"]
            .sudo()
            ._search_by_reference("paypal", {"reference_id": reference})
        )
        if tx_sudo:
            self._paypal_capture_order(tx_sudo, order_id)

    @http.route(_webhook_url, type="http", auth="public", methods=["POST"], csrf=False)
    def paypal_webhook(self):
        """Process the payment data sent by PayPal to the webhook.

        See https://developer.paypal.com/docs/api/webhooks/v1/.

        :return: An empty string to acknowledge the notification.
        :rtype: str
        """
        data = request.get_json_data()
        event_type = data.get("event_type")
        if event_type in const.HANDLED_WEBHOOK_EVENTS:
            _logger.info("Notification received from PayPal with data:\n%s", pprint.pformat(data))
            if event_type.startswith("CHECKOUT"):
                normalized_data = paypal_utils.normalize_paypal_payment_data(
                    data.get("resource"), from_webhook=True
                )
                # Check the origin and integrity of the notification.
                tx_sudo = (
                    self
                    .env["payment.transaction"]
                    .sudo()
                    ._search_by_reference("paypal", normalized_data)
                )
                if tx_sudo:
                    try:
                        self._verify_notification_origin(data, tx_sudo)
                    except ValidationError:
                        tx_sudo.with_context(
                            # The verification request is idempotent; the handler is safe to replay
                            payment_safe_write=True
                        )._set_error(self.env._("Unable to verify the payment data"))
                    else:
                        tx_sudo._record(normalized_data)
            elif event_type.startswith("VAULT"):
                self._paypal_handle_vault_notification(data)
            elif "MERCHANT" in event_type:
                merchant_id = data.get("resource", {}).get("merchant_id")
                if merchant_id:
                    provider_sudo = (
                        request
                        .env["payment.provider"]
                        .sudo()
                        .search(
                            [("code", "=", "paypal"), ("paypal_account_id", "=", merchant_id)],
                            limit=1,
                        )
                    )
                    if provider_sudo:
                        # CUSTOMER.MERCHANT-INTEGRATION.SELLER-EMAIL-CONFIRMED
                        resource_type = data["resource_type"]
                        if resource_type == "customer-email-confirmed":
                            provider_sudo.paypal_primary_email_confirmed = True
        return request.make_json_response("")

    def _paypal_handle_vault_notification(self, notification_data):
        """Create a token from a `VAULT.PAYMENT-TOKEN.CREATED` webhook notification.

        See https://developer.paypal.com/api/rest/webhooks/event-names/#vault.

        :param dict notification_data: The full notification payload.
        :return: None
        """
        resource = notification_data.get("resource", {})
        vault_id = resource.get("id")
        customer_id = resource.get("customer", {}).get("id")
        if not (vault_id and customer_id):
            return

        tx_sudo = (
            self
            .env["payment.transaction"]
            .sudo()
            .search(
                [
                    ("provider_code", "=", "paypal"),
                    ("paypal_customer_id", "=", customer_id),
                    ("tokenize", "=", True),
                    ("token_id", "=", False),
                ],
                order="id desc",
                limit=1,
            )
        )
        if not tx_sudo:
            return

        # Guard against duplicate deliveries
        if (
            self
            .env["payment.token"]
            .sudo()
            .search_count([
                ("provider_id", "=", tx_sudo.provider_id.id),
                ("provider_ref", "=", vault_id),
            ])
        ):
            return

        try:
            self._verify_notification_origin(notification_data, tx_sudo)
        except ValidationError:
            _logger.warning("Unable to verify the origin of the PayPal vault notification.")
            return

        tx_sudo.with_context(payment_safe_write=True)._paypal_tokenize_from_notification(resource)

    def _verify_notification_origin(self, payment_data, tx_sudo=None, provider=None):
        """Check that the notification was sent by PayPal.

        See https://developer.paypal.com/docs/api/webhooks/v1/#verify-webhook-signature_post.

        :param dict payment_data: The payment data.
        :param payment.transaction tx_sudo: The sudoed transaction referenced in the payment data.
        :return: None
        :raise Forbidden: If the notification origin can't be verified.
        """
        provider = provider or tx_sudo.provider_id
        headers = request.httprequest.headers
        data = {
            "transmission_id": headers.get("PAYPAL-TRANSMISSION-ID"),
            "transmission_time": headers.get("PAYPAL-TRANSMISSION-TIME"),
            "cert_url": headers.get("PAYPAL-CERT-URL"),
            "auth_algo": headers.get("PAYPAL-AUTH-ALGO"),
            "transmission_sig": headers.get("PAYPAL-TRANSMISSION-SIG"),
            "webhook_id": provider.paypal_webhook_id,
            "webhook_event": payment_data,
        }
        verification = tx_sudo._send_api_request(
            "POST", "/v1/notifications/verify-webhook-signature", json=data
        )
        if verification.get("verification_status") != "SUCCESS":
            _logger.warning("Received payment data that was not verified by PayPal.")
            raise Forbidden

    @http.route(_return_url, type="http", auth="public", methods=["GET"])
    def paypal_return_from_checkout(self, token=None, reference=None, **_data):
        """Process the payment data sent by PayPal after redirection.

        A saved card that requires 3D Secure redirects the buyer to PayPal's payer-action page and
        then back here. The order (identified by `token`) still needs to be captured. The
        `reference` is embedded in the return URL when the order is created (see
        `_paypal_get_payment_source`).

        :param str token: The order id provided by PayPal to identify the order to capture.
        :param str reference: The reference of the transaction to reconcile the order with.
        :param dict _data: The other payment data.
        """
        if token and reference:
            tx_sudo = (
                request
                .env["payment.transaction"]
                .sudo()
                ._search_by_reference("paypal", {"reference_id": reference})
            )
            if tx_sudo and tx_sudo.state in {"draft", "pending"}:
                self._paypal_capture_order(tx_sudo, token)
        return request.redirect("/payment/status")

    def _paypal_capture_order(self, tx_sudo, order_id):
        """Capture the order and record the resulting payment data on the transaction.

        :param payment.transaction tx_sudo: The sudoed transaction to capture the order for.
        :param str order_id: The order id provided by PayPal to identify the order.
        :return: None
        :raise ValidationError: If the 3D Secure authentication failed.
        """
        if tx_sudo.payment_method_code == "card":
            order_details = tx_sudo._send_api_request("GET", f"/v2/checkout/orders/{order_id}")
            card_info = order_details.get("payment_source", {}).get("card", {})
            auth_result = card_info.get("authentication_result", {})
            if (
                auth_result and auth_result.get("liability_shift") != "POSSIBLE"
            ):  # TODO LEKER BE LESS RESTRICTIVE
                raise ValidationError(self.env._("3D Secure authentication failed."))

        idempotency_key = payment_utils.generate_idempotency_key(
            tx_sudo, scope="payment_request_controller"
        )
        response = tx_sudo._send_api_request(
            "POST", f"/v2/checkout/orders/{order_id}/capture", idempotency_key=idempotency_key
        )
        normalized_response = paypal_utils.normalize_paypal_payment_data(response)
        tx_sudo = (
            self
            .env["payment.transaction"]
            .sudo()
            ._search_by_reference("paypal", normalized_response)
        )
        if tx_sudo:
            tx_sudo._record(normalized_response)
