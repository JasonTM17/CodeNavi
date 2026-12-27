/**
 * D2/D5-4 offline proof of the submission idempotency ledger
 * (`codenavi.operations`), the admission lock and the replay path.
 *
 * One case per clause of the response-loss / double-tab matrix:
 *   D2-1 same key + same fingerprint
 *   D2-2 same key + changed source (and changed/absent custom input)
 *   D2-3 same key under a different purpose (run vs submit)
 *   D2-4 same key for a different user or domain
 *   D2-5 concurrent double submit of one key
 *   D2-6 replay after the record is terminal
 *   D2-7 cancel a pending record, then replay the same key
 *
 * Every case asserts the ledger, record and task row counts, not just the
 * HTTP-facing status the controller would project. The harness is the same
 * service-level fixture the other offline API tests use: MemoryStore seeded
 * with a published revision, its publication lease and one verified executor
 * capability, and `worker: false` so nothing drains the queue behind the test.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { CodeNaviService } from '../../apps/api/src/application/codenavi-service.ts';
import { SubmissionRepository } from '../../apps/api/src/contexts/submission/repository/submission-repository.ts';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { STATUS } from '../../apps/api/src/domain/constants.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const RUNTIME_DIGEST = `sha256:${'a'.repeat(64)}`;
const PROBLEM_ID = 7;

function manifest() {
    return {
        contractVersion: 1,
        title: 'Idempotency ledger fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        limits: { maxSourceBytes: 10000 },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
    };
}

function revision(domainId: string) {
    const body = manifest();
    const digest = domain.digest(body);
    return {
        _id: `revision-${domainId}`,
        domainId,
        problemId: PROBLEM_ID,
        status: 'published',
        manifest: body,
        digest,
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: 'test-v1',
                    runtimeDigest: RUNTIME_DIGEST,
                },
            },
        },
    };
}

interface ReadyOptions {
    domains?: string[];
    /** Mirrors the explicit capability custom Run admission requires. */
    customRun?: boolean;
}

async function ready(options: ReadyOptions = {}) {
    const domains = options.domains ?? ['one'];
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();

    const revisions: Record<string, any> = {};
    for (const domainId of domains) {
        const rev = revision(domainId);
        revisions[domainId] = rev;
        await store.collection('codenavi.revisions').insertOne(rev);
        await store.collection('codenavi.publications').insertOne({
            domainId,
            problemId: PROBLEM_ID,
            revisionId: rev._id,
        });
    }

    service.capabilities.set('stdin_stdout:python', {
        verified: true,
        cancellationSafe: true,
        version: 'test-v1',
        runtimeDigest: RUNTIME_DIGEST,
        evidenceRef: 'unit:submission-idempotency',
        ...(options.customRun ? { customRunVerified: true } : {}),
        // Trusted fixture code only; it never evaluates the learner source.
        execute: async () => ({ verdict: 'AC' }),
    });

    const submitBody = (domainId: string, idempotencyKey: string, source = 'print(3)') => ({
        problemId: PROBLEM_ID,
        revisionId: revisions[domainId]._id,
        runtimeId: 'python',
        source,
        idempotencyKey,
    });

    return { store, service, revisions, submitBody };
}

/** MemoryStore rows are private to the fake collection; tests inspect them directly. */
function rows(collection: any): any[] {
    return collection.docs as any[];
}

function counts(service: CodeNaviService) {
    return {
        records: rows(service.records).length,
        tasks: rows(service.queue).length,
        operations: rows(service.operations).length,
        histories: rows(service.histories).length,
    };
}

function assertCounts(service: CodeNaviService, expected: ReturnType<typeof counts>, label: string) {
    assert.deepEqual(counts(service), expected, label);
}

/** The typed 409 the controller projects as IDEMPOTENCY_CONFLICT. */
const isConflict = (error: any) => error?.code === 'IDEMPOTENCY_CONFLICT' && error?.status === 409;

test('D2-1 same key and same fingerprint replay one record, one task, no history and no reward', async () => {
    const { service, submitBody } = await ready();
    const body = submitBody('one', 'key-replay-0001');

    const first = await service.submit('one', 3, 'submit', body);
    assert.equal(first.purpose, 'submit');
    assert.equal(first.lifecycle, 'queued');
    assertCounts(
        service,
        { records: 1, tasks: 1, operations: 1, histories: 0 },
        'a first admission creates exactly one reservation, record and task',
    );

    const replay = await service.submit('one', 3, 'submit', body);
    assert.equal(replay.recordId, first.recordId, 'a replay hands back the original record id');
    assert.equal(replay.lifecycle, first.lifecycle);
    assert.equal(replay.generation, first.generation);
    assertCounts(
        service,
        { records: 1, tasks: 1, operations: 1, histories: 0 },
        'a replay never adds a record, task, ledger row or history',
    );

    const operation = rows(service.operations)[0];
    assert.equal(typeof operation.fingerprint, 'string', 'the ledger stores the request fingerprint');
    assert.equal(operation.readyAt instanceof Date, true, 'the reservation is materialized exactly once');
    assert.equal(
        operation.pendingRecord,
        undefined,
        'the completed reservation keeps no pending record snapshot to materialize again',
    );
    const record = rows(service.records)[0];
    assert.equal(record.code, body.source, 'the replay returns the stored attempt, not a re-submission');
    assert.equal(record.codenavi.requestFingerprint, operation.fingerprint);
    assert.equal(await service.bestStars('one', 3, PROBLEM_ID), 0, 'a queued record has awarded nothing yet');
});

test('D2-2 same key with changed source conflicts and leaves the original record unchanged', async () => {
    const { service, submitBody } = await ready();
    const body = submitBody('one', 'key-conflict-source');
    const first = await service.submit('one', 3, 'submit', body);
    const fingerprintBefore = rows(service.operations)[0].fingerprint;

    await assert.rejects(
        () => service.submit('one', 3, 'submit', { ...body, source: 'print(4)' }),
        isConflict,
        'changed source under the same key must be IDEMPOTENCY_CONFLICT 409',
    );
    assertCounts(
        service,
        { records: 1, tasks: 1, operations: 1, histories: 0 },
        'a rejected conflict mutates neither the ledger nor the records',
    );
    assert.equal(rows(service.operations)[0].fingerprint, fingerprintBefore, 'the winning fingerprint is untouched');
    const record = rows(service.records)[0];
    assert.equal(String(record._id), first.recordId);
    assert.equal(record.code, body.source, 'the original source stays stored');
    assert.equal(record.status, STATUS.STATUS_WAITING, 'the original attempt stays queued');

    const replay = await service.submit('one', 3, 'submit', body);
    assert.equal(replay.recordId, first.recordId, 'the original key still replays after a conflict attempt');
    assertCounts(service, { records: 1, tasks: 1, operations: 1, histories: 0 }, 'the conflict left no residue');
});

test('D2-2b same key with changed or absent custom input conflicts before a second run task exists', async () => {
    const { service, submitBody } = await ready({ customRun: true });
    const body = { ...submitBody('one', 'key-conflict-input'), input: 'stdin-A' };

    const first = await service.submit('one', 3, 'run', body);
    assert.equal(first.runKind, 'custom');
    assert.equal(first.purpose, 'run');
    assertCounts(
        service,
        { records: 1, tasks: 1, operations: 1, histories: 0 },
        'the certified custom run admitted once',
    );

    await assert.rejects(
        () => service.submit('one', 3, 'run', { ...body, input: 'stdin-B' }),
        isConflict,
        'different custom input under the same key must conflict',
    );
    const noInput: any = submitBody('one', 'key-conflict-input');
    await assert.rejects(
        () => service.submit('one', 3, 'run', noInput),
        isConflict,
        'dropping the input also changes the fingerprint and conflicts',
    );
    assertCounts(
        service,
        { records: 1, tasks: 1, operations: 1, histories: 0 },
        'both conflict attempts created no run record or task',
    );
    const record = rows(service.records)[0];
    assert.equal(record.codenavi.customInput, 'stdin-A');
    assert.equal(record.codenavi.customInputDigest, domain.digest('stdin-A'));
});

test('D2-3 the same key under run and submit is two independent ledger rows', async () => {
    const { service, submitBody } = await ready();
    const key = 'key-purpose-shared';

    const submitted = await service.submit('one', 3, 'submit', submitBody('one', key));
    const ran = await service.submit('one', 3, 'run', submitBody('one', key));
    assert.notEqual(ran.recordId, submitted.recordId, 'purpose is part of the ledger scope');
    assert.equal(submitted.purpose, 'submit');
    assert.equal(ran.purpose, 'run');
    assertCounts(
        service,
        { records: 2, tasks: 2, operations: 2, histories: 0 },
        'each purpose owns its own reservation and record',
    );

    const submitReplay = await service.submit('one', 3, 'submit', submitBody('one', key));
    const runReplay = await service.submit('one', 3, 'run', submitBody('one', key));
    assert.equal(submitReplay.recordId, submitted.recordId, 'submit replay never adopts the run record');
    assert.equal(runReplay.recordId, ran.recordId, 'run replay never adopts the submit record');
    assertCounts(
        service,
        { records: 2, tasks: 2, operations: 2, histories: 0 },
        'cross-purpose replay adds nothing',
    );
});

test('D2-4 the ledger is scoped by user and domain, so the same key stays independent', async () => {
    const { service, submitBody } = await ready({ domains: ['one', 'two'] });
    const key = 'key-scope-shared';

    const byUser3 = await service.submit('one', 3, 'submit', submitBody('one', key));
    const byUser4 = await service.submit('one', 4, 'submit', submitBody('one', key));
    const byDomainTwo = await service.submit('two', 3, 'submit', submitBody('two', key));
    assert.equal(new Set([byUser3.recordId, byUser4.recordId, byDomainTwo.recordId]).size, 3);
    assertCounts(
        service,
        { records: 3, tasks: 3, operations: 3, histories: 0 },
        'one key per (domain, user, purpose) is a distinct reservation',
    );

    const replay = await service.submit('one', 3, 'submit', submitBody('one', key));
    assert.equal(
        replay.recordId,
        byUser3.recordId,
        'a replay resolves only the caller-scoped row, never a neighbour user or domain record',
    );
    assertCounts(
        service,
        { records: 3, tasks: 3, operations: 3, histories: 0 },
        'the scoped replay adds nothing',
    );
});

test('D2-5 concurrent double submit of one key admits exactly one record and one recordId', async () => {
    const { service, submitBody } = await ready();
    const body = submitBody('one', 'key-concurrent-1');

    // All callers race the pre-lock read; the admission lock then serializes
    // them and the losers adopt the winner's reservation.
    const replies = await Promise.all(Array.from({ length: 8 }, () => service.submit('one', 3, 'submit', body)));
    assert.equal(new Set(replies.map((reply: any) => reply.recordId)).size, 1, 'every racer gets the winner recordId');
    assert.equal(new Set(replies.map((reply: any) => `${reply.lifecycle}:${reply.generation}`)).size, 1);
    assertCounts(
        service,
        { records: 1, tasks: 1, operations: 1, histories: 0 },
        'the race window inside the admission lock yields exactly one effective submission',
    );
    assert.equal(rows(service.operations)[0].pendingRecord, undefined, 'one materialization, no pending snapshot left');
});

test('D2-6 replay after the record is terminal returns the finished record and never a fresh task', async () => {
    const { service, submitBody } = await ready();
    const body = submitBody('one', 'key-terminal-replay');

    const saved = await service.submit('one', 3, 'submit', body);
    const rid = new ObjectId(saved.recordId);
    const task = await service.queue.findOne({ type: 'codenavi', rid });
    assert.ok(task, 'the admitted submit has exactly one queued task');
    await service.executeTask(task);

    const finished = await service.getRecord('one', saved.recordId, 3);
    assert.equal(finished.codenavi.lifecycle, 'finished');
    assert.equal(finished.codenavi.verdict, 'AC');
    assert.equal(await service.bestStars('one', 3, PROBLEM_ID), 3, 'the accepted submit awards three stars');
    assertCounts(
        service,
        { records: 1, tasks: 1, operations: 1, histories: 0 },
        'judging finalized the original record without a second row',
    );

    // A real worker consumes the task after the attempt; the replay must not
    // rebuild one for the same key.
    await service.queue.deleteMany({ type: 'codenavi' });
    const replay = await service.submit('one', 3, 'submit', body);
    assert.equal(replay.recordId, saved.recordId);
    assert.equal(replay.lifecycle, 'finished', 'the replay reports the terminal state, not a fresh queue entry');
    assert.equal(replay.verdict, 'AC');
    assertCounts(
        service,
        { records: 1, tasks: 0, operations: 1, histories: 0 },
        'a terminal replay enqueues no new task',
    );
    assert.equal(await service.bestStars('one', 3, PROBLEM_ID), 3, 'the replay never double-rewards');
});

test('D2-7 canceling a pending record then replaying the same key returns the canceled record', async () => {
    const { service, submitBody } = await ready();
    const body = submitBody('one', 'key-cancel-replay');

    const saved = await service.submit('one', 3, 'submit', body);
    assertCounts(service, { records: 1, tasks: 1, operations: 1, histories: 0 }, 'the original attempt is queued');

    const canceled = await service.cancel('one', saved.recordId, 3);
    assert.equal(canceled.lifecycle, 'canceled');
    assert.equal(canceled.cleanupPending, false);
    assert.equal(canceled.generation, 2, 'cancel fences the generation forward');
    assertCounts(
        service,
        { records: 1, tasks: 0, operations: 1, histories: 0 },
        'canceling a queued attempt drops its task',
    );

    const replay = await service.submit('one', 3, 'submit', body);
    assert.equal(replay.recordId, saved.recordId, 'the ledger still points at the canceled record');
    assert.equal(replay.lifecycle, 'canceled', 'the documented final state is the canceled attempt');
    assert.equal(replay.generation, canceled.generation);
    assertCounts(
        service,
        { records: 1, tasks: 0, operations: 1, histories: 0 },
        'replaying a canceled key materializes no replacement task',
    );
    assert.equal(await service.queue.countDocuments({ type: 'codenavi', rid: new ObjectId(saved.recordId) }), 0);

    // Documented boundary: the frozen key never revives; only a new key is a
    // new attempt.
    const fresh = await service.submit('one', 3, 'submit', submitBody('one', 'key-after-cancel'));
    assert.notEqual(fresh.recordId, saved.recordId, 'a new key after a cancel is a new record');
    assertCounts(
        service,
        { records: 2, tasks: 1, operations: 2, histories: 0 },
        'the fresh key admits a new record and task',
    );
});

test('D2-7b a cancel racing a replay of the same key never resurrects the attempt or rewards it', async () => {
    const { service, submitBody } = await ready();
    const body = submitBody('one', 'key-cancel-race');

    const saved = await service.submit('one', 3, 'submit', body);
    // Response-loss shape: a second tab replays while the first tab cancels.
    // Interleavings differ, so only order-independent invariants are asserted:
    // the replay always resolves the same record, cancel always wins the
    // lifecycle, and nothing ever executes or awards the canceled attempt.
    const [, replay] = await Promise.all([
        service.cancel('one', saved.recordId, 3),
        service.submit('one', 3, 'submit', body),
    ]);
    assert.equal(replay.recordId, saved.recordId, 'the replay resolves the same record during the race');

    const final = await service.getRecord('one', saved.recordId, 3);
    assert.equal(final.codenavi.lifecycle, 'canceled', 'the cancel always fences the attempt');
    assert.equal(rows(service.records).length, 1, 'the cancel/replay race never creates a second record');
    assert.equal(rows(service.operations).length, 1, 'the ledger keeps one reservation');
    assert.equal(await service.bestStars('one', 3, PROBLEM_ID), 0, 'a canceled attempt is never rewarded');

    // A queue row may survive the interleaving where the replay read the
    // pre-cancel snapshot; claiming it must fail on the fenced generation and
    // still execute nothing.
    for (const task of rows(service.queue)) await service.executeTask(task);
    assert.equal((await service.getRecord('one', saved.recordId, 3)).codenavi.lifecycle, 'canceled');
    assert.equal(await service.bestStars('one', 3, PROBLEM_ID), 0, 'a stale task can never double-reward');
    assert.equal(rows(service.records).length, 1);
});

test('submission index maintenance ignores only absent-index errors and surfaces other drop failures', async () => {
    const indexStore = (dropError: unknown) => {
        const calls: string[] = [];
        const collection = (name: string) => ({
            collectionName: name,
            dropIndex: async (indexName: string) => {
                calls.push(`drop:${indexName}`);
                throw dropError;
            },
            createIndex: async () => {
                calls.push(`create:${name}`);
                return name;
            },
        });
        return { calls, store: { kind: 'memory', collection } as any };
    };

    const unauthorized = indexStore(Object.assign(new Error('not authorized'), { code: 13, codeName: 'Unauthorized' }));
    await assert.rejects(
        new SubmissionRepository(unauthorized.store).createIndexes(),
        (error: any) => error?.code === 13 && error?.codeName === 'Unauthorized',
        'a permission failure must not be mistaken for a missing index',
    );
    assert.ok(
        unauthorized.calls.includes('drop:domainId_1_uid_1_codenavi.createdAt_-1'),
        'the superseded index drop is attempted before creating indexes',
    );
    assert.equal(
        unauthorized.calls.some((call) => call.startsWith('create:')),
        false,
        'index creation must not be reported as successful after a failed drop',
    );

    for (const [code, codeName] of [[26, 'NamespaceNotFound'], [27, 'IndexNotFound'], [26, 'IndexNotFound']]) {
        const absent = indexStore(Object.assign(new Error('absent'), { code, codeName }));
        await new SubmissionRepository(absent.store).createIndexes();
        assert.ok(absent.calls.includes('drop:domainId_1_uid_1_codenavi.createdAt_-1'), `${codeName} must attempt the drop`);
        for (const name of ['records', 'record.histories', 'codenavi.operations', 'codenavi.admission.locks']) {
            assert.ok(absent.calls.includes(`create:${name}`), `${codeName} must still create the ${name} indexes`);
        }
    }
});
