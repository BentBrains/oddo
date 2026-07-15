import { fields, Record } from "@mail/model/export";

export class DiscussApp extends Record {
    static singleton = true;

    setup() {
        super.setup();
        this.onChange(
            () => [this.thread],
            function onChangeThread(thread) {
                this._threadOnUpdate(thread);
            },
            { immediate: true }
        );
    }

    INSPECTOR_WIDTH = 300;
    COMPACT_SIDEBAR_WIDTH = 60;
    /** @type {'notification'|'channel'|'chat'|'livechat'|'inbox'} */
    activeTab = "notification";
    searchTerm = "";
    isActive = false;
    isMemberPanelOpenByDefault = fields.Attr(true, { localStorage: true });
    isSidebarCompact = fields.Attr(false, { localStorage: true });
    lastActiveId = fields.Attr(undefined, { localStorage: true });
    thread = fields.One("mail.thread", {
        inverse: "discussAppAsThread",
    });
    hasRestoredThread = false;
    sidebarWidth = fields.Attr(undefined, { localStorage: true });

    /** @param {import("@mail/core/common/action").Action} [nextActiveAction] */
    shouldDisableMemberPanelAutoOpenFromClose(nextActiveAction) {
        return true;
    }

    /** @param {import("models").Thread} thread */
    _threadOnUpdate(thread) {
        this.lastActiveId = this.store["mail.thread"].localIdToActiveId(thread?.localId);
    }
}

DiscussApp.register();
