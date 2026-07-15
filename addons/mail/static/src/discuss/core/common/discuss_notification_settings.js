import { Component } from "@odoo/owl";
import { useService } from "@web/core/utils/hooks";

export class DiscussNotificationSettings extends Component {
    static template = "mail.DiscussNotificationSettings";

    setup() {
        this.store = useService("mail.store");
    }

    onChangeMessageSound() {
        this.store.settings.messageSound = !this.store.settings.messageSound;
    }

    selectNotification(label) {
        if (label === this.store.settings.channel_notifications) {
            return;
        }
        this.store.settings.setCustomNotifications(label);
    }

    getTabIndex(notif) {
        const isSelected = notif.label === this.store.settings.channel_notifications;
        const isFirst = this.store.settings.NOTIFICATIONS[0] === notif;
        const hasSelection = this.store.settings.NOTIFICATIONS.some(
            (n) => n.label === this.store.settings.channel_notifications
        );
        if (isSelected) {
            return 0;
        }
        if (!hasSelection && isFirst) {
            return 0;
        }
        return -1;
    }

    moveFocus(currentEl, direction) {
        const group = currentEl.closest('[role="radiogroup"]');
        const items = [...group.querySelectorAll('[role="radio"]')];
        const currentIndex = items.indexOf(currentEl);
        const nextIndex = (currentIndex + direction + items.length) % items.length;

        items[currentIndex].tabIndex = -1;
        items[nextIndex].tabIndex = 0;
        items[nextIndex].focus();
    }

    onKeydownNotification(ev, label) {
        switch (ev.key) {
            case "Enter":
            case " ":
                ev.preventDefault();
                this.selectNotification(label);
                break;

            case "ArrowDown":
            case "ArrowRight":
                ev.preventDefault();
                this.moveFocus(ev.currentTarget, 1);
                break;

            case "ArrowUp":
            case "ArrowLeft":
                ev.preventDefault();
                this.moveFocus(ev.currentTarget, -1);
                break;
        }
    }
}
