/**
 * SPA navigation bridge (V3-P5 / PROF-07).
 *
 * A view never performs a full document navigation: `location.reload()`,
 * `location.href = ...` and `location.replace(...)` all discard in-flight work
 * and re-import the whole module graph, which is the class of failure behind the
 * stale-ES-module bugs (LBUG-06). Views dispatch one cancelable
 * `codenavi:navigate` event instead, and the router in `main.mjs` owns history,
 * scroll restoration, view disposal and re-rendering.
 *
 * `restartSession: true` is the SPA equivalent of the old reload for flows that
 * genuinely need one (logout, password change/reset, email verification, a
 * detected account switch): the router drops the ended session state, re-reads
 * `/auth/session` and re-renders the current route — without a document load.
 *
 * No `location` sink lives here on purpose: when no router is mounted the
 * navigation is reported, never silently swallowed and never hard-navigated.
 */

export const NAVIGATE_EVENT = 'codenavi:navigate';

/**
 * Resolve an in-app navigation target. Returns `null` for anything that must
 * not be navigated (missing target, cross-origin, non-http scheme).
 */
export function resolveNavigation(target, { replace = false, restartSession = false } = {}, baseHref) {
    if (typeof target !== 'string' || target.trim() === '') return null;
    const currentHref = baseHref || (typeof location !== 'undefined' ? location.href : null);
    if (!currentHref) return null;
    let url;
    let origin;
    try {
        url = new URL(target, currentHref);
        origin = new URL(currentHref).origin;
    } catch {
        return null;
    }
    if (url.origin !== origin) return null;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return {
        url: `${url.pathname}${url.search}${url.hash}`,
        replace: replace === true,
        restartSession: restartSession === true,
    };
}

/**
 * Ask the mounted router to navigate. Returns `true` only when a router
 * cancelled the event, i.e. the navigation is actually owned in-app.
 */
export function navigateTo(target, options = {}) {
    const detail = resolveNavigation(target, options);
    if (!detail) return false;
    const host = typeof window !== 'undefined' ? window : null;
    const CustomEventCtor = typeof CustomEvent !== 'undefined' ? CustomEvent : host?.CustomEvent;
    if (!host || typeof host.dispatchEvent !== 'function' || typeof CustomEventCtor !== 'function') {
        console.warn('[codenavi] navigation dropped: no SPA router host', detail.url);
        return false;
    }
    const event = new CustomEventCtor(NAVIGATE_EVENT, { detail, cancelable: true });
    const handled = host.dispatchEvent(event) === false;
    if (!handled) console.warn('[codenavi] navigation dropped: router not mounted', detail.url);
    return handled;
}
