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

/**
 * Computes a single-step (±1) keyboard move over an ordered list, returning the
 * target index and both neighbors of the moved item's destination slot.
 * Centralizes the off-by-one/off-by-two neighbor math that every consumer
 * otherwise re-derives by hand.
 *
 * The caller picks the neighbor its reorder primitive consumes:
 *   - `prev`: the element the moved item ends up right *after* (`null` => it
 *     becomes first). e.g. reorderItem(id, prevId), _moveMenu({ previous }).
 *   - `next`: the element the moved item ends up right *before* (`undefined` =>
 *     it becomes last). e.g. reorderSocialMediaLink({ elementAfter }),
 *     moveMedia(nextPlatform).
 *
 * @param {Array} list Ordered items (DOM nodes, ids, platforms — anything).
 * @param {number} index Current index of the moved item; `< 0` => not found.
 * @param {-1|1} direction -1 = up/prev, +1 = down/next.
 * @returns {{ newIndex: number, prev: any, next: any }|null} `null` when the
 *   move would fall out of bounds (or the item was not found), so callers can
 *   early-return.
 */
export function computeReorderMove(list, index, direction) {
    if (index < 0) {
        return null;
    }
    const newIndex = index + direction;
    if (newIndex < 0 || newIndex >= list.length) {
        return null;
    }
    // Neighbors of the moved item at its destination slot:
    //   prev = element it ends up right after  (null      => becomes first)
    //   next = element it ends up right before (undefined => becomes last)
    const prev = direction === -1 ? (newIndex > 0 ? list[newIndex - 1] : null) : list[newIndex];
    const next = direction === -1 ? list[newIndex] : list[newIndex + 1];
    return { newIndex, prev, next };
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
