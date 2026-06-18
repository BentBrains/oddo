import { registry } from "@web/core/registry";
import { Base } from "@point_of_sale/app/models/related_models";
import { roundPrecision } from "@web/core/utils/numbers";

export class LoyaltyRule extends Base {
    static pythonModel = "loyalty.rule";

    /**
     * Points this rule generates for the given order.
     * Mirrors the backend loyalty.rule._get_pos_order_points.
     * @param {object} order
     * @returns {number} the number of points
     */
    getPoints(order) {
        if (this.mode === "with_code" && !order._active_codes.includes(this.code)) {
            return 0;
        }
        if (!this.reward_point_amount) {
            return 0;
        }

        const applicableLines = order
            .getOrderlines()
            .filter(
                (line) =>
                    !line.is_reward_line &&
                    !line.combo_parent_id &&
                    (this.any_product ||
                        this.valid_product_ids.some(
                            (product) => product.id === line.getProduct().id
                        ))
            );
        const totalQty = applicableLines.reduce((qty, line) => qty + line.getQuantity(), 0);
        if (totalQty < this.minimum_qty) {
            return 0;
        }
        const amountIncluded = (lines) =>
            lines.reduce((total, line) => total + line.linePriceTaxIncluded, 0);
        const amountExcluded = (lines) =>
            lines.reduce((total, line) => total + line.linePriceTaxExcluded, 0);
        const thresholdAmount =
            this.minimum_amount_tax_mode === "incl"
                ? amountIncluded(applicableLines)
                : amountExcluded(applicableLines);
        if (thresholdAmount < this.minimum_amount) {
            return 0;
        }

        switch (this.reward_point_mode) {
            case "order":
                return this.reward_point_amount;
            case "money":
                return roundPrecision(
                    this.reward_point_amount * amountIncluded(applicableLines),
                    0.01,
                    "DOWN"
                );
            case "unit":
                return this.reward_point_amount * totalQty;
            default:
                return 0;
        }
    }
}

registry.category("pos_available_models").add(LoyaltyRule.pythonModel, LoyaltyRule);
