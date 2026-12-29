import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPolledRecord } from '../../apps/web/src/core/state/state.mjs';
import { readPracticeFixtures } from '../../infra/scripts/local/spring-web-browser.mjs';

if (!globalThis.location) {
    globalThis.location = { pathname: '/codenavi/', href: 'http://127.0.0.1:8080/codenavi/', origin: 'http://127.0.0.1:8080' };
}
const { api, base } = await import('../../apps/web/src/core/http/api.mjs');

const id = '00000000-0000-4000-8000-000000000001';
const route = '/submissions/' + id;
const row = { recordId: id, generation: 2, sequence: 1, problemId: 33, lifecycle: 'running' };

test('practice fixtures expose SQL dialect and only public fields when projected', async () => {
    const fixtures = await readPracticeFixtures(undefined, true);
    const sqlFixtures = fixtures.filter((item) => item.mode === 'sql_query');
    assert.deepEqual(sqlFixtures.map((item) => item.runtimeId), ['postgresql', 'mysql']);
    const sysdesign = fixtures.find((item) => item.mode === 'system_design');
    assert.ok(sysdesign && typeof sysdesign.reference === 'string' && typeof sysdesign.mutant === 'string');
});

test('Spring summaries advance the IDE and cannot reopen a completed generation', async () => {
    const running = { ...row };
    const done = { ...row, sequence: 3, lifecycle: 'finished', verdict: 'AC' };
    assert.equal(applyPolledRecord(running, id, done).verdict, 'AC');
    assert.equal(applyPolledRecord(done, id, running), done);
    assert.equal(applyPolledRecord(done, id, { ...done, generation: 1, verdict: 'WA' }), done);
});

test('api.mjs talks directly to /codenavi/api/v1/* without spring-local shims', async (t) => {
    const calls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), method: init?.method || 'GET', headers: init?.headers || {} });
        if (String(url).endsWith(route + '/cancel')) {
            return new Response(JSON.stringify({ recordId: id, lifecycle: 'canceled', generation: 3 }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }
        return new Response(JSON.stringify({ ...row, lifecycle: 'finished', verdict: 'AC' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    };
    t.after(() => {
        globalThis.fetch = originalFetch;
    });

    assert.equal(base, '/codenavi');
    const fetched = await api(route);
    assert.equal(fetched.verdict, 'AC');
    const canceled = await api(route + '/cancel', {});
    assert.equal(canceled.lifecycle, 'canceled');
    assert.equal(canceled.generation, 3);
    assert.equal(calls[0].url, '/codenavi/api/v1' + route);
    assert.equal(calls[1].url, '/codenavi/api/v1' + route + '/cancel');
    assert.equal(calls[1].method, 'POST');
});
