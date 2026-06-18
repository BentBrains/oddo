import { PosOrder } from "@point_of_sale/app/models/pos_order";
import { patch } from "@web/core/utils/patch";
import { _t } from "@web/core/l10n/translation";

patch(PosOrder, {
    extraFields: {
        ...(PosOrder.extraFields || {}),
        _active_codes: {
            model: "pos.order",
            name: "_active_codes",
            type: "char[]",
            local: true,
        },
        // List of { reward, qty } entries for rewards the user has explicitly claimed or whose
        // quantity they have overridden. qty is undefined when the full reward quantity applies.
        _active_rewards: {
            model: "pos.order",
            name: "_active_rewards",
            type: "",
            local: true,
        },
        _disabled_program_ids: {
            model: "pos.order",
            name: "_disabled_program_ids",
            type: "char[]",
            local: true,
        },
        _line_discountable_price: {
            model: "pos.order",
            name: "_line_discountable_price",
            type: "",
            local: true,
        },
        // List of { program, card, amount } entries for active payment programs and the overridden amount
        // they want to use. If amount is undefined the minimum between order total or program points is used
        _active_payment_programs: {
            model: "pos.order",
            name: "_active_payment_programs",
            local: true,
        },
    },
});

patch(PosOrder.prototype, {
    setup(vals) {
        super.setup(vals);
        this._active_codes = this._active_codes || [];
        this._disabled_program_ids = this._disabled_program_ids || [];
        this._active_rewards = this._active_rewards || [];
        this._active_payment_programs = this._active_payment_programs || [];
        this._line_discountable_price = this._line_discountable_price || {};
    },
    /**
     * Returns the loaded loyalty programs that are applied automatically,
     * The programs that have their trigger set to auto, are not in
     * this._disabled_programs_ids, are applicable to the current order and have
     * exactly one reward with:
     * - a free product reward and not multi_product
     * - discount
     * @returns {loyalty_program[]} the automatically applied programs
     */
    get appliedPrograms() {
        return this.models["loyalty.program"].filter((program) => {
            const codeActivated =
                program.rule_ids.some((rule) => this._active_codes.includes(rule.code)) ||
                this.models["loyalty.card"].some(
                    (card) =>
                        card.program_id?.id === program.id && this._active_codes.includes(card.code)
                );
            const active =
                program.trigger === "auto" || (program.trigger === "with_code" && codeActivated);
            if (
                !active ||
                program.applies_on === "future" ||
                program.is_nominative ||
                program.is_payment_program ||
                this._disabled_program_ids.includes(program.id) ||
                program.reward_ids.length !== 1
            ) {
                return false;
            }
            const reward = program.reward_ids[0];
            return (
                reward.reward_type === "discount" ||
                (reward.reward_type === "product" && !reward.multi_product)
            );
        });
    },
    /**
     * Return a list of the rewards that might be applied on the current order.
     * The method is used by the control button to enable and list the Rewards from
     * the 'Rewards' button.
     * If any rewards are disabled on the order, they will also be included in the list
     * @returns {loyalty_reward[]} the list of rewards that might be applied
     */
    get availableRewards() {
        // A reward is no longer available once it's been claimed: either it produced
        // a reward line, or it was explicitly claimed (in _active_rewards) even if it
        // matched no product and so created no line.
        const appliedRewardIds = new Set([
            ...this.getOrderlines()
                .filter((line) => line.is_reward_line)
                .map((line) => line.reward_id?.id),
            ...this._active_rewards.map((entry) => entry.reward.id),
        ]);
        const rewards = [];
        const programs = this.models["loyalty.program"].filter(
            (program) => program.applies_on !== "future"
        );
        for (const program of programs) {
            const points = program.getPoints(this);
            for (const reward of program.reward_ids) {
                if (points >= reward.required_points && !appliedRewardIds.has(reward.id)) {
                    rewards.push({ reward: reward, points: points });
                }
            }
        }
        return rewards;
    },
    /**
     * Appply a payment program for the current order and create a new orderline for it
     * If the amount is set, the orderline will have the minimum between the order total
     * and the amount. If the amount is undefined the value will be the minimum between
     * the order total and the program available points
     * @param {loyalty_reward} reward - the payment reward to apply
     * @param {loyalty_card} coupon - the card being spent from
     * @param {number} [amount] - the amount the user chose to spend, capped by balance and order total
     */
    applyPaymentProgram(reward, coupon, amount) {
        if (!reward || !coupon) {
            return;
        }

        for (const line of this.getOrderlines().filter(
            (line) => line.is_reward_line && line.reward_id?.id === reward.id
        )) {
            line.delete();
        }

        const balance = coupon.points;
        if (balance <= 0) {
            return;
        }

        const available = amount === undefined ? balance : Math.min(amount, balance);
        const maxDiscount = Math.min(this.priceIncl, reward.discount_max_amount || Infinity);
        const paid = Math.min(maxDiscount, reward.discount * available);
        if (paid <= 0) {
            return;
        }

        this.models["pos.order.line"].create({
            product_id: reward.discount_line_product_id,
            qty: 1,
            // An eWallet/gift card is spent like cash: a post-tax payment, not a
            // discount that shrinks the taxable base. The line is tax-free so it offsets
            // the order's gross total exactly, without the excluded/included tax
            // round-trip that would round off a cent.
            price_unit: -paid,
            price_type: "manual",
            tax_ids: [],
            is_reward_line: true,
            reward_id: reward,
            card_id: coupon,
            points_cost: reward.clear_wallet ? balance : paid / reward.discount,
            order_id: this,
        });
    },
    /**
     * Apply a code and add it the order's _active_codes
     * Check whether it was already applied
     * Check whether a rule with the specific code exists
     * If the program belongs to a nominative program, automatically set
     * the partner ID to the owner of the code.
     * @param {string} code
     * @returns {string} rejection reason or "" for success
     */
    applyCode(code) {
        if (this._active_codes.includes(code)) {
            return _t("That coupon code has already been scanned and activated.");
        }
        const card = this.models["loyalty.card"].find((card) => card.code == code);
        // A code can be a coupon (matches a card) or a promo/discount code (matches
        // a program's `with_code` rule, no card involved).
        const isDiscountCode = this.models["loyalty.program"].some((program) =>
            program.rule_ids.some((rule) => rule.mode === "with_code" && rule.code === code)
        );
        if (!card && !isDiscountCode) {
            return _t(`That coupon is invalid (${code}).`);
        }
        if (card?.partner_id) {
            if (this.partner_id && this.partner_id != card.partner_id) {
                return _t("That coupon code belongs to someone else.");
            }
            this.partner_id = card.partner_id;
        }

        if (card?.program_id?.is_payment_program) {
            this._active_payment_programs = [
                ...this._active_payment_programs,
                { reward: card.program_id.reward_ids[0], coupon: card },
            ];
        }
        this._active_codes = [...this._active_codes, code];
        return "";
    },
    /**
     * Gets the reward lines to be created for the reward and creates them  on the order
     * @param {loyalty_reward} reward
     * @param {number} points - the points available to spend on the reward
     * @param {object} opts - additional parameters. Here used to indicate for multi_product rewards
     *  which product use
     * @returns {object[]} the reward line value objects
     */
    applyReward(reward, points, opts) {
        for (const values of reward.getRewardLines(this, points, opts)) {
            this.models["pos.order.line"].create({ ...values, order_id: this });
        }
    },
    /**
     * The tax-included price of a line still available to be discounted. Discounts applied earlier
     * in the current recompute pass record the reduced amount in _line_discountable_price; if the
     * line has not been discounted yet, its full price is returned.
     * @param {string} uuid - the (priced) order line uuid
     * @returns {number} the remaining discountable tax-included price
     */
    getLineDiscountablePrice(uuid) {
        if (uuid in this._line_discountable_price) {
            return this._line_discountable_price[uuid];
        }
        return this.models["pos.order.line"].getBy("uuid", uuid)?.priceIncl || 0;
    },
    /**
     * Removes the reward line from the order, calculates the available points on the program,
     * and then repplies the reward if possible
     */
    recomputeReward(reward, qty) {
        const program = reward.program_id;
        if (!program) {
            return;
        }
        for (const line of this.getOrderlines().filter(
            (line) => line.is_reward_line && line.reward_id?.id === reward.id
        )) {
            line.delete();
        }
        const points = program.getPoints(this);
        if (points < reward.required_points) {
            return;
        }
        this.applyReward(reward, points, { qty });
    },
    /**
     * Recomputes the automatically applied rewards on the order. For every auto program, the
     * previously generated reward lines are dropped and, if the order now generates enough points,
     * rebuilt from the program's reward. Meant to be called whenever the order changes (a product
     * is added/removed or a quantity changes).
     */
    recomputeRewards() {
        // Guard against re-entrancy: creating/deleting reward lines must not trigger another pass.
        if (this._recomputingRewards) {
            return;
        }
        this._recomputingRewards = true;
        this._line_discountable_price = {};

        const selectedLine = this.getSelectedOrderline();
        const selectedRewardId = selectedLine?.is_reward_line ? selectedLine.reward_id?.id : null;
        try {
            const activeRewardIds = new Set(this._active_rewards.map((entry) => entry.reward.id));

            // Apply the auto programs first, then the manually-claimed rewards, so a
            // percentage discount computes on the un-reduced base rather than on a base
            // a flat reward already shrank (each reward consumes the line's remaining
            // discountable price via _line_discountable_price).
            for (const program of this.appliedPrograms.filter(
                (program) => !activeRewardIds.has(program.reward_ids[0].id)
            )) {
                const reward = program.reward_ids[0];
                this.recomputeReward(reward);
            }

            for (const { reward, qty } of this._active_rewards) {
                this.recomputeReward(reward, qty);
            }

            this._active_payment_programs = this._active_payment_programs.filter(
                (entry) => entry.reward?.discount_line_product_id
            );
            for (const { reward, coupon, amount } of this._active_payment_programs) {
                this.applyPaymentProgram(reward, coupon, amount);
            }
        } finally {
            this._recomputingRewards = false;
        }
        if (selectedRewardId) {
            const rebuiltLine = this.getOrderlines().find(
                (line) => line.is_reward_line && line.reward_id?.id === selectedRewardId
            );
            if (rebuiltLine) {
                this.selectOrderline(rebuiltLine);
            }
        }
    },
    /**
     * Override removeOrderline to remove all lines which are linked to a
     * removed reward. Also will recompute auto rewards when a line is
     * removed
     */
    removeOrderline(lineToRemove) {
        if (lineToRemove.is_reward_line) {
            const reward = lineToRemove.reward_id;
            // Remove any line that is part of that same reward aswell.
            const linesToRemove = this.getOrderlines().filter((line) => line.reward_id === reward);
            // Un-activate the codes of the cards these lines were claimed from (collected
            // before deleting), so the reward can be claimed again (e.g. re-paying with an
            // eWallet after removing its line).
            const removedCodes = new Set(
                linesToRemove.map((line) => line.card_id?.code).filter(Boolean)
            );
            for (const line of linesToRemove) {
                line.delete();
            }

            this._active_codes = this._active_codes.filter((code) => !removedCodes.has(code));
            this._active_rewards = this._active_rewards.filter(
                (entry) => entry.reward.id !== reward?.id
            );
            this._active_payment_programs = this._active_payment_programs.filter(
                (entry) => entry.reward.id !== reward?.id
            );
            const programId = reward?.program_id?.id;
            if (programId && !this._disabled_program_ids.includes(programId)) {
                this._disabled_program_ids = [...this._disabled_program_ids, programId];
            }
            this.recomputeRewards();
            return true;
        }
        const result = super.removeOrderline(lineToRemove);
        this.recomputeRewards();
        return result;
    },
});
