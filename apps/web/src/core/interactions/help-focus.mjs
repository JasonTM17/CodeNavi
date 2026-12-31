/**
 * Deferred focus scheduling for the `?` shortcut dialog (BUG-UI-07).
 *
 * Focusing the search box synchronously inside the `keydown` handler let the
 * browser's still-pending character insertion for `Shift+/` land in the freshly
 * focused input (the "1/17 phím tắt" leak). The dialog now focuses on the next
 * animation frame, and any pending frame is cancelled when the dialog closes or
 * the view disposes. The scheduling itself is pure so a regression test can
 * inject a fake frame function without a DOM.
 */

/** One animation frame, or a macrotask where rAF is unavailable (node/JSDOM). */
export const frameHelp = (callback) =>
    typeof requestAnimationFrame === 'function' ? requestAnimationFrame(callback) : setTimeout(callback, 0);

/** Cancel handle produced by frameHelp / requestAnimationFrame. */
export const cancelHelpFrame = (handle) => {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
    else clearTimeout(handle);
};

/**
 * Run `focus()` at most once, inside the injected frame, and only while
 * `isOpen()` still reports the dialog as open.
 * @param {{ frame: (cb: () => void) => unknown, cancelFrame?: (handle: unknown) => void,
 *           isOpen: () => boolean, focus: () => void }} io
 * @returns {() => void} cancel handle
 */
export function scheduleHelpFocus({ frame, cancelFrame, isOpen, focus }) {
    let cancelled = false;
    let done = false;
    const handle = frame(() => {
        if (cancelled || done || !isOpen()) return;
        done = true;
        focus();
    });
    return () => {
        if (cancelled) return;
        cancelled = true;
        if (typeof cancelFrame === 'function') cancelFrame(handle);
    };
}

/**
 * Stateful wrapper for the shortcuts view: remembers the single active frame so
 * close/dispose can cancel it, resolves the focus target at schedule time, and
 * guarantees at most one focus per queued frame (a superseded or already-run
 * frame never focuses).
 * @param {{ isOpen: () => boolean, target: () => (HTMLElement|null),
 *           frame?: (cb: () => void) => unknown, cancelFrame?: (h: unknown) => void }} io
 */
export function createHelpFocusScheduler({ isOpen, target, frame = frameHelp, cancelFrame = cancelHelpFrame }) {
    let active = null;
    return {
        schedule() {
            if (active) {
                cancelFrame(active.handle);
                active = null;
            }
            if (!isOpen()) return;
            const node = target();
            if (!node) return;
            const record = { handle: null };
            active = record;
            record.handle = frame(() => {
                if (active !== record) return;
                active = null;
                if (!isOpen()) return;
                node.focus?.({ preventScroll: true });
            });
        },
        cancel() {
            if (!active) return;
            cancelFrame(active.handle);
            active = null;
        },
        isPending: () => active !== null,
    };
}
