import { useLayoutEffect, useRef } from "@web/owl2/utils";
import { useService, useAutofocus } from "@web/core/utils/hooks";
import { useNestedSortable } from "@web/core/utils/nested_sortable";
import wUtils from "@website/js/utils";
import { WebsiteDialog } from "./dialog";
import { Component, onWillStart, useEffect, proxy, useApp } from "@odoo/owl";
import { _t } from "@web/core/l10n/translation";
import { rpc } from "@web/core/network/rpc";
import { isEmail } from "@web/core/utils/strings";
import { AddPageDialog } from "@website/components/dialog/add_page_dialog";
import { isAbsoluteURLInCurrentDomain } from "@html_editor/utils/url";
import { useDebounced } from "@web/core/utils/timing";
import { KeepLast } from "@web/core/utils/concurrency";
import { dispatchReorderKey, useReorderFocusRestore } from "@html_builder/utils/keyboard_reorder";

function urlToCheck(url) {
    let relativeUrl = false;

    // Do not check if the page exists if the input is empty, an anchor, an
    // email, or a phone number.
    if (!url.trim() || url.startsWith("#") || isEmail(url) || /^(mailto:|tel:)/.test(url)) {
        return false;
    }

    try {
        relativeUrl = toRelativeIfSameDomain(url);
        if (relativeUrl === url) {
            // External URL
            return false;
        }
    } catch {
        // Relative or invalid URL; proceed with original.
        relativeUrl = url;
    }

    // Remove query params and hash.
    relativeUrl = relativeUrl.split("?")[0].split("#")[0];
    // Ensure the URL starts with "/".
    relativeUrl = relativeUrl.startsWith("/") ? relativeUrl : "/" + relativeUrl;
    // Remove trailing slash if it's not the root "/".
    relativeUrl =
        relativeUrl.endsWith("/") && relativeUrl !== "/" ? relativeUrl.slice(0, -1) : relativeUrl;
    return relativeUrl;
}

async function checkUrlExists(link) {
    const normLink = urlToCheck(link);
    if (normLink === false) {
        return true;
    } else {
        return await rpc("/website/check_existing_link", { link: normLink });
    }
}

const toRelativeIfSameDomain = (url) => {
    // Remove domain from url to keep only the relative path if same domain.
    const urlObj = new URL(url);
    const isSameDomain = isAbsoluteURLInCurrentDomain(url, this.env);
    return isSameDomain ? url.replace(urlObj.origin, "") : url;
};

export class MenuDialog extends Component {
    static template = "website.MenuDialog";
    static components = { WebsiteDialog };
    static props = {
        name: { type: String, optional: true },
        url: { type: String, optional: true },
        isMegaMenu: { type: Boolean, optional: true },
        save: Function,
        close: Function,
    };

    setup() {
        this.website = useService("website");
        this.title = this.props.isMegaMenu ? _t("Mega menu item") : _t("Menu item");
        useAutofocus();

        this.urlInputRef = useRef("url-input");
        this.urlInputEdited = !!this.props.url;

        this.state = proxy({
            pageNotFound: false,
            url: this.props.url,
            name: this.props.name,
            invalidName: false,
            invalidUrl: false,
        });

        const keepLast = new KeepLast();
        const updatePageNotFound = (url) =>
            keepLast.add(checkUrlExists(url)).then((exists) => (this.state.pageNotFound = !exists));
        const debouncedUpdatePageNotFound = useDebounced(updatePageNotFound, 500);
        useEffect(() => debouncedUpdatePageNotFound(this.state.url));

        const app = useApp();
        useLayoutEffect(
            (input) => {
                if (!input) {
                    return;
                }
                const options = {
                    body: this.website.pageDocument.body,
                    position: "bottom-fit",
                    classes: {
                        "ui-autocomplete": "o_edit_menu_autocomplete",
                    },
                    urlChosen: () => {
                        this.state.url = input.value;
                        this.state.pageNotFound = false;
                    },
                };
                const unmountAutocompleteWithPages = wUtils.autocompleteWithPages(
                    app,
                    input,
                    options
                );
                return () => unmountAutocompleteWithPages();
            },
            () => [this.urlInputRef.el]
        );
    }

    getUrl() {
        let url = this.state.url;
        if (!this.props.isMegaMenu) {
            try {
                url = toRelativeIfSameDomain(url);
            } catch {
                // Do nothing if URL is invalid.
            }
        }
        return url;
    }

    onClickOk() {
        this.state.invalidName = !this.state.name;
        if (this.state.invalidName) {
            return;
        }

        this.props.save(this.state.name, this.getUrl());
        this.props.close();
    }

    //--------------------------------------------------------------------------
    // Handlers
    //--------------------------------------------------------------------------

    onUrlInput(ev) {
        this.state.invalidUrl = false;
        this.urlInputEdited = true;
    }

    onTitleInput(ev) {
        this.state.invalidName = false;
        if (!this.urlInputEdited && !this.props.isMegaMenu) {
            const title = ev.target.value;
            this.state.url = title ? "/" + wUtils.slugify(title) : "";
        }
    }
}

class MenuRow extends Component {
    static template = "website.MenuRow";
    static props = {
        menu: Object,
        edit: Function,
        delete: Function,
        createPage: Function,
        move: Function,
        nest: Function,
    };
    static components = {
        MenuRow,
    };

    edit() {
        this.props.edit(this.props.menu.fields["id"]);
    }

    delete() {
        this.props.delete(this.props.menu.fields["id"]);
    }

    createPage() {
        this.props.createPage(this.props.menu.fields["id"]);
    }

    /**
     * Handles keyboard navigation on the drag handle:
     *   ↑ / ↓  — move the item up or down within its sibling list.
     *   →       — nest: make the item the last child of its previous sibling.
     *   ←       — un-nest: promote the item to be the next sibling of its parent.
     * @param {KeyboardEvent} ev
     */
    onDragHandleKeyDown(ev) {
        const menuId = this.props.menu.fields["id"];
        dispatchReorderKey(ev, {
            onMove: (direction) => this.props.move(menuId, direction),
            onNest: (direction) => this.props.nest(menuId, direction),
        });
    }
}

export class EditMenuDialog extends Component {
    static template = "website.EditMenuDialog";
    static components = {
        MenuRow,
        WebsiteDialog,
    };
    static props = ["rootID?", "close", "save?"];

    setup() {
        this.orm = useService("orm");
        this.website = useService("website");
        this.dialogs = useService("dialog");

        this.menuEditor = useRef("menu-editor");

        // Re-focus the moved item's drag handle after a keyboard reorder. A
        // nest/un-nest moves the row into a different parent MenuRow's list, so
        // Owl re-creates its DOM and focus is lost; restoring by menu id (which
        // is stable) re-focuses the handle once the row is rendered again.
        this.reorderFocus = useReorderFocusRestore({
            getHandle: (menuId) =>
                this.menuEditor.el?.querySelector(
                    `li[data-menu-id="${menuId}"] > .input-group > .oi-draggable`
                ),
        });

        this.state = proxy({ rootMenu: {} });

        onWillStart(async () => {
            const menu = await this.orm.call(
                "website.menu",
                "get_tree",
                [this.website.currentWebsite.id, this.props.rootID],
                { context: { lang: this.website.currentWebsite.metadata.lang } }
            );
            await this.markPageNotFound(menu);
            this.state.rootMenu = menu;
            this.map = new Map();
            this.populate(this.map, this.state.rootMenu);
            this.toDelete = [];
        });

        useNestedSortable({
            ref: this.menuEditor,
            handle: "div",
            nest: true,
            maxLevels: 2,
            onDrop: this._moveMenu.bind(this),
            isAllowed: this._isAllowedMove.bind(this),
            useElementSize: true,
            /**
             * @param {DOMElement} element - moved element
             * @param {DOMElement} parent - parent element of where the element was moved
             * @param {DOMElement} placeholder - hint element showing the current position
             */
            onMove: ({ element, placeholder, parent }) => {
                // Adapt the dragged menu item to match the width and position
                // of the placeholder.
                element.style.width = getComputedStyle(placeholder).width;
                element.style.marginLeft =
                    parent && element.parentElement === this.menuEditor.el ? "2rem" : "";
            },
            preventDrag: (el) => el.querySelector(":scope > button"),
        });
    }

    populate(map, menu) {
        map.set(menu.fields["id"], menu);
        for (const submenu of menu.children) {
            this.populate(map, submenu);
        }
    }

    async markPageNotFound(menu) {
        function menuFlattened(menu) {
            return [menu, ...(menu.children ? menu.children.flatMap(menuFlattened) : [])];
        }
        await Promise.all(
            menuFlattened(menu)
                .slice(1) // exclude root menu
                .map(async (menu) => {
                    menu.page_not_found = !(await checkUrlExists(menu.fields["url"]));
                })
        );
    }

    _isAllowedMove(current, elementSelector) {
        const currentIsMegaMenu = current.element.dataset.isMegaMenu === "true";
        if (!currentIsMegaMenu) {
            return (
                current.placeHolder.parentNode.closest(
                    `${elementSelector}[data-is-mega-menu="true"]`
                ) === null
            );
        }
        const isDropOnRoot = current.placeHolder.parentNode.closest(elementSelector) === null;
        return currentIsMegaMenu && isDropOnRoot;
    }

    _getMenuIdForElement(element) {
        const menuIdStr = element.dataset.menuId;
        const menuId = parseInt(menuIdStr);
        return isNaN(menuId) ? menuIdStr : menuId;
    }

    _moveMenu({ element, parent, previous }) {
        const menuId = this._getMenuIdForElement(element);
        const menu = this.map.get(menuId);

        // Remove element from parent's children (since we are moving it, this is the mandatory first step)
        const parentId = menu.fields["parent_id"] || this.state.rootMenu.fields["id"];
        let parentMenu = this.map.get(parentId);
        parentMenu.children = parentMenu.children.filter((m) => m.fields["id"] !== menuId);

        // Determine next parent
        const menuParentId = parent
            ? this._getMenuIdForElement(parent.closest("li"))
            : this.state.rootMenu.fields["id"];
        parentMenu = this.map.get(menuParentId);
        menu.fields["parent_id"] = parentMenu.fields["id"];

        // Determine at which position we should place the element
        if (previous) {
            const previousMenu = this.map.get(this._getMenuIdForElement(previous));
            const index = parentMenu.children.findIndex((menu) => menu === previousMenu);
            parentMenu.children.splice(index + 1, 0, menu);
        } else {
            parentMenu.children.unshift(menu);
        }
    }

    /**
     * Helper: returns the &lt;li&gt; DOM element for the given menuId within the editor.
     * @param {number|string} menuId
     * @returns {HTMLElement|null}
     */
    _getLiForMenuId(menuId) {
        return this.menuEditor.el.querySelector(`li[data-menu-id="${menuId}"]`);
    }

    /**
     * Moves a menu item up (-1) or down (+1) within its sibling list via keyboard (↑/↓).
     * Locates the appropriate DOM siblings and delegates all data-model mutations
     * to the existing _moveMenu method (the same path used by drag-and-drop).
     *
     * @param {number|string} menuId
     * @param {-1|1} direction  -1 = move up, +1 = move down
     */
    keyboardMoveMenu(menuId, direction) {
        const liEl = this._getLiForMenuId(menuId);
        if (!liEl) {
            return;
        }
        const siblings = [...liEl.parentElement.children];
        const index = siblings.indexOf(liEl);
        const newIndex = index + direction;
        if (newIndex < 0 || newIndex >= siblings.length) {
            return;
        }
        const parentLi = liEl.parentElement.closest("li") || null;
        // _moveMenu places `element` *after* `previous` in the target parent.
        // ↑ (direction=-1): slot newIndex means "after siblings[newIndex-1]" (or first if none).
        // ↓ (direction=+1): we leapfrog siblings[newIndex], so previous = that element.
        const previous =
            direction === -1 ? (newIndex > 0 ? siblings[newIndex - 1] : null) : siblings[newIndex];
        this.reorderFocus.setPendingFocus(menuId);
        this._moveMenu({ element: liEl, parent: parentLi, previous });
        // _moveMenu only updates the data model; unlike drag-and-drop there is
        // no sortable library to move the DOM, and reassigning `children`
        // doesn't repaint the tree, so force a re-render to reorder the rows.
        this.render(true);
    }

    /**
     * Nests (+1, →) or un-nests (-1, ←) a menu item via keyboard.
     * Locates the appropriate DOM context and delegates all data-model mutations
     * to the existing _moveMenu method (the same path used by drag-and-drop).
     * Guards mirror those enforced by _isAllowedMove during drag.
     *
     * ArrowRight (direction = +1): become the last child of the previous sibling.
     *   Blocked when there is no previous sibling, the previous sibling is a
     *   mega-menu, the item has children (would exceed maxLevels=2), or the
     *   item being moved is itself a mega-menu.
     *
     * ArrowLeft (direction = -1): promote out of current parent to become
     *   its next sibling. Blocked when already at root level.
     *
     * @param {number|string} menuId
     * @param {1|-1} direction  +1 = nest (→), -1 = un-nest (←)
     */
    keyboardNestMenu(menuId, direction) {
        const liEl = this._getLiForMenuId(menuId);
        if (!liEl) {
            return;
        }
        const parentUl = liEl.parentElement;
        const parentLi = parentUl.closest("li") || null;

        if (direction === 1) {
            // ── → Nest: become last child of previous sibling ──────────────
            const siblings = [...parentUl.children];
            const index = siblings.indexOf(liEl);
            if (index <= 0) {
                return; // no previous sibling to nest into
            }
            const prevSiblingLi = siblings[index - 1];

            // Mirror _isAllowedMove: mega-menus can only live at root level.
            if (liEl.dataset.isMegaMenu === "true") {
                return;
            }
            // Mirror _isAllowedMove: cannot nest into a mega-menu.
            if (prevSiblingLi.dataset.isMegaMenu === "true") {
                return;
            }
            // Respect maxLevels=2: if the item already has children, nesting
            // it would push descendants to depth 3.
            if (liEl.querySelector(":scope > ul > li")) {
                return;
            }
            // If the item is already nested (has a parent li) it sits at depth 2;
            // nesting further would reach depth 3 and exceed maxLevels=2.
            if (parentLi) {
                return;
            }

            // previous = last child of prevSiblingLi (null → prepend / first child).
            const prevSiblingUl = prevSiblingLi.querySelector(":scope > ul");
            const previous = prevSiblingUl ? prevSiblingUl.lastElementChild : null;
            this.reorderFocus.setPendingFocus(menuId);
            this._moveMenu({ element: liEl, parent: prevSiblingLi, previous });
            this.render(true);
        } else {
            // ── ← Un-nest: become next sibling of current parent ───────────
            if (!parentLi) {
                return; // already at root
            }
            // grandParentLi is null when parentLi's parent is the root <ul>.
            const grandParentLi = parentLi.parentElement.closest("li") || null;
            // _moveMenu with previous=parentLi places liEl right after its
            // former parent in the grandparent's list.
            this.reorderFocus.setPendingFocus(menuId);
            this._moveMenu({ element: liEl, parent: grandParentLi, previous: parentLi });
            this.render(true);
        }
    }

    addMenu(isMegaMenu) {
        this.dialogs.add(MenuDialog, {
            isMegaMenu,
            url: "",
            save: (name, url) => {
                const newMenu = proxy({
                    fields: {
                        id: `menu_${new Date().toISOString()}`,
                        name,
                        url: isMegaMenu || !url ? "#" : url,
                        new_window: false,
                        is_mega_menu: isMegaMenu,
                        sequence: 0,
                        parent_id: false,
                    },
                    children: [],
                    page_not_found: false,
                });
                this.state.rootMenu.children.push(newMenu);
                this.map.set(newMenu.fields["id"], newMenu);
                this.checkMenuUrlExists(newMenu, url);
            },
        });
    }

    editMenu(id) {
        const menuToEdit = this.map.get(id);
        this.dialogs.add(MenuDialog, {
            name: menuToEdit.fields["name"],
            url: menuToEdit.fields["url"],
            isMegaMenu: menuToEdit.fields["is_mega_menu"],
            save: (name, url) => {
                menuToEdit.fields["name"] = name;
                menuToEdit.fields["url"] = url || "#";
                menuToEdit.page_not_found = false;
                this.checkMenuUrlExists(menuToEdit, url);
            },
        });
    }

    checkMenuUrlExists(menu, url) {
        if (url) {
            checkUrlExists(url).then((exists) => {
                if (menu.fields["url"] === url) {
                    menu.page_not_found = !exists;
                }
            });
        }
    }

    deleteMenu(id) {
        const menuToDelete = this.map.get(id);

        // Delete children first
        for (const child of menuToDelete.children) {
            this.deleteMenu(child.fields.id);
        }

        const parentId = menuToDelete.fields["parent_id"] || this.state.rootMenu.fields["id"];
        const parent = this.map.get(parentId);
        parent.children = parent.children.filter((menu) => menu.fields["id"] !== id);
        this.map.delete(id);
        if (parseInt(id)) {
            this.toDelete.push(id);
        }
    }

    async onClickSave(goToWebsite = true, url) {
        const data = [];
        this.map.forEach((menu, id) => {
            if (this.state.rootMenu.fields["id"] !== id) {
                const menuFields = menu.fields;
                const parentId = menuFields.parent_id || this.state.rootMenu.fields["id"];
                const parentMenu = this.map.get(parentId);
                menuFields["sequence"] = parentMenu.children.findIndex(
                    (m) => m.fields["id"] === id
                );
                menuFields["parent_id"] = parentId;
                data.push(menuFields);
            }
        });

        await this.orm.call(
            "website.menu",
            "save",
            [
                this.website.currentWebsite.id,
                {
                    data: data,
                    to_delete: this.toDelete,
                },
            ],
            { context: { lang: this.website.currentWebsite.metadata.lang } }
        );
        if (this.props.save) {
            this.props.save(url);
        } else if (goToWebsite) {
            this.website.goToWebsite();
        }
    }

    async createPage(id) {
        const menu = this.map.get(id);
        let url = menu.fields["url"];
        url = url.startsWith("/") ? url : "/" + url;
        this.dialogs.add(AddPageDialog, {
            onAddPage: ({ createdUrl }) => {
                if (createdUrl) {
                    menu.fields["url"] = createdUrl;
                }
                this.onClickSave(false, createdUrl ?? url);
            },
            websiteId: this.website.currentWebsite.id,
            forcedURL: url,
            goToPage: !this.props.save,
            pageTitle: menu.fields["name"],
        });
    }
}
