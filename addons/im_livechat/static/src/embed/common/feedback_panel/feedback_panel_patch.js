import { FeedbackPanel } from "@im_livechat/core/common/feeback_panel";

import { patch } from "@web/core/utils/patch";
import { useService } from "@web/core/utils/hooks";

FeedbackPanel.props = [...FeedbackPanel.props, "onClickNewSession"];

patch(FeedbackPanel.prototype, {
    setup() {
        super.setup(...arguments);
        this.livechatService = useService("im_livechat.livechat");
    },
    get allowNewSession() {
        return (
            this.store.livechat_rule?.action !== "hide_button" &&
            this.livechatService.options.channel_id
        );
    },
});
