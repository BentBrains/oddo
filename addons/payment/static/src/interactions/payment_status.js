import { rpc } from "@web/core/network/rpc";
import { redirect } from "@web/core/utils/urls";
import { registry } from "@web/core/registry";
import { Interaction } from "@web/public/interaction";

export class PaymentStatus extends Interaction {
    static selector = "div[name='o_payment_status']";

    setup() {
        // Create a bus listener to poll the status once the transaction is processed
        this.notificationType = "payment.notify_transaction_processed";
        this.notificationChannel = this.el.dataset.notificationChannel;
        this.onProcessingCompleteBind = () => this.onProcessingComplete(true);
        this.busService = this.services.bus_service;
        this.busService.addChannel(this.notificationChannel);
        this.busService.subscribe(this.notificationType, this.onProcessingCompleteBind);

        // Redirect automatically after 10 seconds to avoid waiting for post-processing forever.
        this.redirectTimeout = this.waitForTimeout(() => {
            this.redirectToLandingPage(this.el.dataset.landingRoute);
        }, 10000);
    }

    async willStart() {
        // Trigger immediate processing instead of waiting for the next scheduled cron run
        await rpc("/payment/process");

        // Poll the status as fallback for the case where the bus notification was sent before we
        // had time to subscribe to the channel
        await this.onProcessingComplete();
    }

    /**
     * Poll the transaction status and redirect the user when a final state is reached.
     *
     * The redirect requires the transaction to be post-processed, unless the poll was triggered
     * by the bus notification, which guarantees that the post-processing was either executed or
     * deferred to the post-processing cron.
     *
     * @param {boolean} fromNotification - Whether the poll was triggered by the bus notification.
     * @returns {Promise<void>}
     */
    async onProcessingComplete(fromNotification = false) {
        const statusData = await rpc("/payment/status/poll", { csrf_token: odoo.csrf_token });
        const { provider_code, state, is_post_processed, landing_route } = statusData;
        if (
            (is_post_processed || fromNotification)
            && PaymentStatus.getFinalStates(provider_code).has(state)
        ) {
            this.redirectToLandingPage(landing_route);
        }
    }

    /**
     * Clean up bus subscriptions and the timer and redirect to the landing route.
     * @param {string} landingRoute - The landing route to be redirected to.
     * @returns {void}
     */
    redirectToLandingPage(landingRoute) {
        // Cleanup before leaving the page, make sure bus listener is disposed properly on redirect.
        clearTimeout(this.redirectTimeout);
        this.busService.unsubscribe(this.notificationType, this.onProcessingCompleteBind);
        this.busService.deleteChannel(this.notificationChannel);

        // Redirect the user to the landing route
        redirect(landingRoute);
    }

    /**
     * Returns the set of transaction's final states.
     *
     * @param {string} providerCode - The payment provider code.
     * @returns {Set<string>} - Set of transaction's final states.
     */
    static getFinalStates(providerCode) {
        return new Set(["authorized", "done", "cancel", "error"]);
    }
}

registry.category("public.interactions").add("payment.payment_status", PaymentStatus);
