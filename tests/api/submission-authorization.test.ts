import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { CodeNaviService } from '../../apps/api/src/application/codenavi-service.ts';
import { STATUS } from '../../apps/api/src/domain/constants.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

function revision() {
    const manifest = {
        contractVersion: 1,
        title: 'Authorization fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        limits: { maxSourceBytes: 10000 },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
    };
    const digest = domain.digest(manifest);
    return {
        _id: 'revision-one',
        domainId: 'one',
        problemId: 7,
        status: 'published',
        manifest,
        digest,
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: 'test-v1',
                    runtimeDigest: `sha256:${'a'.repeat(64)}`,
                },
            },
        },
    };
}

async function ready() {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();
    const rev = revision();
    const coll = (name: string) => {
        const mapped =
            name === 'record'
                ? 'records'
                : name === 'task'
                  ? 'tasks'
                  : name === 'record.history'
                    ? 'record.histories'
                    : name;
        return store.collection(mapped) as any;
    };
    await coll('codenavi.revisions').insertOne(rev);
    await coll('codenavi.publications').insertOne({ domainId: 'one', problemId: 7, revisionId: rev._id });
    service.capabilities.set('stdin_stdout:python', {
        verified: true,
        cancellationSafe: true,
        version: 'test-v1',
        runtimeDigest: `sha256:${'a'.repeat(64)}`,
        evidenceRef: 'unit:fixture',
        execute: async () => ({ verdict: 'AC' }),
    });
    const body = {
        problemId: 7,
        revisionId: rev._id,
        runtimeId: 'python',
        source: 'print(3)',
        idempotencyKey: 'authorization-operation',
    };
    return { service, store, coll, body, rev };
}

test('direct service rejudge requires the rejudge capability and unauthorized staff is rejected before mutation', async () => {
    const { service, coll, body } = await ready();
    const saved = await service.submit('one', 3, 'submit', body);
    const record = coll('record').docs[0];
    record.codenavi.lifecycle = 'finished';
    record.codenavi.verdict = 'AC';

    await assert.rejects(
        () => service.rejudge('one', saved.recordId, 3 as any),
        (error: any) => error?.code === 'PERMISSION_DENIED' && error?.status === 403,
        'a bare uid must not bypass the capability check',
    );
    await assert.rejects(
        () => service.rejudge('one', saved.recordId, { id: 3, permissions: { rejudge: false } }),
        (error: any) => error?.code === 'PERMISSION_DENIED' && error?.status === 403,
    );
    assert.equal(coll('record.history').docs.length, 0);
    assert.equal(record.codenavi.generation, 1);
    assert.equal(coll('task').docs.length, 1);

    const rejudged = await service.rejudge('one', saved.recordId, { id: 99, permissions: { rejudge: true } });
    assert.equal(rejudged.recordId, saved.recordId);
    assert.equal(rejudged.generation, 2);
    assert.equal(coll('record.history').docs.length, 1);
    assert.equal(coll('task').docs.length, 2);
});

test('submit materializes a reservation exactly once on create and replay', async () => {
    const { service, coll, body } = await ready();
    const original = service.materializeOperation;
    let calls = 0;
    service.materializeOperation = async (operation: any) => {
        calls += 1;
        return original(operation);
    };
    try {
        const first = await service.submit('one', 3, 'submit', body);
        assert.equal(calls, 1, 'a new reservation must materialize once');
        const replay = await service.submit('one', 3, 'submit', body);
        assert.equal(replay.recordId, first.recordId);
        assert.equal(calls, 2, 'an idempotent replay materializes once');
        assert.equal(coll('record').docs.length, 1);
        assert.equal(coll('task').docs.length, 1);
    } finally {
        service.materializeOperation = original;
    }
});

test('lost pending-operation insert race adopts the winning reservation without double replay', async () => {
    const { service, coll, body, rev } = await ready();
    const domainId = 'one';
    const uid = 3;
    const purpose = 'submit';
    const fingerprint = domain.digest({ purpose, ...body });
    const keyHash = domain.digest([domainId, uid, purpose, body.idempotencyKey]);
    const winnerRecordId = new ObjectId();
    const now = new Date();
    const winnerOperation = {
        _id: 'winner-operation',
        domainId,
        uid,
        purpose,
        keyHash,
        fingerprint,
        recordId: winnerRecordId,
        pendingRecord: {
            _id: winnerRecordId,
            domainId,
            pid: 7,
            uid,
            lang: 'python',
            code: body.source,
            status: STATUS.STATUS_ACCEPTED,
            score: 0,
            time: 0,
            memory: 0,
            judger: null,
            judgeAt: null,
            rejudged: false,
            codenavi: {
                contractVersion: 1,
                purpose,
                mode: 'stdin_stdout',
                runtimeId: 'python',
                revisionId: rev._id,
                revisionDigest: rev.digest,
                lifecycle: 'finished',
                verdict: 'AC',
                reasonCode: 'TRUSTED_WINNER',
                generation: 1,
                attemptId: 'winner-attempt',
                sequence: 0,
                retryCount: 0,
                createdAt: now,
                updatedAt: now,
                requestFingerprint: fingerprint,
            },
        },
        createdAt: now,
    };

    const original = service.materializeOperation;
    let replayCalls = 0;
    service.materializeOperation = async (operation: any) => {
        replayCalls += 1;
        return original(operation);
    };
    const operations = service.operations as any;
    const originalInsertOne = operations.insertOne.bind(operations);
    operations.insertOne = async (doc: any) => {
        await originalInsertOne(winnerOperation);
        throw Object.assign(new Error('duplicate key'), { code: 11000 });
    };
    try {
        const replay = await service.submit(domainId, uid, purpose, body);
        assert.equal(replay.recordId, String(winnerRecordId), 'the winner reservation is adopted');
        assert.equal(replay.lifecycle, 'finished');
        assert.equal(replayCalls, 1, 'lost race replay must materialize once');
        assert.equal(coll('record').docs.length, 1);
        assert.equal(coll('codenavi.operations').docs.length, 1);
        assert.equal(coll('codenavi.operations').docs[0].pendingRecord, undefined);
    } finally {
        operations.insertOne = originalInsertOne;
        service.materializeOperation = original;
    }
});
