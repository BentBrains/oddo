export function productIsAvailable() {
    return {
        trigger: ".section-inventory .btn.btn-secondary",
        content: "Verify that the product is available",
    };
}
export function productIsSnoozed() {
    return {
        trigger: ".section-inventory .btn.btn-warning",
        content: "Verify that the product is not available anymore",
    };
}
export function clickSnoozeButton() {
    return {
        trigger: ".section-inventory .btn",
        content: "Click the snooze button",
        run: "click",
    };
}
export function clickSnoozeDuration(button) {
    return {
        trigger: `.btn-group .row label:contains(${button})`,
        content: `Click the ${button} button`,
        run: "click",
    };
}
export function clickSelfOrderToggle() {
    return {
        trigger: ".section-self-order-availability input.form-check-input",
        content: "Toggle the self-order availability switch",
        run: "click",
    };
}

export function selfOrderDisabled() {
    return {
        trigger: ".section-self-order-availability input.form-check-input:not(:checked)",
        content: "Verify self-order availability is disabled",
    };
}
