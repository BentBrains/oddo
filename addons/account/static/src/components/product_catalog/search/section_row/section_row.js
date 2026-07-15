import { Component, onPatched, props, signal, t } from "@odoo/owl";
import { getActiveHotkey } from "@web/core/hotkeys/hotkey_service";
import { SectionDropdown } from "../section_dropdown/section_dropdown";

export class SectionRow extends Component {
    static template = "account.SectionRow";

    static components = { SectionRow, SectionDropdown };

    props = props({
        isSubsection: t.boolean(),
        section: t.object(),
        state: t.object(),
        selectedSectionId: t.number(),
        filtered: t.boolean(),
    });

    InputRef = signal(null);

    setup() {
        onPatched(() => {
            if (this.props.state.addingSectionTarget || this.props.state.renamingSectionId) {
                console.log("FOCUS");
                this.InputRef()?.focus();
            }
        });
    }

    get hasChildren() {
        return this.props.section.children.length;
    }

    get isSelected() {
        return this.props.selectedSectionId === this.props.section.id;
    }

    onSectionLabelKeydown(ev) {
        const hotkey = getActiveHotkey(ev);
        if (hotkey === "Enter" || hotkey === " ") {
            ev.preventDefault();
            this.env.setSelectedSection(this.props.section.id, this.props.filtered);
        }
    }
}
