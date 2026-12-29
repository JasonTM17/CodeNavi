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
    const read = async id => {
        const row = await request('/submissions/' + id);
        assert.equal(row.recordId, id, 'Spring returned another submission');
        return row;
    };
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

async function concurrent(lanes, startWorker, waves = 2) {
    // No worker can consume the first wave until every admission has returned.
    const start = performance.now();
    const ids = await Promise.all(lanes.map(({ user, fixture }) => user.submit(fixture)));
    assert.equal(new Set(ids).size, lanes.length);
    const queued = await Promise.all(lanes.map(({ user }, i) => user.read(ids[i])));
    assert.ok(queued.every(row => row.lifecycle !== 'finished'));
    const admittedMs = Math.round(performance.now() - start);
    await withLoadWorkers(lanes, startWorker, async release => {
        for (let wave = 1; wave <= waves; wave++) {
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

export function selectRuntimeLoad(fixtures, args) {
    assert.deepEqual(fixtures.map(key).sort(), requiredKeys, 'Expected all six distinct local capabilities');
    const stages = ['--ack-only', '--load-only', '--series-only'];
    const selectors = args.filter(flag => stages.includes(flag));
    assert.ok(selectors.length <= 1, 'Select only one runtime-load stage');
    const [stage] = selectors;
    let waves;
    const targets = new Set();
    for (const arg of args) {
        if (arg === '--runtime-load' || arg === stage) continue;
        if (arg.startsWith('--waves=')) {
            assert.ok(stage === '--load-only' && waves === undefined && /^--waves=([1-9]|[1-9][0-9]|100)$/.test(arg),
                'Use one --waves=1..100 with --load-only');
            waves = Number(arg.slice(8));
            continue;
        }
        assert.ok(arg.startsWith('--key='), 'Unknown runtime-load option');
        assert.equal(stage, '--series-only', 'Use --key with --series-only');
        const target = arg.slice(6);
        assert.ok(requiredKeys.includes(target), 'Unknown runtime key');
        assert.ok(!targets.has(target), 'Duplicate runtime key');
        targets.add(target);
    }
    return {
        ack: !stage || stage === '--ack-only',
        load: !stage || stage === '--load-only',
        ...(waves === undefined ? {} : { waves }),
        series: !stage || stage === '--series-only',
        active: stage === '--ack-only' ? [] : fixtures.filter(f => !targets.size || targets.has(key(f))),
    };
}

export async function runRuntimeLoad({ spring, startWorker }) {
    const origin = new URL(spring);
    assert.ok(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && origin.port && !origin.username && !origin.password);
    const fixtures = await readPracticeFixtures(undefined, true);
    const [problemId, mode, , path] = practiceCases.find(([, kind]) => kind === 'stdin_stdout');
    const data = JSON.parse(await readFile(new URL('../../../content/problems/' + path, import.meta.url), 'utf8'));
    const reference = data.referenceSolutions.python;
    assert.ok(reference);
    fixtures.push({ problemId, mode, runtimeId: 'python', reference });
    const plan = selectRuntimeLoad(fixtures, process.argv.slice(2));
    const lanes = await Promise.all(plan.active.map(async fixture => ({
        user: await learner(spring), fixture, name: key(fixture).replace(':', '-'),
    })));
    const failures = [];
    const stage = async (name, run) => {
        try { await run(); } catch (error) {
            failures.push(name);
            console.error('FAIL', name, error.name, error.message.split('\n')[0].slice(0, 120));
        }
    };
    if (plan.ack) {
        await stage('ack', async () => {
            const { proveLostAck } = await import('./spring-result-ack.mjs');
            const fixture = fixtures.find(f => f.mode === 'system_design');
            const user = await learner(spring);
            const ack = await proveLostAck({ spring, startWorker, fixture, submit: user.submit, read: user.read });
            assert.equal(await user.audit(), 1);
            console.log(JSON.stringify({ ack, history: 1 }));
        });
    }
    if (plan.load) await stage('concurrent', () => concurrent(lanes, startWorker, plan.waves));
    if (plan.series) {
        await Promise.all(lanes.map(lane => stage(key(lane.fixture), () => recover(lane, spring, startWorker))));
    }
    for (const { user, fixture } of lanes) {
        await stage('history-' + key(fixture), async () => {
            console.log(JSON.stringify({ history: key(fixture), records: await user.audit() }));
        });
    }
    assert.deepEqual(failures, []);
}
