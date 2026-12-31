/**
 * Worker-protocol fault injection for the local IDE proof (A29).
 *
 * The retired `-local-engine` checkpoint shim (a Node adapter spawned by the Go
 * runner) is gone: the Go runner executes natively and ignores that flag. Faults are
 * therefore injected at the protocol boundary with explicit Promise barriers from
 * spring-fault-worker.mjs — the same harness spring-web-proof.mjs uses for lease
 * recovery. No sleeps are used as synchronization except the deliberate lease-TTL
 * wait that models a worker whose task deadline expired.
 *
 * Live execution is NOT_RUN without Spring + PG17 + a seeded worker token; run
 * `node infra/scripts/local/spring-web-proof.mjs --ide` on the real stack.
 */
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createBarrier, runProtocolFaultWorker, assertStaleAttemptRejected } from './spring-fault-worker.mjs';

const token = () => {
    assert.ok(process.env.CODENAVI_WORKER_TOKEN, 'CODENAVI_WORKER_TOKEN is required for fault injection');
    return process.env.CODENAVI_WORKER_TOKEN;
};

// A held worker claims one lease and never reports a result. Stopping it bypasses the
// graceful drain exactly like a crashed runner, which is what the faults exercise.
function holdWorker({ spring, fixture, name, ttlSeconds = 5, stall = true }) {
    const claimed = createBarrier(`${name}-claimed`);
    const abort = new AbortController();
    let failure = null;
    const done = runProtocolFaultWorker({
        springUrl: spring,
        token: token(),
        workerId: name,
        capabilityKey: `${fixture.mode}:${fixture.runtimeId}`,
        leaseTtlSeconds: ttlSeconds,
        stall,
        claimedBarrier: claimed,
        abortController: abort,
    }).catch((error) => { failure = error; });
    return {
        claimed,
        async stop() {
            abort.abort();
            await done;
            if (failure) throw failure;
        },
    };
}

// A replacement worker claims the superseded task (attempt N+1, fresh lease), waits
// for the release barrier, then reports AC.
function completionWorker({ spring, fixture, name, ttlSeconds = 30, verdict = 'AC' }) {
    const claimed = createBarrier(`${name}-claimed`);
    const release = createBarrier(`${name}-release`);
    const completed = createBarrier(`${name}-completed`);
    const abort = new AbortController();
    let failure = null;
    const done = runProtocolFaultWorker({
        springUrl: spring,
        token: token(),
        workerId: name,
        capabilityKey: `${fixture.mode}:${fixture.runtimeId}`,
        leaseTtlSeconds: ttlSeconds,
        stall: false,
        verdict,
        claimedBarrier: claimed,
        releaseBarrier: release,
        completedBarrier: completed,
        abortController: abort,
    }).catch((error) => { failure = error; completed.fail(error); });
    return {
        claimed,
        completed,
        release,
        async stop() {
            abort.abort();
            await done;
            if (failure) throw failure;
        },
    };
}

async function cancelThroughUi(page, recordId) {
    const [response] = await Promise.all([
        page.waitForResponse((res) => res.request().method() === 'POST' &&
            new URL(res.url()).pathname.endsWith('/submissions/' + recordId + '/cancel')),
        page.locator('[data-action="cancel"]').click(),
    ]);
    assert.ok(response.ok(), 'cancel failed with HTTP ' + response.status());
}

async function exercise(context, fault) {
    const { spring, fixture, create, verify } = context;
    const holdTtl = 5;
    const held = holdWorker({ spring, fixture, name: 'ide-' + fault + '-hold', ttlSeconds: holdTtl });
    let first;
    let eofMs;
    let stoppedAt;
    try {
        const id = await create(context.page, fixture, 'submit', fixture.reference);
        first = await held.claimed.wait(20_000);
        const claimedAt = performance.now();
        assert.equal(first.recordId, id, 'the held worker must claim the browser submission');
        assert.equal(first.attempt, 1);

        if (fault === 'cancel') {
            await cancelThroughUi(context.page, id);
            await assertStaleAttemptRejected({ springUrl: spring, token: token(), claim: first, verdict: 'WA' });
            await verify(context.page, id, 'canceled');
            return { fault, staleResult: 409, leaseLost: true, browserReload: 'PASS' };
        }
        if (fault === 'deadline') {
            // Model a runner whose per-task deadline expired: the lease is never
            // renewed and no result is reported until Spring expires it.
            await delay(holdTtl * 1000 + 200);
            eofMs = Math.round(performance.now() - claimedAt);
        }
    } finally {
        stoppedAt = performance.now();
        await held.stop();
    }
    const stopMs = Math.round(performance.now() - stoppedAt);
    const next = completionWorker({ spring, fixture, name: 'ide-' + fault + '-next' });
    try {
        const second = await next.claimed.wait(30_000);
        const claimMs = Math.round(performance.now() - stoppedAt);
        assert.equal(second.recordId, first.recordId, 'the replacement must claim the same record');
        assert.equal(second.taskId, first.taskId);
        assert.equal(second.generation, first.generation);
        assert.equal(second.attempt, first.attempt + 1);
        assert.ok(second.leaseHash !== first.leaseHash, 'expected a fresh lease');
        await assertStaleAttemptRejected({ springUrl: spring, token: token(), claim: first });
        next.release.signal(true);
        const completed = await next.completed.wait(15_000);
        assert.equal(completed.status, 200, 'the replacement result must be accepted');
        let visibleMs;
        await verify(context.page, first.recordId, 'AC', () => { visibleMs = Math.round(performance.now() - stoppedAt); });
        const reloadMs = Math.round(performance.now() - stoppedAt);
        return {
            fault, eofMs, stopMs, claimMs, visibleMs, reloadMs, attempts: [first.attempt, second.attempt],
            staleResult: 409, verdict: 'AC',
            ...(context.measurement?.transport === 'http' ? { httpReread: 'PASS' } : { browserReload: 'PASS' }),
        };
    } finally {
        await next.stop();
    }
}

/**
 * Holds one lease per lane until `release(ids)` is called, so a load wave proves
 * concurrency without a child-process choreography.
 */
export async function withLoadWorkers(lanes, startWorker, run) {
    assert.equal(typeof startWorker, 'function', 'load lanes keep the startWorker signature');
    const workers = lanes.map(({ fixture, name }) =>
        completionWorker({ spring: process.env.CODENAVI_SPRING_URL, fixture, name: 'load-' + name }));
    try {
        await run(async (ids) => {
            const claims = await Promise.all(workers.map((worker) => worker.claimed.wait(30_000)));
            assert.deepEqual(claims.map((claim) => claim.recordId), ids);
            assert.equal(new Set(claims.map((claim) => claim.taskId)).size, ids.length);
            assert.equal(new Set(claims.map((claim) => claim.leaseHash)).size, ids.length);
            assert.ok(claims.every((claim) => claim.attempt === 1));
            for (const worker of workers) worker.release.signal(true);
        });
    } finally {
        await Promise.all(workers.map((worker) => worker.stop()));
    }
}

export async function runFaults(context, repeat = 0) {
    const origin = new URL(context.spring);
    assert.ok(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && origin.port);
    token();
    if (!repeat) assert.equal(context.fixture.mode, 'system_design');
    const results = [];
    if (repeat) {
        assert.ok(Number.isInteger(repeat) && repeat >= 30 && repeat <= 100);
        for (let i = 1; i <= repeat; i++) {
            const sample = await exercise(context, 'stop');
            assert.ok(Number.isFinite(sample.visibleMs));
            results.push(sample);
            console.log(JSON.stringify({
                sample: i, mode: context.fixture.mode, runtime: context.fixture.runtimeId, ...sample, ...context.measurement,
            }));
        }
        const summary = {
            mode: context.fixture.mode, runtime: context.fixture.runtimeId, count: results.length,
            leaseSeconds: 5, method: 'nearest-rank', ...context.measurement,
        };
        for (const field of ['stopMs', 'claimMs', 'visibleMs', 'reloadMs']) {
            const sorted = results.map((result) => result[field]).sort((a, b) => a - b);
            const rank = (p) => sorted[Math.ceil(p * sorted.length) - 1];
            summary[field] = { p50: rank(.50), p95: rank(.95), max: sorted.at(-1) };
        }
        console.log(JSON.stringify(summary));
        return results;
    }
    for (const fault of ['stop', 'deadline', 'cancel']) {
        const result = await exercise(context, fault);
        console.log(JSON.stringify(result));
        results.push(result);
    }
    return results;
}
