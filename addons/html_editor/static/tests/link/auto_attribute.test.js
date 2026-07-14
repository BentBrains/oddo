import { Plugin } from "@html_editor/plugin";
import { MAIN_PLUGINS } from "@html_editor/plugin_sets";
import { describe, expect, test } from "@odoo/hoot";
import { setupEditor } from "../_helpers/editor";
import { cleanLinkArtifacts } from "../_helpers/format";
import { getContent } from "../_helpers/selection";
import { pasteText } from "../_helpers/user_actions";

/**
 * Registers an `auto_link_attribute_predicates` entry that flags any URL whose
 * path starts with `/odoo/documents/` (mirrors the Documents module use case).
 */
class NofollowDocumentsPlugin extends Plugin {
    static id = "nofollowDocumentsTest";
    resources = {
        auto_link_attribute_predicates: {
            attribute: "rel",
            value: "nofollow",
            predicate: (url) =>
                URL.parse(url, document.URL)?.pathname.startsWith("/odoo/documents/") ?? false,
        },
    };
}

const config = { config: { Plugins: [...MAIN_PLUGINS, NofollowDocumentsPlugin] } };

describe("auto link attributes", () => {
    test("createLink applies auto attributes for a matching URL", async () => {
        const { editor } = await setupEditor("<p>[]</p>", config);
        const link = editor.plugins
            .find((p) => p.constructor.id === "link")
            .createLink("https://example.com/odoo/documents/abc", "doc");
        expect(link.getAttribute("rel")).toBe("nofollow");
    });

    test("pasting a matching URL directly gets rel=nofollow", async () => {
        const { editor, el } = await setupEditor("<p>ab[]cd</p>", config);
        pasteText(editor, "https://example.com/odoo/documents/abc");
        expect(cleanLinkArtifacts(getContent(el))).toBe(
            '<p>ab<a href="https://example.com/odoo/documents/abc" rel="nofollow">' +
                "https://example.com/odoo/documents/abc</a>[]cd</p>"
        );
    });

    test("insertLink (no existing link) applies auto attributes via createLink", async () => {
        const { editor, el } = await setupEditor("<p>[]</p>", config);
        editor.plugins
            .find((p) => p.constructor.id === "link")
            .insertLink("https://example.com/odoo/documents/abc", "doc");
        expect(el.querySelector("a").getAttribute("rel")).toBe("nofollow");
    });
});
