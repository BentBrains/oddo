# Part of Odoo. See LICENSE file for full copyright and licensing details.

import json
import secrets
from datetime import timedelta

from odoo import _, fields, models
from odoo.exceptions import UserError, ValidationError
from odoo.tools import urls

from odoo.addons.payment import utils as payment_utils
from odoo.addons.payment.logging import get_payment_logger
from odoo.addons.payment_paypal import const
from odoo.addons.payment_paypal.controllers.main import PaypalController

_logger = get_payment_logger(__name__)


class PaymentProvider(models.Model):
    _inherit = "payment.provider"

    code = fields.Selection(
        selection_add=[("paypal", "PayPal")], ondelete={"paypal": "set default"}
    )
    paypal_email_account = fields.Char(
        string="PayPal Email",
        help="The public business email solely used to identify the account with PayPal",
        default=lambda self: self.env.company.email,
        copy=False,
    )
    paypal_client_id = fields.Char(string="PayPal Client ID", copy=False)
    paypal_client_secret = fields.Char(
        string="PayPal Client Secret", copy=False, groups="base.group_system"
    )
    paypal_access_token = fields.Char(
        string="PayPal Access Token",
        help="The short-lived token used to access Paypal APIs",
        copy=False,
        groups="base.group_system",
    )
    paypal_access_token_expiry = fields.Datetime(
        string="PayPal Access Token Expiry",
        help="The moment at which the access token becomes invalid.",
        default="1970-01-01",
        copy=False,
        groups="base.group_system",
    )
    paypal_webhook_id = fields.Char(string="PayPal Webhook ID", copy=False)
    paypal_account_id = fields.Char(string="Paypal Seller Account ID", copy=False)
    paypal_seller_nonce = fields.Char(string="Paypal Seller Nonce", copy=False)

    paypal_is_isu_onboarded = fields.Boolean(string="Onboarded via ISU button", copy=False)
    paypal_payments_receivable = fields.Boolean(string="Payments Receivable")
    paypal_primary_email_confirmed = fields.Boolean(string="Primary email confirmed")

    paypal_enable_custom_card = fields.Boolean("Enable Advanced ACDC")
    paypal_enable_apple_pay = fields.Boolean("Enable Apple Pay")
    paypal_enable_google_pay = fields.Boolean("Enable Google Pay")

    # === COMPUTE METHODS === #

    def _get_supported_currencies(self):
        """Override of `payment` to return the supported currencies."""
        supported_currencies = super()._get_supported_currencies()
        if self.code == "paypal":
            supported_currencies = supported_currencies.filtered(
                lambda c: c.name in const.SUPPORTED_CURRENCIES
            )
        return supported_currencies

    def _compute_feature_support_fields(self):
        """Override of `payment` to enable additional features."""
        super()._compute_feature_support_fields()
        self.filtered(lambda p: p.code == "paypal").update({"support_tokenization": True})

    # === CRUD METHODS === #

    def _get_default_payment_method_codes(self):
        """Override of `payment` to return the default payment method codes."""
        self.ensure_one()
        if self.code != "paypal":
            return super()._get_default_payment_method_codes()
        return const.DEFAULT_PAYMENT_METHOD_CODES

    # === ACTION METHODS === #

    def action_paypal_create_webhook(self):
        """Create a new webhook.

        Note: This action only works for instances using a public URL.

        :return: None
        :raise UserError: If the base URL is not in HTTPS.
        """
        base_url = self.get_base_url()
        if "localhost" in base_url:
            raise UserError(
                "PayPal: " + self.env._("You must have an HTTPS connection to generate a webhook.")
            )
        data = {
            "url": urls.urljoin(base_url, PaypalController._webhook_url),
            "event_types": [{"name": "*"}],
        }
        webhook_data = self._send_api_request("POST", "/v1/notifications/webhooks", json=data)
        self.paypal_webhook_id = webhook_data.get("id")

    def action_start_onboarding(self, menu_id=None):
        """Override of `payment` to redirect to the PayPal OAuth URL.

        Note: `self.ensure_one()`

        :param int menu_id: The menu from which the onboarding is started, as an `ir.ui.menu` id.
        :return: An URL action to redirect to the PayPal OAuth URL.
        :rtype: dict
        """
        self.ensure_one()

        if self.code != "paypal":
            return super().action_start_onboarding(menu_id=menu_id)
        base_url = self.get_base_url()
        if "localhost" in base_url:
            raise UserError(
                "PayPal: " + self.env._("You must have an HTTPS connection to generate a webhook.")
            )

        self.paypal_seller_nonce = secrets.token_urlsafe(32)

        return {
            "type": "ir.actions.client",
            "tag": "paypal_onboarding_client_action",
            "params": {"provider_id": self.id},
        }

    def action_paypal_check_onboarding_status(self):
        for provider in self:
            provider._paypal_check_onboarding_status()
        return True

    # === BUSINESS METHODS === #

    def _find_available_payment_methods(
        self,
        partner_id,
        *,
        currency_id=None,
        force_tokenization=False,
        is_express_checkout=False,
        report=None,
        amount=0.0,
        **kwargs,
    ):
        """Override of `payment` to filter out payment methods that PayPal deems ineligible.

        PayPal's own eligibility rules (based on the customer's country, the seller account, etc.)
        are not necessarily reflected in the local configuration of the payment methods. The
        `find-eligible-methods` endpoint is called to refine the availability of PayPal's payment
        methods for the given payment context.

        :param float amount: The amount to pay (`0` for validation transactions)

        """
        payment_methods = super()._find_available_payment_methods(
            partner_id,
            currency_id=currency_id,
            force_tokenization=force_tokenization,
            is_express_checkout=is_express_checkout,
            report=report,
            amount=amount,
            **kwargs,
        )
        for provider in self.filtered(lambda p: p.code == "paypal"):
            provider_pms = payment_methods.filtered(lambda pm: pm.provider_id == provider)
            eligible_method_keys = provider._paypal_get_eligible_payment_method_keys(
                partner_id,
                amount,
                currency_id=currency_id,
                user_agent=kwargs.get("paypal_customer_user_agent"),
            )
            if eligible_method_keys is None:
                continue

            ineligible_pms = provider_pms.filtered(
                lambda pm: (
                    pm.code in const.ELIGIBLE_PAYMENT_METHODS_MAPPING
                    and const.ELIGIBLE_PAYMENT_METHODS_MAPPING[pm.code] not in eligible_method_keys
                )
            )
            payment_utils.add_to_report(
                report,
                ineligible_pms,
                available=False,
                reason=self.env._("Not eligible according to PayPal"),
            )
            payment_methods -= ineligible_pms

        return payment_methods

    def _paypal_get_eligible_payment_method_keys(
        self, partner_id, amount, currency_id=None, user_agent=None
    ):
        """Return the PayPal payment source keys that are eligible for the given context.

        Note: `self.ensure_one()`

        :param int partner_id: The partner making the payment, as a `res.partner` id.
        :param float amount: The amount to pay (`0` for validation transactions)
        :param int currency_id: The payment currency, as a `res.currency` id.
        :param str user_agent: The customer's browser user agent string, forwarded to PayPal to
                               derive the browser, OS, and device type for eligibility assessment.
        :return: The eligible PayPal payment source keys (e.g., `{'paypal', 'venmo'}`), or `None`
                 if the eligibility could not be determined.
        :rtype: set|None
        """
        self.ensure_one()

        partner = self.env["res.partner"].browse(partner_id)
        currency = self.env["res.currency"].browse(currency_id)
        payload = {
            "customer": {"country_code": partner.country_code, "email": partner.email},
            "purchase_units": [
                {
                    "amount": {"currency_code": currency.name, "value": amount},
                    "payee": {
                        "email_address": self.paypal_email_account,
                        "merchant_id": self.paypal_account_id,
                    },
                }
            ],
        }
        try:
            response_content = self._send_api_request(
                "POST",
                "/v2/payments/find-eligible-methods",
                json=payload,
                paypal_customer_user_agent=user_agent,
            )
        except ValidationError:
            _logger.warning("Could not fetch eligible payment methods from PayPal.")
            return None
        return set(response_content.get("eligible_methods", {}))

    def _paypal_get_inline_form_values(
        self, currency=None, partner_id=None, payment_method_code=None
    ):
        """Return a serialized JSON of the required values to render the inline form.

        Note: `self.ensure_one()`

        :param res.currency currency: The transaction currency.
        :param int partner_id: The partner making the payment, as a `res.partner` id.
        :param str payment_method_code: The code of the payment method the form is rendered for.
        :return: The JSON serial of the required values to render the inline form.
        :rtype: str
        """
        partner = self.env["res.partner"].browse(partner_id)
        inline_form_values = {
            "provider_id": self.id,
            "client_id": self.paypal_client_id,
            "currency_code": currency and currency.name,
            "country_code": partner.country_code,
        }

        if payment_method_code == "paypal":
            inline_form_values["user_id_token"] = self._paypal_get_user_id_token(partner_id)
        return json.dumps(inline_form_values)

    def _paypal_get_user_id_token(self, partner_id):
        """Generate a PayPal user ID token identifying a returning customer.

        :param int partner_id: The partner making the payment, as a `res.partner` id.
        :return: The user ID token, or `None` if the partner has no vaulted PayPal account.
        :rtype: str | None
        """
        self.ensure_one()

        token_sudo = (
            self
            .env["payment.token"]
            .sudo()
            .search(
                [
                    ("provider_id", "=", self.id),
                    ("partner_id", "=", partner_id),
                    ("paypal_customer_id", "!=", False),
                ],
                limit=1,
            )
        )
        customer_id = token_sudo.paypal_customer_id
        if not customer_id:
            return None
        try:
            response_content = self._send_api_request(
                "POST",
                "/v1/oauth2/token",
                data={
                    "grant_type": "client_credentials",
                    "response_type": "id_token",
                    "target_customer_id": customer_id,
                },
                is_refresh_token_request=True,
            )
        except ValidationError:
            _logger.warning("Could not generate a PayPal user ID token.")
            return None
        return response_content.get("id_token")

    def _get_reset_values(self):
        """Override of `payment` to supply the provider-specific credential values to reset."""
        if self.code != "paypal":
            return super()._get_reset_values()

        return {
            "paypal_access_token": None,
            "paypal_access_token_expiry": None,
            "paypal_email_account": None,
            "paypal_client_id": None,
            "paypal_client_secret": None,
            "paypal_webhook_id": None,
            "paypal_account_id": None,
            "paypal_is_isu_onboarded": False,
            "paypal_seller_nonce": None,
        }

    def _paypal_request_onboarding_token(self, auth_code, shared_id):

        self.ensure_one()

        data = {
            "grant_type": "authorization_code",
            "code": auth_code,
            "code_verifier": self.paypal_seller_nonce,
        }

        response_content = self._send_api_request(
            "POST", "/v1/oauth2/token", data=data, paypal_onboarding_shared_id=shared_id
        )

        paypal_onboarding_access_token = response_content["access_token"]
        if not paypal_onboarding_access_token:
            raise ValidationError(_("Failed to retrieve access token."))

        return paypal_onboarding_access_token

    def _paypal_check_onboarding_status(self):
        self.ensure_one()

        if not self.paypal_account_id:
            raise ValidationError(_("Missing Account ID. Cannot check onboarding status."))

        endpoint = (
            f"/v1/customer/partners/{const.PARTNER_CREDENTIALS['partner_id']}"
            f"/merchant-integrations/{self.paypal_account_id}"
        )
        response_content = self._send_api_request("GET", endpoint)

        self.paypal_email_account = response_content.get("primary_email", False)

        self.paypal_payments_receivable = response_content.get("payments_receivable", False)
        self.paypal_primary_email_confirmed = response_content.get("primary_email_confirmed", False)

        if not self.paypal_payments_receivable or not self.paypal_primary_email_confirmed:
            self.state = "disabled"

        return response_content

    # === REQUEST HELPERS === #

    def _build_request_url(self, endpoint, **kwargs):
        """Override of `payment` to build the request URL."""
        if self.code != "paypal":
            return super()._build_request_url(endpoint, **kwargs)
        return self._paypal_get_api_url() + endpoint

    def _paypal_get_api_url(self):
        """Return the API URL according to the provider state.

        Note: self.ensure_one()

        :return: The API URL
        :rtype: str
        """
        self.ensure_one()

        if self.is_live:
            return "https://api-m.paypal.com"
        return "https://api-m.sandbox.paypal.com"

    def _build_request_headers(
        self,
        *args,
        idempotency_key=None,
        is_refresh_token_request=False,
        paypal_onboarding_shared_id=None,
        paypal_onboarding_access_token=None,
        paypal_customer_user_agent=None,
        **kwargs,
    ):
        """Override of `payment` to build the request headers."""
        if self.code != "paypal":
            return super()._build_request_headers(
                *args,
                idempotency_key=idempotency_key,
                is_refresh_token_request=is_refresh_token_request,
                paypal_onboarding_shared_id=paypal_onboarding_shared_id,
                paypal_onboarding_access_token=paypal_onboarding_access_token,
                paypal_customer_user_agent=paypal_customer_user_agent,
                **kwargs,
            )

        headers = {
            "Content-Type": "application/json",
            # PayPal requires a reference specific to Odoo to be able to track Odoo customers.
            "PayPal-Partner-Attribution-Id": "ODOO_SP_DIRECT",
        }
        if paypal_customer_user_agent:
            headers["User-Agent"] = paypal_customer_user_agent
        if paypal_onboarding_shared_id:
            headers["Content-Type"] = "application/x-www-form-urlencoded"

        if paypal_onboarding_access_token:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            headers["Authorization"] = f"Bearer {paypal_onboarding_access_token}"
        if idempotency_key:
            headers["PayPal-Request-Id"] = idempotency_key
        if (
            not is_refresh_token_request
            and not paypal_onboarding_shared_id
            and not paypal_onboarding_access_token
        ):
            headers["Authorization"] = f"Bearer {self._paypal_fetch_access_token()}"
        return headers

    def _paypal_fetch_access_token(self):
        """Generate a new access token if it's expired, otherwise return the existing access token.

        :return: A valid access token.
        :rtype: str
        :raise ValidationError: If the access token can not be fetched.
        """
        if (
            not self.paypal_access_token_expiry
            or fields.Datetime.now() > self.paypal_access_token_expiry - timedelta(minutes=5)
        ):
            response_content = self._send_api_request(
                "POST",
                "/v1/oauth2/token",
                data={"grant_type": "client_credentials"},
                is_refresh_token_request=True,
            )
            access_token = response_content["access_token"]
            if not access_token:
                raise ValidationError(self.env._("Could not generate a new access token."))
            self.write({
                "paypal_access_token": access_token,
                "paypal_access_token_expiry": fields.Datetime.now()
                + timedelta(seconds=response_content["expires_in"]),
            })
        return self.paypal_access_token

    def _parse_response_error(self, response):
        """Override of `payment` to parse the error message."""
        if self.code != "paypal":
            return super()._parse_response_error(response)
        return response.json().get("message", "")

    def _build_request_auth(
        self, *, is_refresh_token_request=False, paypal_onboarding_shared_id=None, **kwargs
    ):
        """Override of `payment` to build the request Auth."""
        if self.code != "paypal" or not (is_refresh_token_request or paypal_onboarding_shared_id):
            return super()._build_request_auth(
                is_refresh_token_request=is_refresh_token_request,
                paypal_onboarding_shared_id=paypal_onboarding_shared_id,
                **kwargs,
            )

        if is_refresh_token_request:
            return self.paypal_client_id, self.paypal_client_secret
        if paypal_onboarding_shared_id:
            return paypal_onboarding_shared_id, ""
