import { registry } from "@web/core/registry";
import { _t } from "@web/core/l10n/translation";
import { Interaction } from "@web/public/interaction";
import { session } from "@web/session";
import { sprintf } from "@web/core/utils/strings";

export class WebsiteAuthFormWarning extends Interaction {
    static selector = "form:is(.oe_signup_form, .oe_login_form)";
    dynamicContent = {
        ".oe_login_buttons > button[type='submit']": {
            "t-att-disabled": () => !session.is_public,
        },
    };

    start() {
        if (!session.is_public) {
            const btnWrapperEl = this.el.querySelector(".oe_login_buttons");
            const warningEl = document.createElement("p");
            const HomePageText = _t("Go back to the homepage");
            const LinkTag = sprintf(`<br/><a href="%s" target="_blank">${HomePageText}</a>`,window.location.origin);
            warningEl.className = "alert alert-warning";
            warningEl.setAttribute("role", "alert");
            warningEl.innerHTML = this.el.classList.contains("oe_signup_form")
                ? sprintf(_t("You are already signed in.%s"),LinkTag)
                : sprintf(_t("You are already logged in.%s"),LinkTag);
            this.insert(warningEl, btnWrapperEl, "afterbegin");
        }
    }
}

registry.category("public.interactions").add("website.auth_form", WebsiteAuthFormWarning);
