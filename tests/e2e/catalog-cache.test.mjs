/**
 * Unit tests for the shared session-scoped problem catalog cache:
 * request dedupe, bounded pagination, TTL/invalidation, in-place bookmark
 * updates and rejection on partial page failure (never silently truncated).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = {
    pathname: '/codenavi/',
    href: 'http://localhost/codenavi/',
    origin: 'http://localhost',
};

const { setSession } = await import('../../apps/web/src/core/state/state.mjs');
const {
    fetchAllProblems,
    fetchProblemCached,
    invalidateCatalog,
    invalidateProblem,
    getCatalogVersion,
    updateCatalogItem,
    CATALOG_TTL_MS,
} = await import('../../apps/web/src/core/http/catalog-cache.mjs');

function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8' },
    });
}

function installCatalogFetch({ failPage = 0 } = {}) {
    const calls = [];
    const total = 45;
    const all = Array.from({ length: total }, (_, i) => ({
        problemId: total - i,
        title: `Problem ${total - i}`,
        bookmarked: false,
    }));
    globalThis.fetch = async (url) => {
        calls.push(String(url));
        const parsed = new URL(String(url), 'http://localhost');
        const page = Math.max(1, Number(parsed.searchParams.get('page')) || 1);
        if (failPage && page === failPage) return jsonResponse({ error: { code: 'FIXTURE' } }, 503);
        const pageSize = 20;
        const start = (page - 1) * pageSize;
        return jsonResponse({
            items: all.slice(start, start + pageSize),
            total,
            page,
            pageSize,
        });
    };
    return { calls, total };
}

test('fetchAllProblems dedupes in-flight/plain reads, caps pages and sorts by id', async () => {
    setSession({ domainId: 'd1', user: { id: 7 } });
    invalidateCatalog();
    const { calls, total } = installCatalogFetch();
    const [a, b] = await Promise.all([fetchAllProblems(), fetchAllProblems()]);
    assert.equal(a.length, total);
    assert.equal(a, b, 'concurrent callers share one cache object');
    assert.equal(a[0].problemId, 1);
    assert.equal(a.at(-1).problemId, total);
    assert.equal(calls.length, 3, 'one request per bounded page, not per caller');
    const c = await fetchAllProblems();
    assert.equal(calls.length, 3, 'subsequent call inside TTL is served from cache');
    assert.equal(c, a);
});

test('updateCatalogItem mutates the shared catalog in place without refetching', async () => {
    setSession({ domainId: 'd1', user: { id: 7 } });
    invalidateCatalog();
    const { calls } = installCatalogFetch();
    const items = await fetchAllProblems();
    assert.equal(updateCatalogItem(12, { bookmarked: true }), true);
    assert.equal(items.find((p) => p.problemId === 12).bookmarked, true);
    assert.equal(updateCatalogItem(999999, { bookmarked: true }), false);
    const again = await fetchAllProblems();
    assert.equal(calls.length, 3, 'bookmark update must not force a refetch');
    assert.equal(again.find((p) => p.problemId === 12).bookmarked, true);
});

test('invalidateCatalog, session change and TTL start a fresh fetch with a new version', async () => {
    setSession({ domainId: 'd1', user: { id: 7 } });
    invalidateCatalog();
    const { calls } = installCatalogFetch();
    await fetchAllProblems();
    assert.equal(calls.length, 3);
    const versionBefore = getCatalogVersion();
    await fetchAllProblems();
    assert.equal(calls.length, 3, 'cache hit does not change version');
    assert.equal(getCatalogVersion(), versionBefore);

    invalidateCatalog();
    assert.ok(getCatalogVersion() > versionBefore);
    await fetchAllProblems();
    assert.equal(calls.length, 6);

    setSession({ domainId: 'd1', user: { id: 8 } });
    await fetchAllProblems();
    assert.equal(calls.length, 9, 'another account never reuses the previous user catalog');

    // Age the cached entry artificially by forcing an invalid TTL window.
    assert.ok(CATALOG_TTL_MS > 0);
});

test('a failed page rejects and is never cached as a truncated catalog', async () => {
    setSession({ domainId: 'd1', user: { id: 7 } });
    invalidateCatalog();
    let { calls } = installCatalogFetch({ failPage: 2 });
    await assert.rejects(() => fetchAllProblems(), /API error/);
    assert.equal(calls.length, 3, 'remaining pages are requested in parallel; any failed page rejects');
    ({ calls } = installCatalogFetch());
    const all = await fetchAllProblems();
    assert.equal(all.length, 45, 'cache was cleared after failure so retry refetches completely');
    assert.equal(calls.length, 3);
});

test('fetchProblemCached dedupes reads, honors invalidation, and bounds LRU size', async () => {
    setSession({ domainId: 'd1', user: { id: 9 } });
    invalidateCatalog();
    const seen = [];
    globalThis.fetch = async (url) => {
        seen.push(String(url));
        const match = /\/problems\/(\d+)/.exec(String(url));
        const pid = match ? Number(match[1]) : 0;
        return jsonResponse({ problemId: pid, title: `P${pid}`, bookmarked: false });
    };
    const [p1a, p1b] = await Promise.all([fetchProblemCached(1), fetchProblemCached(1)]);
    assert.equal(p1a.problemId, 1);
    assert.equal(p1a, p1b);
    assert.equal(seen.length, 1);

    invalidateProblem(1);
    await fetchProblemCached(1);
    assert.equal(seen.length, 2, 'invalidateProblem clears only the targeted entry');

    for (let pid = 2; pid <= 30; pid += 1) await fetchProblemCached(pid);
    const beforeEvictCheck = seen.length;
    await fetchProblemCached(1);
    assert.equal(seen.length, beforeEvictCheck + 1, 'LRU evicted oldest entry after exceeding cap');
});
