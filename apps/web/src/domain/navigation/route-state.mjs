/**
 * Pure domain helpers for navigation route state (Phase 26).
 *
 * Pure ESM: no DOM globals, no `node:*` modules, no network or storage access.
 * Used by navigation audits to model the URL query, return-target and route-path
 * contracts that the browser router / views implement.
 */

export const DEFAULT_BASE = '/codenavi';

/** Filter query keys written by the catalog filter view (track/mode/difficulty/q/page + more filters). */
export const SHAREABLE_CATALOG_KEYS = Object.freeze([
    'track',
    'topic',
    'mode',
    'difficulty',
    'q',
    'page',
    'progress',
    'runtime',
    'tag',
    'saved',
]);

/** Filter query keys written by the game map view. */
export const SHAREABLE_GAME_KEYS = Object.freeze(['pillar', 'q']);

/** Allowed shareable query keys keyed by normalized app-relative route path. */
export const SHAREABLE_KEYS_BY_ROUTE = Object.freeze({
    '/': SHAREABLE_CATALOG_KEYS,
    '/game': SHAREABLE_GAME_KEYS,
});

const INTERNAL_RETURN_EXACT = Object.freeze([
    '/',
    '/contests',
    '/leaderboard',
    '/author',
    '/history',
    '/account',
    '/game',
]);

const INTERNAL_RETURN_PATTERNS = Object.freeze([
    /^\/problems\/\d+$/,
    /^\/game\/level\/\d+$/,
    /^\/contests\/[a-f0-9-]{36}$/,
]);

/**
 * Normalize a browser pathname to the app-relative route path (mirrors router routePathOf):
 * strips `base` prefix when present, guarantees a leading slash, drops one trailing slash
 * except for the root `/` path.
 */
export function normalizeAppRoutePath(pathname, base = DEFAULT_BASE) {
    const raw = String(pathname || '');
    let route = raw.startsWith(base) ? raw.slice(base.length) : raw;
    if (!route.startsWith('/')) route = `/${route}`;
    if (route.length > 1 && route.endsWith('/')) route = route.slice(0, -1);
    return route;
}

/**
 * Project a query (string, URLSearchParams or plain object) onto the allowed shareable keys.
 * Duplicate keys collapse to their first value (URLSearchParams.get + set semantics); empty values are
 * omitted. Keys outside `allowedKeys` (e.g. token/junk/internal params) are listed in droppedKeys.
 */
export function projectShareableQuery(input, allowedKeys = SHAREABLE_CATALOG_KEYS) {
    const allowed = new Set(allowedKeys);
    const rawParams =
        input instanceof URLSearchParams
            ? new URLSearchParams(input)
            : typeof input === 'string'
              ? new URLSearchParams(input.startsWith('?') ? input.slice(1) : input)
              : new URLSearchParams(
                    Object.entries(input && typeof input === 'object' ? input : {}).flatMap(([k, v]) =>
                        v === undefined || v === null ? [] : [[k, String(v)]],
                    ),
                );

    const firstByKey = new Map();
    for (const [key, value] of rawParams.entries()) {
        if (!firstByKey.has(key)) firstByKey.set(key, value);
    }

    const out = new URLSearchParams();
    for (const key of allowedKeys) {
        if (!firstByKey.has(key)) continue;
        const value = firstByKey.get(key);
        if (value !== '') out.set(key, value);
    }

    const droppedKeys = [...firstByKey.keys()].filter((key) => !allowed.has(key)).sort();
    const search = out.toString();
    return Object.freeze({
        search: search ? `?${search}` : '',
        droppedKeys: Object.freeze(droppedKeys),
        keys: Object.freeze([...out.keys()]),
    });
}

/**
 * Validate an internal `next` return target with the same allowlist contract as postAuthPath():
 * rejects missing values, non-`/`-leading values, protocol-relative `//`, backslashes and
 * paths outside the internal route allowlist. Never throws.
 */
export function evaluateReturnTarget(next, fallback = '/history') {
    if (typeof next !== 'string' || next.length === 0) {
        return Object.freeze({ allowed: false, target: fallback, reason: 'missing' });
    }
    if (!next.startsWith('/')) {
        return Object.freeze({ allowed: false, target: fallback, reason: 'not-root-relative' });
    }
    if (next.startsWith('//')) {
        return Object.freeze({ allowed: false, target: fallback, reason: 'protocol-relative' });
    }
    if (next.includes('\\')) {
        return Object.freeze({ allowed: false, target: fallback, reason: 'backslash' });
    }
    const pathname = next.split(/[?#]/, 1)[0];
    const ok = INTERNAL_RETURN_EXACT.includes(pathname) || INTERNAL_RETURN_PATTERNS.some((re) => re.test(pathname));
    if (!ok) {
        return Object.freeze({ allowed: false, target: fallback, reason: 'not-allowlisted-path' });
    }
    return Object.freeze({ allowed: true, target: next, reason: 'allowlisted' });
}
