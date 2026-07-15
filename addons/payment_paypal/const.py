# Part of Odoo. See LICENSE file for full copyright and licensing details.

# ISO 4217 codes of currencies supported by PayPal
# See https://developer.paypal.com/docs/reports/reference/paypal-supported-currencies/.
# Last seen on: 04 November 2025.

# CNY removed as it requires in-country PayPal accounts but China mostly uses WeChat and Alipay.
SUPPORTED_CURRENCIES = (
    "AUD",
    "BRL",
    "CAD",
    "CZK",
    "DKK",
    "EUR",
    "HKD",
    "HUF",
    "ILS",
    "JPY",
    "MYR",
    "MXN",
    "TWD",
    "NZD",
    "NOK",
    "PHP",
    "PLN",
    "GBP",
    "RUB",
    "SGD",
    "SEK",
    "CHF",
    "THB",
    "USD",
)

# The codes of the default primary payment methods to activate
DEFAULT_PAYMENT_METHOD_CODES = {"paypal"}

# Mapping of Odoo's local payment method codes to the payment source keys returned by PayPal's
# `find-eligible-methods` endpoint. Local codes that have no entry in this mapping are not
# affected by the eligibility check, e.g., because PayPal doesn't assess their eligibility.
# See https://docs.paypal.ai/api-reference/payments_payment_v2/find-eligible-methods.
ELIGIBLE_PAYMENT_METHODS_MAPPING = {
    "paypal": "paypal",
    "venmo": "venmo",
    "paypal_paylater": "paypal_pay_later",
    "ideal": "ideal",
    "card": "advanced_cards",  # The `card` payment method is processed through ACDC.
    "blik": "blik",
    "p24": "p24",
    "eps": "eps",
    "bancontact": "bancontact",
    "trustly": "trustly",
}

# Mapping of transaction states to PayPal payment statuses.
# See https://developer.paypal.com/docs/api/orders/v2/#definition-capture_status.
# See https://developer.paypal.com/api/rest/webhooks/event-names/#orders.
PAYMENT_STATUS_MAPPING = {
    "pending": (
        "PENDING",
        "CREATED",
        "APPROVED",  # The buyer approved a checkout order.
    ),
    "done": ("COMPLETED", "CAPTURED"),
    "cancel": ("DECLINED", "DENIED", "VOIDED"),
    "error": ("FAILED",),
}

# Events which are handled by the webhook.
# See https://developer.paypal.com/api/rest/webhooks/event-names/
HANDLED_WEBHOOK_EVENTS = [
    "CHECKOUT.ORDER.COMPLETED",
    "CHECKOUT.ORDER.APPROVED",
    "CHECKOUT.PAYMENT-APPROVAL.REVERSED",
    "VAULT.PAYMENT-TOKEN.CREATED",
    "CUSTOMER.MERCHANT-INTEGRATION.SELLER-EMAIL-CONFIRMED",
    "MERCHANT.ONBOARDING.COMPLETED",
]

# Odoo's public credentials as a PayPal Partner.
# Needed to offer merchant onboarding via Odoo.
PARTNER_CREDENTIALS = {
    "partner_id": "QHZVTLZNWGSEW",
    "partner_client_id": "AUssUsouGEwQ-elJwte7-ullwiRUY3eQyYlWU-1T6iI7-zVw7bveLz"
    "-jm8ue53fhVFBojRE6RNQZiecp",
}
