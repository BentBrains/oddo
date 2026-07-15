import { registry } from "@web/core/registry";
import { browser } from "@web/core/browser/browser";
import { escapeRegExp } from "@web/core/utils/strings";
import { zip } from "@web/core/utils/arrays";
import { signal, Plugin, computed } from "@odoo/owl";

const parseParams = (matches, paramSpecs) =>
    Object.fromEntries(
        zip(matches, paramSpecs).map(([match, paramSpec]) => {
            const { type, name } = paramSpec;
            switch (type) {
                case "int":
                    return [name, parseInt(match)];
                case "string":
                    return [name, match];
                default:
                    throw new Error(`Unknown type ${type}`);
            }
        })
    );

export class PosRouter extends Plugin {
    registeredRoutes = signal.Map(new Map());
    path = signal(window.location.pathname);
    params = signal({});
    current = signal(null);
    previous = signal(null);
    historyPage = signal(null);
    page = computed(() => {
        const posPage = registry.category("pos_pages").get(this.current());
        return {
            name: posPage.name,
            component: posPage.component,
            params: this.params(),
        };
    });

    setup(env) {
        this.popStateCallback = null;
        window.addEventListener("popstate", (event) => {
            this.path.set(window.location.pathname);
            this.matchURL();
            this.popStateCallback && this.popStateCallback(event);
        });

        this.initRegisteredRoutes();
        this.matchURL();
    }

    initRegisteredRoutes() {
        const pages = registry.category("pos_pages").getAll();
        for (const { name, route } of pages) {
            const paramStrings = route.match(/\{\w+:\w+\}/g);

            if (!paramStrings) {
                this.registeredRoutes().set(name, {
                    route,
                    paramSpecs: [],
                    regex: new RegExp(`^${route}$`),
                });
                continue;
            }

            const paramSpecs = paramStrings.map((paramString) => {
                const [, type, name] = paramString.match(/(\w+):(\w+)/);
                return { type, name };
            });

            const regex = new RegExp(
                `^${route
                    .split(/\{\w+:\w+\}/)
                    .map((part) => escapeRegExp(part))
                    .join("([^/]+)")}$`
            );

            this.registeredRoutes().set(name, { route, regex, paramSpecs });
        }
    }

    back() {
        if (!this.historyPage().length) {
            this.navigate("LoginScreen", {
                configId: odoo.pos_config_id,
            });
            return;
        }

        history.back();
        this.path.set(window.location.pathname);
        this.previous.set(window.location.pathname);
    }

    close() {
        window.location.href = `/pos/ui/${odoo.pos_config_id}`;
    }

    matchURL(props = {}) {
        const path = this.path();

        for (const [routeName, { regex, paramSpecs }] of this.registeredRoutes()) {
            const match = path.match(regex);
            if (match) {
                const parsedParams = parseParams(match.slice(1), paramSpecs);
                this.current.set(routeName);
                this.params.set({ ...props, ...parsedParams });
                return;
            }
        }

        // In case no route matches, we default to the LoginScreen
        this.current.set("LoginScreen");
    }

    getRoute(routeName) {
        try {
            const { route } = this.registeredRoutes().get(routeName);
            return route;
        } catch {
            const { route } = this.registeredRoutes().get("ProductScreen");
            return route;
        }
    }

    navigate(routeName, routeParams = {}) {
        const route = this.getRoute(routeName);
        const url = new URL(browser.location.href);

        url.pathname = route.replace(
            /\{\w+:(\w+)\}/g,
            (match, paramName) => routeParams[paramName]
        );

        history.pushState({}, "", url);
        this.path.set(window.location.pathname);
        this.historyPage.set(this.path());
        this.matchURL(routeParams);
    }

    registerRoutes(routes) {
        Object.entries(routes).forEach(([key, value]) => {
            this.registeredRoutes().set(key, value);
        });
    }
}
