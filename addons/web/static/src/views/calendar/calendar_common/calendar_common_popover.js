import { _t } from "@web/core/l10n/translation";
import { is24HourFormat } from "@web/core/l10n/time";
import { useService } from "@web/core/utils/hooks";
import { CARD_ATTRIBUTE } from "@web/views/card/card_arch_parser";
import { buildCardPopover, CardPopoverCard } from "@web/views/card/card_popover/card_popover";
import { parseXML } from "@web/core/utils/xml";
import { getColor, getFormattedDateSpan } from "@web/views/calendar/utils";

import { Component, onWillStart, useListener } from "@odoo/owl";

export class CalendarCommonPopover extends Component {
    static template = "web.CalendarCommonPopover";
    static defaultFooterButtonsTemplate = "web.CalendarCommonPopover.DefaultFooterButtons";
    static components = { CardPopoverCard };
    static props = [
        "close",
        "model",
        "record",
        "context?",
        "reloadOnClose?",
        "openRecord?",
        "deleteRecord?",
    ];
    static defaultProps = {
        context: {},
        reloadOnClose: () => {},
        openRecord: () => {},
        deleteRecord: () => {},
    };

    setup() {
        this.viewService = useService("view");

        this.time = null;
        this.timeDuration = null;
        this.date = null;
        this.dateDuration = null;
        this.uiService = useService("ui");

        onWillStart(async () => {
            const { meta } = this.props.model;
            const { xmlDoc, fields, displayDefaultFooter } = await buildCardPopover({
                popover: meta.popover,
                fields: meta.fields,
                resModel: this.props.model.resModel,
                context: this.props.context,
                viewService: this.viewService,
                getDefaultBody: () => this.getDefaultPopoverBody(),
            });
            this.cardXmlDoc = xmlDoc;
            this.cardFields = fields;
            this.displayDefaultFooter = displayDefaultFooter;
        });

        useListener(
            window,
            "pointerdown",
            (e) => {
                if (!e.target.closest(`.fc-event[data-event-id="${this.props.record.id}"]`)) {
                    e.preventDefault();
                }
            },
            { capture: true }
        );

        this.computeDateTimeAndDuration();
    }

    get title() {
        return this.props.record.title || "";
    }

    get isEventEditable() {
        return this.props.model.canEdit;
    }

    get isEventDeletable() {
        return this.props.model.canDelete;
    }

    get isEventViewable() {
        return true;
    }

    get rootClass() {
        const color = getColor(this.props.record.colorIndex);
        return `o_calendar_color_${typeof color === "number" ? color : 0}`;
    }

    computeDateTimeAndDuration() {
        const record = this.props.record;
        if (!record) {
            return;
        }
        const { start, end } = record;
        const isSameDay = start.hasSame(end, "day");

        if (!record.isTimeHidden && !record.isAllDay && isSameDay) {
            this.time = this.formatTimeRange(start, end, is24HourFormat() ? "HH:mm" : "hh:mm a");
            this.timeDuration = this.formatTimeDuration(end.diff(start, ["hours", "minutes"]));
        }
        if (!this.props.model.isDateHidden) {
            this.date = this.formatDateRange(start, end);
            this.dateDuration = this.formatDateDuration(start, end);
        }
    }

    formatTimeRange(start, end, timeFormat) {
        return `${start.toFormat(timeFormat)} - ${end.toFormat(timeFormat)}`;
    }

    formatTimeDuration(duration) {
        const formatParts = [];
        if (duration.hours > 0) {
            const hourString = duration.hours === 1 ? _t("hour") : _t("hours");
            formatParts.push(`h '${hourString}'`);
        }
        if (duration.minutes > 0) {
            const minuteStr = duration.minutes === 1 ? _t("minute") : _t("minutes");
            formatParts.push(`m '${minuteStr}'`);
        }
        return duration.toFormat(formatParts.join(", "));
    }

    formatDateRange(start, end) {
        return getFormattedDateSpan(start, end);
    }

    formatDateDuration(start, end) {
        if (!this.props.record.isAllDay || start.hasSame(end, "day")) {
            return null;
        }
        return end
            .plus({ day: 1 })
            .diff(start, "days")
            .toFormat(`d '${_t("days")}'`);
    }

    getDefaultPopoverBody() {
        const items = [];
        if (this.date) {
            const duration = this.dateDuration
                ? ` <small class="fw-bold">${this.dateDuration}</small>`
                : "";
            items.push(`
                <div class="d-flex align-items-baseline gap-2">
                    <i class="fa fa-fw fa-calendar text-400"/>
                    <span class="fw-bold">${this.date}</span>${duration}
                </div>
            `);
        }
        if (this.time) {
            const duration = this.timeDuration
                ? ` <small class="fw-bold">(${this.timeDuration})</small>`
                : "";
            items.push(`
                <div class="d-flex align-items-baseline gap-2">
                    <i class="fa fa-fw fa-clock-o text-400"/>
                    <span class="fw-bold">${this.time}</span>${duration}
                </div>
            `);
        }
        // Retro-compatibility layer: generate a card template from the fields in the arch
        for (const fieldNode of Object.values(this.props.model.meta.popover.fieldNodes)) {
            if (["1", "True"].includes(fieldNode.invisible)) {
                items.push(`<field name="${fieldNode.name}" invisible="1"/>`);
                continue;
            }
            const widget = `widget="${fieldNode.widget || fieldNode.type}"`;
            const options = `options='${JSON.stringify(fieldNode.options)}'`;
            const readonly = fieldNode.readonly ? `readonly="${fieldNode.readonly}"` : "";
            const field = `<field name="${fieldNode.name}" ${options} ${widget} ${readonly}/>`;
            let label = "";
            if (!fieldNode.options.noLabel && fieldNode.type !== "properties") {
                label = fieldNode.options.icon
                    ? `<i class="${fieldNode.options.icon} text-400" title="${fieldNode.string}"/>`
                    : `<span class="fw-bold">${fieldNode.string}</span>`;
            }
            const invisible = fieldNode.invisible ? `invisible="${fieldNode.invisible}"` : "";
            items.push(
                `<div class="d-flex align-items-baseline gap-2" ${invisible}>${label}${field}</div>`
            );
        }
        return parseXML(`<t t-name="${CARD_ATTRIBUTE}" class="gap-3">${items.join("")}</t>`);
    }

    get cardProps() {
        const { resModel } = this.props.model;
        return {
            card: this.cardXmlDoc,
            context: this.props.context,
            fields: this.cardFields,
            resModel,
            resId: this.props.record.id,
            readonly: !this.isEventEditable,
            className: "d-flex flex-column",
            afterButtonClicked: () => {
                this.props.reloadOnClose();
                this.props.close();
            },
            hooks: {
                onRecordSaved: this.props.reloadOnClose,
            },
        };
    }

    onEditEvent() {
        this.props.openRecord();
        this.props.close();
    }

    onDeleteEvent() {
        this.props.deleteRecord();
        this.props.close();
    }
}
