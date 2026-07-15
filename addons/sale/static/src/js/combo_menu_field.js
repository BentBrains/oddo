/** @odoo-module **/

import { Component, onWillStart, proxy } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { standardFieldProps } from "@web/views/fields/standard_field_props";
import { useService } from "@web/core/utils/hooks";
import { Dropdown } from "@web/core/dropdown/dropdown";
import { DropdownItem } from "@web/core/dropdown/dropdown_item";
import { rpc } from "@web/core/network/rpc";
import { serializeDateTime } from "@web/core/l10n/dates";
import { uuid } from "@web/core/utils/strings";

import { ComboConfiguratorDialog } from "@sale/js/combo_configurator_dialog/combo_configurator_dialog";
import { ProductCombo } from "@sale/js/models/product_combo";
import { getLinkedSaleOrderLines, serializeComboItem } from "@sale/js/sale_utils";

export class ComboMenuField extends Component {
    static template = "sale.ComboMenuField";
    static components = { Dropdown, DropdownItem };
    static props = { ...standardFieldProps };

    setup() {
        this.orm = useService("orm");
        this.dialog = useService("dialog");

        this.state = proxy({ comboProducts: [] });

        onWillStart(async () => {
            this.state.comboProducts = await this.orm.searchRead(
                "product.product",
                [["type", "=", "combo"]],
                ["id", "display_name", "product_tmpl_id"],
            );
        });
    }

    get saleOrder() {
        return this.props.record.data;
    }

    get orderLineList() {
        return this.props.record.data.order_line;
    }

    async onComboProductSelected(product) {
        const saleOrder = this.saleOrder;
        const edit = false;
        const hasOptionalProducts = false;

        const comboLineRecord = await this.orderLineList.addNewRecord({
            mode: "readonly",
        });
        await comboLineRecord.update({
            product_id: { id: product.id, display_name: product.display_name },
            product_template_id: {
                id: product.product_tmpl_id[0],
                display_name: product.product_tmpl_id[1],
            },
        });

        const comboItemLineRecords = getLinkedSaleOrderLines(comboLineRecord).filter(record => !!record.data.combo_item_id);
        const selectedComboItems = await Promise.all(comboItemLineRecords.map(async record => ({
            id: record.data.combo_item_id.id,
            no_variant_ptav_ids: edit ? this._getNoVariantPtavIds(record.data) : [],
            custom_ptavs: edit ? await this._getCustomPtavs(record.data) : [],
        })));

        const { combos, ...remainingData } = await rpc(
            "/sale/combo_configurator/get_data",
            {
                product_tmpl_id: comboLineRecord.data.product_template_id.id,
                currency_id: comboLineRecord.data.currency_id.id,
                quantity: comboLineRecord.data.product_uom_qty,
                date: serializeDateTime(saleOrder.date_order),
                company_id: saleOrder.company_id.id,
                pricelist_id: saleOrder.pricelist_id?.id,
                selected_combo_items: selectedComboItems,
            }
        );

        const comboChoices = combos.map(combo => new ProductCombo(combo));
        const preselectedComboItems = comboChoices
            .map(combo => combo.preselectedComboItem)
            .filter(Boolean);
        if (preselectedComboItems.length === comboChoices.length) {
            return this.handleComboSave(
                comboLineRecord,
                { 'quantity': remainingData.quantity },
                preselectedComboItems,
                edit,
                hasOptionalProducts
            );
        }
        this.dialog.add(ComboConfiguratorDialog, {
            combos: comboChoices,
            ...remainingData,
            company_id: saleOrder.company_id.id,
            pricelist_id: saleOrder.pricelist_id.id,
            date: serializeDateTime(saleOrder.date_order),
            edit: edit,
            save: (comboProductData, selectedComboItems) =>
                this.handleComboSave(
                    comboLineRecord,
                    comboProductData,
                    selectedComboItems,
                    false,
                    false,
                ),
            discard: () => saleOrder.order_line.delete(comboLineRecord),
        });
    }

        async handleComboSave(
            comboLineRecord,
            comboProductData,
            selectedComboItems,
            edit,
            hasOptionalProducts,
        ) {
            debugger;
            const saleOrder = this.props.record.data;

            saleOrder.order_line.leaveEditMode();

            const comboLineValues = {
                product_uom_qty: comboProductData.quantity,
                selected_combo_items: JSON.stringify( selectedComboItems.map(serializeComboItem)),
            };

            if (!edit) {
                comboLineValues.virtual_id = uuid();
            }

            await comboLineRecord.update(comboLineValues);
            await this.props.record.model.root.save();
        }
}

export const comboMenuFieldConfig = {
    component: ComboMenuField,
    supportedTypes: ["boolean", "char", "integer"],
};

registry.category("fields").add("combo_menu", comboMenuFieldConfig);
