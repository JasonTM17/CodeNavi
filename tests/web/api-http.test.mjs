import { test } from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.location) {
    globalThis.location = {
        pathname: '/codenavi/',
        href: 'http://127.0.0.1:8080/codenavi/',
        origin: 'http://127.0.0.1:8080',
        search: '',
    };
}

const { api, freshSession, guardedApi, clearEtagCache } = await import('../../apps/web/src/core/http/api.mjs');
const { setSession, getClientState } = await import('../../apps/web/src/core/state/state.mjs');

function resetSession(session = { domainId: 'd1', user: { id: 7, name: 'Learner' }, csrfToken: 'csrf-tok-1' }) {
    const state = getClientState();
    state.sessionInvalid = false;
    state.suppressDraftWrite = false;
    setSession(session);
    clearEtagCache();
}

test('api() supports PUT and DELETE with CSRF header and omits Content-Type on bodyless DELETE', async (t) => {
    resetSession();
    const calls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
        if (init.method === 'DELETE') {
            return new Response(null, { status: 204 });
        }
        return new Response(JSON.stringify({ ok: true, version: 2 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    };
    t.after(() => {
        globalThis.fetch = origFetch;
    });

    const putRes = await api('/learning/drafts/algorithm/1', { code: 'int x;', version: 1 }, { method: 'put' });
    assert.deepEqual(putRes, { ok: true, version: 2 });
    assert.equal(calls[0].url, '/codenavi/api/v1/learning/drafts/algorithm/1');
    assert.equal(calls[0].method, 'PUT');
    assert.equal(calls[0].headers['X-CodeNavi-CSRF'], 'csrf-tok-1');
    assert.equal(calls[0].headers['Content-Type'], 'application/json');
    assert.equal(calls[0].body, JSON.stringify({ code: 'int x;', version: 1 }));

    const delRes = await api('/learning/drafts/algorithm/1', undefined, { method: 'DELETE' });
    assert.equal(delRes, null);
    assert.equal(calls[1].url, '/codenavi/api/v1/learning/drafts/algorithm/1');
    assert.equal(calls[1].method, 'DELETE');
    assert.equal(calls[1].headers['X-CodeNavi-CSRF'], 'csrf-tok-1');
    assert.equal(calls[1].headers['Content-Type'], undefined);
    assert.equal('body' in calls[1] && calls[1].body !== undefined, false);
});

test('api() rejects unsupported HTTP methods with METHOD_NOT_ALLOWED', async () => {
    resetSession();
    await assert.rejects(
        () => api('/learning/drafts/algorithm/1', undefined, { method: 'TRACE' }),
        (err) => err.code === 'METHOD_NOT_ALLOWED',
    );
});

test('api() preserves HTTP 409 JSON conflict payload and Retry-After header', async (t) => {
    resetSession();
    const conflictPayload = {
        error: { code: 'DRAFT_CONFLICT', message: 'Version mismatch' },
        serverVersion: 5,
        serverCode: 'print(42)',
        updatedAt: '2026-12-30T00:00:00Z',
    };
    const origFetch = globalThis.fetch;
    let mode = '409';
    globalThis.fetch = async () => {
        if (mode === '409') {
            return new Response(JSON.stringify(conflictPayload), {
                status: 409,
                headers: {
                    'content-type': 'application/json; charset=utf-8',
                    'Retry-After': '3',
                },
            });
        }
        if (mode === '429') {
            return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), {
                status: 429,
                headers: {
                    'content-type': 'application/json',
                    'Retry-After': '12',
                },
            });
        }
        return new Response('unavailable', {
            status: 503,
            headers: {
                'content-type': 'text/plain',
                'Retry-After': 'Wed, 30 Dec 2026 12:00:00 GMT',
            },
        });
    };
    t.after(() => {
        globalThis.fetch = origFetch;
    });

    await assert.rejects(
        () => api('/learning/drafts/algorithm/1', { code: 'stale', version: 4 }, { method: 'PUT' }),
        (err) => {
            assert.equal(err.code, 'DRAFT_CONFLICT');
            assert.equal(err.status, 409);
            assert.deepEqual(err.body, conflictPayload);
            assert.equal(err.retryAfter, '3');
            return true;
        },
    );

    mode = '429';
    await assert.rejects(
        () => api('/learning/drafts/algorithm/1', { code: 'fast', version: 5 }, { method: 'PUT' }),
        (err) => {
            assert.equal(err.code, 'RATE_LIMITED');
            assert.equal(err.status, 429);
            assert.equal(err.retryAfter, '12');
            return true;
        },
    );

    mode = '503-text';
    await assert.rejects(
        () => api('/learning/drafts/algorithm/1'),
        (err) => {
            assert.equal(err.code, 'HTTP_503');
            assert.equal(err.status, 503);
            assert.equal(err.retryAfter, 'Wed, 30 Dec 2026 12:00:00 GMT');
            return true;
        },
    );
});

test('freshSession() calls canonical /codenavi/api/v1/auth/session and guardedApi() forwards method options', async (t) => {
    resetSession({ domainId: 'd1', user: { id: 7, name: 'Learner' }, csrfToken: 'stale-csrf' });
    const seen = [];
    const origFetch = globalThis.fetch;
    let sessionCalls = 0;
    let putCalls = 0;
    globalThis.fetch = async (url, init) => {
        seen.push({ url: String(url), method: init.method, csrf: init.headers['X-CodeNavi-CSRF'] });
        if (String(url) === '/codenavi/api/v1/auth/session') {
            sessionCalls += 1;
            return new Response(
                JSON.stringify({ domainId: 'd1', user: { id: 7, name: 'Learner' }, csrfToken: `fresh-${sessionCalls}` }),
                { status: 200, headers: { 'content-type': 'application/json' } },
            );
        }
        if (String(url) === '/codenavi/api/v1/learning/drafts/sql/21' && init.method === 'PUT') {
            putCalls += 1;
            if (putCalls === 1) {
                return new Response(JSON.stringify({ error: { code: 'CSRF_INVALID' } }), {
                    status: 403,
                    headers: { 'content-type': 'application/json' },
                });
            }
            return new Response(JSON.stringify({ ok: true, version: 3 }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        throw new Error(`Unexpected request: ${init.method} ${url}`);
    };
    t.after(() => {
        globalThis.fetch = origFetch;
    });

    await freshSession();
    assert.equal(seen[0].url, '/codenavi/api/v1/auth/session');
    assert.equal(seen[0].method, 'GET');

    const res = await guardedApi(null, '/learning/drafts/sql/21', { code: 'SELECT 1;', version: 2 }, { method: 'PUT' });
    assert.deepEqual(res, { ok: true, version: 3 });
    assert.equal(putCalls, 2);
    assert.equal(seen.filter((c) => c.url === '/codenavi/api/v1/auth/session').length, 3);
    assert.equal(seen.at(-1).method, 'PUT');
    assert.equal(seen.at(-1).csrf, 'fresh-3');
});
