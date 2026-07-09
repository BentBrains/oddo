/* global paypal */

import { _t } from '@web/core/l10n/translation';
import { rpc, RPCError } from '@web/core/network/rpc';
import { patch } from '@web/core/utils/patch';

import { PaymentForm } from '@payment/interactions/payment_form';

patch(PaymentForm.prototype, {

    setup() {
        super.setup();
        this.paypalData = {}; // Store the component of each instantiated payment method.
        this.selectedOptionId = undefined;
    },

    // #=== DOM MANIPULATION ===#

    /**
     * @override
     */
    async willStart() {
        // Suffix the button IDs to prevent collisions when multiple button containers are present.
        const paypalEnabledButtons = [...document.querySelectorAll('#o_paypal_enabled_button')];
        const paypalDisabledButtons = [...document.querySelectorAll('#o_paypal_disabled_button')];
        paypalEnabledButtons.forEach((button, index) => button.id += `_${index}`);
        paypalDisabledButtons.forEach((button, index) => button.id += `_${index}`);

        await super.willStart(...arguments);
    },

    /**
     * Hides paypal button container if the expanded inline form is another provider.
     *
     * @private
     * @param {HTMLInputElement} radio - The radio button linked to the payment option.
     * @return {void}
     */
    async _expandInlineForm(radio) {
        const providerCode = this._getProviderCode(radio);
        if (providerCode !== 'paypal') {
            for (const buttonContainer of document.querySelectorAll('#o_paypal_button_container')) {
                buttonContainer.classList.add('d-none');
            }
        }
        await super._expandInlineForm(...arguments);
    },

    /**
     * Prepare the inline form of Paypal for direct payment.
     *
     * The PayPal SDK creates payment buttons based on the client_id and the currency of the order.
     *
     * Two payment buttons are created for each button container: one enabled and one disabled. The
     * enabled button is shown when the user is allowed to click on it, and the disabled button is
     * shown otherwise. This trick is necessary as the PayPal SDK does not provide a way to disable
     * the button after it has been created.
     *
     * The created buttons are saved and reused when switching between different payment methods to
     * avoid recreating the buttons.
     *
     * @override method from @payment/js/payment_form
     * @private
     * @param {number} providerId - The id of the selected payment option's provider.
     * @param {string} providerCode - The code of the selected payment option's provider.
     * @param {number} paymentOptionId - The id of the selected payment option
     * @param {string} paymentMethodCode - The code of the selected payment method, if any.
     * @param {string} flow - The online payment flow of the selected payment option.
     * @return {void}
     */
    async _prepareInlineForm(providerId, providerCode, paymentOptionId, paymentMethodCode, flow) {
        if (providerCode !== 'paypal') {
            await super._prepareInlineForm(...arguments);
            return;
        }

        if (paymentMethodCode !== 'card') {
            this.env.bus.trigger('hidePaymentButton');
        } else {
            // TODO LEKEr check if this "elsE" is necessary, for ex when we change payment methods
            this.env.bus.trigger('showPaymentButton');
        }

        if (flow !== 'token') {
            this._setPaymentFlow('direct');
        }
        const paypalLoadingList = document.querySelectorAll('#o_paypal_loading');
        for (const paypalLoading of paypalLoadingList) {
            paypalLoading.classList.remove('d-none');
        }

        // Check if instantiation of the component is needed.
        if (this.selectedOptionId && this.selectedOptionId !== paymentOptionId) {
            Object.entries(this.paypalData).forEach(([_key, value]) => {
                value.enabledButtons?.forEach(btn => btn.hide());
                value.disabledButtons?.forEach(btn => btn.hide());
            });
        }
        const currentPayPalData = this.paypalData[paymentOptionId];
        if (currentPayPalData && this.selectedOptionId !== paymentOptionId) {
            const paypalSDKURL = this.paypalData[paymentOptionId]['sdkURL']
            await this.waitFor(this._paypalLoadSDK(paypalSDKURL));
            this.paypalData[paymentOptionId]['enabledButtons']?.forEach(btn => btn.show());
            this.paypalData[paymentOptionId]['disabledButtons']?.forEach(btn => btn.show());
        }
        else if (!currentPayPalData) {
            this.paypalData[paymentOptionId] = {};
            const radio = document.querySelector('input[name="o_payment_radio"]:checked');
            let inlineFormValues;
            let paypalColor = 'blue';
            if (radio) {
                const rawInlineFormValues = radio.dataset['paypalInlineFormValues'];
                console.log('[paypal] _prepareInlineForm', {
                    flow, paymentMethodCode, paymentOptionId, rawInlineFormValues,
                });
                if (!rawInlineFormValues) {
                    console.error(
                        '[paypal] Missing data-paypal-inline-form-values on the selected radio.'
                        + ' The PayPal SDK cannot be loaded.', radio,
                    );
                    for (const paypalLoading of paypalLoadingList) {
                        paypalLoading.classList.add('d-none');
                    }
                    return;
                }
                inlineFormValues = JSON.parse(rawInlineFormValues);
                paypalColor = radio.dataset['paypalColor'] || 'blue';
            }
            console.log('[paypal] inlineFormValues', inlineFormValues);

            const paypalSDKURL = this._paypalGetSdkUrl(inlineFormValues);
                this.paypalData[paymentOptionId]['sdkURL'] = paypalSDKURL;
                console.log('[paypal] loading SDK', {
                    paypalSDKURL, userIdToken: inlineFormValues.user_id_token,
                });
                await this.waitFor(this._paypalLoadSDK(paypalSDKURL, inlineFormValues.user_id_token));
                console.log('[paypal] SDK loaded');

            if (paymentMethodCode === 'card') {
                if (paypal.CardFields !== undefined) {
                    const cardField = paypal.CardFields({
                        style: {
                            "input": {
                                'font-size': '12px',
                                "line-height": "1.7rem",
                                'color': '#000',
                                "padding": "5px",
                                "appearance": "none",
                            },
                            ":focus": {
                                "padding": "5px",
                                "outline": "none",
                            }
                        },
                        createOrder: () => {
                            return this.paypalData[paymentOptionId].paypalOrderId;
                        },
                        onApprove: this._paypalOnApprove.bind(this),
                    });

                    this.paypalData[paymentOptionId].cardField = cardField;

                    const radio = document.querySelector('input[name="o_payment_radio"]:checked');
                    const inlineForm = this._getInlineForm(radio);
                    const paypalInlineForm = inlineForm.querySelector('[name="o_paypal_form"]');
                    this.paypalData[paymentOptionId].inlineForm = paypalInlineForm;
                    this.paypalData[paymentOptionId].cardField = cardField;

                    cardField.NameField().render(inlineForm.querySelector('.paypal-card-name-field'));
                    cardField.NumberField().render(inlineForm.querySelector('.paypal-card-number-field'));
                    cardField.ExpiryField().render(inlineForm.querySelector('.paypal-card-expiry-field'));
                    cardField.CVVField().render(inlineForm.querySelector('.paypal-card-cvv-field'));

                }

            } else {
                // Create the two sets of standard PayPal buttons.
                // See https://developer.paypal.com/sdk/js/reference.

                // TODO LEKER add to const
                const METHOD_CONFIG = {
                    'paypal': {
                        fundingSource: paypal.FUNDING.PAYPAL,
                        label: 'paypal',
                        color: paypalColor
                    },
                    'paypal_paylater': {
                        fundingSource: paypal.FUNDING.PAYLATER,
                        label: 'pay',
                        color: 'gold'
                    },
                    'bancontact': {
                        fundingSource: paypal.FUNDING.BANCONTACT,
                        label: 'pay',
                        color: 'default'
                    },
                    'blik': {
                        fundingSource: paypal.FUNDING.BLIK,
                        label: 'pay',
                        color: 'default'
                    },
                    'eps': {
                        fundingSource: paypal.FUNDING.EPS,
                        label: 'pay',
                        color: 'default'
                    },
                    'ideal': {
                        fundingSource: paypal.FUNDING.IDEAL,
                        label: 'pay',
                        color: 'default'
                    },
                    'mybank': {
                        fundingSource: paypal.FUNDING.MYBANK,
                        label: 'pay',
                        color: 'default'
                    },
                    'multibanco': {
                        fundingSource: paypal.FUNDING.MULTIBANCO,
                        label: 'pay',
                        color: 'default'
                    },
                    'p24': {
                        fundingSource: paypal.FUNDING.P24,
                        label: 'pay',
                        color: 'default'
                    },
                    'trustly': {
                        fundingSource: paypal.FUNDING.TRUSTLY,
                        label: 'pay',
                        color: 'default'
                    },
                    'venmo': {
                        fundingSource: paypal.FUNDING.VENMO,
                        label: 'pay',
                        color: 'default'
                    },
                };
                const activeConfig = METHOD_CONFIG[paymentMethodCode] || METHOD_CONFIG['paypal'];
                console.log('[paypal] rendering buttons', {
                    activeConfig,
                    enabledContainers: document.querySelectorAll('[id^="o_paypal_enabled_button"]').length,
                    disabledContainers: document.querySelectorAll('[id^="o_paypal_disabled_button"]').length,
                });

                this.paypalData[paymentOptionId]['enabledButtons'] = [];
                document.querySelectorAll('[id^="o_paypal_enabled_button"]').forEach(domButton => {
                    console.log('[paypal] loop: creating button for', domButton.id, {
                        visible: domButton.offsetParent !== null,
                        display: getComputedStyle(domButton).display,
                    });
                    let enabledButton;
                    try {
                        enabledButton = paypal.Buttons({
                            fundingSource: activeConfig.fundingSource,
                            style: { // https://developer.paypal.com/sdk/js/reference/#link-style
                                layout: 'vertical',
                                label: activeConfig.label,
                                color: activeConfig.color,
                                disableMaxWidth: true,
                                borderRadius: 6,
                            },
                            createOrder: this._paypalOnClick.bind(this),
                            onApprove: this._paypalOnApprove.bind(this),
                            onCancel: this._paypalOnCancel.bind(this),
                            onError: this._paypalOnError.bind(this),
                        });
                    } catch (error) {
                        console.error('[paypal] paypal.Buttons() threw', error);
                        return;
                    }
                    console.log('[paypal] loop: isEligible =', enabledButton.isEligible());
                    try {
                        const renderPromise = enabledButton.render(`#${domButton.id}`);
                        console.log('[paypal] loop: render() called for', domButton.id);
                        renderPromise.then(
                            () => console.log('[paypal] loop: rendered in', domButton.id),
                            error => console.error('[paypal] loop: render rejected for', domButton.id, error),
                        );
                    } catch (error) {
                        console.error('[paypal] loop: render() threw for', domButton.id, error);
                    }
                    this.paypalData[paymentOptionId]['enabledButtons'].push(enabledButton);
                });

                this.paypalData[paymentOptionId]['disabledButtons'] = [];
                document.querySelectorAll('[id^="o_paypal_disabled_button"]').forEach(domButton => {
                    const disabledButton = paypal.Buttons({
                        fundingSource: activeConfig.fundingSource,
                        style: { // https://developer.paypal.com/sdk/js/reference/#link-style
                            layout: 'vertical',
                            color: 'white',
                            label: activeConfig.label,
                            disableMaxWidth: true,
                            borderRadius: 6,
                        },
                        onInit: (data, actions) => actions.disable(),  // Permanently disable the button.
                    });
                    disabledButton.render(`#${domButton.id}`);
                    this.paypalData[paymentOptionId]['disabledButtons'].push(disabledButton);
                });
            }
        }
        for (const paypalLoading of paypalLoadingList) {
                paypalLoading.classList.add('d-none');
            }
            for (const buttonContainer of document.querySelectorAll('#o_paypal_button_container')) {
                buttonContainer.classList.remove('d-none');
            }
            this.selectedOptionId = paymentOptionId;
    },

    /**
     * Build the PayPal SDK URL from the values provided in the inline form.
     *
     * @private
     * @param {object} inlineFormValues - The values needed to render the inline form.
     * @return {string} The PayPal SDK URL.
     */
    _paypalGetSdkUrl({ client_id, currency_code, country_code }) {
        // https://developer.paypal.com/sdk/js/configuration/#link-queryparameters
        return `https://www.paypal.com/sdk/js?client-id=${client_id}` +
            `&components=buttons,card-fields,payment-fields,funding-eligibility` +
            `&buyer-country=${country_code}` +
            `&currency=${currency_code}` +
            `&enable-funding=` +
            `paypal,paylater,bancontact,blik,eps,ideal,multibanco,mybank,p24,trustly,venmo` +
            `&intent=capture`;
    },

    /**
     * Load the JS from the PayPal SDK URL and set an identifier dedicated to Odoo, for PayPal to be
     * able to recognize which transactions are originating from Odoo.
     *
     * @private
     * @param {string} paypalSDKURL - The SDK URL that needs to be loaded on the page.
     * @param {string} [userIdToken] - The user id token identifying a returning customer, used to
     *                                 enable the one-click checkout with a vaulted PayPal account.
     * @return {void}
     */
    async _paypalLoadSDK(paypalSDKURL, userIdToken) {
        const existingScript = document.querySelector(`script[src="${paypalSDKURL}"]`);
        console.log('[paypal] _paypalLoadSDK', {
            alreadyLoaded: !!existingScript, hasUserIdToken: !!userIdToken,
        });
        if (existingScript) {
            return; // The SDK is already loaded; its attributes were set when it was injected.
        }
        // The SDK reads `data-partner-attribution-id` and `data-user-id-token` when it bootstraps,
        // so both attributes must be present on the script tag *before* it executes. `loadJS`
        // appends the script without letting us set attributes first (which leaves the
        // returning-customer button stuck loading), so the script is injected manually here.
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.setAttribute('src', paypalSDKURL);
            // Set an identifier dedicated to Odoo, for PayPal to be able to recognize which
            // transactions are originating from Odoo.
            script.setAttribute('data-partner-attribution-id', 'ODOO_SP_DIRECT');
            if (userIdToken) {
                script.setAttribute('data-user-id-token', userIdToken);
            }
            script.addEventListener('load', () => resolve());
            script.addEventListener('error', () => reject(
                new Error(`The loading of ${paypalSDKURL} failed.`)
            ));
            document.head.appendChild(script);
        });
    },

    // #=== PAYMENT FLOW ===#

    /**
     * Handle the click event of the component and initiate the payment.
     *
     * @private
     * @return {void}
     */
    async _paypalOnClick() {
        await this.waitFor(this.submitForm(new Event("PayPalClickEvent")));
        return this.paypalData[this.selectedOptionId].paypalOrderId;
    },

    _processDirectFlow(providerCode, paymentOptionId, paymentMethodCode, processingValues) {
        if (providerCode !== 'paypal') {
            super._processDirectFlow(...arguments);
            return;
        }
        this.paypalData[paymentOptionId].paypalOrderId = processingValues['order_id'];
        this.paypalData[paymentOptionId].paypalTxRef = processingValues['reference'];

        if (paymentMethodCode === 'card') {
            const currentPayPalData = this.paypalData[paymentOptionId];

            if (currentPayPalData && currentPayPalData.cardField) {
                currentPayPalData.cardField.submit().catch((error) => {
                    this._displayErrorDialog("Validation Error", error.message);
                    this._enableButton();
                });
            }
        }
    },

    /**
     * Process the payment made with a vaulted PayPal account.
     *
     * A returning customer pays through the SDK button too, so the order is handled exactly like in
     * the direct flow: the order id is stored so the button's `createOrder` callback
     * (`_paypalOnClick`) can hand it back to the SDK, and `_paypalOnApprove` can then complete it.
     *
     * @override method from @payment/js/payment_form
     * @private
     * @param {string} providerCode - The code of the selected payment option's provider.
     * @param {number} paymentOptionId - The id of the selected payment option.
     * @param {string} paymentMethodCode - The code of the selected payment method, if any.
     * @param {object} processingValues - The processing values of the transaction.
     * @return {void}
     */
    _processTokenFlow(providerCode, paymentOptionId, paymentMethodCode, processingValues) {
        if (providerCode !== 'paypal') {
            super._processTokenFlow(...arguments);
            return;
        }
        this.paypalData[paymentOptionId].paypalOrderId = processingValues['order_id'];
        this.paypalData[paymentOptionId].paypalTxRef = processingValues['reference'];
    },

    /**
     * Handle the approval event of the component and complete the payment.
     *
     * @private
     * @param {object} data - The data returned by PayPal on approving the order.
     * @return {void}
     */
    async _paypalOnApprove(data) {
        const orderID = data.orderID;
        try {
            await this.waitFor(rpc('/payment/paypal/complete_order', {
                'order_id': orderID,
                'reference': this.paypalData[this.selectedOptionId].paypalTxRef,
            }));
            // Close the PayPal buttons that were rendered
            const enabledButtons = this.paypalData[this.selectedOptionId]['enabledButtons']
            if (enabledButtons) {
                for (const enabledButton of enabledButtons) {
                    enabledButton.close();
                }

            }
            window.location = '/payment/status';
        } catch (error) {
            if (error instanceof RPCError) {
                this._displayErrorDialog(_t("Payment processing failed"), error.data.message);
                this._enableButton(); // The button has been disabled before initiating the flow.
            }
            return Promise.reject(error);
        }
    },

    /**
     * Handle the cancel event of the component.
     * @private
     * @return {void}
     */
    _paypalOnCancel() {
        this._enableButton();
    },

    /**
     * Handle the error event of the component.
     * @private
     * @param {object} error - The error in the component.
     * @return {void}
     */
    _paypalOnError(error) {
        const message = error.message;
        this._enableButton();
        // Paypal throws an error if the popup is closed before it can load;
        // this case should be treated as an onCancel event.
        if (message !== "Detected popup close" && !(error instanceof RPCError)) {
            this._displayErrorDialog(_t("Payment processing failed"), message);
        }
    },
});
