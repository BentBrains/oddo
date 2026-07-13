import { describe, expect, test } from "@odoo/hoot";

import { parseXML } from "@web/core/utils/xml";
import { buildCardPopover } from "@web/views/card/card_popover/card_popover";
import { parsePopoverNode } from "@web/views/card/card_popover/card_popover_arch_parser";

function getDefaultBody() {
    return parseXML(`<t t-name="card"><span class="default-body"/></t>`);
}

describe("parsePopoverNode", () => {
    test("parses cardId, fields and templates", () => {
        const node = parseXML(`
            <popover card_id="42">
                <field name="foo"/>
                <field name="bar"/>
                <templates>
                    <t t-name="popover-header">header</t>
                    <t t-name="popover-body">body</t>
                </templates>
            </popover>`);

        const { cardId, fields, templates } = parsePopoverNode(node);
        expect(cardId).toBe(42);
        expect(fields).toEqual(["foo", "bar"]);
        expect(Object.keys(templates)).toEqual(["popover-header", "popover-body"]);
    });

    test("cardId defaults to false when absent or invalid", () => {
        expect(parsePopoverNode(parseXML(`<popover/>`)).cardId).toBe(false);
        expect(parsePopoverNode(parseXML(`<popover card_id="abc"/>`)).cardId).toBe(false);
    });
});

describe("buildCardPopover", () => {
    test("renames an inline popover-body template to card", async () => {
        const popover = {
            cardId: false,
            fields: [],
            templates: {
                "popover-body": parseXML(`<t t-name="popover-body"><span class="inline"/></t>`),
            },
        };

        const { xmlDoc, displayDefaultFooter } = await buildCardPopover({
            popover,
            fields: {},
            resModel: "partner",
            getDefaultBody,
        });

        const cardTemplate = xmlDoc.querySelector('[t-name="card"]');
        expect(cardTemplate).not.toBe(null);
        expect(cardTemplate.querySelector(".inline")).not.toBe(null);
        expect(displayDefaultFooter).toBe(true);
    });

    test("fetches and merges the card_id view when no inline body is provided", async () => {
        const popover = { cardId: 7, fields: ["foo"], templates: {} };
        const viewService = {
            async loadViews({ resModel, views, context }) {
                expect(resModel).toBe("partner");
                expect(views).toEqual([[7, "card"]]);
                expect(context).toEqual({ lang: "en_US" });
                return {
                    fields: { bar: { type: "char" } },
                    views: {
                        card: {
                            arch: `
                                <card>
                                    <field name="bar"/>
                                    <templates>
                                        <t t-name="popover-body"><span class="from-card-view"/></t>
                                    </templates>
                                </card>`,
                        },
                    },
                };
            },
        };

        const { xmlDoc, fields } = await buildCardPopover({
            popover,
            fields: { foo: { type: "char" } },
            resModel: "partner",
            context: { lang: "en_US" },
            viewService,
            getDefaultBody,
        });

        expect(fields).toEqual({ foo: { type: "char" }, bar: { type: "char" } });
        expect(xmlDoc.querySelector('[t-name="card"] .from-card-view')).not.toBe(null);
        // fields declared on the popover node and on the fetched card view are both kept
        const fieldNames = [...xmlDoc.querySelectorAll(":scope > templates > field")].map((el) =>
            el.getAttribute("name")
        );
        expect(fieldNames.sort()).toEqual(["bar", "foo"]);
    });

    test("synthesizes a default body and header when nothing is provided", async () => {
        const popover = { cardId: false, fields: [], templates: {} };

        const { xmlDoc } = await buildCardPopover({
            popover,
            fields: {},
            resModel: "partner",
            getDefaultBody,
        });

        expect(xmlDoc.querySelector('[t-name="card"] .default-body')).not.toBe(null);
        expect(xmlDoc.querySelector('[t-name="popover-header"] field')).toHaveAttribute(
            "name",
            "display_name"
        );
    });

    test("a custom getDefaultHeader can suppress the default header", async () => {
        const popover = { cardId: false, fields: [], templates: {} };

        const { xmlDoc } = await buildCardPopover({
            popover,
            fields: {},
            resModel: "partner",
            getDefaultBody,
            getDefaultHeader: () => null,
        });

        expect(xmlDoc.querySelector('[t-name="popover-header"]')).toBe(null);
    });

    test("displayDefaultFooter is false when a footer template is provided", async () => {
        const popover = {
            cardId: false,
            fields: [],
            templates: {
                "popover-footer": parseXML(`<t t-name="popover-footer"><button/></t>`),
            },
        };

        const { displayDefaultFooter } = await buildCardPopover({
            popover,
            fields: {},
            resModel: "partner",
            getDefaultBody,
        });

        expect(displayDefaultFooter).toBe(false);
    });

    test('displayDefaultFooter is true when the footer template has replace="0"', async () => {
        const popover = {
            cardId: false,
            fields: [],
            templates: {
                "popover-footer": parseXML(
                    `<t t-name="popover-footer" replace="0"><button/></t>`
                ),
            },
        };

        const { displayDefaultFooter } = await buildCardPopover({
            popover,
            fields: {},
            resModel: "partner",
            getDefaultBody,
        });

        expect(displayDefaultFooter).toBe(true);
    });
});
