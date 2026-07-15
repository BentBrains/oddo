import { Component } from "@odoo/owl";

export class ClickbotOverlay extends Component {
    static template = "web.ClickbotOverlay";
    static props = {
        state: Object,
        apps: Array,
        onStart: Function,
        onStop: Function,
        onClose: Function,
    };

    progressPercent(index, total) {
        return total ? Math.round((index / total) * 100) : 0;
    }

    get currentStats() {
        const s = this.props.state;
        return s.testingOffline ? s.offlineStats : s.onlineStats;
    }

    statsRows(stats) {
        const rows = [
            { label: "Apps", value: stats.testedApps.length },
            { label: "Menus", value: stats.testedMenus.length },
        ];
        if (stats.errorMenuCount) {
            rows.push({ label: "Errors", value: stats.errorMenuCount, danger: true });
        }
        rows.push(
            { label: "Views", value: stats.testedViews },
            { label: "Form views", value: stats.testedFormsViews },
            { label: "Modals", value: stats.testedModals }
        );
        if (stats.testedFilters !== undefined) {
            rows.push({ label: "Filters", value: stats.testedFilters });
        }
        if (stats.studioCount) {
            rows.push({ label: "Studio", value: stats.studioCount });
        }
        return rows;
    }
}
