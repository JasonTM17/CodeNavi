/**
 * Per-route manual scroll restoration (Phase 26 / ROUTE_SCROLL_RESTORATION_UNMANAGED).
 *
 * The router owns history and this module owns where the document sits after a push,
 * replace or popstate render. Views mount widgets after their route promise resolves, so a
 * restore is re-applied briefly to settle late layout growth, and any user scroll gesture
 * cancels an in-flight restore instead of fighting the user.
 *
 * Extracted verbatim from `main.mjs` at a stable boundary: it keeps the exact guard, token,
 * timer and cancellation semantics so the Phase 26 scroll oracle stays green, and it takes
 * an AbortSignal so the shell teardown still releases every listener.
 */
export function createScrollRestoration({ signal } = {}) {
    const positions = new Map();
    let activeKey = `${location.pathname}${location.search}`;
    let guard = false;
    let token = 0;
    let timers = [];

    const routeScrollKey = (pathname = location.pathname, search = location.search) => `${pathname}${search}`;
    const clearTimers = () => {
        for (const id of timers) clearTimeout(id);
        timers = [];
    };
    const cancelRestore = () => {
        if (!guard && !timers.length) return;
        token++;
        clearTimers();
        guard = false;
    };
    const saveCurrentScroll = () => positions.set(activeKey, window.scrollY);
    const beginScrollTransition = (key) => {
        token++;
        clearTimers();
        guard = true;
        activeKey = key;
    };
    const jumpToScroll = (y) => {
        const top = Number.isFinite(y) && y > 0 ? y : 0;
        try {
            window.scrollTo({ top, left: 0, behavior: 'instant' });
        } catch {
            window.scrollTo(0, top);
        }
    };

    const applyRouteScroll = (key, y) => {
        const startToken = ++token;
        clearTimers();
        guard = true;
        activeKey = key;
        const restore = () => {
            if (startToken !== token) return;
            if (routeScrollKey() !== key) return;
            jumpToScroll(y);
        };
        restore();
        requestAnimationFrame(() => {
            if (startToken !== token) return;
            restore();
            requestAnimationFrame(() => {
                if (startToken !== token) return;
                restore();
            });
        });
        // Views mount widgets asynchronously after their route promise resolves;
        // re-apply briefly so late layout growth settles on the stored position.
        for (const delay of [60, 180, 320]) {
            const id = setTimeout(() => {
                if (startToken !== token) return;
                if (y === 0 && window.scrollY > 40) {
                    cancelRestore();
                    positions.set(activeKey, window.scrollY);
                    return;
                }
                restore();
                if (delay === 320) {
                    clearTimers();
                    guard = false;
                }
            }, delay);
            timers.push(id);
        }
    };

    window.addEventListener('wheel', cancelRestore, { passive: true, signal });
    window.addEventListener('touchmove', cancelRestore, { passive: true, signal });
    window.addEventListener('scroll', () => {
        if (guard) return;
        positions.set(activeKey, window.scrollY);
    }, { passive: true, signal });

    return {
        positions,
        saveCurrentScroll,
        beginScrollTransition,
        applyRouteScroll,
        routeScrollKey,
        clearTimers,
        cancelRestore,
        savedYFor: (key) => (positions.has(key) ? positions.get(key) : 0),
        trackKey: (key) => {
            activeKey = key;
        },
    };
}
