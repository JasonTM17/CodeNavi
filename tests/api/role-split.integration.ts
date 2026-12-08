/**
 * End-to-end proof of the ADR 0009 process split with the shipped entrypoints:
 * an HTTP-only API process that registers no executor and dispatches nothing, plus a separate
 * `apps/api/src/worker.ts` OS process against the same MongoDB. If the submission finishes, the
 * judging tier did it — there is no other claimant in the topology. The second half kills that tier
 * and proves the web tier degrades to a refused submission rather than an invisible backlog.
 *
 * Trusted local executors only (System Design simulator); no GoJudge, no live sandbox.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { MongoClient } from 'mongodb';
import { createApp } from '../../apps/api/src/app.ts';
import { MongoStore } from '../../apps/api/src/platform/store.ts';

type SplitChild = ChildProcessWithoutNullStreams & { log: string; errLog: string };

function envFor(uri: string, database: string) {
    const env = { ...process.env } as Record<string, string>;
    for (const key of ['CODENAVI_SESSION_SECRET', 'CODENAVI_ENV', 'NODE_ENV', 'CODENAVI_ROLE', 'CODENAVI_WORKER']) delete env[key];
    return {
        ...env,
        CODENAVI_DEV_LOCAL: '1',
        CODENAVI_MONGO_URL: uri,
        CODENAVI_MONGO_DB: database,
        CODENAVI_JUDGE_CONCURRENCY: '1',
        // Shortest legal lease, so the fail-closed half of this test does not wait half a minute.
        CODENAVI_LEASE_MS: '10000',
        HOST: '127.0.0.1',
    };
}

async function startJudgingTier(database: string, uri: string) {
    const child = spawn(process.execPath, ['apps/api/src/worker.ts'], {
        cwd: process.cwd(),
        env: envFor(uri, database),
        stdio: ['ignore', 'pipe', 'pipe'],
    }) as SplitChild;
    child.log = '';
    child.errLog = '';
    child.stdout.on('data', (chunk) => {
        child.log += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
        child.errLog += String(chunk);
    });
    const deadline = Date.now() + 45000;
    while (!child.log.includes('"event":"codenavi.worker.ready"')) {
        if (child.exitCode !== null) assert.fail(`judging tier died during boot: ${child.exitCode}\n${child.log}\n${child.errLog}`);
        assert.ok(Date.now() < deadline, `judging tier never reported ready\n${child.log}\n${child.errLog}`);
        await delay(50);
    }
    return { child, ready: JSON.parse(child.log.split('\n').find((line) => line.includes('codenavi.worker.ready'))!) };
}

test(
    'an HTTP-only API process and a separate judging process complete a real submission over shared Mongo',
    { timeout: 180000 },
    async () => {
        const databaseName = `codenavi_split_${Date.now().toString(36)}`;
        const external = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        let mongod: any;
        let uri = external || '';
        if (!uri) {
            const { MongoMemoryServer } = await import('mongodb-memory-server');
            mongod = await MongoMemoryServer.create({
                binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
                instance: { dbName: databaseName },
            });
            uri = mongod.getUri();
        }

        const client = await MongoClient.connect(uri);
        const store = new MongoStore(client.db(databaseName), client);
        const tier = await startJudgingTier(databaseName, uri);

        const app = createApp({ store, devLocal: true, port: 0, worker: false, judgeRoster: false, seedProblems: true });
        const info = await app.start();
        const origin = info.origin;

        try {
            assert.equal(app.service.listCapabilities().length, 0, 'the HTTP tier must not register an executor it will not claim');
            assert.ok(tier.ready.keys.includes('system_design:sysdesign_sim'), `judging tier capabilities: ${tier.ready.keys}`);

            const sessionRes = await fetch(`${origin}/codenavi/api/v1/session`);
            const session = await sessionRes.json();
            const csrf = session.csrfToken;
            const cookie = sessionRes.headers.get('set-cookie')!.split(';')[0];
            const problem = await (await fetch(`${origin}/codenavi/api/v1/problems/41`, { headers: { cookie } })).json();
            assert.equal(problem.mode, 'system_design');

            const health = await (await fetch(`${origin}/healthz`)).json();
            assert.ok(health.capabilities > 0, 'the API must see the other process through the shared registry');

            const startedAt = Date.now();
            const runRes = await fetch(`${origin}/codenavi/api/v1/runs`, {
                method: 'POST',
                headers: { cookie, 'Content-Type': 'application/json', Origin: origin, 'X-CodeNavi-CSRF': csrf },
                body: JSON.stringify({
                    problemId: 41,
                    revisionId: problem.revisionId,
                    runtimeId: 'sysdesign_sim',
                    source: problem.starterCode.sysdesign_sim,
                    idempotencyKey: `role-split-${startedAt}`,
                }),
            });
            const runBody = await runRes.text();
            assert.equal(runRes.status, 202, `the HTTP-only tier must still accept the run: ${runBody}`);
            const { recordId } = JSON.parse(runBody);

            const deadline = Date.now() + 90000;
            let finished: any = null;
            while (Date.now() < deadline) {
                const current = await (await fetch(`${origin}/codenavi/api/v1/submissions/${recordId}`, { headers: { cookie } })).json();
                if (current.lifecycle === 'finished') {
                    finished = current;
                    break;
                }
                await delay(100);
            }
            const pickupMs = Date.now() - startedAt;
            assert.ok(finished, `cross-process run never finalized after ${pickupMs}ms\n${tier.child.log}\n${tier.child.errLog}`);
            assert.equal(finished.verdict, 'WA', 'the split topology must reproduce the monolith verdict for the starter solution');
            // The in-process sweep bound is the latency the split costs today: a task enqueued
            // between sweeps waits for the reconcile tick before the judging tier claims it.
            assert.ok(pickupMs < 30000, `cross-process pickup took ${pickupMs}ms, beyond the documented reconcile bound`);
            console.log(`CROSS_PROCESS_JUDGE_PASS record=${recordId} latencyMs=${pickupMs}`);

            const registrations = await store.collection('codenavi.executor.capabilities').find({}).toArray();
            assert.ok(registrations.length > 0, 'the shared registry holds no capability from the judging tier');
            const freshest = Math.max(...registrations.map((row: any) => +new Date(row.lastHeartbeatAt)));
            assert.ok(Date.now() - freshest < 30000, 'the judging tier stopped heartbeating its leases');

            // The other half of the contract: when the judging tier dies, the web tier keeps serving
            // the catalog and refuses new work at admission, instead of queueing it invisibly forever.
            tier.child.kill('SIGKILL');
            const leaseGoneBy = Date.now() + 30000;
            let advertised = true;
            while (Date.now() < leaseGoneBy) {
                const caps = await app.service.listSharedCapabilities();
                advertised = caps.some((c: any) => c.mode === 'system_design' && c.runtimeId === 'sysdesign_sim');
                if (!advertised) break;
                await delay(250);
            }
            assert.equal(advertised, false, 'a dead tier kept a usable capability row past its lease');

            const catalogAfter = await fetch(`${origin}/codenavi/api/v1/problems?pageSize=100`, { headers: { cookie } });
            assert.equal(catalogAfter.status, 200, 'losing the judging tier must not take the catalog down');
            assert.equal((await catalogAfter.json()).total, 67);

            const refused = await fetch(`${origin}/codenavi/api/v1/runs`, {
                method: 'POST',
                headers: { cookie, 'Content-Type': 'application/json', Origin: origin, 'X-CodeNavi-CSRF': csrf },
                body: JSON.stringify({
                    problemId: 41,
                    revisionId: problem.revisionId,
                    runtimeId: 'sysdesign_sim',
                    source: problem.starterCode.sysdesign_sim,
                    idempotencyKey: `role-split-dead-${Date.now()}`,
                }),
            });
            assert.equal(refused.status, 503, 'the web tier accepted work nobody can finish');
            assert.equal((await refused.json()).error.code, 'CAPABILITY_UNAVAILABLE');
            console.log('CROSS_PROCESS_FAILCLOSED_PASS capabilityLeaseExpiresWithinMs<=30000');
        } finally {
            tier.child.kill('SIGKILL');
            await app.close();
            await client.close();
            if (mongod) await mongod.stop();
        }
    },
);
