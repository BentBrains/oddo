import { Plugin } from "@html_editor/plugin";
import {
    BG_CLASSES_REGEX,
    COLOR_COMBINATION_CLASSES_REGEX,
    getColorOrClass,
    hasAnyNodesColor,
    hasColor,
    TEXT_CLASSES_REGEX,
} from "@html_editor/utils/color";
import { removeClass, removeStyle, unwrapContents } from "@html_editor/utils/dom";
import {
    isPhrasingContent,
    isRedundantElement,
    isTextNode,
    isZWS,
} from "@html_editor/utils/dom_info";
import { closestElement, findUpTo, selectElements } from "@html_editor/utils/dom_traversal";
import { isColorGradient, normalizeCSSColor } from "@web/core/utils/colors";
import { backgroundImageCssToParts, backgroundImagePartsToCss } from "@html_editor/utils/image";
import { isHtmlContentSupported } from "@html_editor/core/selection_plugin";
import { closestBlock } from "@html_editor/utils/blocks";
import { callbacksForCursorUpdate } from "@html_editor/utils/selection";

const COLOR_COMBINATION_CLASSES = [1, 2, 3, 4, 5].map((i) => `o_cc${i}`);
const COLOR_COMBINATION_SELECTOR = COLOR_COMBINATION_CLASSES.map((c) => `.${c}`).join(", ");

/**
 * @typedef { Object } ColorShared
 * @property { ColorPlugin['colorElement'] } colorElement
 * @property { ColorPlugin['removeAllColor'] } removeAllColor
 * @property { ColorPlugin['getElementColors'] } getElementColors
 * @property { ColorPlugin['applyColor'] } applyColor
 * @property { ColorPlugin['requestColor'] } requestColor
 * @property { ColorPlugin['getActiveColorInfo'] } getActiveColorInfo
 */

/**
 * @typedef {((element: HTMLElement, cssProp: string, color: string, params: Object) => boolean)[]} apply_color_style_overrides
 * @typedef {((color: string) => string)[]} background_color_processors
 * @typedef {((element: HTMLElement) => void)[]} before_color_element_processors
 * @typedef {(() => void)[]} on_color_requested_handlers
 *
 * @typedef {((el: HTMLElement, actionParam: string) => string)[]} color_combination_providers
 */

export class ColorPlugin extends Plugin {
    static id = "color";
    static dependencies = ["selection", "split", "history", "format", "delete"];
    static shared = [
        "colorElement",
        "removeAllColor",
        "getElementColors",
        "getColorCombination",
        "applyColor",
        "requestColor",
        "getActiveColorInfo",
    ];
    /** @type {import("plugins").EditorResources} */
    resources = {
        user_commands: [
            {
                id: "applyColor",
                run: ({ color, mode }) => {
                    this.requestColor(color, mode);
                    this.dependencies.history.commit();
                },
                isAvailable: isHtmlContentSupported,
            },
        ],
        format_specs: ["color", "backgroundColor"].map((mode) => ({
            id: mode,
            // Color has no neutral value (there is no "un-colored" color to
            // set), but `colorElement` sets and clears it cleanly on any
            // element, so it may be applied directly to block targets such as
            // a whole <td> (background color) or <li> (foreground color).
            applicableToBlocks: true,
            isFormatted: (node, formatProps) => {
                const el = closestElement(node);
                // When applying a specific color, the node counts as already
                // formatted only if it carries that exact color/class -
                // otherwise a different color must still be applied over an
                // ancestor's color (e.g. a blue span inside a red list item).
                // With no color (removal, or toolbar state) fall back to
                // "has any color".
                if (formatProps?.color) {
                    return getColorOrClass(el, mode)?.value === formatProps.color;
                }
                return hasColor(el, mode);
            },
            removeStyle: (node) => {
                const el = closestElement(node);
                this.colorElement(el, "", mode);
            },
            hasStyle: (node) => {
                const el = closestElement(node);
                // Detect removable colors even when a color class does not
                // resolve to a visibly different computed color (e.g. a
                // `text-900` with no matching stylesheet rule). `hasColor`
                // ignores such classes, but `colorElement` strips them
                // unconditionally, so removal must still be triggered here.
                const classRegex = mode === "color" ? TEXT_CLASSES_REGEX : BG_CLASSES_REGEX;
                return hasColor(el, mode) || classRegex.test(el?.className || "");
            },
            addStyle: (node, props) => {
                this.colorElement(node, props.color, mode);
            },
            // Foreground color is inherited, so removing it from a partial
            // selection inside a colored ancestor (whose class/style cannot be
            // split off) requires neutralizing it: wrap the text in an
            // `o_default_color` element that resets it to the default color.
            // Background color is not inherited and needs no neutral value.
            ...(mode === "color" && {
                addNeutralStyle: (node) => node.classList.add("o_default_color"),
            }),
            getFormatProps: (node) => {
                const el = closestElement(node);
                const value = getColorOrClass(el, mode)?.value;
                if (value) {
                    return { color: value };
                }
            },
        })),
        /** Handlers */
        on_all_formats_removed_handlers: this.removeAllColor.bind(this),
        on_collapsed_formats_removed_handlers: this.removeAllColor.bind(this),
        color_combination_providers: getColorCombinationFromClass,
        on_beforeinput_handlers: this.onBeforeInput.bind(this),
        before_insert_handlers: this.beforeInsert.bind(this),
        on_selectionchange_handlers: this.clearPendingColors.bind(this),
        on_deleted_handlers: this.convertEmptyColorToPendingIntent.bind(this),

        /** Predicates */
        can_remove_format_predicates: (editableTargetedNodes) => {
            if (
                editableTargetedNodes.some((node) => {
                    const el = closestElement(node);
                    return el && (hasColor(el, "color") || hasColor(el, "backgroundColor"));
                })
            ) {
                return true;
            }
        },
        is_format_class_predicates: (className) => {
            if (TEXT_CLASSES_REGEX.test(className) || BG_CLASSES_REGEX.test(className)) {
                return true;
            }
        },
        // A gradient element must not be split when applying a (non-gradient)
        // color: splitting restarts the gradient on each fragment and lifts the
        // text out of it. Treat it as a boundary so the color nests inside the
        // gradient. Exception: a gradient that is fully selected and carries the
        // same mode being applied is simply replaced on that element (handled by
        // the normal remove/add path), so it is not a boundary.
        is_format_split_boundary_predicates: (ancestor, formatName, formatProps) => {
            if (formatName !== "color" && formatName !== "backgroundColor") {
                return;
            }
            if (isColorGradient(formatProps?.color)) {
                return;
            }
            if (!isColorGradient(ancestor.style["background-image"])) {
                return;
            }
            const gradientMode = ancestor.classList.contains("text-gradient")
                ? "color"
                : "backgroundColor";
            if (
                gradientMode === formatName &&
                this.dependencies.selection.areNodeContentsFullySelected(ancestor)
            ) {
                return;
            }
            return true;
        },

        /** Processors */
        normalize_processors: this.normalize.bind(this),
    };

    setup() {
        this.activeColorInfo = {};
    }

    normalize(root) {
        for (const el of selectElements(root, "font")) {
            if (isRedundantElement(el)) {
                unwrapContents(el);
            }
        }
        return root;
    }

    getActiveColorInfo() {
        return this.activeColorInfo;
    }

    onBeforeInput(ev) {
        if (ev.inputType === "insertText") {
            const selection = this.dependencies.selection.getEditableSelection();
            if (!selection.isCollapsed) {
                return;
            }
            this.applyPendingColors();
        }
    }

    beforeInsert() {
        const selection = this.dependencies.selection.getEditableSelection();
        if (selection.isCollapsed) {
            this.applyPendingColors();
        }
    }

    /**
     * Discard pending color intents when the selection changes.
     */
    clearPendingColors() {
        if (this.skipNextColorClear) {
            this.skipNextColorClear = false;
            return;
        }
        this.activeColorInfo = {};
    }

    applyPendingColors() {
        for (const [mode, color] of Object.entries(this.activeColorInfo)) {
            this.applyColor(color, mode);
        }
    }

    getElementColors(el) {
        const elStyle = getComputedStyle(el);
        const backgroundImage = elStyle.backgroundImage;
        const gradient = backgroundImageCssToParts(backgroundImage).gradient;
        const hasGradient = isColorGradient(gradient);
        const hasTextGradientClass = el.classList.contains("text-gradient");

        const backgroundColor = this.processThrough(
            "background_color_processors",
            elStyle.backgroundColor
        );

        return {
            color:
                hasGradient && hasTextGradientClass ? gradient : normalizeCSSColor(elStyle.color),
            backgroundColor:
                hasGradient && !hasTextGradientClass
                    ? gradient
                    : normalizeCSSColor(backgroundColor),
        };
    }

    removeAllColor() {
        const sel = this.dependencies.selection.getEditableSelection();
        if (sel.isCollapsed) {
            const el = closestElement(sel.anchorNode);
            const block = closestBlock(sel.anchorNode);
            for (const mode of ["color", "backgroundColor"]) {
                if (findUpTo(el, block, (node) => getColorOrClass(node, mode))) {
                    this.activeColorInfo[mode] = "";
                }
            }
            this.skipNextColorClear = true;
            this.trigger("on_color_requested_handlers");
            return;
        }
        this.activeColorInfo = {};
        const colorModes = ["color", "backgroundColor"];
        const colorNodeProviders = this.getResource("color_target_providers");
        let someColorWasRemoved = true;
        while (someColorWasRemoved) {
            someColorWasRemoved = false;
            for (const mode of colorModes) {
                let max = 40;
                const hasAnySelectedNodeColor = (mode) => {
                    const nodes = new Set();
                    const editableTargetedNodes = this.dependencies.selection
                        .getTargetedNodes()
                        .filter(this.dependencies.selection.isNodeEditable);
                    for (const node of editableTargetedNodes) {
                        for (const getColorNode of colorNodeProviders) {
                            const colorNode = getColorNode(node);
                            if (colorNode) {
                                nodes.add(colorNode);
                            }
                        }
                        if (isTextNode(node)) {
                            nodes.add(node);
                        }
                    }
                    return hasAnyNodesColor([...nodes], mode);
                };
                while (hasAnySelectedNodeColor(mode) && max > 0) {
                    this.applyColor("", mode);
                    someColorWasRemoved = true;
                    max--;
                }
                if (max === 0) {
                    someColorWasRemoved = false;
                    throw new Error("Infinite Loop in removeAllColor().");
                }
            }
        }
    }

    requestColor(color, mode) {
        const sel = this.dependencies.selection.getEditableSelection();
        if (sel.isCollapsed) {
            const block = closestBlock(sel.anchorNode);
            const colorNode = findUpTo(closestElement(sel.anchorNode), block, (node) =>
                getColorOrClass(node, mode)
            );
            const current = colorNode && getColorOrClass(colorNode, mode);
            if ((current?.value ?? "") === color) {
                delete this.activeColorInfo[mode];
            } else {
                this.activeColorInfo[mode] = color;
            }
            this.skipNextColorClear = true;
            this.trigger("on_color_requested_handlers");
            return;
        }
        this.applyColor(color, mode);
    }
    /**
     * Apply a css or class color on the current selection by requesting the
     * `color`/`backgroundColor` format through the format pipeline.
     *
     * @param {string} color hexadecimal or bg-name/text-name class ("" clears)
     * @param {string} mode 'color' or 'backgroundColor'
     */
    applyColor(color, mode) {
        this.dependencies.format.requestFormat(mode, {
            applyStyle: color !== "",
            formatProps: { color },
        });
    }

    convertEmptyColorToPendingIntent() {
        const selection = this.dependencies.selection.getEditableSelection();
        const anchorNode = selection.anchorNode;
        let element = closestElement(anchorNode);
        const cursor = this.dependencies.selection.preserveSelection();
        while (
            isZWS(element) &&
            isPhrasingContent(element) &&
            !this.dependencies.delete.isUnremovable(element)
        ) {
            const color = getColorOrClass(element, "color");
            const bgColor = getColorOrClass(element, "backgroundColor");
            if (!color && !bgColor) {
                break;
            }
            const parent = element.parentElement;
            if (color) {
                this.activeColorInfo.color = color.value;
                this.colorElement(element, "", "color");
            }
            if (bgColor) {
                this.activeColorInfo.backgroundColor = bgColor.value;
                this.colorElement(element, "", "backgroundColor");
            }
            const nonZwsAttrs = element
                .getAttributeNames()
                .filter((attr) => attr !== "data-oe-zws-empty-inline");
            if (["FONT", "SPAN"].includes(element.nodeName) && !nonZwsAttrs.length) {
                cursor.update(callbacksForCursorUpdate.unwrap(element));
                unwrapContents(element);
            }
            element = parent;
        }
        if (
            Object.keys(this.activeColorInfo).length &&
            anchorNode.isConnected &&
            anchorNode.nodeType === Node.TEXT_NODE &&
            anchorNode.textContent === "\u200b"
        ) {
            cursor.update(callbacksForCursorUpdate.remove(anchorNode));
            anchorNode.remove();
            this.skipNextColorClear = true;
        }
        cursor.restore();
    }

    /**
     * Applies a css or class color (fore- or background-) to an element.
     * Replace the color that was already there if any.
     *
     * @param {Element} element
     * @param {string} color hexadecimal or bg-name/text-name class
     * @param {'color'|'backgroundColor'} mode 'color' or 'backgroundColor'
     * @param {Object} params additional parameters
     */
    colorElement(element, color, mode, params = {}) {
        this.processThrough("before_color_element_processors", element);
        let parts = backgroundImageCssToParts(element.style["background-image"]);
        const oldClassName = element.getAttribute("class") || "";

        if (element.matches(COLOR_COMBINATION_SELECTOR)) {
            removePresetGradient(element);
        }

        const hasGradientStyle = element.style.backgroundImage.includes("-gradient");
        if (mode === "backgroundColor") {
            if (!color) {
                element.classList.remove("o_cc", ...COLOR_COMBINATION_CLASSES);
            }
            const hasGradient = getComputedStyle(element).backgroundImage.includes("-gradient");
            delete parts.gradient;
            let newBackgroundImage = backgroundImagePartsToCss(parts);
            // we override the bg image if the new bg image is empty, but the previous one is a gradient.
            if (hasGradient && !newBackgroundImage) {
                newBackgroundImage = "none";
            }
            element.style.backgroundImage = newBackgroundImage;
            removeStyle(element, "background-color");
            if (!color && !element.style.backgroundImage) {
                // A `background` shorthand sets every background longhand; once
                // the colour and image are cleared, the rest linger as no-op
                // `initial` values that would keep an otherwise-empty element
                // alive and prevent `removeFormat` from unwrapping it. Strip them.
                removeStyle(
                    element,
                    "background-position",
                    "background-size",
                    "background-repeat",
                    "background-attachment",
                    "background-origin",
                    "background-clip"
                );
            }
        }

        const newClassName = oldClassName
            .replace(mode === "color" ? TEXT_CLASSES_REGEX : BG_CLASSES_REGEX, "")
            .replace(/\btext-gradient\b/g, "") // cannot be combined with setting a background
            .replace(/\s+/, " ");
        if (oldClassName !== newClassName) {
            if (newClassName) {
                element.setAttribute("class", newClassName);
            } else {
                removeClass(element, oldClassName);
            }
        }
        const isTextGradient = closestElement(element, ".text-gradient");
        // If the nearest <font> has a text gradient, its
        // visible color comes from -webkit-text-fill-color,
        // we need to set it too when applying a color.
        if (isTextGradient && mode === "color" && !isColorGradient(color)) {
            element.style.webkitTextFillColor = color;
        } else if (isColorGradient(color) || color === "") {
            removeStyle(element, "-webkit-text-fill-color");
        }
        if (isColorGradient(color)) {
            removeStyle(element, mode === "backgroundColor" ? "background-color" : mode);
            parts.gradient = color;
            if (mode === "color") {
                removeStyle(element, "background-color");
                element.classList.add("text-gradient");
            } else {
                // When a gradient is applied as background-image, explicitly set
                // background-color: transparent. This overrides o_cc(x) background,
                // allowing gradient with transparency to show the content
                // underneath.
                element.style["background-color"] = "transparent";
            }
            this.applyColorStyle(
                element,
                "background-image",
                backgroundImagePartsToCss(parts),
                params
            );
        } else {
            delete parts.gradient;
            if (hasGradientStyle && !backgroundImagePartsToCss(parts)) {
                removeStyle(element, "background-image");
            }
            if (color.startsWith("text") || color.startsWith("bg-")) {
                removeStyle(element, mode);
                element.classList.add(color);
            } else {
                // Change camelCase to kebab-case.
                mode = mode.replace("backgroundColor", "background-color");
                this.applyColorStyle(element, mode, color, params);
            }
        }

        // It was decided that applying a color combination removes any "color"
        // value (custom color, color classes, gradients, ...). Changing any
        // "color", including color combinations, should still not remove the
        // other background layers though (image, video, shape, ...).
        if (color.startsWith("o_cc")) {
            parts = backgroundImageCssToParts(element.style["background-image"]);
            element.classList.remove(...COLOR_COMBINATION_CLASSES);
            element.classList.add("o_cc", color);

            const hasBackgroundColor = !!getComputedStyle(element).backgroundColor;
            const hasGradient = getComputedStyle(element).backgroundImage.includes("-gradient");
            const backgroundImage = element.style["background-image"];
            // Override gradient background image if coming from css rather than inline style.
            if (hasBackgroundColor && hasGradient && !backgroundImage) {
                element.style.backgroundImage = "none";
            }
        }

        this.fixColorCombination(element, color);
    }
    /**
     * There is a limitation with css. The defining a background image and a
     * background gradient is done only by setting one style (background-image).
     * If there is a class (in this case o_cc[1-5]) that defines a gradient, it
     * will be overridden by the background-image property.
     *
     * This function will set the gradient of the o_cc in the background-image
     * so that setting an image in the background-image property will not
     * override the gradient.
     */
    fixColorCombination(element, color) {
        const parts = backgroundImageCssToParts(element.style["background-image"]);
        const hasBackgroundColor =
            element.style["background-color"] ||
            !!element.className.match(/\bbg-/) ||
            parts.gradient;

        if (!hasBackgroundColor && (isColorGradient(color) || color.startsWith("o_cc"))) {
            removeStyle(element, "background-image");
            parts.gradient = backgroundImageCssToParts(
                // Compute the style from o_cc class.
                getComputedStyle(element).backgroundImage
            ).gradient;
            element.style["background-image"] = backgroundImagePartsToCss(parts);
        }
    }

    getColorCombination(el, actionParam) {
        for (const handler of this.getResource("color_combination_providers")) {
            const value = handler(el, actionParam);
            if (value) {
                return value;
            }
        }
    }

    /**
     * @param {Element} element
     * @param {string} mode
     * @param {string} color
     * @param {Object} params additional parameters
     */
    applyColorStyle(element, mode, color, params = {}) {
        if (this.delegateTo("apply_color_style_overrides", element, mode, color, params)) {
            return;
        }
        if (color) {
            element.style[mode] = color;
        } else {
            removeStyle(element, mode);
        }
    }
}

function getColorCombinationFromClass(el) {
    return el.className.match?.(COLOR_COMBINATION_CLASSES_REGEX)?.[0];
}

/**
 * Remove the gradient of the element only if it is the inheritance from the o_cc selector.
 */
function removePresetGradient(element) {
    const oldBackgroundImage = element.style["background-image"];
    const parts = backgroundImageCssToParts(oldBackgroundImage);
    const currentGradient = parts.gradient;
    element.style.removeProperty("background-image");
    const styleWithoutGradient = getComputedStyle(element);
    const presetGradient = backgroundImageCssToParts(styleWithoutGradient.backgroundImage).gradient;
    if (presetGradient !== currentGradient) {
        const withGradient = backgroundImagePartsToCss(parts);
        element.style["background-image"] = withGradient === "none" ? "" : withGradient;
    } else {
        delete parts.gradient;
        const withoutGradient = backgroundImagePartsToCss(parts);
        element.style["background-image"] = withoutGradient === "none" ? "" : withoutGradient;
    }
}
