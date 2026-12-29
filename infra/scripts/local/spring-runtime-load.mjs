import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { practiceCases, readPracticeFixtures } from './spring-web-browser.mjs';
import { runFaults, withLoadWorkers } from './spring-ide-faults.mjs';

const key = f => f.mode + ':' + f.runtimeId;
const requiredKeys = [
    'design_pattern:javascript', 'sql_query:mysql', 'sql_query:postgresql',
    'stdin_stdout:javascript', 'stdin_stdout:python', 'system_design:sysdesign_sim',
];

async function learner(spring) {
    let token;
    const ids = new Set();
    async function request(path, body, expected = 200) {
        const headers = { 'X-CodeNavi-Client': 'native', 'Content-Type': 'application/json' };
        if (token) headers.Authorization = 'Bearer ' + token;
        const response = await fetch(new URL('/codenavi/api/v1' + path, spring), {
            method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
            redirect: 'error', signal: AbortSignal.timeout(12000),
        });
        assert.equal(response.status, expected, path.split('/')[1] + ' HTTP ' + response.status);
        return response.json();
    }
    const session = await request('/auth/register', {
        username: 'load-' + randomUUID().slice(0, 12), password: 'Test1-' + randomUUID(),
    }, 201);
    token = session.token;
    assert.ok(token);
    const read = id => request('/submissions/' + id);
    return {
        read,
        async submit({ problemId, mode, runtimeId, reference }) {
            const body = { problemId, mode, runtimeId, source: reference, idempotencyKey: randomUUID() };
            const result = await request('/submissions', body, 202);
            assert.equal(result.runtimeId, runtimeId);
            assert.equal(result.problemId, problemId);
            assert.ok(result.recordId && !ids.has(result.recordId));
            ids.add(result.recordId);
            return result.recordId;
        },
        async verify(id, fixture, observed) {
            const deadline = performance.now() + 175000;
            for (;;) {
                const record = await read(id);
                if (record.lifecycle === 'finished') {
                    assert.equal(record.verdict, 'AC', key(fixture) + ' verdict ' + record.verdict);
                    assert.equal(record.pid, fixture.problemId);
                    assert.equal(record.runtimeId, fixture.runtimeId);
                    observed?.();
                    assert.deepEqual(await read(id), record);
                    return;
                }
                assert.ok(performance.now() < deadline, 'Settlement timeout ' + key(fixture));
                await delay(200);
            }
        },
        async audit() {
            const rows = await request('/submissions?limit=100');
            assert.equal(rows.length, ids.size);
            const remaining = new Set(ids);
            for (const row of rows) {
                assert.ok(remaining.delete(row.recordId));
                assert.equal(row.lifecycle, 'finished');
                assert.equal(row.verdict, 'AC');
            }
            return ids.size;
        },
    };
}

async function concurrent(lanes, startWorker) {
    // No worker can consume the first wave until every admission has returned.
    const start = performance.now();
    const ids = await Promise.all(lanes.map(({ user, fixture }) => user.submit(fixture)));
    assert.equal(new Set(ids).size, lanes.length);
    const queued = await Promise.all(lanes.map(({ user }, i) => user.read(ids[i])));
    assert.ok(queued.every(row => row.lifecycle !== 'finished'));
    const admittedMs = Math.round(performance.now() - start);
    await withLoadWorkers(lanes, startWorker, async release => {
        for (let wave = 1; wave <= 2; wave++) {
            const begin = wave === 1 ? start : performance.now();
            const batch = wave === 1 ? ids : await Promise.all(lanes.map(l => l.user.submit(l.fixture)));
            await release(batch);
            const allClaimedMs = Math.round(performance.now() - begin);
            const timings = await Promise.all(lanes.map(async ({ user, fixture }, i) => {
                await user.verify(batch[i], fixture);
                return [key(fixture), Math.round(performance.now() - begin)];
            }));
            console.log(JSON.stringify({ wave, width: lanes.length, allClaimedMs, admittedMs: wave === 1 ? admittedMs : undefined,
                completedMs: Object.fromEntries(timings) }));
        }
    });
}

async function recover({ user, fixture, name }, spring, startWorker) {
    const scopedWorker = (mode, runtime, options) => startWorker(mode, runtime,
        { ...options, name: name + '-' + options.name });
    await runFaults({
        spring, fixture, startWorker: scopedWorker, measurement: { transport: 'http' },
        create: () => user.submit(fixture),
        verify: (_, id, verdict, observed) => {
            assert.equal(verdict, 'AC');
            return user.verify(id, fixture, observed);
        },
    }, 30);
}

export async function runRuntimeLoad({ spring, startWorker }) {
    const selectors = ['--ack-only', '--load-only', '--series-only'].filter(flag => process.argv.includes(flag));
    assert.ok(selectors.length <= 1, 'Select only one runtime-load stage');
    const targets = new Set(process.argv.filter(arg => arg.startsWith('--key=')).map(arg => arg.slice(6)));
    assert.ok(!targets.size || selectors.includes('--series-only'), 'Use --key with --series-only');
    const origin = new URL(spring);
    assert.ok(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && origin.port && !origin.username && !origin.password);
    const fixtures = await readPracticeFixtures(undefined, true);
    const [problemId, mode, , path] = practiceCases.find(([, kind]) => kind === 'stdin_stdout');
    const data = JSON.parse(await readFile(new URL('../../../content/problems/' + path, import.meta.url), 'utf8'));
    const reference = data.referenceSolutions.python;
    assert.ok(reference);
    fixtures.push({ problemId, mode, runtimeId: 'python', reference });
    assert.deepEqual(fixtures.map(key).sort(), requiredKeys, 'Expected all six distinct local capabilities');
    if (targets.size) {
        assert.equal(fixtures.filter(f => targets.has(key(f))).length, targets.size, 'Unknown runtime key');
    }
    const lanes = await Promise.all(fixtures.map(async fixture => ({
        user: await learner(spring), fixture, name: key(fixture).replace(':', '-'),
    })));
    const failures = [];
    const stage = async (name, run) => {
        try { await run(); } catch (error) {
            failures.push(name);
            console.error('FAIL', name, error.name, error.message.split('\n')[0].slice(0, 120));
        }
    };
    if (!selectors.length || selectors.includes('--ack-only')) {
        await stage('ack', async () => {
            const { proveLostAck } = await import('./spring-result-ack.mjs');
            const fixture = fixtures.find(f => f.mode === 'system_design');
            const user = await learner(spring);
            const ack = await proveLostAck({ spring, startWorker, fixture, submit: user.submit, read: user.read });
            assert.equal(await user.audit(), 1);
            console.log(JSON.stringify({ ack, history: 1 }));
        });
    }
    if (!selectors.length || selectors.includes('--load-only')) await stage('concurrent', () => concurrent(lanes, startWorker));
    if (!process.argv.includes('--ack-only') && !process.argv.includes('--load-only')) {
        const selected = lanes.filter(lane => !targets.size || targets.has(key(lane.fixture)));
        await Promise.all(selected.map(lane => stage(key(lane.fixture), () => recover(lane, spring, startWorker))));
    }
    for (const { user, fixture } of lanes) {
        await stage('history-' + key(fixture), async () => {
            console.log(JSON.stringify({ history: key(fixture), records: await user.audit() }));
        });
    }
    assert.deepEqual(failures, []);
}
