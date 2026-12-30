/**
 * Deterministic worker-protocol fault harness (B12).
 *
 * Speaks Spring Boot's real /internal/judging/* HTTP protocol directly with
 * explicit Promise barriers — zero sleeps used as synchronization, and zero
 * external fault-injection flags added to production `go-runner`.
 */
import assert from 'node:assert/strict';

export function createBarrier(label) {
    let resolved = false;
    let resolveFn;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
        resolveFn = resolve;
        rejectFn = reject;
    });
    return {
        label,
        isResolved: () => resolved,
        signal(value) {
            if (!resolved) {
                resolved = true;
                resolveFn(value);
            }
        },
        fail(err) {
            if (!resolved) {
                resolved = true;
                rejectFn(err);
            }
        },
        wait(timeoutMs = 15_000) {
            if (resolved) return promise;
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    reject(new Error(`Missing barrier signal: ${label} (timed out after ${timeoutMs}ms)`));
                }, timeoutMs);
                promise.then(
                    (val) => {
                        clearTimeout(timer);
                        resolve(val);
                    },
                    (err) => {
                        clearTimeout(timer);
                        reject(err);
                    },
                );
            });
        },
    };
}

async function postWorkerJson(origin, token, path, body, timeoutMs = 8_000) {
    const res = await fetch(new URL(path, origin), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
            'content-type': 'application/json',
            'X-CodeNavi-Worker-Token': token,
        },
        body: JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    if (text.trim()) {
        try {
            json = JSON.parse(text);
        } catch {
            json = null;
        }
    }
    return { status: res.status, json, text };
}

/**
 * Runs a single deterministic fault-worker lifecycle against `/internal/judging/*`:
 *   1. heartbeat
 *   2. claim (polls until 200 or abort)
 *   3. fetch lease-bound task input
 *   4. signal `claimedBarrier`
 *   5. if `stall`: wait until `stopSignal` (simulating worker crash before result)
 *      else: wait for `releaseBarrier`, then submit result (`verdict`)
 */
export async function runProtocolFaultWorker({
    springUrl,
    token,
    workerId,
    capabilityKey,
    leaseTtlSeconds = 5,
    stall = false,
    verdict = 'AC',
    claimedBarrier,
    inputFetchedBarrier,
    releaseBarrier,
    completedBarrier,
    abortController = new AbortController(),
    pollIntervalMs = 25,
}) {
    assert.ok(springUrl && token && workerId && capabilityKey, 'protocol fault worker requires springUrl, token, workerId, capabilityKey');
    const origin = new URL(springUrl);
    assert.ok(
        origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && origin.port,
        'protocol fault worker requires explicit loopback HTTP URL',
    );

    const hb = await postWorkerJson(origin, token, '/internal/judging/heartbeat', {
        capabilityKey,
        instanceId: workerId,
        workerId,
        executorVersion: 'fault-harness-v1',
        runtimeDigest: 'sha256:unattested',
        profileDigest: 'sha256:unattested',
        freeSlots: 1,
        totalSlots: 1,
        ttlSeconds: 30,
    });
    assert.equal(hb.status, 200, `fault worker heartbeat failed with HTTP ${hb.status}`);

    let claimed = null;
    while (!abortController.signal.aborted) {
        const res = await postWorkerJson(origin, token, '/internal/judging/claim', {
            workerId,
            capabilityKey,
            executorVersion: 'fault-harness-v1',
            runtimeDigest: 'sha256:unattested',
            maxAllowedPriority: 50,
            leaseTtlSeconds,
        });
        if (res.status === 200 && res.json) {
            claimed = res.json;
            break;
        }
        assert.equal(res.status, 204, `unexpected claim HTTP ${res.status}`);
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    if (!claimed) {
        const err = new Error(`worker ${workerId} aborted before claim`);
        claimedBarrier?.fail(err);
        throw err;
    }

    const inputRes = await postWorkerJson(
        origin,
        token,
        `/internal/judging/v1/tasks/${encodeURIComponent(claimed.taskId)}/input`,
        {
            workerId,
            attempt: claimed.attempt,
            leaseHash: claimed.leaseHash,
        },
    );
    assert.equal(inputRes.status, 200, `lease-bound input fetch failed with HTTP ${inputRes.status}`);
    inputFetchedBarrier?.signal({ ...claimed, input: inputRes.json });

    const claimRecord = {
        taskId: claimed.taskId,
        recordId: claimed.recordId,
        generation: claimed.generation,
        attempt: claimed.attempt,
        leaseHash: claimed.leaseHash,
        revisionId: claimed.jobPayload?.revisionId || inputRes.json?.revisionId || '',
        workerId,
    };
    claimedBarrier?.signal(claimRecord);

    if (stall) {
        // Hold lease until externally stopped; never report result.
        await new Promise((resolve) => {
            if (abortController.signal.aborted) return resolve();
            abortController.signal.addEventListener('abort', resolve, { once: true });
        });
        return { stopped: true, claim: claimRecord };
    }

    if (releaseBarrier) {
        await releaseBarrier.wait();
    }
    if (abortController.signal.aborted) {
        return { stopped: true, claim: claimRecord };
    }

    const resultRes = await postWorkerJson(origin, token, '/internal/judging/result', {
        taskId: claimRecord.taskId,
        attempt: claimRecord.attempt,
        leaseHash: claimRecord.leaseHash,
        generation: claimRecord.generation,
        revisionId: claimRecord.revisionId,
        verdict,
        publicResult: { reasonCode: verdict === 'AC' ? 'ALL_TESTS_MATCH' : 'WRONG_ANSWER', passed: 1, total: 1 },
        privateResult: {},
    });
    completedBarrier?.signal({ status: resultRes.status, body: resultRes.json, claim: claimRecord });
    return { stopped: false, claim: claimRecord, resultStatus: resultRes.status, resultBody: resultRes.json };
}

/**
 * Sends a delayed result for a previously superseded attempt and asserts
 * HTTP 409 STALE_REJECTED (B12 / W3.1).
 */
export async function assertStaleAttemptRejected({ springUrl, token, claim, verdict = 'WA' }) {
    const res = await postWorkerJson(new URL(springUrl), token, '/internal/judging/result', {
        taskId: claim.taskId,
        attempt: claim.attempt,
        leaseHash: claim.leaseHash,
        generation: claim.generation,
        revisionId: claim.revisionId,
        verdict,
        publicResult: {},
        privateResult: {},
    });
    assert.equal(res.status, 409, `stale attempt ${claim.attempt} must be rejected with HTTP 409, got ${res.status}`);
    assert.equal(
        res.json?.error?.code,
        'STALE_REJECTED',
        `expected STALE_REJECTED, got ${JSON.stringify(res.json)}`,
    );
    return res;
}
