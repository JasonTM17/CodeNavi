import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localRequest } from '../../apps/web/src/core/http/spring-local.mjs';
import { applyPolledRecord } from '../../apps/web/src/core/state/state.mjs';
import { fileURLToPath } from 'node:url';
import { startSpringWebProxy } from '../../infra/scripts/local/spring-web-proxy.mjs';

globalThis.location = { origin: 'http://127.0.0.1' };
const id = '00000000-0000-4000-8000-000000000001';
const route = '/submissions/' + id;
const row = { recordId: id, generation: 2, pid: 33, lifecycle: 'running' };

test('local editor exposes both SQL dialects and only public simulation fields', async t => {
    const proxy = await startSpringWebProxy({
        spring: 'http://127.0.0.1:1',
        webRoot: fileURLToPath(new URL('../../apps/web/', import.meta.url)),
    });
    t.after(() => proxy.close());
    const response = await fetch(proxy.url + '/codenavi/local-editor.json');
    assert.equal(response.status, 200);
    const items = await response.json();
    const sql = items.find(item => item.mode === 'sql_query');
    assert.deepEqual(sql.runtimes, ['postgresql', 'mysql']);
    assert.ok(sql.sqlSchema && Object.hasOwn(sql.starterCode, 'mysql'));
    const spec = items.find(item => item.mode === 'system_design').systemDesign;
    assert.ok(spec.allowedComponents.includes('app_server') && spec.starterTopology.nodes.length);
    const privateKey = /^(hiddenWaves|referenceSolutions|mutantSolutions|testcases|privateResult|jobPayload)$/;
    JSON.stringify(items, (key, value) => {
        assert.equal(privateKey.test(key), false, 'private judge field in public data');
        return value;
    });
});

test('Spring summaries advance the IDE and cannot reopen a completed generation', async () => {
    const running = await localRequest(async () => row, route);
    const done = await localRequest(async () => ({ ...row, lifecycle: 'finished', verdict: 'AC' }), route);
    assert.equal(applyPolledRecord(running, id, done).verdict, 'AC');
    assert.equal(applyPolledRecord(done, id, running), done);
    assert.equal(applyPolledRecord(done, id, { ...done, generation: 1, verdict: 'WA' }), done);
});

test('cancel reads back the owner record and filters reload history by problem', async () => {
    const cancelled = { ...row, lifecycle: 'cancelled', generation: 3 };
    const calls = [];
    const request = async (path, body) => {
        calls.push([path, body]);
        if (path === route + '/cancel') return { recordId: id };
        if (path === route) return cancelled;
        return [{ ...row, pid: 1 }, cancelled];
    };
    const result = await localRequest(request, route + '/cancel', {});
    assert.deepEqual(calls, [[route + '/cancel', {}], [route, undefined]]);
    assert.equal(result.lifecycle, 'canceled');
    assert.equal(result.generation, 3);
    const history = await localRequest(request, '/submissions?problemId=33');
    assert.deepEqual(history.items, [result]);
});
