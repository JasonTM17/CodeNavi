import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isDeepStrictEqual } from 'node:util';

const paths = new Set(['heartbeat', 'claim', 'renew', 'result'].map(name => '/internal/judging/' + name));

// Drop the first reply only after the learner's independent GET sees the commit.
// The worker owns retries. The proxy must never synthesize a second result POST.
export async function proveLostAck({ spring, startWorker, fixture, submit, read }) {
    const upstream = new URL(spring);
    assert.ok(upstream.protocol === 'http:' && upstream.hostname === '127.0.0.1' &&
        upstream.port && upstream.href === upstream.origin + '/');
    const token = process.env.CODENAVI_WORKER_TOKEN;
    assert.ok(token);
    const submitted = Promise.withResolvers();
    const replayed = Promise.withResolvers();
    const deadline = AbortSignal.timeout(90_000);
    let failure;
    function fail(message) {
        failure ??= new Error(message);
        replayed.resolve();
    }
    deadline.addEventListener('abort', () => fail('No replay after lost ACK'), { once: true });
    let firstBody;
    let committed;
    let claimed;
    let droppedAt;
    let replayMs;
    let attempts = 0;
    let stopping = false;
    async function relay(req, res) {
        if (req.method !== 'POST' || !paths.has(req.url) || req.headers['x-codenavi-worker-token'] !== token) {
            res.writeHead(403).end();
            return;
        }
        const body = [];
        let size = 0;
        for await (const part of req) {
            size += part.length;
            assert.ok(size <= 128 * 1024, 'Worker request too large');
            body.push(part);
        }
        const bytes = Buffer.concat(body);
        const result = req.url === '/internal/judging/result';
        if (result && stopping) {
            res.writeHead(503).end();
            return;
        }
        const delivery = result ? ++attempts : 0;
        if (result) {
            const payload = JSON.parse(bytes.toString('utf8'));
            assert.ok(claimed && payload.taskId === claimed.taskId &&
                payload.attempt === claimed.attempt && payload.verdict === 'AC', 'Unexpected worker result');
            assert.ok(typeof payload.idempotencyKey === 'string' && payload.idempotencyKey.trim(), 'Missing retry key');
            if (delivery === 1) firstBody = bytes;
            else assert.ok(delivery === 2 && droppedAt && firstBody.equals(bytes), 'Unexpected retry or changed payload');
        }
        const response = await fetch(upstream.origin + req.url, {
            method: 'POST', redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(12_000)]),
            headers: { 'content-type': 'application/json', 'X-CodeNavi-Worker-Token': token },
            body: bytes,
        });
        const data = Buffer.from(await response.arrayBuffer());
        if (req.url === '/internal/judging/claim' && response.status === 200) {
            const task = JSON.parse(data.toString('utf8'));
            assert.ok(!claimed && task.recordId === await submitted.promise, 'Unexpected task claim');
            claimed = { taskId: task.taskId, attempt: task.attempt };
        }
        if (result) {
            assert.equal(response.status, 200, 'Unexpected Spring result status');
            const ack = JSON.parse(data.toString('utf8'));
            if (delivery === 1) {
                assert.ok(ack.outcome === 'ACCEPTED' && ack.idempotentReplay === false, 'First result was not fresh');
                const id = await submitted.promise;
                committed = await read(id);
                assert.ok(committed.recordId === id && committed.lifecycle === 'finished' &&
                    committed.verdict === 'AC' && !res.destroyed, 'Result not visible before dropping ACK');
                droppedAt = performance.now();
                res.destroy();
                return;
            }
            assert.ok((ack.outcome === 'ACCEPTED' && ack.idempotentReplay === true) ||
                ack.outcome === 'IDEMPOTENT_REPLAY', 'Spring failed to recognize the replay');
            replayMs = Math.round(performance.now() - droppedAt);
            res.once('finish', () => replayed.resolve());
        }
        res.writeHead(response.status, { 'content-type': 'application/json' }).end(data);
    }
    const proxy = createServer((req, res) => {
        relay(req, res).catch(error => {
            fail(error instanceof assert.AssertionError ? error.message : 'Lost ACK proxy transport failed');
            res.destroy();
        });
    });
    let stop;
    try {
        proxy.listen(0, '127.0.0.1');
        await once(proxy, 'listening');
        stop = await startWorker(fixture.mode, fixture.runtimeId, {
            name: 'lost-ack', springUrl: 'http://127.0.0.1:' + proxy.address().port,
        });
        const id = await submit(fixture);
        submitted.resolve(id);
        await replayed.promise;
        if (failure) throw failure;
        const stable = await read(id);
        assert.ok(isDeepStrictEqual(committed, stable), 'Persisted result changed after replay');
        if (failure) throw failure;
        assert.equal(attempts, 2);
        return { lostAck: 'PASS', commitVisibleBeforeDrop: true, deliveries: attempts, identicalPayload: true,
            idempotentReplay: true, stableRecord: true, replayMs, verdict: stable.verdict };
    } finally {
        stopping = true;
        submitted.resolve(null);
        try {
            await stop?.();
        } finally {
            proxy.close();
            proxy.closeAllConnections();
        }
    }
}
