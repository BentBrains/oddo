import { computed } from "@odoo/owl";
import { ControlButtons } from "@point_of_sale/app/screens/product_screen/control_buttons/control_buttons";
import { AlertDialog } from "@web/core/confirmation_dialog/confirmation_dialog";
import { TextInputPopup } from "@point_of_sale/app/components/popups/text_input_popup/text_input_popup";
import { _t } from "@web/core/l10n/translation";
import { SelectionPopup } from "@point_of_sale/app/components/popups/selection_popup/selection_popup";
import { makeAwaitable } from "@point_of_sale/app/utils/make_awaitable_dialog";
import { patch } from "@web/core/utils/patch";

patch(ControlButtons.prototype, {
    setup() {
        super.setup(...arguments);
        this.nbrRewards = computed(() => this.getPotentialRewards().length);
    },
    _getEWalletRewards(order) {
        const appliedRewardIds = new Set(
            order._active_payment_programs.map((entry) => entry.reward.id)
        );
        const rewards = [];
        for (const program of this._getEWalletPrograms()) {
            const reward = program.reward_ids[0];
            if (appliedRewardIds.has(reward.id)) {
                // Already applied to this order: don't offer it again.
                continue;
            }
            const coupon = this.pos.models["loyalty.card"].find(
                (card) =>
                    card.program_id?.id === program.id &&
                    card.partner_id?.id === order.partner_id?.id &&
                    !card.isExpired() &&
                    card.points > 0
            );
            if (coupon) {
                rewards.push({ reward, coupon_id: coupon.id });
            }
        }
        return rewards;
    },
    _getEWalletPrograms() {
        return this.pos.models["loyalty.program"].filter((p) => p.program_type == "ewallet");
    },
    async onClickWalletRefund() {
        const order = this.pos.getOrder();
        const eWalletPrograms = this._getEWalletPrograms();
        const orderTotal = order.priceIncl;
        if (eWalletPrograms.length === 0) {
            this.dialog.add(AlertDialog, {
                title: _t("No valid eWallet found"),
                body: _t("Please select a customer and a valid eWallet."),
            });
            return;
        }
        let selectedProgram = null;
        if (eWalletPrograms.length == 1) {
            selectedProgram = eWalletPrograms[0];
        } else {
            selectedProgram = await makeAwaitable(this.dialog, SelectionPopup, {
                title: _t("Refund with eWallet"),
                list: eWalletPrograms.map((program) => ({
                    id: program.id,
                    item: program,
                    label: program.name,
                })),
            });
        }
        if (selectedProgram) {
            this.pos.addLineToCurrentOrder(
                {
                    product_id: selectedProgram.trigger_product_ids[0],
                    product_tmpl_id: selectedProgram.trigger_product_ids[0].product_tmpl_id,
                    _e_wallet_program_id: selectedProgram,
                    price_unit: -orderTotal,
                },
                {}
            );
        }
    },
    async onClickWalletPay() {
        const order = this.pos.getOrder();
        const eWalletRewards = this._getEWalletRewards(order);
        if (eWalletRewards.length === 0) {
            this.dialog.add(AlertDialog, {
                title: _t("No valid eWallet found"),
                body: _t("Please select a customer and a valid eWallet."),
            });
            return;
        }
        let eWalletReward = null;
        if (eWalletRewards.length == 1) {
            eWalletReward = eWalletRewards[0];
        } else {
            eWalletReward = await makeAwaitable(this.dialog, SelectionPopup, {
                title: _t("Use eWallet to pay"),
                list: eWalletRewards.map(({ reward, coupon_id }) => ({
                    id: reward.id,
                    item: { reward, coupon_id },
                    label: `${reward.description} (${reward.program_id.name})`,
                })),
            });
        }
        if (eWalletReward) {
            // Activate the eWallet by its card code: applyCode routes payment programs
            // into _active_payment_programs, which recomputeRewards spends via
            // applyPaymentProgram.
            const card = this.pos.models["loyalty.card"].get(eWalletReward.coupon_id);
            const rejection = order.applyCode(card.code);
            if (rejection) {
                this.notification.add(rejection, { type: "danger" });
                return;
            }
            this.pos.updateRewards();
        }
    },
    async clickPromoCode() {
        const order = this.pos.getOrder();
        this.dialog.add(TextInputPopup, {
            title: _t("Enter Code"),
            placeholder: _t("Gift card or Discount code"),
            size: "md",
            getPayload: async (code) => {
                code = code.trim();
                if (code === "") {
                    return;
                }
                const loadError = await this.pos.loadCode(code);
                if (loadError) {
                    this.notification.add(loadError, { type: "danger" });
                    return;
                }
                const rejection = order.applyCode(code);
                if (rejection) {
                    this.notification.add(rejection, { type: "danger" });
                    return;
                }
                order.recomputeRewards();
            },
        });
    },

    getPotentialRewards() {
        const order = this.pos.getOrder();
        // Claimable rewards excluding those from eWallet programs.
        // eWallet rewards are handled in the eWalletButton.
        let rewards = [];
        if (order) {
            const claimableRewards = order.availableRewards;
            rewards = claimableRewards.filter(
                (reward) => reward.reward.program_id.program_type !== "ewallet"
            );
        }
        const result = {};
        const discountRewards = rewards.filter((reward) => reward.reward.reward_type == "discount");
        const freeProductRewards = rewards.filter(
            (reward) => reward.reward.reward_type == "product"
        );
        const avaiRewards = [
            ...discountRewards,
            ...freeProductRewards, // Free product rewards at the end of array to prioritize them
        ];

        for (const reward of avaiRewards) {
            result[reward.reward.id] = reward;
        }

        return Object.values(result);
    },
    async clickRewards() {
        const order = this.pos.getOrder();
        const rewards = this.getPotentialRewards();
        if (rewards.length >= 1) {
            const rewardsList = rewards.map((reward) => ({
                id: reward.reward.id,
                label: reward.reward.program_id.name,
                description: `Add "${reward.reward.description}"`,
                item: reward,
            }));
            this.dialog.add(SelectionPopup, {
                title: _t("Available rewards"),
                list: rewardsList,
                getPayload: (selectedReward) => {
                    order._active_rewards.push({ reward: selectedReward.reward });
                    order.recomputeRewards();
                },
            });
        }
    },
});
