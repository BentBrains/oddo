import { PortalChatterPlugin } from "@portal/chatter/portal/portal_chatter_plugin";
import {
    REVIEW_INITIAL_LIMIT,
    REVIEW_LOAD_MORE_LIMIT,
} from "@portal_rating/chatter/portal/thread_model_patch";
import { Thread as ThreadComponent } from "@mail/core/common/thread";
import { maybePlugin } from "@mail/utils/common/misc";
import { patch } from "@web/core/utils/patch";

patch(ThreadComponent.prototype, {
    setup() {
        super.setup(...arguments);
        this.portalChatterPlugin = maybePlugin(PortalChatterPlugin);
    },

    get displayRating() {
        return this.portalChatterPlugin?.displayRating() ?? false;
    },

    onClickLoadOlder() {
        if (this.props.thread.reviewChatter) {
            this.props.thread.reviewFetchLimit = REVIEW_LOAD_MORE_LIMIT;
        }
        super.onClickLoadOlder();
    },

    onLoadOlderVisible() {
        if (
            this.props.thread.reviewChatter &&
            this.props.thread.reviewFetchLimit === REVIEW_INITIAL_LIMIT
        ) {
            return;
        }
        super.onLoadOlderVisible();
    },

    onLoadNewerVisible() {
        if (this.props.thread.reviewChatter) {
            this.props.thread.reviewFetchLimit = REVIEW_LOAD_MORE_LIMIT;
        }
        super.onLoadNewerVisible();
    },

    get loadMoreBtnClass() {
        return this.displayRating ? "btn btn-light" : super.loadMoreBtnClass;
    },

    get showLoadOlder() {
        if (!this.props.thread.reviewChatter) {
            return super.showLoadOlder;
        }
        const stats = this.props.thread.rating_stats;
        if (!stats) {
            return false;
        }
        const total = this.props.thread.selectedRating
            ? Math.round((stats.percent[this.props.thread.selectedRating] * stats.total) / 100)
            : stats.total;
        return (
            this.props.thread.isLoaded &&
            !this.props.thread.isTransient &&
            !this.props.thread.hasLoadingFailed &&
            this.props.thread.persistentMessages.length < total
        );
    },
});
