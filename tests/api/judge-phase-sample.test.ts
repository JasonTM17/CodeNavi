import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { JudgingContext } from '../../apps/api/src/contexts/judging/service/judging-context.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const RUNTIME_DIGEST = `sha256:${'a'.repeat(64)}`;
const MANIFEST = {
    contractVersion: 1,
    title: 'Phase sample fixture',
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
 * The `total` phase sample must describe work that actually ran: a fenced-out
 * claim (markRecordRunning found no row) never executed and must not appear, and
 * a rejected cleanup write must not swallow the sample of the attempt it broke.
 * These two paths are not reachable from the HTTP surface, so they are driven
 * with a stub record store against the real executeTask control flow.
 */
function harness({ fenceLost = false, cleanupRejects = false } = {}) {
    const samples = [];
    const record = {
        _id: 'record-1',
        domainId: 'default',
        pid: 1,
        code: 'print(1)\n',
        codenavi: {
            attemptId: 'attempt-1',
            generation: 1,
            revisionId: 'revision-1',
            revisionDigest: DIGEST,
            mode: 'stdin_stdout',
            runtimeId: 'python',
            sequence: 1,
            purpose: 'submit',
        },
    };
    const calls = { confirmCleanup: 0, markCleanupPending: 0 };
    const recordStore = {
        async claimQueuedRecord() {
            return record;
        },
        async renewRecordLease() {
            return { matchedCount: 1 };
        },
        async markRecordRunning() {
            return { modifiedCount: fenceLost ? 0 : 1 };
        },
        async findFencedRecord() {
            return null;
        },
        async markCleanupPending() {
            calls.markCleanupPending += 1;
        },
        async confirmCleanup() {
            calls.confirmCleanup += 1;
            if (cleanupRejects) throw new Error('cleanup store unavailable');
        },
    };
    const revision = {
        _id: 'revision-1',
        digest: DIGEST,
        manifest: MANIFEST,
        certificate: {
            contractVersion: 1,
            manifestDigest: DIGEST,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: 'phase-sample-v1',
                    runtimeDigest: RUNTIME_DIGEST,
                },
            },
        },
    };
    const judge = new JudgingContext(new MemoryStore(), {
        authoring: { revision: async () => revision },
        recordStore,
        config: { worker: false, concurrency: 1 },
        onPhase: (event) => samples.push(event),
    });
    return { judge, record, samples, calls };
}

test('a real attempt emits exactly one total sample even when cleanup write rejects', async () => {
    const { judge, record, samples, calls } = harness({ cleanupRejects: true });
    await judge.registerExecutor('stdin_stdout', 'python', {
        execute: async () => ({ verdict: 'AC', reasonCode: 'PHASE_SAMPLE_TEST', timeMs: 1, memoryKiB: 1 }),
        version: 'phase-sample-v1',
        runtimeDigest: RUNTIME_DIGEST,
        verified: true,
        cancellationSafe: true,
        evidenceRef: 'test:phase-sample',
    });
    try {
        await assert.rejects(
            () => judge.executeTask({ _id: 'task-1', capabilityKey: 'stdin_stdout:python' }),
            /cleanup store unavailable/,
            'the cleanup rejection still propagates to the drain loop',
        );
        assert.equal(calls.confirmCleanup, 1, 'the cleanup write was attempted');
        assert.equal(samples.length, 1, 'the nested finally emitted the sample anyway');
        assert.equal(samples[0].phase, 'total');
        assert.equal(samples[0].mode, 'stdin_stdout');
        assert.equal(samples[0].runtimeId, 'python');
        assert.ok(samples[0].seconds >= 0);
    } finally {
        await judge.destroy();
    }
});

test('a fenced-out claim runs nothing and emits no phase sample', async () => {
    const { judge, samples, calls } = harness({ fenceLost: true });
    await judge.registerExecutor('stdin_stdout', 'python', {
        execute: async () => ({ verdict: 'AC', reasonCode: 'PHASE_SAMPLE_TEST', timeMs: 1, memoryKiB: 1 }),
        version: 'phase-sample-v1',
        runtimeDigest: RUNTIME_DIGEST,
        verified: true,
        cancellationSafe: true,
        evidenceRef: 'test:phase-sample',
    });
    try {
        await judge.executeTask({ _id: 'task-2', capabilityKey: 'stdin_stdout:python' });
        assert.equal(samples.length, 0, 'markRecordRunning lost the fence, so no attempt is timed');
        assert.equal(calls.confirmCleanup, 1, 'cleanup is still confirmed for a fenced-out claim');
    } finally {
        await judge.destroy();
    }
});
