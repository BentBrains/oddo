import { _t } from "@web/core/l10n/translation";
import { patch } from "@web/core/utils/patch";

import { ForecastedHeader as Parent } from "@stock/stock_forecasted/forecasted_header";

export class StockAccountForecastedHeader extends Parent {
    static template = "stock_account.ForecastedHeader";
}

patch(Parent.prototype, {
    _onClickValuation() {
        return this.action.doAction(
            "stock_account.stock_move_valuation_action",
            this._getActionContext()
        );
    },

    _getActionContext() {
        const productIds = this.props.docs.product_variants_ids;
        const product = this.props.docs.product_templates[0];
        const context = {
            ...this.context,
            search_default_incoming: 1,
            search_default_remaining: 1,
        };
        if (productIds.length === 1) {
            context.search_default_product_id = productIds[0];
            return { additionalContext: context };
        }
        return {
            additionalContext: context,
            props: {
                dynamicFilters: [
                    {
                        description: _t("Product = %s", product.display_name),
                        domain: [["product_id", "in", productIds]],
                    },
                ],
            },
        };
    },
});
