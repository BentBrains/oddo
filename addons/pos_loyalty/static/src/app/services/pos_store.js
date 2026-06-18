import { patch } from "@web/core/utils/patch";
import { PosStore } from "@point_of_sale/app/services/pos_store";
import { _t } from "@web/core/l10n/translation";
import { SelectionPopup } from "@point_of_sale/app/components/popups/selection_popup/selection_popup";
import { makeAwaitable } from "@point_of_sale/app/utils/make_awaitable_dialog";
import { AlertDialog } from "@web/core/confirmation_dialog/confirmation_dialog";
import { InvalidDomainError } from "@web/core/domain";

patch(PosStore.prototype, {
    async setup() {
        await super.setup(...arguments);
        this.updateRewards();
    },
    async afterProcessServerData() {
        // Remove reward lines that have no reward anymore (could happen if the program got archived)
        this.models["pos.order.line"]
            .filter((order) => order.is_reward_line && !order.reward_id)
            .map((line) => line.delete());
        await super.afterProcessServerData(...arguments);
        this._checkRewardDomains();
    },
    /**
     * A discount reward may ship a `reward_product_domain` to be evaluated client-side
     * against loaded products. If the domain references a field the POS client doesn't
     * have (e.g. a non-`product.product` field), it can't be evaluated here. Warn and
     * drop such a reward at load, so it doesn't crash the order when it would apply.
     */
    _checkRewardDomains() {
        for (const reward of this.models["loyalty.reward"].filter(
            (reward) => reward.reward_type === "discount"
        )) {
            try {
                reward.getDiscountProductIds();
            } catch (error) {
                if (!(error instanceof InvalidDomainError || error instanceof TypeError)) {
                    throw error;
                }
                this.dialog.add(AlertDialog, {
                    title: _t("A reward could not be loaded"),
                    body: _t(
                        'The reward "%s" contains an error in its domain, your domain must be compatible with the PoS client',
                        reward.description
                    ),
                    showReloadButton: true,
                });
                reward.delete();
            }
        }
    },
    async addLineToCurrentOrder(vals, opt = {}, configure = true) {
        // A gift card / eWallet trigger product funds a loyalty program. Resolve which
        // program and remember it on the line; the card itself is only created at
        // payment validation.
        const program = await this._getTriggeredPaymentProgram(vals);
        if (program === false) {
            // The cashier dismissed the program selection: don't add the line.
            return;
        }
        const line = await super.addLineToCurrentOrder(vals, opt, configure);
        if (line && program) {
            line.payment_program_id = program;
        }
        this.updateRewards();
        return line;
    },
    setPartnerToCurrentOrder(partner) {
        super.setPartnerToCurrentOrder(partner);
        this.updateRewards();
    },
    /**
     * Load into memory the loyalty cards of the given partners for this config's
     * programs. `search_read` auto-connects the records into `models["loyalty.card"]`,
     * so their balances become available to the reward computation and the points
     * display. Loyalty cards aren't loaded at startup, so the partner list calls this
     * for every partner it fetches.
     * @param {number[]} partnerIds
     */
    async loadPartnerCards(partnerIds) {
        partnerIds = [...new Set(partnerIds.filter(Boolean))];
        const programIds = this.models["loyalty.program"].map((program) => program.id);
        if (!partnerIds.length || !programIds.length) {
            return;
        }
        await this.data.searchRead(
            "loyalty.card",
            [
                ["partner_id", "in", partnerIds],
                ["program_id", "in", programIds],
            ],
            this.data.fields["loyalty.card"]
        );
    },
    /**
     * Resolve the gift_card/eWallet program a trigger product belongs to.
     * @param {object} vals - the values passed to addLineToCurrentOrder
     * @returns {Promise<object|null|false>} the program, null when the product triggers
     *   none, or false when the cashier cancelled the selection popup.
     */
    async _getTriggeredPaymentProgram(vals) {
        const productTmpl = vals.product_tmpl_id || vals.product_id?.product_tmpl_id;
        if (!productTmpl) {
            return null;
        }
        const programs = [
            ...new Set(
                productTmpl.product_variant_ids
                    .flatMap(
                        (variant) =>
                            this.models["loyalty.program"].getBy(
                                "trigger_product_ids",
                                variant.id
                            ) || []
                    )
                    .filter((p) => ["gift_card", "ewallet"].includes(p.program_type))
            ),
        ];
        if (programs.length === 0) {
            return null;
        }
        let program;
        if (programs.length === 1) {
            program = programs[0];
        } else {
            program = await makeAwaitable(this.dialog, SelectionPopup, {
                title: _t("Select program"),
                list: programs.map((program) => ({
                    id: program.id,
                    item: program,
                    label: program.name,
                })),
            });
        }
        if (!program) {
            return false;
        }
        if (program.is_nominative && !this.getOrder()?.partner_id) {
            await this.selectPartner();
            if (!this.getOrder()?.partner_id) {
                return false;
            }
        }
        return program;
    },
    /**
     * Recomputes the automatically applied rewards on the current order.
     * Called from every action that mutates the order (add/remove line, quantity change, ...).
     */
    updateRewards() {
        this.getOrder()?.recomputeRewards();
    },
    /**
     * Ensure the loyalty card for a scanned/typed code is loaded into memory.
     * If it's not in memory, load from the backend (loyalty.card.get_card_by_code)
     * and connect into the local models
     * @param {string} code
     * @returns {Promise<string>} "" when the card is in memory, otherwise the rejection reason
     */
    async loadCode(code) {
        if (this.models["loyalty.card"].find((card) => card.code === code)) {
            return "";
        }
        const isDiscountCode = this.models["loyalty.program"].some((program) =>
            program.rule_ids.some((rule) => rule.mode === "with_code" && rule.code === code)
        );
        if (isDiscountCode) {
            return "";
        }
        const result = await this.data.call("loyalty.card", "get_card_by_code", [
            code,
            this.config.id,
        ]);
        if (!result) {
            return _t("That coupon is invalid (%s).", code);
        }
        const payload = { "loyalty.card": result["loyalty.card"] };
        this.data.synchronizeServerDataInIndexedDB(payload);
        this.models.loadConnectedData(payload);
        return "";
    },
});
