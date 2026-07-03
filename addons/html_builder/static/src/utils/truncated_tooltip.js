import { onMounted, onWillUnmount } from "@odoo/owl";

export const TEXT_TRUNCATE_TOOLTIP_SELECTOR = "[data-text-truncate-tooltip]";

export function useTextTruncateTooltip(rootRef) {
    let rootEl;

    const onTooltipTrigger = (ev) => {
        const targetEl = ev.target;
        let textEl;
        const textTooltipEl = targetEl.closest?.(TEXT_TRUNCATE_TOOLTIP_SELECTOR);
        if (textTooltipEl) {
            textEl = textTooltipEl;
        } else {
            // Handle hovering an element next to the truncated text.
            // Example: the BuilderRow question icon.
            textEl = targetEl
                .closest?.("[data-tooltip]")
                ?.querySelector(TEXT_TRUNCATE_TOOLTIP_SELECTOR);
        }
        if (textEl && textEl.dataset.textTruncateTooltipChecked === undefined) {
            const tooltipEl = textEl.closest("[data-tooltip]") || textEl;
            textEl.dataset.textTruncateTooltipChecked = "";
            if (textEl.offsetWidth < textEl.scrollWidth) {
                const baseTooltip = tooltipEl.dataset.tooltip || "";
                const text = textEl.textContent.trim();
                tooltipEl.dataset.tooltip = baseTooltip ? `${text}\u00A0: ${baseTooltip}` : text;
            }
        }
    };

    onMounted(() => {
        rootEl = rootRef();
        rootEl.addEventListener("pointerover", onTooltipTrigger);
    });
    onWillUnmount(() => {
        rootEl?.removeEventListener("pointerover", onTooltipTrigger);
    });
}
