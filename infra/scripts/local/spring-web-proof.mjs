import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startWorkerProcess } from './spring-worker-spawn.mjs';
import { runBrowserSmoke, withPracticeBrowser, readPracticeFixtures, createBrowserAttempt, verifyBrowserAttempt } from './spring-web-browser.mjs';
import { assertStaleAttemptRejected, createBarrier, runProtocolFaultWorker } from './spring-fault-worker.mjs';

const spring = process.env.CODENAVI_SPRING_URL;
const worker = process.env.CN_LOCAL_GO_RUNNER;
const sqlPython = process.env.CN_LOCAL_SQL_PYTHON;
assert.ok(process.env.CODENAVI_WORKER_TOKEN && worker && isAbsolute(worker));

// A29: sql_query:<dialect> is served by the Python pull worker, every other judged
// capability by the native Go runner. Both argv shapes live in spring-worker-spawn.
async function startWorker(mode, runtimeId, { name = 'web-' + mode, ttl = 30, deadline, springUrl = spring, slots = 1 } = {}) {
    const spawned = await startWorkerProcess({
        mode, runtimeId, name, springUrl, slots, deadline,
        token: process.env.CODENAVI_WORKER_TOKEN,
        goRunner: worker,
        sqlPython,
        ttlSeconds: ttl,
    });
    return spawned.stop;
}

async function waitForClaim(path, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
        try {
            const claim = JSON.parse(await readFile(path, 'utf8'));
            assert.ok(claim.taskId && claim.recordId && claim.leaseHash);
            return claim;
        } catch (err) {
            if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
        }
        await delay(80);
    }
    throw new Error('Timed out waiting for the worker claim marker');
}

async function recoverLease(page) {
    const fixture = (await readPracticeFixtures()).find(({ mode }) => mode === 'system_design');
    assert.ok(fixture);
    const capabilityKey = fixture.mode + ':' + fixture.runtimeId;
    const token = process.env.CODENAVI_WORKER_TOKEN;

    const firstClaimed = createBarrier('attempt-1-claimed');
    const firstAbort = new AbortController();
    const firstWorker = runProtocolFaultWorker({
        springUrl: spring,
        token,
        workerId: 'web-lease-held',
        capabilityKey,
        leaseTtlSeconds: 5,
        stall: true,
        claimedBarrier: firstClaimed,
        abortController: firstAbort,
    });

    let original;
    let recordId;
    try {
        recordId = await createBrowserAttempt(page, fixture, 'submit', fixture.reference);
        original = await firstClaimed.wait(15_000);
        assert.equal(original.recordId, recordId);
        assert.equal(original.attempt, 1);
    } finally {
        firstAbort.abort();
        await firstWorker.catch(() => {});
    }

    const secondClaimed = createBarrier('attempt-2-claimed');
    const releaseSecond = createBarrier('attempt-2-release');
    const secondDone = createBarrier('attempt-2-completed');
    const secondAbort = new AbortController();
    const secondWorker = runProtocolFaultWorker({
        springUrl: spring,
        token,
        workerId: 'web-lease-replacement',
        capabilityKey,
        leaseTtlSeconds: 30,
        stall: false,
        verdict: 'AC',
        claimedBarrier: secondClaimed,
        releaseBarrier: releaseSecond,
        completedBarrier: secondDone,
        abortController: secondAbort,
    });
    try {
        const changed = await secondClaimed.wait(20_000);
        assert.equal(changed.taskId, original.taskId);
        assert.equal(changed.recordId, original.recordId);
        assert.equal(changed.generation, original.generation);
        assert.equal(changed.attempt, original.attempt + 1);
        assert.ok(changed.leaseHash !== original.leaseHash, 'replacement must have a fresh lease');

        releaseSecond.signal(true);
        const completed = await secondDone.wait(15_000);
        assert.equal(completed.status, 200);

        await assertStaleAttemptRejected({ springUrl: spring, token, claim: original, verdict: 'WA' });
        await verifyBrowserAttempt(page, recordId, 'AC');
        console.log(JSON.stringify({
            stoppedWorker: 'PASS',
            attempts: [original.attempt, changed.attempt],
            sameRecord: true,
            staleResult: 409,
            finalVerdict: 'AC',
            browserReload: 'PASS',
        }));
    } finally {
        secondAbort.abort();
        await secondWorker.catch(() => {});
    }
}

if (process.argv.includes('--runtime-load')) {
    const { runRuntimeLoad } = await import('./spring-runtime-load.mjs');
    await runRuntimeLoad({ spring, startWorker });
} else if (process.argv.includes('--ide')) {
    const { runIde } = await import('./spring-ide-browser.mjs');
    await withPracticeBrowser({ url: spring }, page => runIde({ page, spring, startWorker }));
} else {
    await runBrowserSmoke({ url: spring, startWorker });
    await withPracticeBrowser({ url: spring }, recoverLease);
}
