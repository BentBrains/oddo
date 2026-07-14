import { DiscussApp } from "@mail/core/public_web/discuss_app/discuss_app_model";
import { fields } from "@mail/model/export";

import { _t } from "@web/core/l10n/translation";
import { patch } from "@web/core/utils/patch";

// Looking for help subscription is triggered when the sidebar category is
// opened, and when the discuss app is active. To avoid unsubscribing right away
// when the user closes the sidebar or switches to another app, wait for 5
// minutes before unsubscribing.
export const LFH_UNSUBSCRIBE_DELAY = 5 * 60 * 1000;

patch(DiscussApp.prototype, {
    setup(env) {
        super.setup(...arguments);
        let unsubscribeTimeout;
        this.onChange(
            () => [
                Boolean(
                    this.livechatLookingForHelpCategory?.is_open &&
                        !this.livechatLookingForHelpCategory.hidden &&
                        this.isActive
                ),
                this.livechatLookingForHelpCategory,
                this.store.env.services.bus_service,
            ],
            function onChangeLookingForHelp(lookingForHelp, category, busService) {
                if (!lookingForHelp) {
                    return;
                }
                clearTimeout(unsubscribeTimeout);
                if (!this.isSubscribedToLookingForHelp) {
                    busService.addChannel("im_livechat.looking_for_help");
                    this.store.fetchStoreData("/im_livechat/looking_for_help");
                    this.isSubscribedToLookingForHelp = true;
                }
                return () => {
                    unsubscribeTimeout = setTimeout(() => {
                        this.isSubscribedToLookingForHelp = false;
                        busService.deleteChannel("im_livechat.looking_for_help");
                        if (!category.exists()) {
                            return;
                        }
                        category.channels
                            .filter(
                                (channel) => !channel.self_member_id && !channel.isLocallyPinned
                            )
                            .forEach((channel) => channel.delete());
                    }, LFH_UNSUBSCRIBE_DELAY);
                };
            }
        );
        this.defaultLivechatCategory = fields.One("DiscussAppCategory", {
            compute() {
                return {
                    extraClass: "o-mail-DiscussSidebarCategory-livechat",
                    hideWhenEmpty: true,
                    icon: "fa fa-commenting-o",
                    id: `im_livechat.category_default`,
                    name: _t("Live Chat"),
                    sequence: 17,
                };
            },
            eager: true,
        });
        this.livechatLookingForHelpCategory = fields.One("DiscussAppCategory", {
            compute() {
                if (!this.store.has_access_livechat) {
                    return null;
                }
                return {
                    extraClass: "o-mail-DiscussSidebarCategory-livechatNeedHelp",
                    icon: "fa fa-exclamation-circle",
                    id: `im_livechat.category_need_help`,
                    name: _t("Looking for help"),
                    sequence: 15,
                };
            },
            eager: true,
        });
        this.lastThread = fields.One("mail.thread");
        this.livechats = fields.Many("discuss.channel", { inverse: "appAsLivechats" });
        this.isLivechatInfoPanelOpenByDefault = fields.Attr(true, { localStorage: true });
    },
    shouldDisableMemberPanelAutoOpenFromClose(nextActiveAction) {
        if (nextActiveAction?.id === "livechat-info") {
            return false;
        }
        return super.shouldDisableMemberPanelAutoOpenFromClose(...arguments);
    },
    /** @override */
    _threadOnUpdate(thread) {
        if (
            this.lastThread?.notEq(thread) &&
            (this.lastThread.channel?.livechat_status === "need_help" ||
                this.lastThread.channel?.unpinOnThreadSwitch)
        ) {
            this.lastThread.channel.isLocallyPinned = false;
        }
        if (thread?.channel?.livechat_status === "need_help" && !thread.channel?.self_member_id) {
            thread.channel.isLocallyPinned = true;
        }
        this.lastThread = thread;
        super._threadOnUpdate(...arguments);
    },
});
