import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { CodeNaviService } from '../../apps/api/src/application/codenavi-service.ts';
import { JudgingContext } from '../../apps/api/src/contexts/judging/service/judging-context.ts';
import { MetricsRegistry } from '../../apps/api/src/platform/observability/metrics.ts';
import { JUDGE_METRIC, JudgeMetrics } from '../../apps/api/src/platform/observability/judge-metrics.ts';

const DIGEST = `sha256:${'a'.repeat(64)}`;

test('reconcile isolates a poisoned queued record so healthy records still enqueue', async () => {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();
    const enqueueCalls: string[] = [];
    try {
        const poisonedId = new ObjectId();
        const healthyId = new ObjectId();
        await service.records.insertOne({
            _id: poisonedId,
            domainId: 'default',
            pid: 1,
            uid: 10,
            codenavi: {
                lifecycle: 'queued',
                generation: 1,
                attemptId: 'poison-1',
                sequence: 0,
                retryCount: 0,
                mode: 'stdin_stdout',
                runtimeId: 'python',
                revisionId: 'missing-rev',
                revisionDigest: DIGEST,
                purpose: 'submit',
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        });
        await service.records.insertOne({
            _id: healthyId,
            domainId: 'default',
            pid: 2,
            uid: 10,
            codenavi: {
                lifecycle: 'queued',
                generation: 1,
                attemptId: 'healthy-1',
                sequence: 0,
                retryCount: 0,
                mode: 'stdin_stdout',
                runtimeId: 'python',
                revisionId: 'good-rev',
                revisionDigest: DIGEST,
                purpose: 'submit',
                createdAt: new Date(),
                updatedAt: new Date(),
            },
        });

        const judging = new JudgingContext(store, {
            authoring: {
                async revision(_d, _p, rid) {
                    if (rid === 'missing-rev') return null;
                    return {
                        _id: 'good-rev',
                        certificate: {
                            runtimes: { python: { executorVersion: 'v1', runtimeDigest: DIGEST } },
                        },
                    };
                },
                async activeRevision() {
                    return null;
                },
            },
            recordStore: {
                async materializeOperation() {},
                async findPendingOperations() { return []; },
                async claimQueuedRecord() { return null; },
                async renewRecordLease() { return { matchedCount: 1, modifiedCount: 1 }; },
                async markRecordRunning() { return { matchedCount: 1, modifiedCount: 1 }; },
                async findFencedRecord() { return null; },
                async finalizeFencedRecord() { return null; },
                async markCleanupPending() {},
                async confirmCleanup() { return { modifiedCount: 0 }; },
                async countCleanupPending() { return 0; },
                async findExpiredLeaseRecords() { return []; },
                async requeueExpiredRecord() { return null; },
                async findRecordById() { return null; },
                async findQueuedRecords() {
                    return service.records.find({ 'codenavi.lifecycle': 'queued' }).toArray();
                },
            },
            config: { worker: false },
        });
        const origEnqueue = judging.enqueue.bind(judging);
        judging.enqueue = async (record: any) => {
            enqueueCalls.push(String(record._id));
            return origEnqueue(record);
        };

        await assert.rejects(judging.reconcile(), /CERTIFICATE_INVALID/, 'first failure is still surfaced after draining healthy items');
        assert.deepEqual(enqueueCalls, [String(poisonedId), String(healthyId)]);
        const tasks = await store.collection('tasks').find({}).toArray();
        assert.equal(tasks.length, 1, 'healthy record was enqueued despite the poisoned sibling');
        assert.equal(String(tasks[0].rid), String(healthyId));
    } finally {
        await service.destroy();
    }
});

test('cleanup_unconfirmed gauge updates when an attempt enters and clears pending cleanup', async () => {
    const store = new MemoryStore();
    const metrics = new MetricsRegistry();
    const judgeMetrics = new JudgeMetrics(metrics);
    const cleanupEvents: Array<{ mode: string; count: number }> = [];
    const recordId = new ObjectId();
    const mode = 'stdin_stdout';
    let cleanupPending = false;
    let shouldFailCleanup = true;

    const judging = new JudgingContext(store, {
        authoring: {
            async revision() {
                return {
                    _id: 'rev-1',
                    digest: DIGEST,
                    manifest: {
                        mode,
                        runtimes: ['python'],
                        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 4096, compileMs: 1000, maxSourceBytes: 4096 },
                        testcases: [{ id: 't1', input: '1', expected: '1', hidden: true }],
                    },
                    certificate: {
                        contractVersion: 1,
                        manifestDigest: DIGEST,
                        runtimes: {
                            python: {
                                executorVersion: 'v1',
                                runtimeDigest: DIGEST,
                                referencePassed: true,
                                mutantsRejected: true,
                                evidenceRef: 'ev-1',
                            },
                        },
                    },
                };
            },
            async activeRevision() { return null; },
        },
        recordStore: {
            async materializeOperation() {},
            async findPendingOperations() { return []; },
            async claimQueuedRecord() {
                return {
                    _id: recordId,
                    domainId: 'default',
                    pid: 1,
                    uid: 2,
                    code: 'print(1)',
                    codenavi: {
                        lifecycle: 'preparing',
                        generation: 1,
                        attemptId: 'att-1',
                        sequence: 1,
                        mode,
                        runtimeId: 'python',
                        revisionId: 'rev-1',
                        revisionDigest: DIGEST,
                        purpose: 'submit',
                    },
                };
            },
            async renewRecordLease() { return { matchedCount: 1, modifiedCount: 1 }; },
            async markRecordRunning() { return { matchedCount: 1, modifiedCount: 1 }; },
            async findFencedRecord() { return null; },
            async finalizeFencedRecord() { return null; },
            async markCleanupPending() { cleanupPending = true; },
            async confirmCleanup() {
                if (!cleanupPending) return { modifiedCount: 0 };
                cleanupPending = false;
                return { modifiedCount: 1 };
            },
            async countCleanupPending() { return cleanupPending ? 1 : 0; },
            async findExpiredLeaseRecords() { return []; },
            async requeueExpiredRecord() { return null; },
            async findRecordById() { return null; },
            async findQueuedRecords() { return []; },
        },
        config: { worker: false },
        onCleanupUnconfirmed: (event) => {
            cleanupEvents.push(event);
            judgeMetrics.setCleanupUnconfirmed(event.mode, event.count);
        },
    });

    await judging.registerExecutor(mode, 'python', {
        version: 'v1',
        runtimeDigest: DIGEST,
        verified: true,
        cancellationSafe: true,
        evidenceRef: 'ev-1',
        async execute() {
            if (shouldFailCleanup) {
                throw Object.assign(new Error('unconfirmed'), { cleanupPending: true });
            }
            return { verdict: 'AC', reason: 'ALL_TESTS_MATCH', timeMs: 1, memoryKiB: 100, passed: 1, total: 1 };
        },
    });

    // Fix digest mismatch cleanly by computing the real digest from the stub manifest.
    const { default: domain } = await import('../../apps/api/src/domain/bridge.ts');
    const manifest = {
        mode,
        runtimes: ['python'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 4096, compileMs: 1000, maxSourceBytes: 4096 },
        testcases: [{ id: 't1', input: '1', expected: '1', hidden: true }],
    };
    const realDigest = domain.digest(manifest);
    const origRevision = (judging as any).authoring.revision;
    (judging as any).authoring.revision = async () => {
        const rev = await origRevision();
        return { ...rev, digest: realDigest, manifest, certificate: { ...rev.certificate, manifestDigest: realDigest } };
    };
    const origClaim = (judging as any).recordStore.claimQueuedRecord;
    (judging as any).recordStore.claimQueuedRecord = async () => {
        const rec = await origClaim();
        return { ...rec, codenavi: { ...rec.codenavi, revisionDigest: realDigest } };
    };

    try {
        await judging.executeTask({ rid: recordId, domainId: 'default', generation: 1 });
        assert.deepEqual(cleanupEvents, [{ mode, count: 1 }]);
        assert.match(metrics.renderPrometheus(), new RegExp(`${JUDGE_METRIC.CLEANUP_UNCONFIRMED}\\{mode="${mode}"\\} 1`));

        shouldFailCleanup = false;
        await judging.executeTask({ rid: recordId, domainId: 'default', generation: 1 });
        assert.deepEqual(cleanupEvents, [{ mode, count: 1 }, { mode, count: 0 }]);
        assert.match(metrics.renderPrometheus(), new RegExp(`${JUDGE_METRIC.CLEANUP_UNCONFIRMED}\\{mode="${mode}"\\} 0`));
    } finally {
        await judging.destroy();
    }
});
