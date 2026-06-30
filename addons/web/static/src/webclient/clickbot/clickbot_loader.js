import { _t } from "@web/core/l10n/translation";
import { loadBundle } from "@web/core/assets";
import { registry } from "@web/core/registry";
import { browser } from "@web/core/browser/browser";
import { proxy } from "@odoo/owl";

async function _waitForEnv() {
    while (!odoo.__WOWL_DEBUG__?.root?.env) {
        await new Promise((resolve) => browser.setTimeout(resolve, 50));
    }
    return odoo.__WOWL_DEBUG__.root.env;
}

export async function startClickEverywhere(options = {}) {
    await loadBundle("web.assets_clickbot");
    const { Clickbot } = odoo.loader.modules.get("@web/webclient/clickbot/clickbot");
    const env = await _waitForEnv();

    if (options.withOverlay) {
        const { ClickbotOverlay } = odoo.loader.modules.get(
            "@web/webclient/clickbot/clickbot_overlay"
        );
        // only the launcher-specific fields are seeded here; Clickbot fills in the
        // rest of the state's defaults (stats, progress counters, ...) itself
        const state = proxy({
            phase: "launcher",
            appScope: "all",
            offline: false,
            logger: true,
            xmlId: "",
            light: false,
            ...options.currentState,
        });
        const runClickbot = () => {
            const clickbot = new Clickbot(env, {
                xmlId: state.appScope === "specific" ? state.xmlId : undefined,
                currentState: state,
                withOverlay: true,
            });
            clickbot.start();
            return clickbot;
        };
        let clickbot = options.currentState ? runClickbot() : undefined;
        const close = env.services.overlay.add(ClickbotOverlay, {
            state,
            apps: env.services.menu.getApps(),
            onStart: () => (clickbot = runClickbot()),
            onStop: () => clickbot?.stop(),
            onClose: () => close(),
        });
        return;
    }

    return new Clickbot(env, options).start();
}

export function runClickbotLauncherItem() {
    return {
        type: "item",
        description: _t("Run ClickBot…"),
        callback: () => startClickEverywhere({ withOverlay: true }),
        sequence: 460,
        section: "testing",
    };
}

const currentState = JSON.parse(browser.localStorage.getItem("running.clickbot"));
if (currentState) {
    startClickEverywhere({ withOverlay: true, currentState });
}

registry
    .category("debug")
    .category("default")
    .add("runClickbotLauncherItem", runClickbotLauncherItem);
