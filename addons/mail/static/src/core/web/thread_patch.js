import { Thread } from "@mail/core/common/thread";
import { usePartnerAvatarCard } from "@mail/core/web/avatar_card/avatar_card";

import { signal } from "@odoo/owl";
import { patch } from "@web/core/utils/patch";

patch(Thread.prototype, {
    setup() {
        super.setup(...arguments);
        this.startMessageAvatarRef = signal.ref(HTMLDivElement);
        this.getStartMessageAvatarCardPartner = () => {
            const channel = this.channel;
            return channel?.channel_type === "chat" ? channel.correspondent?.partner_id : undefined;
        };
        usePartnerAvatarCard({
            ref: this.startMessageAvatarRef,
            getPartner: this.getStartMessageAvatarCardPartner,
        });
    },
    get startMessageAvatarAttClass() {
        return {
            ...super.startMessageAvatarAttClass,
            "cursor-pointer": this.getStartMessageAvatarCardPartner?.(),
        };
    },
});
