import { api } from './api.mjs';
import { getClientState } from '../state/state.mjs';

/**
 * Shared, bounded problem-catalog cache used by the catalog view, the workspace
 * problem drawer, prev/next/random navigation and the command palette.
 *
 * The backend ignores `pageSize` on GET /problems (fixed 20 per page), so we
 * fetch at most PAGE_CAP pages in one parallel batch and cache the flattened,
 * id-sorted list. The cache is scoped to the active session (domain + user) and
 * expires after CATALOG_TTL_MS; mutations call `invalidateCatalog()` so
 * progress/bookmark changes show up immediately.
 */
const PAGE_CAP = 4;
export const CATALOG_TTL_MS = 30_000;

let cachedCatalogPromise = null;
let cachedCatalogItems = null;
let cachedCatalogKey = null;
let cachedAt = 0;
let catalogVersion = 0;

/** Current cache generation; drawer/list refresh checks use it to detect staleness. */
export function getCatalogVersion() {
    return catalogVersion;
}

/** Drop the shared catalog cache after a mutation (submit/bookmark, etc.). */
export function invalidateCatalog() {
    cachedCatalogPromise = null;
    cachedCatalogItems = null;
    cachedCatalogKey = null;
    cachedAt = 0;
    catalogVersion += 1;
}

/**
 * Update one cached item in place after a confirmed mutation (e.g. bookmark) so
 * every mounted consumer sharing the catalog array sees the new state without
 * triggering a full refetch. No-op when the cache is empty/stale.
 */
export function updateCatalogItem(problemId, patch) {
    if (!Array.isArray(cachedCatalogItems) || !patch || typeof patch !== 'object') return false;
    const item = cachedCatalogItems.find((entry) => Number(entry?.problemId) === Number(problemId));
    if (!item) return false;
    Object.assign(item, patch);
    return true;
}

function sessionKey() {
    const session = getClientState().session;
    const domainId = session?.domainId;
    const userId = session?.user?.id;
    if ((typeof domainId === 'string' || typeof domainId === 'number') && Number.isSafeInteger(Number(userId))) {
        return `${domainId}:${userId}`;
    }
    return 'anonymous';
}

/**
 * Fetch and flatten the whole public catalog. Resolves to the shared sorted
 * array. In-flight callers share one promise; a failed page rejects the whole
 * fetch and clears the cache instead of returning a silently truncated list.
 */
export function fetchAllProblems({ force = false } = {}) {
    const key = sessionKey();
    const expired = cachedCatalogPromise && Date.now() - cachedAt >= CATALOG_TTL_MS;
    const sessionChanged = cachedCatalogKey !== null && cachedCatalogKey !== key;
    const fresh = cachedCatalogPromise && cachedCatalogKey === key && !expired;
    if (!force && fresh) return cachedCatalogPromise;
    if (expired || sessionChanged || (force && cachedCatalogPromise)) catalogVersion += 1;
    cachedCatalogKey = key;
    cachedAt = Date.now();
    cachedCatalogItems = null;
    let promise;
    promise = (async () => {
        const first = await api('/problems?pageSize=200&page=1');
        const all = [...(Array.isArray(first.items) ? first.items : [])];
        const total = Number.isFinite(first.total) ? first.total : all.length;
        const pageSize = Number.isFinite(first.pageSize) && first.pageSize > 0 ? first.pageSize : 20;
        const pages = Math.min(PAGE_CAP, Math.max(1, Math.ceil(total / pageSize)));
        if (pages > 1 && all.length < total) {
            const rest = await Promise.all(
                Array.from({ length: pages - 1 }, (_, i) =>
                    api(`/problems?pageSize=200&page=${i + 2}`),
                ),
            );
            for (const pageData of rest) {
                all.push(...(Array.isArray(pageData.items) ? pageData.items : []));
            }
        }
        all.sort((a, b) => Number(a.problemId) - Number(b.problemId));
        if (cachedCatalogPromise === promise) cachedCatalogItems = all;
        return all;
    })().catch((err) => {
        if (cachedCatalogPromise === promise) {
            cachedCatalogPromise = null;
            cachedCatalogItems = null;
            cachedCatalogKey = null;
            cachedAt = 0;
        }
        throw err;
    });
    cachedCatalogPromise = promise;
    return promise;
}
