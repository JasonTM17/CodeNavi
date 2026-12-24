/**
 * Real MongoDB + MongoStore + CodeNaviService lifecycle integration.
 * The executor below is trusted test code; it never evaluates job.source.
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { MongoStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { CodeNaviService } from '../../apps/api/src/application/codenavi-service.ts';
import { STATUS } from '../../apps/api/src/domain/constants.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const databaseName = `codenavi_platform_${randomUUID().replaceAll('-', '')}`;
const runtimeDigest = `sha256:${'a'.repeat(64)}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let client: MongoClient;
let db: any;
let store: MongoStore;
let service: CodeNaviService;
let body: any;

const trustedExecute = async (job: any) => ({
    verdict: job.source === 'TRUSTED_MUTANT_MARKER' ? 'WA' : 'AC',
    reasonCode: 'TRUSTED_LIFECYCLE_TEST',
    timeMs: 1,
    memoryKiB: 1,
});

function manifest() {
    return {
        contractVersion: 1,
        title: 'Integration lifecycle fixture',
        statement: { vi: 'Dữ liệu kiểm thử tin cậy.' },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['integration'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 10000, compileMs: 1000, maxSourceBytes: 10000 },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: 'PUBLIC_SAMPLE', expected: 'PUBLIC_EXPECTED' }],
        testcases: [{ id: 'private-1', input: 'HIDDEN_INPUT', expected: 'HIDDEN_EXPECTED', hidden: true }],
        starterCode: { python: 'TRUSTED_STARTER_MARKER' },
        referenceSolutions: { python: 'TRUSTED_REFERENCE_MARKER' },
        mutantSolutions: { python: ['TRUSTED_MUTANT_MARKER'] },
        provenance: { author: 'CodeNavi integration fixture', license: 'CC0-1.0', origin: 'original' },
    };
}

async function until(check: () => Promise<any>, label: string) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
        const result = await check();
        if (result) return result;
        await delay(25);
    }
    assert.fail(`Timed out: ${label}`);
}

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

async function nextTask() {
    const task = await service.queue.findOne({ type: 'codenavi', status: 'pending' });
    assert.ok(task, 'queued task must exist in Mongo');
    return task;
}

describe('Mongo-backed CodeNavi lifecycle (trusted executor only)', { concurrency: false, timeout: 90000 }, () => {
    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        try {
            if (externalMongoUrl) {
                client = await MongoClient.connect(externalMongoUrl);
            } else {
                const { MongoMemoryServer } = await import('mongodb-memory-server');
                mongod = await MongoMemoryServer.create({
                    binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
                    instance: { dbName: databaseName },
                });
                client = await MongoClient.connect(mongod.getUri());
            }
        } catch (error: any) {
            throw new Error(`MONGO_INTEGRATION_BLOCKED: ${error.message}.`, { cause: error });
        }
        db = client.db(databaseName);
        store = new MongoStore(db, client);
        service = new CodeNaviService(store, { worker: false, leaseMs: 10000 });
        await service.initialize();
    }, { timeout: 60000 });

    beforeEach(async () => {
        for (const controller of service.controllers.values()) controller.abort();
        assert.equal(service.controllers.size, 0, 'each trusted test must release its executor');
        for (const name of [
            'problems',
            'bookmarks',
            'records',
            'record.histories',
            'tasks',
            'codenavi.revisions',
            'codenavi.publications',
            'codenavi.operations',
            'codenavi.admission.locks',
            'codenavi.audit',
            'codenavi.contests',
            'codenavi.contest.registrations',
            'codenavi.contest.clarifications',
            'codenavi.user.profiles',
        ]) {
            await db.collection(name).deleteMany({});
        }
        service.capabilities.clear();
        await service.registerExecutor('stdin_stdout', 'python', {
            execute: trustedExecute,
            version: 'trusted-lifecycle-test-v1',
            runtimeDigest,
            verified: true,
            cancellationSafe: true,
            evidenceRef: 'integration:trusted-function-no-source-execution',
        });
        await service.createProblemDoc('school', 3, manifest(), { problemId: 7, hidden: true });
        const draft = await service.createDraft('school', 7, 3, manifest());
        await service.validateDraft('school', 7, draft.revisionId, 3);
        await service.publish('school', 7, draft.revisionId, 3);
        body = {
            problemId: 7,
            revisionId: draft.revisionId,
            runtimeId: 'python',
            source: 'LEARNER_SNAPSHOT_NEVER_EXECUTED',
            idempotencyKey: randomUUID(),
        };
    });

    it('Mongo queue claiming honors priority ordering and never double-claims concurrent workers', async () => {
        const tasks = store.collection('tasks');
        await tasks.insertOne({ _id: new ObjectId(), type: 'codenavi', status: 'pending', rid: new ObjectId(), domainId: databaseName, generation: 1, priority: 0, createdAt: new Date(1000) });
        await tasks.insertOne({ _id: new ObjectId(), type: 'codenavi', status: 'pending', rid: new ObjectId(), domainId: databaseName, generation: 1, priority: 0, createdAt: new Date(2000) });
        const priorityId = new ObjectId();
        await tasks.insertOne({ _id: priorityId, type: 'codenavi', status: 'pending', rid: new ObjectId(), domainId: databaseName, generation: 1, priority: -20, createdAt: new Date(3000) });

        const [first, second] = await Promise.all([
            tasks.findOneAndUpdate(
                { type: 'codenavi', status: 'pending' },
                { $set: { status: 'claimed', claimedAt: new Date() } },
                { returnDocument: 'after', sort: { priority: 1, createdAt: 1 } },
            ),
            tasks.findOneAndUpdate(
                { type: 'codenavi', status: 'pending' },
                { $set: { status: 'claimed', claimedAt: new Date() } },
                { returnDocument: 'after', sort: { priority: 1, createdAt: 1 } },
            ),
        ]);
        assert.ok(first);
        assert.ok(second);
        assert.notEqual(String(first._id), String(second._id));
        assert.equal(String(first.priority === -20 ? first._id : second._id), String(priorityId));
    });



    it('Mongo independent service instances replay the same key to one materialized record', async () => {
        const second = new CodeNaviService(store, { worker: false, leaseMs: 10000 });
        await second.initialize();
        for (const [key, executor] of service.capabilities) second.capabilities.set(key, executor);
        try {
            const [first, replay] = await Promise.all([
                service.submit('school', 3, 'submit', body),
                second.submit('school', 3, 'submit', body),
            ]);
            assert.equal(first.recordId, replay.recordId);
            assert.equal(await service.records.countDocuments({}), 1);
            assert.equal(await service.queue.countDocuments({}), 1);
        } finally {
            await second.destroy();
        }
    });

    it('Mongo admission lock enforces per-user quota across independent service instances', async () => {
        const second = new CodeNaviService(store, { worker: false, leaseMs: 10000 });
        await second.initialize();
        for (const [key, executor] of service.capabilities) second.capabilities.set(key, executor);
        service.config.maxPendingPerUser = 1;
        second.config.maxPendingPerUser = 1;
        try {
            const attempts = await Promise.allSettled([
                service.submit('school', 3, 'submit', { ...body, idempotencyKey: 'mongo-distributed-quota-a' }),
                second.submit('school', 3, 'submit', { ...body, idempotencyKey: 'mongo-distributed-quota-b' }),
            ]);
            assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1, JSON.stringify(attempts.map((result) => result.status === 'rejected' ? result.reason?.code : 'ok')));
            const rejected = attempts.find((result) => result.status === 'rejected') as PromiseRejectedResult;
            assert.equal(rejected.reason?.code, 'USER_QUEUE_QUOTA_EXCEEDED');
            assert.equal(await service.records.countDocuments({}), 1);
        } finally {
            await second.destroy();
        }
    });

    it('validates, publishes, and executes queued tasks into persisted Mongo records', async () => {
        const saved = await service.submit('school', 3, 'submit', body);
        const task = await nextTask();
        await service.executeTask(task);
        const record = await service.records.findOne({ domainId: 'school', _id: new ObjectId(saved.recordId) });
        assert.ok(record);
        assert.equal(record.status, STATUS.STATUS_ACCEPTED);
        assert.equal(record.code, body.source);
        assert.equal(record.codenavi.verdict, 'AC');
        assert.equal(await service.progress('school', 3, 7), 'solved');
        assert.equal(JSON.stringify(domain.publicRecord(record)).includes('HIDDEN_'), false);
    });

    it('unique Mongo reservation serializes 24 concurrent retries to one record/task', async () => {
        const results = await Promise.all(Array.from({ length: 24 }, () => service.submit('school', 3, 'submit', body)));
        assert.equal(new Set(results.map((item) => item.recordId)).size, 1);
        assert.equal(await service.records.countDocuments({}), 1);
        assert.equal(await service.queue.countDocuments({}), 1);
        assert.equal(await service.operations.countDocuments({}), 1);
        await assert.rejects(service.submit('school', 3, 'submit', { ...body, source: 'DIFFERENT_SNAPSHOT' }), { code: 'IDEMPOTENCY_CONFLICT' });
        const stored = await service.records.findOne({ _id: new ObjectId(results[0].recordId) });
        assert.equal(stored.code, body.source);
    });

    it('Mongo finalization CAS accepts one writer and rejects all stale identity fields', async () => {
        const saved = await service.submit('school', 3, 'submit', body);
        const entered = deferred();
        const finish = deferred<any>();
        let identity: any;
        service.capabilities.get('stdin_stdout:python')!.execute = async (job) => {
            identity = { ...job, recordId: new ObjectId(job.recordId) };
            entered.resolve();
            return finish.promise;
        };
        const execution = service.executeTask(await nextTask());
        await entered.promise;
        for (const patch of [{ generation: 99 }, { attemptId: randomUUID() }, { domainId: 'other' }, { leaseToken: 'z'.repeat(64) }]) {
            assert.equal(await service.finalize({ ...identity, ...patch }, 10, { verdict: 'AC' }), false);
        }
        const accepted = await Promise.all(Array.from({ length: 12 }, (_, index) => service.finalize(identity, 10 + index, { verdict: 'AC' })));
        assert.equal(accepted.filter(Boolean).length, 1);
        finish.resolve({ verdict: 'WA' });
        await execution;
        assert.equal((await service.getRecord('school', saved.recordId, 3)).codenavi.verdict, 'AC');
    });

    it('cancel while queued removes the claim, requires no cleanup, and fences the stale task', async () => {
        const saved = await service.submit('school', 3, 'submit', body);
        const task = await nextTask();
        let executed = false;
        service.capabilities.get('stdin_stdout:python')!.execute = async () => {
            executed = true;
            return { verdict: 'AC' };
        };
        const canceled = await service.cancel('school', saved.recordId, 3);
        assert.equal(canceled.lifecycle, 'canceled');
        assert.equal(canceled.cleanupPending, false);
        assert.equal(await service.queue.countDocuments({ rid: new ObjectId(saved.recordId) }), 0);
        await service.executeTask(task);
        assert.equal(executed, false);
        const record = await service.getRecord('school', saved.recordId, 3);
        assert.equal(record.codenavi.lifecycle, 'canceled');
        assert.equal(record.codenavi.cleanupPending, false);
    });

    it('cancel fences late results, propagates abort, confirms cleanup, and rejudges the same record', async () => {
        const saved = await service.submit('school', 3, 'submit', body);
        const entered = deferred();
        const cleanup = deferred();
        let signal!: AbortSignal;
        service.capabilities.get('stdin_stdout:python')!.execute = async (_job, currentSignal) => {
            signal = currentSignal;
            entered.resolve();
            await cleanup.promise;
            return { verdict: 'AC' };
        };
        const execution = service.executeTask(await nextTask());
        await entered.promise;
        const canceled = await service.cancel('school', saved.recordId, 3);
        assert.equal(signal.aborted, true);
        assert.equal(canceled.lifecycle, 'canceled');
        assert.equal(canceled.cleanupPending, true);
        await assert.rejects(service.rejudge('school', saved.recordId, { id: 3, permissions: { rejudge: true } }), { code: 'ATTEMPT_STILL_ACTIVE' });
        cleanup.resolve();
        await execution;
        const old = await service.getRecord('school', saved.recordId, 3);
        assert.equal(old.codenavi.cleanupPending, false);
        service.capabilities.get('stdin_stdout:python')!.execute = trustedExecute;
        const rejudged = await service.rejudge('school', saved.recordId, { id: 3, permissions: { rejudge: true } });
        assert.equal(rejudged.recordId, saved.recordId);
        assert.ok(rejudged.generation > canceled.generation);
        await service.executeTask(await nextTask());
        assert.equal((await service.getRecord('school', saved.recordId, 3)).codenavi.verdict, 'AC');
        assert.equal(await service.histories.countDocuments({ rid: old._id }), 1);
    });

    it('reservation and queue-loss crashes recover from durable snapshots', async () => {
        const original = service.materializeOperation.bind(service);
        service.materializeOperation = async () => {
            throw new Error('TRUSTED_INJECTED_CRASH_AFTER_RESERVATION');
        };
        try {
            await assert.rejects(service.submit('school', 3, 'submit', body));
        } finally {
            service.materializeOperation = original;
        }
        assert.equal(await service.records.countDocuments({}), 0);
        assert.equal(await service.operations.countDocuments({ readyAt: { $exists: false } }), 1);
        await service.reconcile();
        assert.equal(await service.records.countDocuments({}), 1);
        await service.queue.deleteMany({});
        await service.reconcile();
        assert.equal(await service.queue.countDocuments({ type: 'codenavi' }), 1);
        await service.executeTask(await nextTask());
        const replay = await service.submit('school', 3, 'submit', body);
        assert.equal(replay.lifecycle, 'finished');
        assert.equal(await service.records.countDocuments({}), 1);
    });

    it('expired leases are fenced with bounded retries, and unknown cleanup remains blocked', async () => {
        const saved = await service.submit('school', 3, 'submit', body);
        const rid = new ObjectId(saved.recordId);
        await service.queue.deleteMany({});
        await service.records.updateOne(
            { _id: rid },
            {
                $set: {
                    'codenavi.lifecycle': 'running',
                    'codenavi.leaseUntil': new Date(0),
                    'codenavi.leaseHash': domain.tokenHash('t'.repeat(32)),
                    'codenavi.retryCount': 2,
                },
            },
        );
        await service.reconcile();
        let record = await service.getRecord('school', saved.recordId, 3);
        assert.equal(record.codenavi.generation, 2);
        assert.equal(record.codenavi.lifecycle, 'queued');
        service.capabilities.get('stdin_stdout:python')!.execute = async () => {
            throw Object.assign(new Error('TRUSTED_TRANSPORT_LOSS'), { cleanupPending: true });
        };
        await service.executeTask(await nextTask());
        record = await service.getRecord('school', saved.recordId, 3);
        assert.equal(record.codenavi.cleanupPending, true);
        assert.equal(record.codenavi.reasonCode, 'WORKER_CLEANUP_UNCONFIRMED');
        await assert.rejects(service.rejudge('school', saved.recordId, { id: 3, permissions: { rejudge: true } }), { code: 'ATTEMPT_STILL_ACTIVE' });
    });

    it('Mongo contest registration and scoreboard projection are unique and record-derived', async () => {
        await service.problems.updateOne(
            { domainId: 'school', docId: 7 },
            { $set: { hidden: false } },
        );
        const contest = await service.createContest('school', 3, {
            title: 'Mongo integration cup',
            problemIds: [7],
            startAt: new Date(Date.now() - 60000).toISOString(),
            endAt: new Date(Date.now() + 3600000).toISOString(),
            penaltyMinutes: 20,
        });
        const learner = { id: 3, name: 'Mongo Learner', permissions: { submit: true } } as any;
        await Promise.all(Array.from({ length: 12 }, () => service.registerContest('school', contest.contestId, learner)));
        assert.equal(await service.contestRegistrations.countDocuments({ contestId: contest.contestId, uid: 3 }), 1);

        const saved = await service.submit('school', 3, 'submit', body);
        await service.executeTask(await nextTask());
        assert.equal((await service.getRecord('school', saved.recordId, 3)).codenavi.verdict, 'AC');

        const board = await service.contestScoreboard('school', contest.contestId);
        assert.equal(board.participantCount, 1);
        assert.equal(board.rows[0].solved, 1);
        assert.equal(board.rows[0].problems['7'].attempts, 1);
        assert.equal(board.projection.authoritativeRecords, 1);
        assert.equal(board.projection.replaySafe, true);

        const questioner = { id: 4, name: 'Mongo Questioner', permissions: { submit: true } } as any;
        await service.registerContest('school', contest.contestId, questioner);
        await service.touchUser('school', questioner);
        assert.equal(await service.userProfiles.countDocuments({ domainId: 'school', uid: 4 }), 1);
        await assert.rejects(
            service.createClarification('school', contest.contestId, questioner, {
                body: 'Mongo spoofed announcement',
                kind: 'announcement',
            }),
            { code: 'PERMISSION_DENIED' },
        );
        const question = await service.createClarification('school', contest.contestId, questioner, {
            body: 'Mongo clarification question',
        });
        assert.equal(question.kind, 'question');
        const answered = await service.answerClarification('school', contest.contestId, question._id, learner, {
            answer: 'Mongo clarification answer',
        });
        assert.equal(answered.answer, 'Mongo clarification answer');
        await assert.rejects(
            service.answerClarification('school', contest.contestId, question._id, learner, {
                answer: 'Conflicting Mongo answer',
            }),
            { code: 'CLARIFICATION_ALREADY_ANSWERED' },
        );
        const clarifications = await service.listClarifications('school', contest.contestId, questioner);
        assert.equal(clarifications.items.length, 1);
    });

    it('owner/domain privacy and run-only progress survive real Mongo aggregation', async () => {
        const saved = await service.submit('school', 3, 'run', body);
        await service.executeTask(await nextTask());
        assert.equal(await service.progress('school', 3, 7), 'unattempted');
        await assert.rejects(service.getRecord('school', saved.recordId, 4), { code: 'RECORD_NOT_FOUND' });
        await assert.rejects(service.getRecord('other', saved.recordId, 3), { code: 'RECORD_NOT_FOUND' });
        const user = { id: 3, permissions: { viewProblem: true, viewHidden: true } } as any;
        const catalog = await service.catalog('school', user, { progress: 'unattempted' });
        assert.equal(catalog.total, 1);
        assert.equal(catalog.items[0].progress, 'unattempted');
        assert.equal(JSON.stringify(catalog).includes('HIDDEN_'), false);
    });

    after(async () => {
        try {
            await service?.destroy();
        } finally {
            if (db) {
                try {
                    await db.dropDatabase();
                } catch {}
            }
            if (client) await client.close();
            if (mongod) await mongod.stop();
        }
    });
});
