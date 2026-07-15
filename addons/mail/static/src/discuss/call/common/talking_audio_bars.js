import { RtcSession } from "@mail/discuss/call/common/rtc_session_model";

import { Component, props, t } from "@odoo/owl";

export class TalkingAudioBars extends Component {
    static template = "discuss.TalkingAudioBars";

    setup() {
        super.setup();
        this.props = props({
            asPill: t.boolean().optional(false),
            session: t.instanceOf(RtcSession),
        });
    }
}
