import { Component, props, proxy, t } from "@odoo/owl";
import { Dialog } from "@web/core/dialog/dialog";
import { _t } from "@web/core/l10n/translation";
import { localization } from "@web/core/l10n/localization";
import { useService } from "@web/core/utils/hooks";
import { BACKSPACE, DECIMAL, Numpad } from "@point_of_sale/app/components/numpad/numpad";

export class NumberPopup extends Component {
    static template = "pos_self_order.NumberPopup";
    static components = { Dialog, Numpad };
    props = props({
        title: t.string().optional(_t("Enter Amount")),
        startingValue: t.string().optional(""),
        startingType: t.string().optional("fixed"),
        types: t.array(t.object()).optional(() => []),
        formatDisplayedValue: t.function().optional(() => (value) => value),
        getPayload: t.function(),
        close: t.function(),
    });

    setup() {
        this.ui = useService("ui");
        const defaultType =
            this.props.types.find((type) => type.name === this.props.startingType) ||
            this.props.types[0];
        this.state = proxy({
            buffer: String(this.props.startingValue || ""),
            type: defaultType,
            isInitial: true,
        });
    }

    get buttons() {
        return [1, 2, 3, 4, 5, 6, 7, 8, 9, DECIMAL, 0, BACKSPACE];
    }

    input(value) {
        if (this.state.isInitial && value !== "Backspace") {
            this.state.buffer = "";
            this.state.isInitial = false;
        }
        if (value === "Backspace") {
            this.state.buffer = this.state.buffer.slice(0, -1);
            this.state.isInitial = false;
            return;
        }

        const valueToAdd = value === localization.decimalPoint ? "." : String(value);
        if (valueToAdd === "." && this.state.buffer.includes(".")) {
            return;
        }
        this.state.buffer += valueToAdd;
    }

    selectType(type) {
        this.state.type = type;
    }

    get displayedValue() {
        return this.props.formatDisplayedValue(this.state.buffer, this.state.type?.name);
    }

    confirm() {
        this.props.getPayload({
            value: this.state.buffer,
            type: this.state.type?.name,
        });
        this.props.close();
    }

    cancel() {
        this.props.close();
    }
}
