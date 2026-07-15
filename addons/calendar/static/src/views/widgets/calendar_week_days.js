/** @odoo-module **/

import { registry } from "@web/core/registry";
import { WeekDays, weekDays } from "@web/views/widgets/week_days/week_days";

export class CalendarWeekDays extends WeekDays {
    static template = "calendar.WeekDays";
    onChange(day) {
        this.props.record.update({ [day]: !this.data[day] });
    }

    getWeekDay(day_index) {
        if (weekDays.fieldDependencies[0].name == "sun"){
            day_index = (day_index + 6) % 7;
        }else if (weekDays.fieldDependencies[0].name == "sat"){
            day_index = (day_index + 5) % 7;
        }
        return luxon.Info.weekdays('narrow')[day_index];
    }
};

export const calendarWeekDays = {
    component: CalendarWeekDays,
    fieldDependencies: weekDays.fieldDependencies,
};

registry.category("view_widgets").add("calendar_week_days", calendarWeekDays);
