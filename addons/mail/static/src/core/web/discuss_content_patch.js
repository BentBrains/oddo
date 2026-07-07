import { DiscussContent } from "@mail/core/public_web/discuss_content";
import { usePartnerAvatarCard } from "@mail/core/web/avatar_card/avatar_card";

import { signal } from "@odoo/owl";
import { patch } from "@web/core/utils/patch";

patch(DiscussContent.prototype, {
    setup() {
        super.setup(...arguments);
        this.threadAvatarRef = signal.ref(HTMLDivElement);
        this.getThreadAvatarCardPartner = () => {
            const channel = this.thread?.channel;
            return channel?.channel_type === "chat" ? channel.correspondent?.partner_id : undefined;
        };
        usePartnerAvatarCard({
            ref: this.threadAvatarRef,
            getPartner: this.getThreadAvatarCardPartner,
        });
    },
});
