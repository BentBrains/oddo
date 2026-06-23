import { Component, onWillStart, proxy } from "@odoo/owl";
import { useService } from "@web/core/utils/hooks";

import { AccountDashboardKpiCard } from "./account_dashboard_kpi_card";

export class AccountDashboardKpis extends Component {
    static template = "account.AccountDashboardKpis";
    static components = {
        AccountDashboardKpiCard,
    };

    setup() {
        this.orm = useService("orm");
        this.action = useService("action");
        this.state = proxy({ cards: [] });

        onWillStart(async () => {
            this.state.cards = await this.orm.call(
                "account.journal",
                "get_account_dashboard_kpis",
                []
            );
        });
    }

    onClickCard(card) {
        if (card.action_id) {
            this.action.doAction(card.action_id);
        }
    }
}
