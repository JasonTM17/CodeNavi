/**
 * Process-role contract for the ADR 0009 split: the HTTP edge and the judging tier are separate
 * deployables built from the same modules. Every assertion here is about a boundary a real
 * deployment depends on — which secrets a tier needs, whether it binds a port, and whether it
 * advertises executors it will not claim.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { JUDGE_DEFAULTS, judgeServiceOptions, readRuntimeConfig } from '../../apps/api/src/bootstrap/config/runtime-config.ts';
import { createJudgeRuntime } from '../../apps/api/src/bootstrap/judge/judge-runtime.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

type WorkerChild = ChildProcessWithoutNullStreams & { log: string; errLog: string };

const secret = 'x'.repeat(32);
const mongo = 'mongodb://127.0.0.1:27017/codenavi-role-test';

function baseEnv(overrides: Record<string, string> = {}) {
    const env = { ...process.env } as Record<string, string>;
    for (const key of ['CODENAVI_MONGO_URL', 'MONGO_URL', 'CODENAVI_DEV_LOCAL', 'CODENAVI_SESSION_SECRET', 'CODENAVI_ENV', 'NODE_ENV', 'PORT', 'CODENAVI_ROLE', 'CODENAVI_WORKER', 'CODENAVI_SEED_PROBLEMS', 'CODENAVI_BOOTSTRAP_ADMIN_PASSWORD']) {
        delete env[key];
    }
    return { ...env, HOST: '127.0.0.1', ...overrides };
}

test('role selection decides HTTP and dispatch independently of the legacy worker switch', () => {
    assert.deepEqual(
        { role: readRuntimeConfig(baseEnv()).role, servesHttp: true, dispatches: true },
        { role: 'all', servesHttp: true, dispatches: true },
    );
    const httpOnly = readRuntimeConfig(baseEnv({ CODENAVI_ROLE: 'http' }));
    assert.equal(httpOnly.servesHttp, true);
    assert.equal(httpOnly.dispatches, false);
    const judging = readRuntimeConfig(baseEnv({ CODENAVI_ROLE: 'worker' }));
    assert.equal(judging.servesHttp, false);
    assert.equal(judging.dispatches, true);
    const legacy = readRuntimeConfig(baseEnv({ CODENAVI_WORKER: '0' }));
    assert.equal(legacy.servesHttp, true);
    assert.equal(legacy.dispatches, false, 'CODENAVI_WORKER=0 keeps working for an unchanged deploy');
    assert.throws(() => readRuntimeConfig(baseEnv({ CODENAVI_ROLE: 'microservice' })), /Invalid CODENAVI_ROLE/);
});

test('production guards follow the tier: the judging process never needs the signing secret', () => {
    const judging = readRuntimeConfig(baseEnv({ CODENAVI_ENV: 'production', CODENAVI_MONGO_URL: mongo, CODENAVI_ROLE: 'worker' }));
    assert.equal(judging.production, true);
    assert.equal(judging.sessionSecret, undefined);
    assert.throws(
        () => readRuntimeConfig(baseEnv({ CODENAVI_ENV: 'production', CODENAVI_MONGO_URL: mongo, CODENAVI_ROLE: 'http' })),
        /Production requires CODENAVI_SESSION_SECRET/,
        'the cookie-issuing tier still fails closed',
    );
    assert.throws(
        () => readRuntimeConfig(baseEnv({ CODENAVI_ENV: 'production', CODENAVI_ROLE: 'worker' })),
        /Production requires CODENAVI_MONGO_URL/,
        'a dispatcher on an in-memory store would claim nothing and say nothing',
    );
    assert.throws(
        () => readRuntimeConfig(baseEnv({ CODENAVI_ENV: 'production', CODENAVI_MONGO_URL: mongo, CODENAVI_ROLE: 'worker', CODENAVI_DEV_LOCAL: '1' })),
        /CODENAVI_DEV_LOCAL is forbidden in production/,
    );
});

test('queue defaults are shared so a split topology does not change scheduling behaviour', () => {
    const fromEnv = readRuntimeConfig(baseEnv({ CODENAVI_ROLE: 'worker' }));
    assert.deepEqual(judgeServiceOptions(fromEnv), { worker: true, ...JUDGE_DEFAULTS });
    const tuned = readRuntimeConfig(baseEnv({ CODENAVI_ROLE: 'worker', CODENAVI_JUDGE_CONCURRENCY: '5', CODENAVI_LEASE_MS: '45000' }));
    assert.deepEqual(judgeServiceOptions(tuned), { worker: true, concurrency: 5, leaseMs: 45000, maxPending: JUDGE_DEFAULTS.maxPending, maxPendingPerUser: JUDGE_DEFAULTS.maxPendingPerUser });
});

test('the web edge refuses to run as the judging tier instead of silently serving HTTP', () => {
    const result = spawnSync(process.execPath, ['apps/api/src/main.ts'], {
        cwd: process.cwd(),
        env: baseEnv({ CODENAVI_ROLE: 'worker' }),
        encoding: 'utf8',
        timeout: 20000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.notEqual(result.status, 0, `worker role booted the HTTP edge\n${output}`);
    assert.match(output, /apps\/api\/src\/worker\.ts/);
});

async function probePort(port: number) {
    return await new Promise<'listening' | 'refused' | 'timeout'>((settle) => {
        const socket = net.connect({ host: '127.0.0.1', port });
        const timer = setTimeout(() => {
            socket.destroy();
            settle('timeout');
        }, 2000);
        socket.once('connect', () => {
            clearTimeout(timer);
            socket.destroy();
            settle('listening');
        });
        socket.once('error', () => {
            clearTimeout(timer);
            socket.destroy();
            settle('refused');
        });
    });
}

async function waitForEvent(child: ChildProcessWithoutNullStreams, event: string, limitMs: number) {
    const deadline = Date.now() + limitMs;
    while (Date.now() < deadline) {
        const line = child.log.split('\n').find((entry) => entry.includes(`"event":"${event}"`));
        if (line) return JSON.parse(line);
        await delay(50);
    }
    child.kill('SIGKILL');
    assert.fail(`worker never reported ${event}\n${child.log}\n${child.errLog}`);
}

test('the judging tier boots headless and advertises only the executors it registered', async () => {
    const probePortNumber = 41883;
    const child = spawn(process.execPath, ['apps/api/src/worker.ts'], {
        cwd: process.cwd(),
        env: baseEnv({ CODENAVI_DEV_LOCAL: '1', PORT: String(probePortNumber) }),
        stdio: ['ignore', 'pipe', 'pipe'],
    }) as WorkerChild;
    child.log = '';
    child.errLog = '';
    child.stdout.on('data', (chunk) => {
        child.log += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
        child.errLog += String(chunk);
    });
    let exited = false;
    child.once('exit', () => {
        exited = true;
    });

    const ready = await waitForEvent(child, 'codenavi.worker.ready', 25000);
    assert.equal(ready.role, 'worker');
    assert.equal(ready.store, 'memory');
    assert.ok(ready.capabilities > 0, 'a dispatcher that advertises nothing would accept work it cannot run');
    assert.ok(ready.keys.includes('system_design:sysdesign_sim'), `system design executor not registered: ${ready.keys}`);

    assert.equal(await probePort(probePortNumber), 'refused', `judging tier bound an HTTP listener\n${child.errLog}`);

    // Load-bearing anchor: every lease timer is unref'd, so a headless dispatcher with no listener
    // would exit the moment it finished booting and the queue would silently stop draining.
    await delay(3000);
    assert.equal(exited, false, 'judging tier exited by itself after booting');

    child.kill('SIGKILL');
    await once(child, 'exit');
});

// Windows cannot deliver SIGTERM to a child process, so the drain contract is proven against the
// runtime the entrypoint uses instead of against a signal the test could not send honestly.
test('the judging runtime stops advertising and releases its roster before it closes', async () => {
    const logs: string[] = [];
    const store = new MemoryStore();
    const runtime = await createJudgeRuntime(store, {
        service: { worker: true, concurrency: 1 },
        roster: { devLocal: true },
        log: (line) => logs.push(line),
    });
    const advertised = runtime.advertise();
    assert.ok(advertised.capabilities > 0);
    assert.equal(advertised.store, 'memory');

    const drain = await runtime.drain('SIGTERM');
    assert.ok(drain.released > 0, 'no roster registration was released');
    assert.deepEqual(runtime.service.listCapabilities(), [], 'a drained dispatcher must advertise nothing');
    assert.equal(JSON.parse(logs[0]).event, 'codenavi.judge.closing');

    const second = await runtime.drain('SIGTERM');
    assert.equal(second.alreadyDrained, true);
    assert.equal(logs.length, 1, 'a repeated signal must not release the roster twice');
    await store.close();
});
