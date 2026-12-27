import { api } from './api.mjs';
import { getClientState } from '../state/state.mjs';

/**
 * Shared, bounded problem-catalog and problem-detail prefetch cache used by the
 * catalog view, workspace problem drawer, prev/next/random navigation and command
 * palette. Supports up to 1,000 published problems (10 pages × 100 items) and
 * caches problem details in a bounded session-scoped LRU so navigation feels
 * instantaneous without serving stale cross-account data.
 */
const PAGE_CAP = 10;
const CATALOG_PAGE_SIZE = 100;
export const CATALOG_TTL_MS = 30_000;
export const PROBLEM_TTL_MS = 15_000;
const PROBLEM_CACHE_MAX = 24;

let cachedCatalogPromise = null;
let cachedCatalogItems = null;
let cachedCatalogKey = null;
let cachedAt = 0;
let catalogVersion = 0;

// Bounded LRU map: `${sessionKey}:${problemId}` -> { promise, data, at }
const problemCache = new Map();

/** Current cache generation; drawer/list refresh checks use it to detect staleness. */
export function getCatalogVersion() {
    return catalogVersion;
}

/** Drop the shared catalog + problem-detail caches after a mutation (submit/bookmark, etc.). */
export function invalidateCatalog() {
    cachedCatalogPromise = null;
    cachedCatalogItems = null;
    cachedCatalogKey = null;
    cachedAt = 0;
    catalogVersion += 1;
    problemCache.clear();
}

/** Invalidate one cached problem detail entry (e.g. after bookmarking or submitting it). */
export function invalidateProblem(problemId) {
    const id = String(Number(problemId));
    for (const key of problemCache.keys()) {
        if (key.endsWith(`:${id}`)) problemCache.delete(key);
    }
}

/**
 * Update one cached item in place after a confirmed mutation (e.g. bookmark) so
 * every mounted consumer sharing the catalog array sees the new state without
 * triggering a full refetch. No-op when the cache is empty/stale.
 */
export function updateCatalogItem(problemId, patch) {
    if (patch && typeof patch === 'object') {
        const detailKey = `${sessionKey()}:${Number(problemId)}`;
        const entry = problemCache.get(detailKey);
        if (entry?.data) Object.assign(entry.data, patch);
    }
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

function trimProblemCache() {
    while (problemCache.size > PROBLEM_CACHE_MAX) {
        const oldest = problemCache.keys().next().value;
        if (oldest === undefined) break;
        problemCache.delete(oldest);
    }
}

/**
 * Fetch and cache a single problem detail (used by hover/focus prefetch and
 * workspace open). Dedupes in-flight reads, clears on failure, and bounds LRU size.
 */
export function fetchProblemCached(problemId, { signal, force = false } = {}) {
    const pid = Number(problemId);
    if (!Number.isSafeInteger(pid) || pid < 1) {
        return Promise.reject(Object.assign(new Error('Invalid problem id'), { code: 'INVALID_PROBLEM_ID' }));
    }
    const key = `${sessionKey()}:${pid}`;
    const existing = problemCache.get(key);
    if (!force && existing && Date.now() - existing.at < PROBLEM_TTL_MS) {
        problemCache.delete(key);
        problemCache.set(key, existing);
        return existing.promise;
    }
    const entry = { at: Date.now(), data: null, promise: null };
    const promise = api(`/problems/${pid}`, undefined, signal ? { signal } : undefined)
        .then((data) => {
            if (problemCache.get(key) === entry) entry.data = data;
            return data;
        })
        .catch((err) => {
            if (problemCache.get(key) === entry) problemCache.delete(key);
            throw err;
        });
    entry.promise = promise;
    problemCache.delete(key);
    problemCache.set(key, entry);
    trimProblemCache();
    return promise;
}

/** Fire-and-forget hover/focus prefetch; never throws unhandled rejections. */
export function prefetchProblem(problemId) {
    fetchProblemCached(problemId).catch(() => {});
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
    if (sessionChanged) problemCache.clear();
    const fresh = cachedCatalogPromise && cachedCatalogKey === key && !expired;
    if (!force && fresh) return cachedCatalogPromise;
    if (expired || sessionChanged || (force && cachedCatalogPromise)) catalogVersion += 1;
    cachedCatalogKey = key;
    cachedAt = Date.now();
    cachedCatalogItems = null;
    let promise;
    promise = (async () => {
        const first = await api(`/problems?pageSize=${CATALOG_PAGE_SIZE}&page=1`);
        const all = [...(Array.isArray(first.items) ? first.items : [])];
        const total = Number.isFinite(first.total) ? first.total : all.length;
        const pageSize = Number.isFinite(first.pageSize) && first.pageSize > 0 ? first.pageSize : 20;
        const pages = Math.min(PAGE_CAP, Math.max(1, Math.ceil(total / pageSize)));
        if (pages > 1 && all.length < total) {
            const rest = await Promise.all(
                Array.from({ length: pages - 1 }, (_, i) =>
                    api(`/problems?pageSize=${CATALOG_PAGE_SIZE}&page=${i + 2}`),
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
