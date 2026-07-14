import { registry } from "@web/core/registry";
import { usePos } from "./pos_hook";
import { plugin } from "@odoo/owl";
import { PosRouter } from "../plugins/pos_router_plugin";

/**
 * @param {string} pageName
 */
export function useRouterParamsChecker(pageName) {
    const router = plugin(PosRouter);
    const pos = usePos();
    const routeParams = registry.category("pos_pages").get(pageName);
    const params = routeParams.params;

    if (params.orderUuid && Object.keys(params).includes("orderFinalized")) {
        const order = pos.models["pos.order"].getBy("uuid", router.params().orderUuid);
        if (!order || order.finalized !== params.orderFinalized) {
            const defaultPage = pos.defaultPage;
            pos.navigate(defaultPage.page, defaultPage.params);
        }
    }
}
