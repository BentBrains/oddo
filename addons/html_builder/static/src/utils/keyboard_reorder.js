import { onMounted, onPatched } from "@odoo/owl";

/**
 * Maps an arrow keydown on a drag handle to a reorder callback, taking care of
 * `preventDefault`/`stopPropagation`. The caller keeps its item-specific
 * closures — this only removes the duplicated key → direction dispatch.
 *
 *   ArrowUp / ArrowDown    -> onMove(-1 | +1)
 *   ArrowLeft / ArrowRight -> onNest(-1 | +1)   (only when `onNest` is given)
 *
 * When `onNest` is omitted, Left/Right are left untouched (default behavior).
 *
 * @param {KeyboardEvent} ev
 * @param {Object} handlers
 * @param {(direction: -1|1) => void} handlers.onMove
 * @param {(direction: -1|1) => void} [handlers.onNest]
 */
export function dispatchReorderKey(ev, { onMove, onNest } = {}) {
    let handler;
    let direction;
    switch (ev.key) {
        case "ArrowUp":
            handler = onMove;
            direction = -1;
            break;
        case "ArrowDown":
            handler = onMove;
            direction = 1;
            break;
        case "ArrowLeft":
            handler = onNest;
            direction = -1;
            break;
        case "ArrowRight":
            handler = onNest;
            direction = 1;
            break;
    }
    if (!handler) {
        return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    handler(direction);
}

// Pending focus tokens for reorders that destroy/re-create the component. Keyed
// by a stable object (e.g. the editing element) provided via `getPersistKey`.
const pendingFocusByKey = new WeakMap();

/**
 * Re-focuses a drag handle after a keyboard reorder that rebuilds the DOM.
 * Call `setPendingFocus(token)` when triggering the reorder; the handle
 * returned by `getHandle(token)` is focused on the next mount/patch, once it
 * exists in the DOM (so an intermediate re-render can't drop the request).
 *
 * @param {Object} options
 * @param {(token: any) => (HTMLElement|null|undefined)} options.getHandle
 *   Given a token passed to `setPendingFocus`, return the handle element to
 *   focus (or a falsy value to keep waiting for a later render).
 * @param {() => object} [options.getPersistKey] Return a stable object (e.g.
 *   the editing element) when the reorder can destroy/re-create the component,
 *   so the pending token survives across instances. Omit when the instance
 *   survives its own reorder.
 * @returns {{ setPendingFocus: (token: any) => void }}
 */
export function useReorderFocusRestore({ getHandle, getPersistKey } = {}) {
    let pendingToken = null;

    const readPending = () =>
        getPersistKey ? pendingFocusByKey.get(getPersistKey()) : pendingToken;
    const clearPending = () => {
        if (getPersistKey) {
            pendingFocusByKey.delete(getPersistKey());
        } else {
            pendingToken = null;
        }
    };
    const restore = () => {
        const token = readPending();
        if (token === undefined || token === null) {
            return;
        }
        const handleEl = getHandle(token);
        if (handleEl) {
            clearPending();
            handleEl.focus();
        }
    };

    onMounted(restore);
    onPatched(restore);

    return {
        setPendingFocus(token) {
            if (getPersistKey) {
                const key = getPersistKey();
                if (key) {
                    pendingFocusByKey.set(key, token);
                }
            } else {
                pendingToken = token;
            }
        },
    };
}
