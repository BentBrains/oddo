/**
 * Parses a `<popover card_id="...">` arch node, shared by every view type
 * (calendar, gantt, map, ...) that renders a CardPopover.
 *
 * <popover card_id="123">
 *     <field name="some_field"/>
 *     <templates>
 *         <t t-name="popover-header">...</t>
 *         <t t-name="popover-body">...</t>
 *         <t t-name="popover-footer">...</t>
 *     </templates>
 * </popover>
 *
 * @param {Element} node
 * @returns {{cardId: number|false, fields: string[], templates: Record<string, Element>}}
 */
export function parsePopoverNode(node) {
    const cardId = parseInt(node.getAttribute("card_id"), 10) || false;
    const fields = [];
    const templates = {};
    for (const childNode of node.children) {
        if (childNode.tagName === "field") {
            fields.push(childNode.getAttribute("name"));
        } else if (childNode.tagName === "templates") {
            for (const templateNode of childNode.children) {
                const name = templateNode.getAttribute("t-name");
                if (name) {
                    templates[name] = templateNode;
                }
            }
        }
    }
    return { cardId, fields, templates };
}
