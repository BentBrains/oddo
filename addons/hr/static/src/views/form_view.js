import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { serializeDate } from "@web/core/l10n/dates";
import { formView } from "@web/views/form/form_view";
import { FormController } from "@web/views/form/form_controller";
import { FormRenderer } from "@web/views/form/form_renderer";
import { ContractEndDialog } from "@hr/components/contract_end_dialog/contract_end_dialog";
import { MultiVersionUpdateConfirmationDialog } from "./form/multi_version_update_confirmation_dialog";

export class EmployeeFormController extends FormController {
    setup() {
        super.setup();
        this.dialogService = useService("dialog");
        this.orm = useService('orm');
        this.pendingNewContract = null;
    }

    async onWillSaveRecord(record, changes) {
        const contractDateStart = record.data.contract_date_start;
        const contractDateEnd = record.data.contract_date_end;
        const previousContractDateStart = record._values?.contract_date_start;
        const previousContractDateEnd = record._values?.contract_date_end;
        const hasDeparture = record.data.departure_id;

        const bypassContractEndDialog =
            previousContractDateStart !== contractDateStart
            || previousContractDateEnd === contractDateEnd
            || !contractDateEnd
            || hasDeparture
            || record._skipContractEndDialog;

        // Only run the logic if it's not an employee creation but an update
        if (Boolean(record._config.resId)) {
            // We extract the versions of the employee so that we can check if we're on the last one chronologically
            let ver_ids = await this.orm.read('hr.employee', [record._values.employee_id.id], ['version_ids']);
            ver_ids = ver_ids[0].version_ids;

            // We need to differentiate the fields that are related to the version from those that are only related to the employee, also the contract date limits should never be copied to different versions
            const version_changes = Object.fromEntries(
                Object.entries(changes).filter(([key]) => (record.fields[key].related?.includes('version_id') && !(['contract_date_start', 'contract_date_end'].includes(record.fields[key].name))))
            );

            // If we have version-related changes and we are not on the last version
            if ((Object.keys(version_changes).length > 0) && record._values.version_id.id !== ver_ids.at(-1)) {
                var version_changes_to_display = {};
                for (var field_name in version_changes) {
                    var field = record.fields[field_name];
                    var related_model = field.relation;
                    // Property fields have potentially each a different structure so it's hard to parse the changes univocally, fortunately as of now the only properties field on version is payroll_properties, which is never modified manually from the employee's form view.
                    if (field.type === 'properties') {
                        continue;
                    }
                    // If the field is related we have to get the actual name of the value, otherwise we would just show the id of related record
                    if (related_model) {
                        var old_ids = record._values[field_name].id
                        var new_ids = version_changes[field_name]
                        // If the link is 2many the ids are in a different spot
                        if (['many2many','one2many'].includes(field.type)) {
                            old_ids = record._values[field_name]._initialCurrentIds
                            new_ids = record._values[field_name]._currentIds
                        }
                        var old_value = await this.orm.searchRead(related_model, [['id', 'in', old_ids]], ['display_name']);
                        var new_value = await this.orm.searchRead(related_model, [['id', 'in', new_ids]], ['display_name']);
                        old_value = old_value[0] ? old_value.map(item => item.display_name).join(', ') : false;
                        new_value = new_value[0] ? new_value.map(item => item.display_name).join(', ') : false;
                    } else {
                        var old_value = record._values[field_name];
                        var new_value = version_changes[field_name];
                    }

                    // Make the format of the dates uniform, if old_value is an object it means it's a date but we want the serialized version to make it readable
                    if (field.type === 'date') {
                        old_value = (typeof(old_value) === 'object') ? serializeDate(old_value): old_value
                    }
                    // Use the values of the selection and not the keys
                    else if (field.type === 'selection') {
                        old_value = Boolean(old_value) ? field.selection.find(pair => pair[0] === old_value)[1] : old_value;
                        new_value = Boolean(new_value) ? field.selection.find(pair => pair[0] === new_value)[1] : new_value;
                    }
                    // If a non boolean field goes from undefined (false) to a value or viceversa we don't want to show false as the value
                    if (field.type !== 'boolean') {
                        old_value = (old_value === false) ? 'None': old_value;
                        new_value = (new_value === false) ? 'None': new_value;
                    }
                    var display_field_name = '(' + field.string + ')';
                    version_changes_to_display[display_field_name] = [old_value, new_value];
                }

                var updated_multi = false;
                const proceed = await new Promise((resolve) => {
                    this.dialogService.add(MultiVersionUpdateConfirmationDialog, {
                        title: "Apply changes to next versions?",
                        version_changes: version_changes_to_display,
                        cancel: () => resolve(false),
                        change_current: () => resolve(true),
                        change_multi: async () => {
                            var future_versions = ver_ids.slice(ver_ids.indexOf(record._values.version_id.id)+1)
                            await this.orm.call("hr.version", "write", [future_versions, version_changes]);
                            updated_multi = true;
                            resolve(true);
                        },
                    }, {
                        onClose: () => resolve(false),
                    });
                });
                if (!proceed) return false;

                var updated_versions_ids = updated_multi ? ver_ids.slice(ver_ids.indexOf(record._values.version_id.id)) : [record._values.version_id.id]
                var version_names = await this.orm.searchRead('hr.version', [['id', 'in', updated_versions_ids]], ['display_name']);
                const versionList = version_names.map(item => `${item.display_name}`).join('; ');
                await this.orm.call("hr.employee", "message_post", [record._values.employee_id.id], {
                    body: `The above changes have been applied to the following versions:   ${versionList}`,
                    message_type: "comment",
                    subtype_xmlid: "mail.mt_note",
                });
                if (this.props.record) {
                    await this.props.record.model.root.load();
                }
            }
        }
        if (!bypassContractEndDialog) {
            return new Promise((resolve) => {
                this.dialogService.add(ContractEndDialog, {
                    record: record,
                }, {
                    onClose: (result) => {
                        switch (result?.reason) {
                            case "correction":
                                changes.fixed_term = true;
                                break;
                            case "end_collaboration":
                                this.actionService.doAction(result.action, {
                                    onClose: async () => {
                                        await record.model.load();
                                    },
                                });
                                break;
                            case "new_contract": {
                                const newContractDateStart = contractDateEnd.plus({ days: 1 });
                                let newContractDateEnd = false;
                                if (previousContractDateEnd && contractDateEnd < previousContractDateEnd) {
                                    newContractDateEnd = previousContractDateEnd;
                                }
                                this.pendingNewContract = {
                                    date_version: serializeDate(newContractDateStart),
                                    contract_date_start: serializeDate(newContractDateStart),
                                    contract_date_end: newContractDateEnd ? serializeDate(newContractDateEnd) : false,
                                    contract_template_id: result.contractTemplateId,
                                };
                                break;
                            }
                            case "discard":
                            default: {
                                changes.contract_date_end = previousContractDateEnd ? serializeDate(previousContractDateEnd) : false;
                                break;
                            }
                        }
                        resolve(true);
                    },
                });
            });
        }

        return true;
    }

    async onRecordSaved(record, changes) {
        await super.onRecordSaved(record, changes);
        if (this.pendingNewContract) {
            const version_id = await this.orm.call("hr.employee", "create_version", [
                record.resId,
                this.pendingNewContract,
            ]);
            this.pendingNewContract = null;

            await record.model.load({
                context: {
                    ...record.model.env.searchModel.context,
                    version_id,
                },
            });
        }
    }
}

export class EmployeeFormRenderer extends FormRenderer {}

registry.category("views").add("hr_employee_form", {
    ...formView,
    Controller: EmployeeFormController,
    Renderer: EmployeeFormRenderer,
});
