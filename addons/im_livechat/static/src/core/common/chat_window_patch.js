import { CloseConfirmation } from "@im_livechat/core/common/close_confirmation";
import { FeedbackPanel } from "@im_livechat/core/common/feeback_panel";

import { ChatWindow } from "@mail/core/common/chat_window";
import { patch } from "@web/core/utils/patch";

Object.assign(ChatWindow.components, { CloseConfirmation, FeedbackPanel });

patch(ChatWindow.prototype, {
    get showGiveFeedbackBtn() {
        if (this.channel.channel_type !== "livechat") {
            return false;
        }
        return this.channel.chatbot?.completed || this.channel.livechat_end_dt;
    },
    get showBlankBeforeComposerHiddenText() {
        return this.channel?.channel_type === "livechat"
            ? !this.showGiveFeedbackBtn
            : super.showBlankBeforeComposerHiddenText;
    },
});
