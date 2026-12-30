import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
    assertStaleAttemptRejected,
    createBarrier,
    runProtocolFaultWorker,
} from '../../infra/scripts/local/spring-fault-worker.mjs';

const ROOT = resolve(import.meta.dirname, '../..');

function createProtocolStubServer() {
    const token = 'synthetic-b12-token-0123456789abcdef';
    const taskId = '01950000-0000-7000-8000-00000000b120';
    const recordId = '01950000-0000-7000-8000-00000000b121';
    const revisionId = '01950000-0000-7000-8000-00000000b122';
    const state = {
        attempt: 0,
        activeLease: null,
        leaseExpired: false,
        finalVerdict: null,
        pointsAwards: 0,
        events: [],
    };

    const server = createServer((req, res) => {
        if (req.headers['x-codenavi-worker-token'] !== token) {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { code: 'WORKER_AUTH_FAILED' } }));
            return;
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
            const send = (status, payload) => {
                res.writeHead(status, { 'content-type': 'application/json' });
                res.end(payload == null ? '' : JSON.stringify(payload));
            };

            if (req.url === '/internal/judging/heartbeat') {
                state.events.push({ event: 'heartbeat', workerId: body.workerId });
                return send(200, { ok: true });
            }
            if (req.url === '/internal/judging/claim') {
                if (state.finalVerdict) return send(204, null);
                if (state.attempt === 0 || state.leaseExpired) {
                    state.attempt += 1;
                    state.leaseExpired = false;
                    state.activeLease = String(state.attempt).repeat(64);
                    state.events.push({ event: 'claim', attempt: state.attempt, workerId: body.workerId });
                    return send(200, {
                        taskId,
                        domainId: 'default',
                        recordId,
                        generation: 1,
                        attempt: state.attempt,
                        priority: 10,
                        leaseHash: state.activeLease,
                        leaseUntil: new Date(Date.now() + 5000).toISOString(),
                        jobPayload: { mode: 'system_design', runtimeId: 'sysdesign_sim', purpose: 'submit', revisionId },
                    });
                }
                return send(204, null);
            }
            if (req.url === `/internal/judging/v1/tasks/${taskId}/input`) {
                if (body.attempt !== state.attempt || body.leaseHash !== state.activeLease || state.leaseExpired) {
                    return send(409, { error: { code: 'STALE_LEASE' } });
                }
                state.events.push({ event: 'input', attempt: body.attempt, workerId: body.workerId });
                return send(200, { sourceCode: '{"nodes":[],"edges":[]}', customInput: null, manifestDigest: '', revisionId });
            }
            if (req.url === '/internal/judging/result') {
                if (state.finalVerdict || body.attempt !== state.attempt || body.leaseHash !== state.activeLease) {
                    state.events.push({ event: 'stale_rejected', attempt: body.attempt });
                    return send(409, { error: { code: 'STALE_REJECTED' } });
                }
                state.finalVerdict = body.verdict;
                state.pointsAwards += 1;
                state.events.push({ event: 'complete', attempt: body.attempt, verdict: body.verdict });
                return send(200, { accepted: true, outcome: 'ACCEPTED', idempotentReplay: false });
            }
            return send(404, { error: { code: 'NOT_FOUND' } });
        });
    });

    return {
        token,
        state,
        async listen() {
            await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
            const { port } = server.address();
            return `http://127.0.0.1:${port}`;
        },
        close: () => new Promise((resolveClose) => server.close(resolveClose)),
    };
}

test('B12: deterministic barrier proves attempt 1 stall, attempt 2 completion, and HTTP 409 STALE_REJECTED', async () => {
    const stub = createProtocolStubServer();
    const springUrl = await stub.listen();
    try {
        const claimed1 = createBarrier('attempt-1-claimed');
        const input1 = createBarrier('attempt-1-input');
        const abort1 = new AbortController();

        const worker1 = runProtocolFaultWorker({
            springUrl,
            token: stub.token,
            workerId: 'fault-w1',
            capabilityKey: 'system_design:sysdesign_sim',
            leaseTtlSeconds: 5,
            stall: true,
            claimedBarrier: claimed1,
            inputFetchedBarrier: input1,
            abortController: abort1,
        });

        await input1.wait(5000);
        const claim1 = await claimed1.wait(5000);
        assert.equal(claim1.attempt, 1);

        // Simulate worker 1 crash + lease expiry deterministically (no sleep as sync)
        abort1.abort();
        await worker1;
        stub.state.leaseExpired = true;

        const claimed2 = createBarrier('attempt-2-claimed');
        const release2 = createBarrier('attempt-2-release');
        const done2 = createBarrier('attempt-2-done');
        const abort2 = new AbortController();

        const worker2 = runProtocolFaultWorker({
            springUrl,
            token: stub.token,
            workerId: 'fault-w2',
            capabilityKey: 'system_design:sysdesign_sim',
            leaseTtlSeconds: 30,
            stall: false,
            verdict: 'AC',
            claimedBarrier: claimed2,
            releaseBarrier: release2,
            completedBarrier: done2,
            abortController: abort2,
        });

        const claim2 = await claimed2.wait(5000);
        assert.equal(claim2.taskId, claim1.taskId);
        assert.equal(claim2.recordId, claim1.recordId);
        assert.equal(claim2.generation, claim1.generation);
        assert.equal(claim2.attempt, 2);
        assert.notEqual(claim2.leaseHash, claim1.leaseHash);

        release2.signal(true);
        const completed = await done2.wait(5000);
        assert.equal(completed.status, 200);
        await worker2;

        // Late result from superseded attempt 1 MUST be rejected with HTTP 409 STALE_REJECTED
        await assertStaleAttemptRejected({
            springUrl,
            token: stub.token,
            claim: claim1,
            verdict: 'WA',
        });

        assert.equal(stub.state.finalVerdict, 'AC');
        assert.equal(stub.state.pointsAwards, 1);
        assert.deepEqual(
            stub.state.events.map((e) => e.event),
            ['heartbeat', 'claim', 'input', 'heartbeat', 'claim', 'input', 'complete', 'stale_rejected'],
        );
    } finally {
        await stub.close();
    }
});

test('B12: missing barrier signal fails explicitly (non-vacuous)', async () => {
    const missing = createBarrier('never-signaled');
    await assert.rejects(() => missing.wait(60), /Missing barrier signal: never-signaled/);
});

test('B12: production go-runner main.go contains no external fault-injection backdoors', () => {
    const goMain = readFileSync(join(ROOT, 'workers/go-runner/cmd/go-runner/main.go'), 'utf8');
    assert.doesNotMatch(goMain, /fault[-_]?inject|stall[-_]?claim|failpoint/i);
});
