import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const cases = [
    [1, 'stdin_stdout', 'javascript', 'algorithms/01-warehouse-totals/problem.json'],
    [33, 'sql_query', 'postgresql', 'sql/01-paid-orders/manifest.json'],
    [65, 'design_pattern', 'javascript', 'design-patterns/01-factory-method-logistics/problem.json'],
    [80, 'system_design', 'sysdesign_sim', 'system-design/01-viral-blog-launch/problem.json'],
];

const spring = new URL(process.env.CODENAVI_SPRING_URL);
assert.equal(spring.protocol, 'http:');
assert.equal(spring.hostname, '127.0.0.1');
assert.ok(spring.port && spring.pathname === '/' && !spring.username && !spring.password && !spring.search && !spring.hash);
const token = process.env.CN_LOCAL_AUTH_TOKEN;
const worker = process.env.CN_LOCAL_GO_RUNNER;
assert.ok(token && process.env.CODENAVI_WORKER_TOKEN && worker && isAbsolute(worker));
const root = new URL('../../../content/problems/', import.meta.url);
const verifiedRecords = new Map();

async function request(path, body, expected = 200) {
    const response = await fetch(new URL('/codenavi/api/v1' + path, spring), {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer ' + token, 'X-CodeNavi-Client': 'native', 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
        cache: 'no-store',
    });
    const json = await response.json();
    assert.equal(response.status, expected, path + ' returned ' + (json.error?.code ?? response.status));
    return json;
}

async function settle(child, intent, source, problemId, mode, runtimeId, verdict) {
    const path = intent === 'run' ? '/runs' : '/submissions';
    const requestBody = { problemId, mode, runtimeId, source, idempotencyKey: randomUUID() };
    const accepted = await request(path, requestBody, 202);
    assert.ok(accepted.recordId);
    const recordPath = '/submissions/' + accepted.recordId;
    const end = Date.now() + 160000;
    let result;
    while (Date.now() < end) {
        if (child.exitCode !== null || child.signalCode !== null) throw new Error('local worker stopped before settlement');
        result = await request(recordPath);
        if (result.lifecycle === 'finished') break;
        await delay(250);
    }
    assert.equal(result?.lifecycle, 'finished', mode + ' ' + intent + ' did not settle');
    assert.equal(result.verdict, verdict, mode + ' ' + intent);
    const reloaded = await request(recordPath);
    assert.deepEqual(reloaded, result, 're-reading the persisted record must be stable');
    assert.equal(reloaded.pid ?? reloaded.problemId, problemId);
    assert.equal(reloaded.purpose, intent);
    for (const key of ['sourceCode', 'jobPayload', 'leaseHash', 'manifestDigest', 'privateResult']) {
        assert.ok(!Object.hasOwn(reloaded, key), 'public result contains worker data');
    }
    const replay = await request(path, requestBody, 202);
    assert.equal(replay.recordId, accepted.recordId);
    assert.equal(replay.replayed, true);
    assert.ok(!verifiedRecords.has(accepted.recordId), 'separate runs must have separate IDs');
    verifiedRecords.set(accepted.recordId, verdict);
    console.log(JSON.stringify({ mode, runtimeId, intent, verdict, readBack: 'PASS', replay: 'PASS' }));
}

for (const [problemId, mode, runtimeId, relativeManifest] of cases) {
    const manifest = JSON.parse(await readFile(new URL(relativeManifest, root), 'utf8'));
    assert.equal(manifest.mode, mode);
    const reference = manifest.referenceSolutions[runtimeId];
    const mutant = manifest.mutantSolutions[runtimeId][0];
    assert.equal(typeof reference, 'string');
    assert.equal(typeof mutant, 'string');
    const child = spawn(worker, [
        '-node', process.execPath,
        '-local-engine', fileURLToPath(new URL('./spring-judge-engine.mjs', import.meta.url)),
        '-worker-id', 'local-smoke-' + problemId,
        '-capability', mode + ':' + runtimeId,
    ], { stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
    try {
        await once(child, 'spawn');
        await settle(child, 'run', reference, problemId, mode, runtimeId, 'AC');
        await settle(child, 'submit', reference, problemId, mode, runtimeId, 'AC');
        await settle(child, 'submit', mutant, problemId, mode, runtimeId, 'WA');
    } finally {
        if (child.exitCode === null && child.signalCode === null) {
            const done = once(child, 'exit');
            child.kill();
            await done;
        }
    }
}

const history = await request('/submissions?limit=24');
assert.equal(history.length, verifiedRecords.size, 'fixture learner history contains exactly the verified attempts');
for (const record of history) {
    assert.equal(record.lifecycle, 'finished');
    assert.equal(record.verdict, verifiedRecords.get(record.recordId));
    verifiedRecords.delete(record.recordId);
}
assert.equal(verifiedRecords.size, 0);
console.log(JSON.stringify({ history: 'PASS', records: history.length }));
