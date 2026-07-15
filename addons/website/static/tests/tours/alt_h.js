import { registry } from "@web/core/registry";

registry.category("web_tour.tours").add("alt_h_backend", {
    steps: () => [
        {
            content: "Press Alt+h on the frontend",
            trigger: "body",
            run: "press Alt+h",
            expectUnloadPage: true,
        },
        {
            content: "Check that we landed on the backend homepage",
            trigger: ".o_web_client",
        },
    ],
});
