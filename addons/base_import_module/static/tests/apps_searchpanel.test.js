import { describe, expect, test } from "@odoo/hoot";
import { queryAllTexts } from "@odoo/hoot-dom";

import {
    defineActions,
    defineModels,
    defineWebModels,
    fields,
    getService,
    models,
    mountWithCleanup,
} from "@web/../tests/web_test_helpers";

import { WebClient } from "@web/webclient/webclient";

class Module extends models.Model {
    _name = "ir.module.module";

    name = fields.Char();

    module_type = fields.Selection({
        selection: [
            ["official", "Official"],
            ["industries", "Industries"],
        ],
    });

    _records = [
        {
            id: 1,
            name: "CRM",
            module_type: "official",
        },
        {
            id: 2,
            name: "Rental",
            module_type: "official",
        },
        {
            id: 3,
            name: "Hotel",
            module_type: "industries",
        },
    ];

    _views = {
        list: `<list><field name="name"/></list>`,
        search: `
            <search>
                <searchpanel>
                    <field name="module_type" string="Apps"/>
                </searchpanel>
            </search>
        `,
    };
}

defineModels([Module]);
defineWebModels();

defineActions([
    {
        id: 1,
        name: "Apps",
        res_model: "ir.module.module",
        views: [[false, "list"]],
        context: {
            searchpanel_default_module_type: "official",
        },
    },
]);

describe("Apps search panel", () => {
    test("Official is selected by default", async () => {
        await mountWithCleanup(WebClient);

        await getService("action").doAction(1);

        expect(".o_search_panel").toHaveCount(1);
        expect(".o_search_panel_section").toHaveCount(1);

        expect(queryAllTexts`.o_search_panel_category_value`).toEqual([
            "All",
            "Official",
            "Industries",
        ]);

        expect(
            `.o_search_panel_category_value:nth-child(2) header.active`
        ).toHaveCount(1);

        expect(
            `.o_search_panel_category_value:nth-child(2) header`
        ).toHaveText("Official");
    });
});
