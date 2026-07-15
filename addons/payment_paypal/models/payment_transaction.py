# Part of Odoo. See LICENSE file for full copyright and licensing details.

from urllib.parse import urlencode

from odoo import api, fields, models
from odoo.exceptions import ValidationError
from odoo.tools import urls

from odoo.addons.payment import utils as payment_utils
from odoo.addons.payment.logging import get_payment_logger
from odoo.addons.payment_paypal import utils as paypal_utils
from odoo.addons.payment_paypal.const import PAYMENT_STATUS_MAPPING
from odoo.addons.payment_paypal.controllers.main import PaypalController

_logger = get_payment_logger(__name__)


class PaymentTransaction(models.Model):
    _inherit = "payment.transaction"

    # See https://developer.paypal.com/docs/api-basics/notifications/ipn/IPNandPDTVariables/
    # this field has no use in Odoo except for debugging
    paypal_type = fields.Char(string="PayPal Transaction Type")
    paypal_customer_id = fields.Char(string="PayPal Customer ID")
    paypal_payer_action_url = fields.Char(string="PayPal Payer Action URL")

    def _get_specific_processing_values(self, processing_values):
        """Override of `payment` to return the Paypal-specific processing values.

        Note: self.ensure_one() from `_get_processing_values`

        :param dict processing_values: The generic and specific processing values of the
                                       transaction.
        :return: The dict of provider-specific processing values
        :rtype: dict
        """
        if self.provider_code != "paypal":
            return super()._get_specific_processing_values(processing_values)

        if self.token_id:
            if self.paypal_payer_action_url:
                return {"payer_action_url": self.paypal_payer_action_url}
            return {}

        try:
            order_data = self._paypal_create_order(scope="payment_request_order")
        except ValidationError as e:
            self._set_error(str(e))
            return {}
        return {"order_id": order_data["id"]}

    def _send_payment_request(self):
        """Override of `payment` to charge a saved PayPal wallet or card by token."""
        if self.provider_code != "paypal":
            return super()._send_payment_request()

        order_data = self._paypal_create_order(scope="payment_request_token")
        if order_data.get("status") in PAYMENT_STATUS_MAPPING["done"]:
            self._record(paypal_utils.normalize_paypal_payment_data(order_data))
        elif payer_action_url := next(
            (
                link["href"]
                for link in order_data.get("links", [])
                if link.get("rel") == "payer-action"
            ),
            None,
        ):
            self.with_context(payment_safe_write=True).paypal_payer_action_url = payer_action_url

    def _paypal_create_order(self, scope):
        """Create a PayPal order for the transaction and return the API response.

        :param str scope: The scope used to derive the request idempotency key.
        :return: The order data returned by PayPal.
        :rtype: dict
        :raise ValidationError: If the order creation request fails.
        """
        idempotency_key = payment_utils.generate_idempotency_key(self, scope=scope)
        return self._send_api_request(
            "POST",
            "/v2/checkout/orders",
            json=self._paypal_prepare_order_payload(),
            idempotency_key=idempotency_key,
        )

    def _paypal_prepare_order_payload(self):
        """Prepare the payload for the Paypal create order request.

        :return: The requested payload to create a Paypal order.
        :rtype: dict
        """
        is_public = self.partner_id.is_public
        shipping_address_vals = {} if is_public else paypal_utils.format_shipping_address(self)
        invoice_address_vals = (
            {"address": {"country_code": self.company_id.country_code}}
            if is_public
            else paypal_utils.format_partner_address(self.partner_id)
        )

        # See https://developer.paypal.com/docs/api/orders/v2/#orders_create!ct=application/json
        return {
            "intent": "CAPTURE",
            "purchase_units": [self._paypal_get_purchase_unit(shipping_address_vals)],
            "payment_source": self._paypal_get_payment_source(
                invoice_address_vals, has_shipping=bool(shipping_address_vals)
            ),
        }

    def _paypal_get_purchase_unit(self, shipping_address_vals):
        payee_data = {
            "display_data": {"brand_name": self.provider_id.company_id.name},
            "email_address": self.provider_id.paypal_email_account,
        }

        if company_email := self.provider_id.company_id.email:
            payee_data["display_data"]["business_email"] = company_email

        return {
            "reference_id": self.reference,
            "description": f"{self.company_id.name}: {self.reference}",
            "amount": {"currency_code": self.currency_id.name, "value": str(self.amount)},
            "payee": payee_data,
            **shipping_address_vals,
        }

    def _paypal_get_payment_source(self, invoice_address_vals, has_shipping):
        base_url = self.provider_id.get_base_url()
        return_url = urls.urljoin(base_url, PaypalController._return_url)
        return_url = f"{return_url}?{urlencode({'reference': self.reference})}"
        payment_method_data = {
            "experience_context": {
                "return_url": return_url,
                "cancel_url": return_url,
                "shipping_preference": "SET_PROVIDED_ADDRESS" if has_shipping else "NO_SHIPPING",
            }
        }

        method_name = f"_paypal_add_{self.payment_method_code}_data"
        if hasattr(self, method_name):
            payment_method_data = getattr(self, method_name)(
                payment_method_data, invoice_address_vals
            )

        return {self.payment_method_code: payment_method_data}

    def _paypal_add_card_data(self, payment_method_data, invoice_address_vals):
        payment_method_data["attributes"] = {"verification": {"method": "SCA_WHEN_REQUIRED"}}

        if self.token_id:
            payment_method_data.update({
                "vault_id": self.token_id.provider_ref,
                "stored_credential": {
                    "payment_initiator": "CUSTOMER",
                    "payment_type": "ONE_TIME",
                    "usage": "SUBSEQUENT",
                },
            })
            return payment_method_data

        payment_method_data.update({
            "name": self.partner_name,
            "billing_address": invoice_address_vals.get("address", {}),
        })
        if self.tokenize:
            payment_method_data.update({
                "stored_credential": {
                    "payment_initiator": "CUSTOMER",
                    "payment_type": "ONE_TIME",
                    "usage": "FIRST",
                }
            })
            payment_method_data["attributes"]["vault"] = {"store_in_vault": "ON_SUCCESS"}
        return payment_method_data

    def _paypal_add_paypal_data(self, payment_method_data, invoice_address_vals):
        if self.token_id:
            payment_method_data["vault_id"] = self.token_id.provider_ref
            if self.operation == "offline":
                payment_method_data["stored_credential"] = {
                    "payment_initiator": "MERCHANT",
                    "usage": "SUBSEQUENT",
                }
            return payment_method_data

        first_name, last_name = payment_utils.split_partner_name(self.partner_name)
        payment_method_data.update({
            **invoice_address_vals,
            "name": {"given_name": first_name, "surname": last_name},
        })
        if self.tokenize:
            payment_method_data["attributes"] = {
                "vault": {
                    "permit_multiple_payment_tokens": "false",
                    "store_in_vault": "ON_SUCCESS",
                    "usage_type": "MERCHANT",
                }
            }
        return payment_method_data

    @api.model
    def _extract_reference(self, provider_code, payment_data):
        """Override of `payment` to extract the reference from the payment data."""
        if provider_code != "paypal":
            return super()._extract_reference(provider_code, payment_data)
        return payment_data.get("reference_id")

    def _apply_updates(self, payment_data):
        """Override of `payment` to update the transaction based on the payment data."""
        if self.provider_code != "paypal":
            super()._apply_updates(payment_data)
            return

        if not payment_data:
            self._set_canceled(state_message=self.env._("The customer left the payment page."))
            return

        # Update the provider reference.
        txn_id = payment_data.get("id")
        txn_type = payment_data.get("txn_type")
        if not all((txn_id, txn_type)):
            self._set_error(
                self.env._(
                    "Missing value for txn_id (%(txn_id)s) or txn_type (%(txn_type)s).",
                    txn_id=txn_id,
                    txn_type=txn_type,
                )
            )
            return

        self.provider_reference = txn_id
        self.paypal_type = txn_type

        self.payment_method_id = self.payment_method_id or self.provider_id._get_pm_from_code(
            "paypal"
        )

        # Store the PayPal customer id while it is still available. When the wallet is vaulted
        # asynchronously (`vault.status` is `APPROVED` instead of `VAULTED`), no vault id is
        # returned yet, so the token is created later from the `VAULT.PAYMENT-TOKEN.CREATED`
        # webhook, correlated back to this transaction through the customer id.
        if self.tokenize and not self.token_id:
            customer_id = self._paypal_get_vault(payment_data).get("customer", {}).get("id")
            if customer_id:
                self.paypal_customer_id = customer_id

        # Update the payment state.
        payment_status = payment_data.get("status")

        if payment_status in PAYMENT_STATUS_MAPPING["pending"]:
            self._set_pending(state_message=payment_data.get("pending_reason"))
        elif payment_status in PAYMENT_STATUS_MAPPING["done"]:
            self._set_done()
        elif payment_status in PAYMENT_STATUS_MAPPING["cancel"]:
            self._set_canceled()
        else:
            _logger.info(
                "Received data with invalid payment status (%s) for transaction %s.",
                payment_status,
                self.reference,
            )
            self._set_error(
                self.env._("Received data with invalid payment status: %s", payment_status)
            )

    def _extract_amount_data(self, payment_data):
        """Override of payment to extract the amount and currency from the payment data."""
        if self.provider_code != "paypal":
            return super()._extract_amount_data(payment_data)

        amount_data = payment_data.get("amount", {})
        amount = amount_data.get("value")
        currency_code = amount_data.get("currency_code")
        return {"amount": float(amount), "currency_code": currency_code}

    def _paypal_get_vault(self, payment_data):
        """Return the `attributes.vault` section of the payment source in the payment data.

        :param dict payment_data: The payment data sent by the provider.
        :return: The vault data, or an empty dict if absent.
        :rtype: dict
        """
        return (
            payment_data
            .get("payment_source", {})
            .get(self.payment_method_code, {})
            .get("attributes", {})
            .get("vault", {})
        )

    def _paypal_tokenize_from_notification(self, vault_data):
        """Create a token from a `VAULT.PAYMENT-TOKEN.CREATED` webhook notification.

        This handles the deferred vaulting scenario: when the order response returns
        `vault.status` as `APPROVED` (instead of `VAULTED`), PayPal saves the wallet
        asynchronously and only then sends the vault id through this webhook.

        Note: `self.ensure_one()` from :meth:`_tokenize`.

        :param dict vault_data: The `resource` of the webhook notification, containing the vault
                                `id`, the `customer` id, and the saved payment source.
        :return: None
        """
        payment_source = vault_data.get("payment_source", {}).get(self.payment_method_code, {})
        self._tokenize({
            "payment_source": {
                self.payment_method_code: {**payment_source, "attributes": {"vault": vault_data}}
            }
        })

    def _extract_token_values(self, payment_data):
        """Override of `payment` to extract the token values from the payment data."""
        if self.provider_code != "paypal":
            return super()._extract_token_values(payment_data)

        vault = self._paypal_get_vault(payment_data)
        customer_id = vault.get("customer", {}).get("id")
        vault_id = vault.get("id")

        if not customer_id or not vault_id:
            _logger.warning(
                "Tried to tokenize with missing customer_id (%s) or vault_id (%s)",
                customer_id,
                vault_id,
            )
            return {}

        if self.payment_method_code == "card":
            captures = (
                payment_data.get("purchase_units", [{}])[0].get("payments", {}).get("captures", [])
            )
            captures_id = captures[0].get("id") if captures else None
            if not captures_id:
                _logger.warning("Tried to tokenize with missing captures_id (%s)", captures_id)
                return {}
            return {
                "provider_ref": vault_id,
                "paypal_customer_id": customer_id,
                "paypal_captures_id": captures_id,
                "payment_details": (
                    payment_data.get("payment_source", {}).get("card", {}).get("last_digits")
                ),
            }

        return {
            "provider_ref": vault_id,
            "paypal_customer_id": customer_id,
            "payment_details": (
                payment_data.get("payment_source", {}).get("paypal", {}).get("email_address")
            ),
        }
