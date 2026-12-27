import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { JudgingContext } from '../../apps/api/src/contexts/judging/service/judging-context.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const RUNTIME_DIGEST = `sha256:${'b'.repeat(64)}`;
const MANIFEST = {
    contractVersion: 1,
    title: 'Lease lost fixture',
    mode: 'stdin_stdout',
    runtimes: ['python'],
    difficulty: 'easy',
    algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
    limits: { maxSourceBytes: 10000 },
    samples: [{ input: '1 2', expected: '3' }],
    testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
};
const DIGEST = domain.digest(MANIFEST);

/**
 * Lease-lost is the third O2 signal with a production emitter. A declined
 * renewal aborts the attempt; the counter must fire exactly once per attempt
 * (one lost lease, not one per heartbeat tick). The heartbeat runs every 2s, so
 * the revision read is held open long enough for a renewal to be attempted.
 */
test('a declined lease renewal reports once with the task route', async () => {
    const events = [];
    const record = {
        _id: 'record-lease',
        domainId: 'default',
        pid: 1,
        code: 'print(1)\n',
        codenavi: {
            attemptId: 'attempt-lease',
            generation: 1,
            revisionId: 'revision-lease',
            revisionDigest: DIGEST,
            mode: 'stdin_stdout',
            runtimeId: 'python',
            sequence: 1,
            purpose: 'submit',
        },
    };
    const recordStore = {
        async claimQueuedRecord() {
            return record;
        },
        async renewRecordLease() {
            // Another worker now owns the record: this renewal is refused.
            return { matchedCount: 0 };
        },
        async markRecordRunning() {
            return { modifiedCount: 1 };
        },
        async findFencedRecord() {
            return null;
        },
        async markCleanupPending() {},
        async confirmCleanup() {},
    };
    const revision = {
        _id: 'revision-lease',
        digest: DIGEST,
        manifest: MANIFEST,
        certificate: {
            contractVersion: 1,
            manifestDigest: DIGEST,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: 'lease-v1',
                    runtimeDigest: RUNTIME_DIGEST,
                },
            },
        },
    };
    const judge = new JudgingContext(new MemoryStore(), {
        authoring: {
            // Hold the attempt open past the first heartbeat so a renewal is tried.
            revision: async () => {
                await delay(3400);
                return revision;
            },
        },
        recordStore,
        config: { worker: false, concurrency: 1, leaseMs: 10000 },
        onLeaseLost: (event) => events.push(event),
    });
    await judge.registerExecutor('stdin_stdout', 'python', {
        execute: async () => ({ verdict: 'AC', reasonCode: 'LEASE_TEST', timeMs: 1, memoryKiB: 1 }),
        version: 'lease-v1',
        runtimeDigest: RUNTIME_DIGEST,
        verified: true,
        cancellationSafe: true,
        evidenceRef: 'test:lease-lost',
    });
    try {
        await judge.executeTask({ _id: 'task-lease', capabilityKey: 'stdin_stdout:python' });
        assert.equal(events.length, 1, 'one lost lease is reported once, not per tick');
        assert.deepEqual(events[0], { mode: 'stdin_stdout', runtimeId: 'python' });
    } finally {
        await judge.destroy();
    }
});
