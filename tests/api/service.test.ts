import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { CodeNaviService } from '../../apps/api/src/application/codenavi-service.ts';
import { STATUS } from '../../apps/api/src/domain/constants.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');
const { systemDesignManifest, designPatternManifest } = require('./domain.test.cjs');

async function setup() {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, { worker: false });
    await service.initialize();
    const coll = (name: string) => {
        const mapped = name === 'record' ? 'records' : name === 'task' ? 'tasks' : name === 'record.history' ? 'record.histories' : name;
        return store.collection(mapped) as any;
    };
    return { service, store, coll };
}

function revision() {
    const manifest = {
        contractVersion: 1,
        title: 'Tổng',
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
            runtimes: { python: { referencePassed: true, mutantsRejected: true, executorVersion: 'test-v1', runtimeDigest: `sha256:${'a'.repeat(64)}` } },
        },
    };
}

async function ready() {
    const { service, store, coll } = await setup();
    const rev = revision();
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
    const body = { problemId: 7, revisionId: rev._id, runtimeId: 'python', source: 'print(3)', idempotencyKey: 'operation-one' };
    return { service, store, coll, body };
}

test('concurrent same-key requests produce one record and one queue entry', async () => {
    const { service, coll, body } = await ready();
    const results = await Promise.all(Array.from({ length: 20 }, () => service.submit('one', 3, 'submit', body)));
    assert.equal(new Set(results.map((r) => r.recordId)).size, 1);
    assert.equal(coll('record').docs.length, 1);
    assert.equal(coll('task').docs.length, 1);
    assert.equal(coll('codenavi.operations').docs.length, 1);
    assert.equal(coll('codenavi.operations').docs[0].pendingRecord, undefined);
});

test('same-key concurrent replay is not rejected by its own in-flight quota reservation', async () => {
    const { service, body } = await ready();
    service.config.maxPendingPerUser = 1;
    const attempts = await Promise.allSettled(Array.from({ length: 2 }, () => service.submit('one', 3, 'submit', body)));
    assert.ok(attempts.every((result) => result.status === 'fulfilled'), JSON.stringify(attempts.map((result) => result.status === 'rejected' ? result.reason?.code : 'ok')));
    const [first, second] = attempts.map((result) => (result as PromiseFulfilledResult<any>).value);
    assert.equal(first.recordId, second.recordId);
});

test('memory store findOneAndUpdate honors priority and creation-time sort', async () => {
    const store = new MemoryStore();
    const tasks = store.collection('sort.tasks') as any;
    await tasks.insertOne({ _id: 'submit-older', status: 'pending', priority: 0, createdAt: new Date(1000) });
    await tasks.insertOne({ _id: 'run-priority', status: 'pending', priority: -20, createdAt: new Date(3000) });
    await tasks.insertOne({ _id: 'submit-newer', status: 'pending', priority: 0, createdAt: new Date(2000) });

    const first = await tasks.findOneAndUpdate(
        { status: 'pending' },
        { $set: { status: 'claimed' } },
        { returnDocument: 'after', sort: { priority: 1, createdAt: 1 } },
    );
    assert.equal(first._id, 'run-priority');
    const second = await tasks.findOneAndUpdate(
        { status: 'pending' },
        { $set: { status: 'claimed' } },
        { returnDocument: 'after', sort: { priority: 1, createdAt: 1 } },
    );
    assert.equal(second._id, 'submit-older');
});

test('idle worker picks up api-enqueued work within the bounded poll interval', async () => {
    const store = new MemoryStore();
    const api = new CodeNaviService(store, { worker: false });
    const worker = new CodeNaviService(store, { worker: true, concurrency: 1 });
    await Promise.all([api.initialize(), worker.initialize()]);
    const rev = revision();
    await store.collection('codenavi.revisions').insertOne(rev);
    await store.collection('codenavi.publications').insertOne({ domainId: 'one', problemId: 7, revisionId: rev._id });
    let executions = 0;
    try {
        await worker.registerExecutor('stdin_stdout', 'python', {
            verified: true,
            cancellationSafe: true,
            version: 'test-v1',
            runtimeDigest: `sha256:${'a'.repeat(64)}`,
            evidenceRef: 'unit:fixture',
            execute: async () => {
                executions++;
                return { verdict: 'AC' };
            },
        });
        // Let the startup drains settle so the worker is genuinely idle; the API instance
        // enqueues without any direct signal to the worker, mirroring the cross-process topology.
        await new Promise((resolve) => setTimeout(resolve, 900));
        const submitted = await api.submit('one', 3, 'submit', {
            problemId: 7,
            revisionId: rev._id,
            runtimeId: 'python',
            source: 'print(3)',
            idempotencyKey: 'idle-pickup-probe',
        });
        assert.ok(submitted.recordId);
        const started = Date.now();
        while (!executions && Date.now() - started < 1600) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.equal(executions, 1, 'idle worker must pick up api-enqueued work within the bounded poll interval, not the 5s reconcile sweep');
    } finally {
        await Promise.allSettled([api.destroy(), worker.destroy()]);
    }
});

test('drainQueue claims exact capability routes through the priority/createdAt index ordering', async () => {
    const { service } = await setup();
    service.capabilities.set('stdin_stdout:python', {
        verified: true,
        cancellationSafe: true,
        version: 'test-v1',
        runtimeDigest: `sha256:${'a'.repeat(64)}`,
        evidenceRef: 'unit:fixture',
        execute: async () => ({ verdict: 'AC' }),
    });
    let seenOptions: any;
    let seenFilter: any;
    const original = service.queue.findOneAndUpdate.bind(service.queue);
    service.queue.findOneAndUpdate = async (filter: any, update: any, options: any) => {
        seenFilter = filter;
        seenOptions = options;
        return null;
    };
    service.config.worker = true;
    try {
        await service.drainQueue();
    } finally {
        service.queue.findOneAndUpdate = original;
        service.config.worker = false;
    }
    assert.deepEqual(seenOptions?.sort, { priority: 1, createdAt: 1 });
    assert.deepEqual(seenFilter?.$or, [{
        capabilityKey: 'stdin_stdout:python',
        executorVersion: 'test-v1',
        runtimeDigest: `sha256:${'a'.repeat(64)}`,
    }]);
});

test('per-user active queue quota is enforced under concurrent distinct submissions', async () => {
    const { service, coll, body } = await ready();
    service.config.maxPendingPerUser = 2;
    const attempts = await Promise.allSettled(Array.from({ length: 6 }, (_, index) =>
        service.submit('one', 3, 'submit', { ...body, idempotencyKey: `quota-operation-${index}` }),
    ));
    assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 2, JSON.stringify(attempts.map((result) => result.status === 'rejected' ? String(result.reason?.message || result.reason) : 'ok')));
    const rejected = attempts.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(rejected.length, 4);
    assert.ok(rejected.every((result) => result.reason?.code === 'USER_QUEUE_QUOTA_EXCEEDED'));
    assert.equal(coll('record').docs.length, 2);
    assert.equal(coll('task').docs.length, 2);
});

test('global active queue cap is enforced across concurrent users', async () => {
    const { service, coll, body } = await ready();
    service.config.maxPending = 2;
    service.config.maxPendingPerUser = 10;
    const attempts = await Promise.allSettled(Array.from({ length: 6 }, (_, index) =>
        service.submit('one', 10 + index, 'submit', { ...body, idempotencyKey: `global-operation-${index}` }),
    ));
    assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 2);
    const rejected = attempts.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(rejected.length, 4);
    assert.ok(rejected.every((result) => result.reason?.code === 'QUEUE_OVERLOADED'));
    assert.equal(coll('record').docs.length, 2);
    assert.equal(coll('task').docs.length, 2);
});



test('expiring admission lock is taken over instead of blocking submission', async () => {
    const { service, coll, body } = await ready();
    await service.admissionLocks.insertOne({ _id: 'admission:global', owner: 'crashed-owner', expiresAt: new Date(Date.now() + 20), createdAt: new Date() });
    const saved = await service.submit('one', 3, 'submit', body);
    assert.ok(saved.recordId);
    assert.equal(coll('record').docs.length, 1);
    assert.equal(service.admissionLocks.docs.length, 0);
});


test('admission lock is released when the critical section fails', async () => {
    const { service, body } = await ready();
    const originalCount = service.records.countDocuments.bind(service.records);
    service.records.countDocuments = async () => {
        throw new Error('injected admission count failure');
    };
    try {
        await assert.rejects(service.submit('one', 3, 'submit', body), /injected admission count failure/);
    } finally {
        service.records.countDocuments = originalCount;
    }
    assert.equal(service.admissionLocks.docs.length, 0);
});

test('lost admission ownership fences the pending operation insert', async () => {
    const { service, coll, body } = await ready();
    const originalFindOne = service.admissionLocks.findOne.bind(service.admissionLocks);
    service.admissionLocks.findOne = async (filter: any) => {
        if (filter?._id === 'admission:global' && filter.owner && filter.expiresAt?.$gt) return null;
        return originalFindOne(filter);
    };
    try {
        await assert.rejects(service.submit('one', 3, 'submit', body), { code: 'ADMISSION_LOCK_LOST' });
    } finally {
        service.admissionLocks.findOne = originalFindOne;
    }
    assert.equal(coll('codenavi.operations').docs.length, 0);
    assert.equal(coll('record').docs.length, 0);
    assert.equal(service.admissionLocks.docs.length, 0);
});

test('independent service instances replay the same key to one materialized record', async () => {
    const { service, store, coll, body } = await ready();
    const second = new CodeNaviService(store, { worker: false });
    await second.initialize();
    for (const [key, executor] of service.capabilities) second.capabilities.set(key, executor);
    const [first, replay] = await Promise.all([
        service.submit('one', 3, 'submit', body),
        second.submit('one', 3, 'submit', body),
    ]);
    assert.equal(first.recordId, replay.recordId);
    assert.equal(coll('record').docs.length, 1);
    assert.equal(coll('task').docs.length, 1);
    assert.equal(coll('codenavi.operations').docs.length, 1);
});

test('distributed admission lock prevents independent service instances from bypassing quota', async () => {
    const { service, store, coll, body } = await ready();
    const second = new CodeNaviService(store, { worker: false });
    await second.initialize();
    for (const [key, executor] of service.capabilities) second.capabilities.set(key, executor);
    service.config.maxPendingPerUser = 1;
    second.config.maxPendingPerUser = 1;
    const attempts = await Promise.allSettled([
        service.submit('one', 3, 'submit', { ...body, idempotencyKey: 'distributed-quota-a' }),
        second.submit('one', 3, 'submit', { ...body, idempotencyKey: 'distributed-quota-b' }),
    ]);
    assert.equal(attempts.filter((result) => result.status === 'fulfilled').length, 1, JSON.stringify(attempts.map((result) => result.status === 'rejected' ? result.reason?.code : 'ok')));
    const rejected = attempts.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    assert.equal(rejected.reason?.code, 'USER_QUEUE_QUOTA_EXCEEDED');
    assert.equal(coll('record').docs.length, 1);
});

test('shared capability registry admits on an API instance and routes only to an exact local worker', async () => {
    const store = new MemoryStore();
    const api = new CodeNaviService(store, { worker: false });
    const worker = new CodeNaviService(store, { worker: true, concurrency: 1 });
    const wrongVersion = new CodeNaviService(store, { worker: true, concurrency: 1 });
    const unrelated = new CodeNaviService(store, { worker: true, concurrency: 1 });
    await Promise.all([api.initialize(), worker.initialize(), wrongVersion.initialize(), unrelated.initialize()]);
    const rev = revision();
    await store.collection('codenavi.revisions').insertOne(rev);
    await store.collection('codenavi.publications').insertOne({ domainId: 'one', problemId: 7, revisionId: rev._id });
    let executions = 0;
    const unregister = await worker.registerExecutor('stdin_stdout', 'python', {
        verified: true,
        cancellationSafe: true,
        version: 'test-v1',
        runtimeDigest: `sha256:${'a'.repeat(64)}`,
        evidenceRef: 'unit:fixture',
        execute: async () => {
            executions++;
            return { verdict: 'AC' };
        },
    });
    wrongVersion.capabilities.set('stdin_stdout:python', {
        verified: true,
        cancellationSafe: true,
        version: 'test-v2',
        runtimeDigest: `sha256:${'a'.repeat(64)}`,
        evidenceRef: 'unit:fixture',
        execute: async () => ({ verdict: 'AC' }),
    });
    unrelated.capabilities.set('stdin_stdout:javascript', {
        verified: true,
        cancellationSafe: true,
        version: 'test-v1',
        runtimeDigest: `sha256:${'a'.repeat(64)}`,
        evidenceRef: 'unit:fixture',
        execute: async () => ({ verdict: 'AC' }),
    });
    try {
        assert.equal(api.capabilities.size, 0);
        const advertised = await api.listSharedCapabilities();
        assert.equal(advertised.length, 1);
        assert.equal(advertised[0].mode, 'stdin_stdout');
        assert.equal(advertised[0].runtimeId, 'python');
        assert.equal(advertised[0].version, 'test-v1');
        const submitted = await api.submit('one', 3, 'submit', {
            problemId: 7,
            revisionId: rev._id,
            runtimeId: 'python',
            source: 'print(3)',
            idempotencyKey: 'shared-registry-operation',
        });
        const task = await store.collection('tasks').findOne({ rid: new ObjectId(submitted.recordId) });
        assert.equal(task.capabilityKey, 'stdin_stdout:python');
        assert.equal(task.executorVersion, 'test-v1');
        assert.equal(task.runtimeDigest, `sha256:${'a'.repeat(64)}`);

        await Promise.all([wrongVersion.drainQueue(), unrelated.drainQueue()]);
        assert.equal((await store.collection('tasks').findOne({ _id: task._id })).status, 'pending');
        await worker.drainQueue();
        let record;
        for (let i = 0; i < 30; i++) {
            record = await api.getRecord('one', submitted.recordId, 3);
            if (record.codenavi.lifecycle === 'finished') break;
            await new Promise((resolveWait) => setTimeout(resolveWait, 20));
        }
        assert.equal(record?.codenavi?.lifecycle, 'finished');
        assert.equal(record?.codenavi?.verdict, 'AC');
        assert.equal(executions, 1);
        assert.equal(await store.collection('tasks').countDocuments({ _id: task._id }), 0);
    } finally {
        await unregister();
        await Promise.all([api.destroy(), worker.destroy(), wrongVersion.destroy(), unrelated.destroy()]);
    }
});

test('expired shared capability registration is not used for admission', async () => {
    const store = new MemoryStore();
    const api = new CodeNaviService(store, { worker: false });
    const worker = new CodeNaviService(store, { worker: false });
    await Promise.all([api.initialize(), worker.initialize()]);
    const rev = revision();
    await store.collection('codenavi.revisions').insertOne(rev);
    await store.collection('codenavi.publications').insertOne({ domainId: 'one', problemId: 7, revisionId: rev._id });
    const unregister = await worker.registerExecutor('stdin_stdout', 'python', {
        verified: true,
        cancellationSafe: true,
        version: 'test-v1',
        runtimeDigest: `sha256:${'a'.repeat(64)}`,
        evidenceRef: 'unit:fixture',
        execute: async () => ({ verdict: 'AC' }),
    });
    try {
        await worker.capabilityRegistrations.updateOne(
            { key: 'stdin_stdout:python' },
            { $set: { expiresAt: new Date(Date.now() - 1000) } },
        );
        await assert.rejects(
            api.submit('one', 3, 'submit', {
                problemId: 7,
                revisionId: rev._id,
                runtimeId: 'python',
                source: 'print(3)',
                idempotencyKey: 'expired-capability-operation',
            }),
            { code: 'CAPABILITY_UNAVAILABLE' },
        );
    } finally {
        await unregister();
        await Promise.all([api.destroy(), worker.destroy()]);
    }
});

test('durable pending operation snapshots consume per-user admission quota', async () => {
    const { service, coll, body } = await ready();
    service.config.maxPendingPerUser = 1;
    await coll('codenavi.operations').insertOne({
        domainId: 'one',
        uid: 3,
        purpose: 'submit',
        keyHash: 'recovery-reservation',
        fingerprint: 'recovery-fingerprint',
        recordId: new ObjectId(),
        pendingRecord: { codenavi: { lifecycle: 'queued' } },
        createdAt: new Date(),
    });
    await assert.rejects(
        service.submit('one', 3, 'submit', { ...body, idempotencyKey: 'quota-after-recovery' }),
        (error: any) => error?.code === 'USER_QUEUE_QUOTA_EXCEEDED',
    );
    assert.equal(coll('record').docs.length, 0);
});

test('same key with a changed source conflicts and retains original snapshot', async () => {
    const { service, coll, body } = await ready();
    await service.submit('one', 3, 'submit', body);
    await assert.rejects(() => service.submit('one', 3, 'submit', { ...body, source: 'other' }), { code: 'IDEMPOTENCY_CONFLICT' });
    assert.equal(coll('record').docs[0].code, body.source);
});

test('idempotent replay survives a new publication and removed executor', async () => {
    const { service, coll, body } = await ready();
    const first = await service.submit('one', 3, 'submit', body);
    coll('codenavi.publications').docs[0].revisionId = 'new-version';
    service.capabilities.clear();
    assert.equal((await service.submit('one', 3, 'submit', body)).recordId, first.recordId);
});

test('crash after reservation or record insert is recovered without duplicates', async () => {
    const { service, coll, body } = await ready();
    const origRecordUpdate = coll('record').updateOne.bind(coll('record'));
    let failOnce = true;
    coll('record').updateOne = async (...args: any[]) => {
        if (failOnce) {
            failOnce = false;
            throw new Error('injected unavailable');
        }
        return origRecordUpdate(...args);
    };
    await assert.rejects(() => service.submit('one', 3, 'submit', body));
    assert.equal(coll('codenavi.operations').docs.length, 1);
    assert.equal(coll('record').docs.length, 0);

    const origTaskUpdate = coll('task').updateOne.bind(coll('task'));
    let failTaskOnce = true;
    coll('task').updateOne = async (...args: any[]) => {
        if (failTaskOnce) {
            failTaskOnce = false;
            throw new Error('injected enqueue failure');
        }
        return origTaskUpdate(...args);
    };
    await assert.rejects(() => service.submit('one', 3, 'submit', body));
    assert.equal(coll('record').docs.length, 1);
    await service.reconcile();
    assert.equal(coll('record').docs.length, 1);
    assert.equal(coll('task').docs.length, 1);
});

test('reconcile uses the replaceable composition-root materialization seam', async () => {
    const { service, coll } = await ready();
    const recordId = new ObjectId();
    await coll('codenavi.operations').insertOne({
        domainId: 'one',
        uid: 3,
        purpose: 'submit',
        keyHash: 'reconcile-materialization-seam',
        fingerprint: 'reconcile-materialization-seam',
        recordId,
        pendingRecord: {
            _id: recordId,
            domainId: 'one',
            pid: 7,
            uid: 3,
            codenavi: { lifecycle: 'finished' },
        },
        createdAt: new Date(),
    });
    const original = service.materializeOperation;
    let calls = 0;
    service.materializeOperation = async () => {
        calls += 1;
        throw new Error('TRUSTED_RECONCILE_MATERIALIZATION_SEAM');
    };
    try {
        await assert.rejects(service.reconcile(), /TRUSTED_RECONCILE_MATERIALIZATION_SEAM/);
        assert.equal(calls, 1, 'reconcile must observe the replaced composition-root seam');
    } finally {
        service.materializeOperation = original;
    }
});

test('run and submit keys are scoped independently and runs do not solve a problem', async () => {
    const { service, coll, body } = await ready();
    await service.submit('one', 3, 'run', body);
    await service.submit('one', 3, 'submit', body);
    assert.equal(coll('record').docs.length, 2);
    coll('record').docs[0].codenavi.lifecycle = 'finished';
    coll('record').docs[0].codenavi.verdict = 'AC';
    assert.equal(await service.progress('one', 3, 7), 'attempted');
});

test('actual finalizer CAS accepts once, rejects stale generation and cancel/finish race', async () => {
    const { service, coll, body } = await ready();
    const saved = await service.submit('one', 3, 'submit', body);
    const record = coll('record').docs[0];
    const token = 't'.repeat(32);
    Object.assign(record.codenavi, { lifecycle: 'running', leaseHash: domain.tokenHash(token), leaseUntil: new Date(Date.now() + 60000), sequence: 3 });
    const identity = { recordId: record._id, domainId: 'one', attemptId: record.codenavi.attemptId, generation: 1, leaseToken: token };
    assert.equal(await service.finalize({ ...identity, generation: 0 }, 4, { verdict: 'AC' }), false);
    const outcomes = await Promise.all([service.finalize(identity, 4, { verdict: 'AC' }), service.cancel('one', saved.recordId, 3)]);
    assert.equal(coll('record').docs[0].codenavi.lifecycle, 'finished');
    assert.equal(outcomes[0], true);
    assert.equal(await service.finalize(identity, 5, { verdict: 'WA' }), false);
    assert.equal(coll('record').docs[0].codenavi.verdict, 'AC');
});

test('cross-domain or other-owner record cannot be read or canceled', async () => {
    const { service, body } = await ready();
    const saved = await service.submit('one', 3, 'submit', body);
    await assert.rejects(() => service.getRecord('two', saved.recordId, 3), { code: 'RECORD_NOT_FOUND' });
    await assert.rejects(() => service.cancel('one', saved.recordId, 4), { code: 'RECORD_NOT_FOUND' });
});

test('expired worker attempts are fenced and retried at most three times', async () => {
    const { service, coll, body } = await ready();
    await service.submit('one', 3, 'submit', body);
    const record = coll('record').docs[0];
    Object.assign(record.codenavi, { lifecycle: 'running', leaseUntil: new Date(0), retryCount: 2 });
    await service.reconcile();
    assert.equal(record.codenavi.lifecycle, 'queued');
    assert.equal(record.codenavi.generation, 2);
    Object.assign(record.codenavi, { lifecycle: 'running', leaseUntil: new Date(0), retryCount: 3 });
    await service.reconcile();
    assert.equal(record.codenavi.lifecycle, 'finished');
    assert.equal(record.codenavi.verdict, 'SE');
    assert.equal(record.codenavi.reasonCode, 'WORKER_LOST');
});

test('uncertain executor cleanup persists a terminal safety fence and blocks rejudge', async () => {
    const { service, coll, body } = await ready();
    service.capabilities.get('stdin_stdout:python')!.execute = async () => {
        throw Object.assign(new Error('transport lost'), { cleanupPending: true, code: 'WORKER_CLEANUP_UNCONFIRMED' });
    };
    const saved = await service.submit('one', 3, 'submit', body);
    await service.executeTask(coll('task').docs[0]);
    const record = coll('record').docs[0];
    assert.equal(record.codenavi.lifecycle, 'finished');
    assert.equal(record.codenavi.verdict, 'SE');
    assert.equal(record.codenavi.reasonCode, 'WORKER_CLEANUP_UNCONFIRMED');
    assert.equal(record.codenavi.cleanupPending, true);
    assert.equal(record.codenavi.cleanupAttemptId, record.codenavi.attemptId);
    await assert.rejects(() => service.rejudge('one', saved.recordId, { id: 3, permissions: { rejudge: true } }), { code: 'ATTEMPT_STILL_ACTIVE' });
});

test('canceled attempt retains cleanupPending when remote cleanup is unconfirmed', async () => {
    const { service, coll, body } = await ready();
    let announce: () => void;
    const started = new Promise<void>((resolve) => {
        announce = resolve;
    });
    service.capabilities.get('stdin_stdout:python')!.execute = async (_job, signal) => {
        announce();
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        throw Object.assign(new Error('cancel acknowledgement lost'), { cleanupPending: true });
    };
    const saved = await service.submit('one', 3, 'submit', body);
    const task = service.executeTask(coll('task').docs[0]);
    await started;
    await service.cancel('one', saved.recordId, 3);
    await task;
    assert.equal(coll('record').docs[0].codenavi.lifecycle, 'canceled');
    assert.equal(coll('record').docs[0].codenavi.cleanupPending, true);
});

test('older worker finally cannot remove the current attempt abort controller', async () => {
    const { service, coll, body } = await ready();
    const calls: any[] = [];
    const waiting: Array<() => void> = [];
    service.capabilities.get('stdin_stdout:python')!.execute = async (job, signal) => {
        let finish!: (v: any) => void;
        const promise = new Promise((resolve) => {
            finish = resolve;
        });
        calls.push({ job, signal, finish });
        waiting.shift()?.();
        return promise;
    };
    const nextCall = () => new Promise<void>((resolve) => waiting.push(resolve));
    const saved = await service.submit('one', 3, 'submit', body);
    const firstStarted = nextCall();
    const first = service.executeTask(coll('task').docs[0]);
    await firstStarted;
    const record = coll('record').docs[0];
    record.codenavi.leaseUntil = new Date(0);
    await service.reconcile();
    assert.equal(calls[0].signal.aborted, true);
    const secondStarted = nextCall();
    const second = service.executeTask(coll('task').docs.find((task: any) => task.generation === 2));
    await secondStarted;
    calls[0].finish({ verdict: 'AC' });
    await first;
    assert.equal(service.controllers.size, 1);
    await service.cancel('one', saved.recordId, 3);
    assert.equal(calls[1].signal.aborted, true);
    calls[1].finish({ verdict: 'SE' });
    await second;
    assert.equal(service.controllers.size, 0);
    assert.equal(record.codenavi.cleanupPending, false);
});

async function validationReady(execute: (job: any, signal: AbortSignal) => Promise<any>) {
    const { service, coll } = await setup();
    const manifest = {
        contractVersion: 1,
        title: 'Trusted validation fixture',
        statement: { vi: 'Dữ liệu kiểm thử.' },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 10000, compileMs: 1000, maxSourceBytes: 10000 },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: 'PUBLIC', expected: 'PUBLIC_EXPECTED' }],
        testcases: [{ id: 'private', input: 'PRIVATE', expected: 'PRIVATE_EXPECTED', hidden: true }],
        starterCode: { python: 'STARTER_MARKER' },
        referenceSolutions: { python: 'REFERENCE_MARKER' },
        mutantSolutions: { python: ['MUTANT_MARKER'] },
        provenance: { author: 'Trusted unit fixture', license: 'CC0-1.0', origin: 'original' },
    };
    const draft = await service.createDraft('one', 7, 3, manifest);
    service.capabilities.set('stdin_stdout:python', {
        execute,
        verified: true,
        cancellationSafe: true,
        version: 'trusted-test-v1',
        runtimeDigest: `sha256:${'a'.repeat(64)}`,
        evidenceRef: 'unit:no-source-executed',
    });
    return { service, coll, draft, revision: coll('codenavi.revisions').docs[0] };
}
const validationResult = (job: any) => ({ verdict: job.source === 'REFERENCE_MARKER' ? 'AC' : 'WA' });

test('concurrent draft validation claims one durable owner and releases only after acknowledged execution', { timeout: 5000 }, async () => {
    let release!: () => void;
    let announce!: () => void;
    let calls = 0;
    const blocked = new Promise<void>((resolve) => {
        release = resolve;
    });
    const started = new Promise<void>((resolve) => {
        announce = resolve;
    });
    const { service, draft, revision } = await validationReady(async (job) => {
        if (++calls === 1) {
            announce();
            await blocked;
        }
        return validationResult(job);
    });
    const first = service.validateDraft('one', 7, draft.revisionId, 3);
    await started;
    try {
        assert.equal(revision.status, 'draft');
        assert.equal(revision.validationActive, true);
        assert.equal(await service.activeValidationCount('one'), 1);
        assert.equal(await service.activeValidationCount('other'), 0);
        const duplicates = await Promise.allSettled(Array.from({ length: 20 }, () => service.validateDraft('one', 7, draft.revisionId, 3)));
        assert.ok(duplicates.every((result) => result.status === 'rejected' && (result.reason as any).code === 'VALIDATION_STILL_ACTIVE'));
        assert.equal(calls, 1);
    } finally {
        release();
    }
    assert.equal((await first).status, 'validated');
    assert.equal(calls, 3);
    assert.equal(revision.validationActive, false);
    assert.equal(revision.validationCleanupPending, false);
    assert.equal(await service.activeValidationCount('one'), 0);
    assert.equal(service.controllers.size, 0);
});

test('unknown validation cleanup and orphaned ownership persist and block revalidation', async () => {
    let calls = 0;
    const { service, draft, revision } = await validationReady(async () => {
        calls++;
        throw Object.assign(new Error('cleanup acknowledgement lost'), { cleanupPending: true, code: 'WORKER_CLEANUP_UNCONFIRMED' });
    });
    await assert.rejects(() => service.validateDraft('one', 7, draft.revisionId, 3), { code: 'WORKER_CLEANUP_UNCONFIRMED' });
    assert.equal(revision.status, 'draft');
    assert.equal(revision.validationActive, true);
    assert.equal(revision.validationCleanupPending, true);
    assert.equal(revision.certificate, undefined);
    revision.validationStartedAt = new Date(0);
    await service.reconcile();
    for (const flags of [
        { validationActive: true, validationCleanupPending: true },
        { validationActive: false, validationCleanupPending: true },
        { validationActive: true, validationCleanupPending: false },
    ]) {
        Object.assign(revision, flags);
        assert.equal(await service.activeValidationCount('one'), 1);
        await assert.rejects(() => service.validateDraft('one', 7, draft.revisionId, 3), { code: 'VALIDATION_STILL_ACTIVE' });
    }
    assert.equal(calls, 1);
    assert.equal(service.controllers.size, 0);
});

test('acknowledged reference failure releases validation ownership and permits a deliberate retry', async () => {
    const { service, draft, revision } = await validationReady(async () => ({ verdict: 'WA' }));
    await assert.rejects(() => service.validateDraft('one', 7, draft.revisionId, 3), { code: 'REFERENCE_VALIDATION_FAILED' });
    const firstAttempt = revision.validationAttemptId;
    assert.equal(revision.validationActive, false);
    assert.equal(revision.validationCleanupPending, false);
    assert.equal(revision.status, 'draft');
    assert.equal(revision.certificate, undefined);
    service.capabilities.get('stdin_stdout:python')!.execute = async (job) => validationResult(job);
    await service.validateDraft('one', 7, draft.revisionId, 3);
    assert.notEqual(revision.validationAttemptId, firstAttempt);
    assert.equal(revision.status, 'validated');
});

test('a stale validation catch or finally cannot clear or poison another owner marker', { timeout: 5000 }, async () => {
    for (const uncertain of [false, true]) {
        let release!: () => void;
        let announce!: () => void;
        const blocked = new Promise<void>((resolve) => {
            release = resolve;
        });
        const started = new Promise<void>((resolve) => {
            announce = resolve;
        });
        const { service, draft, revision } = await validationReady(async () => {
            announce();
            await blocked;
            if (uncertain) throw Object.assign(new Error('old request lost acknowledgement'), { cleanupPending: true });
            return { verdict: 'WA' };
        });
        const old = service.validateDraft('one', 7, draft.revisionId, 3);
        await started;
        revision.validationAttemptId = 'new-owner-fixture';
        revision.validationCleanupPending = false;
        release();
        await assert.rejects(() => old);
        assert.equal(revision.validationAttemptId, 'new-owner-fixture');
        assert.equal(revision.validationActive, true);
        assert.equal(revision.validationCleanupPending, false);
        assert.equal(revision.status, 'draft');
    }
});

const customResult = () => ({
    verdict: null,
    executionStatus: 'completed',
    reasonCode: 'CUSTOM_RUN_COMPLETED',
    timeMs: 3,
    memoryKiB: 40,
    runOutput: { stdout: { text: 'PRIVATE_CUSTOM_OUTPUT', bytes: 21, truncated: false } },
});
async function customReady(
    input: unknown = 'PRIVATE_CUSTOM_INPUT',
    spec: any = { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
) {
    const fixture = await ready();
    const { service, coll } = fixture;
    const rev = coll('codenavi.revisions').docs[0];
    rev.manifest.mode = spec.mode;
    rev.manifest.algorithm = spec;
    rev.digest = domain.digest(rev.manifest);
    rev.certificate.manifestDigest = rev.digest;
    const executor = { ...service.capabilities.get('stdin_stdout:python')!, customRunVerified: true, execute: async () => customResult() };
    service.capabilities.clear();
    service.capabilities.set(`${spec.mode}:python`, executor);
    return { ...fixture, executor, revision: rev, body: { ...fixture.body, input } };
}
function runningIdentity(record: any) {
    const leaseToken = 't'.repeat(32);
    Object.assign(record.codenavi, {
        lifecycle: 'running',
        leaseHash: domain.tokenHash(leaseToken),
        leaseUntil: new Date(Date.now() + 60000),
        sequence: 3,
    });
    return {
        recordId: record._id,
        domainId: record.domainId,
        attemptId: record.codenavi.attemptId,
        generation: record.codenavi.generation,
        leaseToken,
    };
}

test('custom input admission requires explicit capability and rejects Submit and SQL before creating records', async () => {
    const { service, coll, body } = await ready();
    assert.equal(service.listCapabilities()[0].customRunAvailable, false);
    await assert.rejects(() => service.submit('one', 3, 'submit', { ...body, input: '' }), { code: 'INPUT_ONLY_FOR_RUN' });
    await assert.rejects(() => service.submit('one', 3, 'run', { ...body, input: '' }), { code: 'CUSTOM_INPUT_NOT_CERTIFIED' });
    assert.equal(coll('record').docs.length, 0);
    assert.equal(coll('codenavi.operations').docs.length, 0);
    const revision = coll('codenavi.revisions').docs[0];
    const executor = service.capabilities.get('stdin_stdout:python')!;
    executor.customRunVerified = true;
    assert.equal(service.listCapabilities()[0].customRunAvailable, true);
    executor.cancellationSafe = false;
    assert.equal(service.listCapabilities()[0].customRunAvailable, false);
    executor.cancellationSafe = true;
    revision.manifest.mode = 'sql_query';
    revision.manifest.runtimes = ['postgresql'];
    revision.certificate.runtimes.postgresql = revision.certificate.runtimes.python;
    revision.digest = domain.digest(revision.manifest);
    revision.certificate.manifestDigest = revision.digest;
    service.capabilities.clear();
    service.capabilities.set('sql_query:postgresql', executor);
    assert.equal(service.listCapabilities()[0].customRunAvailable, false);
    await assert.rejects(() => service.submit('one', 3, 'run', { ...body, runtimeId: 'postgresql', input: '' }), { code: 'SQL_CUSTOM_INPUT_UNSUPPORTED' });
    assert.equal(coll('record').docs.length, 0);
    assert.equal(coll('codenavi.operations').docs.length, 0);
});

test('concurrent custom Run snapshots signed zero and separates input presence/content in idempotency', async () => {
    const spec = {
        version: 1,
        mode: 'function',
        invocation: { kind: 'function', functionName: 'identity' },
        parameters: [{ name: 'value', type: 'float64' }],
        returns: 'float64',
        comparison: { kind: 'exact', signedZero: 'distinct' },
    };
    const input = [-0];
    const { service, coll, body } = await customReady(input, spec);
    const replies = await Promise.all(Array.from({ length: 20 }, () => service.submit('one', 3, 'run', body)));
    input[0] = 7;
    assert.equal(new Set(replies.map((reply) => reply.recordId)).size, 1);
    assert.equal(coll('record').docs.length, 1);
    assert.equal(coll('task').docs.length, 1);
    const saved = coll('record').docs[0];
    assert.ok(Object.is(saved.codenavi.customInput[0], -0));
    assert.equal(saved.codenavi.customInputDigest, domain.digest([-0]));
    assert.equal(saved.codenavi.runKind, 'custom');
    await assert.rejects(() => service.submit('one', 3, 'run', { ...body, input: [0] }), { code: 'IDEMPOTENCY_CONFLICT' });
    const noInput: any = { ...body };
    delete noInput.input;
    await assert.rejects(() => service.submit('one', 3, 'run', noInput), { code: 'IDEMPOTENCY_CONFLICT' });
    service.capabilities.clear();
    coll('codenavi.publications').docs[0].revisionId = 'new-publication';
    const replay = await service.submit('one', 3, 'run', { ...body, input: [-0] });
    assert.equal(replay.recordId, replies[0].recordId);
    assert.ok(Object.is(replay.customInput[0], -0));
});

test('custom Run reservation recovery retains the detached input digest without a second record', async () => {
    const { service, coll, body } = await customReady();
    const origUpdate = coll('record').updateOne.bind(coll('record'));
    let failOnce = true;
    coll('record').updateOne = async (...args: any[]) => {
        if (failOnce) {
            failOnce = false;
            throw new Error('record unavailable after durable reservation');
        }
        return origUpdate(...args);
    };
    await assert.rejects(() => service.submit('one', 3, 'run', body));
    const pending = coll('codenavi.operations').docs[0].pendingRecord.codenavi;
    assert.equal(pending.runKind, 'custom');
    assert.equal(pending.customInput, body.input);
    assert.equal(pending.customInputDigest, domain.digest(body.input));
    service.capabilities.clear();
    await service.reconcile();
    await service.reconcile();
    assert.equal(coll('record').docs.length, 1);
    assert.equal(coll('task').docs.length, 1);
    assert.equal(coll('record').docs[0].codenavi.customInputDigest, pending.customInputDigest);
    assert.equal(coll('codenavi.operations').docs[0].pendingRecord, undefined);
});

test('custom dispatch omits all expected/testcase data and finalizes ungraded with private detail output only', async () => {
    const { service, coll, body, executor } = await customReady();
    let job: any;
    executor.execute = async (value) => {
        job = value;
        return customResult();
    };
    const accepted = await service.submit('one', 3, 'run', body);
    await service.executeTask(coll('task').docs[0]);
    assert.equal(job.purpose, 'run');
    assert.equal(job.execution.runKind, 'custom');
    assert.equal(job.execution.customInput, body.input);
    assert.deepEqual(Object.keys(job.execution).sort(), ['algorithm', 'customInput', 'limits', 'runKind']);
    assert.equal(JSON.stringify(job).includes('hidden'), false);
    assert.equal(Object.hasOwn(job.execution, 'testcases'), false);
    const record = coll('record').docs[0];
    assert.equal(record.status, STATUS.STATUS_IGNORED);
    assert.equal(record.score, 0);
    assert.equal(record.codenavi.verdict, null);
    assert.equal(record.codenavi.executionStatus, 'completed');
    assert.equal(await service.progress('one', 3, 7), 'unattempted');
    const detail = domain.publicRecord(await service.getRecord('one', accepted.recordId, 3), true);
    assert.deepEqual(detail.runOutput, customResult().runOutput);
    assert.equal(detail.customInput, body.input);
    const history = await service.history('one', 3);
    assert.equal(history.items[0].executionStatus, 'completed');
    for (const key of ['customInput', 'runOutput', 'source', 'customInputDigest']) assert.equal(Object.hasOwn(history.items[0], key), false);
    await assert.rejects(() => service.getRecord('one', accepted.recordId, 4), { code: 'RECORD_NOT_FOUND' });
    await assert.rejects(() => service.getRecord('two', accepted.recordId, 3, true), { code: 'RECORD_NOT_FOUND' });
});

test('all Run scores remain zero and nullable custom results cannot finalize ordinary samples or Submit', async () => {
    for (const purpose of ['run', 'submit'] as const) {
        const { service, coll, body } = await ready();
        await service.submit('one', 3, purpose, body);
        const record = coll('record').docs[0];
        const identity = runningIdentity(record);
        await assert.rejects(() => service.finalize(identity, 4, customResult()), { code: 'INVALID_WORKER_RESULT' });
        assert.equal(record.codenavi.lifecycle, 'running');
        assert.equal(await service.finalize(identity, 4, { verdict: 'AC' }), true);
        assert.equal(record.status, STATUS.STATUS_ACCEPTED);
        assert.equal(record.score, purpose === 'run' ? 0 : 100);
        assert.equal(record.codenavi.executionStatus, undefined);
        assert.equal(record.codenavi.runOutput, undefined);
        assert.equal(await service.progress('one', 3, 7), purpose === 'run' ? 'unattempted' : 'solved');
    }
    const { service, coll, body } = await customReady();
    await service.submit('one', 3, 'run', body);
    const record = coll('record').docs[0];
    const identity = runningIdentity(record);
    for (const verdict of ['AC', 'WA']) await assert.rejects(() => service.finalize(identity, 4, { verdict }), { code: 'INVALID_WORKER_RESULT' });
    assert.equal(await service.finalize({ ...identity, generation: 0 }, 4, customResult()), false);
    assert.equal(await service.finalize(identity, 4, customResult()), true);
    assert.equal(await service.finalize(identity, 5, { verdict: 'RE', executionStatus: 'failed' }), false);
    assert.equal(record.codenavi.verdict, null);
    assert.equal(record.score, 0);
});

test('dispatch rechecks custom capability and immutable input digest without invoking the executor', async () => {
    for (const tamper of [false, true]) {
        const { service, coll, body, executor } = await customReady();
        let calls = 0;
        executor.execute = async () => {
            calls++;
            return customResult();
        };
        await service.submit('one', 3, 'run', body);
        const record = coll('record').docs[0];
        if (tamper) record.codenavi.customInput = 'TAMPERED';
        else executor.customRunVerified = false;
        await service.executeTask(coll('task').docs[0]);
        assert.equal(calls, 0);
        assert.equal(record.codenavi.verdict, 'SE');
        assert.equal(record.codenavi.executionStatus, 'failed');
        assert.equal(record.codenavi.reasonCode, tamper ? 'CUSTOM_INPUT_DIGEST_MISMATCH' : 'CUSTOM_INPUT_NOT_CERTIFIED');
        assert.equal(record.codenavi.runOutput, undefined);
        assert.equal(record.score, 0);
    }
});

test('custom rejudge validates a changed revision before mutation and clears previous output on an accepted retry', async () => {
    const { service, coll, body, revision, executor } = await customReady();
    const accepted = await service.submit('one', 3, 'run', body);
    await service.executeTask(coll('task').docs[0]);
    const rawOriginal = coll('record').docs[0];
    const original = { ...structuredClone(rawOriginal), _id: rawOriginal._id };
    const next = structuredClone(revision);
    next._id = 'revision-two';
    next.manifest.mode = 'function';
    next.manifest.algorithm = {
        version: 1,
        mode: 'function',
        invocation: { kind: 'function', functionName: 'identity' },
        parameters: [{ name: 'value', type: 'float64' }],
        returns: 'float64',
        comparison: { kind: 'exact' },
    };
    next.digest = domain.digest(next.manifest);
    next.certificate.manifestDigest = next.digest;
    await coll('codenavi.revisions').insertOne(next);
    service.capabilities.set('function:python', executor);
    await assert.rejects(() => service.rejudge('one', accepted.recordId, { id: 99, permissions: { rejudge: true } }, next._id), { code: 'INVALID_CUSTOM_INPUT' });
    assert.deepEqual(coll('record').docs[0], original);
    assert.equal(coll('record.history').docs.length, 0);
    executor.customRunVerified = false;
    await assert.rejects(() => service.rejudge('one', accepted.recordId, { id: 99, permissions: { rejudge: true } }), { code: 'CUSTOM_INPUT_NOT_CERTIFIED' });
    assert.deepEqual(coll('record').docs[0], original);
    assert.equal(coll('record.history').docs.length, 0);
    executor.customRunVerified = true;
    const queued = await service.rejudge('one', accepted.recordId, { id: 99, permissions: { rejudge: true } });
    const record = coll('record').docs[0];
    assert.equal(queued.runKind, 'custom');
    assert.equal(queued.generation, 2);
    assert.equal(record.codenavi.customInput, body.input);
    assert.equal(record.codenavi.customInputDigest, original.codenavi.customInputDigest);
    assert.equal(record.codenavi.runOutput, undefined);
    assert.equal(record.codenavi.executionStatus, undefined);
    assert.deepEqual(coll('record.history').docs[0].codenavi.runOutput, customResult().runOutput);
    await service.executeTask(coll('task').docs.find((task: any) => task.generation === 2));
    assert.equal(record.codenavi.executionStatus, 'completed');
    assert.equal(record.score, 0);
});

test('canceled custom Run fences late output and retains its input across acknowledged cancellation', { timeout: 5000 }, async () => {
    const { service, coll, body, executor } = await customReady();
    let release!: () => void;
    let announce!: () => void;
    const blocked = new Promise<void>((resolve) => {
        release = resolve;
    });
    const started = new Promise<void>((resolve) => {
        announce = resolve;
    });
    let signal!: AbortSignal;
    executor.execute = async (_job, value) => {
        signal = value;
        announce();
        await blocked;
        return customResult();
    };
    const accepted = await service.submit('one', 3, 'run', body);
    const work = service.executeTask(coll('task').docs[0]);
    await started;
    await service.cancel('one', accepted.recordId, 3);
    assert.equal(signal.aborted, true);
    release();
    await work;
    const record = coll('record').docs[0];
    assert.equal(record.codenavi.lifecycle, 'canceled');
    assert.equal(record.codenavi.generation, 2);
    assert.equal(record.codenavi.customInputDigest, domain.digest(body.input));
    assert.equal(record.codenavi.runOutput, undefined);
    assert.equal(record.codenavi.cleanupPending, false);
    assert.equal(record.score, 0);
});

test('custom recovery retains the snapshot through retry and records a failed ungraded terminal state when exhausted', async () => {
    const { service, coll, body } = await customReady();
    await service.submit('one', 3, 'run', body);
    const record = coll('record').docs[0];
    const originalDigest = record.codenavi.customInputDigest;
    Object.assign(record.codenavi, { lifecycle: 'running', leaseUntil: new Date(0), retryCount: 1 });
    await service.reconcile();
    assert.equal(record.codenavi.generation, 2);
    assert.equal(record.codenavi.lifecycle, 'queued');
    assert.equal(record.codenavi.runKind, 'custom');
    assert.equal(record.codenavi.customInputDigest, originalDigest);
    await service.executeTask(coll('task').docs.find((task: any) => task.generation === 2));
    assert.equal(record.status, STATUS.STATUS_IGNORED);
    Object.assign(record.codenavi, { lifecycle: 'running', leaseUntil: new Date(0), retryCount: 3 });
    await service.reconcile();
    assert.equal(record.codenavi.lifecycle, 'finished');
    assert.equal(record.codenavi.verdict, 'SE');
    assert.equal(record.codenavi.executionStatus, 'failed');
    assert.equal(record.codenavi.reasonCode, 'WORKER_LOST');
    assert.equal(record.codenavi.runOutput, undefined);
    assert.equal(record.codenavi.customInputDigest, originalDigest);
});

test('custom cleanup uncertainty persists a failed terminal state and blocks rejudge without exposing partial output', async () => {
    const { service, coll, body, executor } = await customReady();
    executor.execute = async () => {
        throw Object.assign(new Error('unacknowledged remote teardown'), { cleanupPending: true });
    };
    const accepted = await service.submit('one', 3, 'run', body);
    await service.executeTask(coll('task').docs[0]);
    const record = coll('record').docs[0];
    assert.equal(record.codenavi.verdict, 'SE');
    assert.equal(record.codenavi.executionStatus, 'failed');
    assert.equal(record.codenavi.cleanupPending, true);
    assert.equal(record.codenavi.runOutput, undefined);
    await assert.rejects(() => service.rejudge('one', accepted.recordId, { id: 99, permissions: { rejudge: true } }), { code: 'ATTEMPT_STILL_ACTIVE' });
});

test('author validation never accepts an ungraded custom completion as a reference result', async () => {
    const { service, draft, revision } = await validationReady(async (job) => {
        assert.equal(job.purpose, 'validate');
        assert.equal(Object.hasOwn(job.execution, 'customInput'), false);
        assert.ok(job.execution.testcases.some((testcase: any) => testcase.hidden));
        return customResult();
    });
    await assert.rejects(() => service.validateDraft('one', 7, draft.revisionId, 3), { code: 'INVALID_WORKER_RESULT' });
    assert.equal(revision.certificate, undefined);
    assert.equal(revision.status, 'draft');
    assert.equal(revision.validationActive, false);
});

test('custom input is restricted to ALGORITHM_MODES and rejected for system_design and design_pattern', async () => {
    const { service, coll } = await setup();
    for (const [mode, runtimeId, makeManifest] of [
        ['system_design', 'sysdesign_sim', systemDesignManifest],
        ['design_pattern', 'python', designPatternManifest],
    ] as const) {
        const manifest = domain.validateManifest(makeManifest());
        const digest = domain.digest(manifest);
        const revId = `rev-${mode}`;
        const runtimeDigest = `sha256:${'b'.repeat(64)}`;
        const certRuntimes = Object.fromEntries(
            manifest.runtimes.map((rt: string) => [
                rt,
                { referencePassed: true, mutantsRejected: true, executorVersion: 'v1', runtimeDigest },
            ]),
        );
        await coll('codenavi.revisions').insertOne({
            _id: revId,
            domainId: 'one',
            problemId: mode === 'system_design' ? 21 : 22,
            status: 'published',
            manifest,
            digest,
            certificate: { contractVersion: 1, manifestDigest: digest, runtimes: certRuntimes },
        });
        await coll('codenavi.publications').insertOne({
            domainId: 'one',
            problemId: mode === 'system_design' ? 21 : 22,
            revisionId: revId,
        });
        for (const rt of manifest.runtimes) {
            service.capabilities.set(`${mode}:${rt}`, {
                verified: true,
                cancellationSafe: true,
                customRunVerified: true,
                version: 'v1',
                runtimeDigest,
                evidenceRef: 'unit:fixture',
                execute: async () => ({ verdict: 'AC' }),
            });
        }
        const cap = service.listCapabilities().find((c) => c.mode === mode && c.runtimeId === runtimeId)!;
        assert.equal(cap.available, true);
        assert.equal(cap.customRunAvailable, false);
        await assert.rejects(
            () =>
                service.submit('one', 3, 'run', {
                    problemId: mode === 'system_design' ? 21 : 22,
                    revisionId: revId,
                    runtimeId,
                    source: manifest.starterCode[runtimeId],
                    idempotencyKey: `custom-${mode}-1`,
                    input: { arbitrary: true },
                }),
            { code: 'CUSTOM_INPUT_UNSUPPORTED' },
        );
    }
});

test('system_design execution strips hidden waves on run, persists stars/cost on AC submit, and tracks bestStars', async () => {
    const { service, coll } = await setup();
    const manifest = domain.validateManifest(systemDesignManifest());
    const draft = await service.createDraft('one', 31, 9, manifest);
    const seenJobs: any[] = [];
    const runtimeDigest = `sha256:${'c'.repeat(64)}`;
    await service.registerExecutor('system_design', 'sysdesign_sim', {
        verified: true,
        cancellationSafe: true,
        version: 'sd-v1',
        runtimeDigest,
        evidenceRef: 'unit:sd',
        execute: async (job) => {
            seenJobs.push(job);
            if (job.purpose === 'validate') {
                return { verdict: job.source === manifest.referenceSolutions.sysdesign_sim ? 'AC' : 'WA' };
            }
            if (job.purpose === 'run') {
                return {
                    verdict: 'AC',
                    timeMs: 10,
                    memoryKiB: 128,
                    systemDesignPreview: {
                        stars: 3,
                        monthlyCostUsd: 100,
                        sloMet: true,
                        waves: [{ waveId: 'wave-pub-1', visibility: 'public', passed: true }],
                        timeline: [{ tick: 0, waveId: 'wave-pub-1', visibility: 'public', rps: 2000 }],
                    },
                };
            }
            return {
                verdict: 'AC',
                timeMs: 25,
                memoryKiB: 256,
                stars: 2,
                monthlyCostUsd: -0,
                systemDesignPreview: {
                    stars: 2,
                    monthlyCostUsd: -0,
                    sloMet: true,
                    waves: [
                        { waveId: 'wave-pub-1', visibility: 'public', passed: true },
                        { waveId: 'wave-hid-1', visibility: 'hidden', passed: true, reasonCode: 'HIDDEN_OK' },
                    ],
                    timeline: [
                        { tick: 0, waveId: 'wave-pub-1', visibility: 'public', rps: 2000, droppedRps: -0 },
                        { tick: 1, waveId: 'wave-hid-1', visibility: 'hidden', rps: 10000 },
                    ],
                },
            };
        },
    });
    await service.validateDraft('one', 31, draft.revisionId, 9);
    await service.publish('one', 31, draft.revisionId, 9);

    const runAccepted = await service.submit('one', 3, 'run', {
        problemId: 31,
        revisionId: draft.revisionId,
        runtimeId: 'sysdesign_sim',
        source: manifest.starterCode.sysdesign_sim,
        idempotencyKey: 'sd-run-1',
    });
    await service.executeTask(coll('task').docs.find((t: any) => String(t.rid) === runAccepted.recordId));
    const runJob = seenJobs.find((j) => j.purpose === 'run');
    assert.equal(JSON.stringify(runJob.execution.systemDesign).includes('DO_NOT_LEAK'), false);
    assert.equal(Object.hasOwn(runJob.execution.systemDesign, 'hiddenWaves'), false);
    const runRecord = await service.getRecord('one', runAccepted.recordId, 3);
    assert.equal(runRecord.codenavi.stars, undefined);
    assert.equal(await service.bestStars('one', 3, 31), 0);

    const sub1 = await service.submit('one', 3, 'submit', {
        problemId: 31,
        revisionId: draft.revisionId,
        runtimeId: 'sysdesign_sim',
        source: manifest.referenceSolutions.sysdesign_sim,
        idempotencyKey: 'sd-sub-1',
    });
    await service.executeTask(coll('task').docs.find((t: any) => String(t.rid) === sub1.recordId));
    const sub1Rec = await service.getRecord('one', sub1.recordId, 3);
    assert.equal(sub1Rec.codenavi.stars, 2);
    assert.ok(Object.is(sub1Rec.codenavi.monthlyCostUsd, -0));
    assert.equal(sub1Rec.codenavi.systemDesignPreview.waves.length, 1);
    assert.equal(sub1Rec.codenavi.systemDesignPreview.timeline.length, 1);
    assert.ok(Object.is(sub1Rec.codenavi.systemDesignPreview.timeline[0].droppedRps, -0));
    assert.equal(await service.bestStars('one', 3, 31), 2);
    assert.equal(await service.bestStars('one', 4, 31), 0);

    const sub2 = await service.submit('one', 3, 'submit', {
        problemId: 31,
        revisionId: draft.revisionId,
        runtimeId: 'sysdesign_sim',
        source: manifest.referenceSolutions.sysdesign_sim,
        idempotencyKey: 'sd-sub-2',
    });
    const sub2Rec = coll('record').docs.find((r: any) => String(r._id) === sub2.recordId);
    assert.equal(await service.finalize(runningIdentity(sub2Rec), 4, { verdict: 'AC', stars: 3, monthlyCostUsd: 180 }), true);
    assert.equal(await service.bestStars('one', 3, 31), 3);

    const sub3 = await service.submit('one', 3, 'submit', {
        problemId: 31,
        revisionId: draft.revisionId,
        runtimeId: 'sysdesign_sim',
        source: manifest.mutantSolutions.sysdesign_sim[0],
        idempotencyKey: 'sd-sub-3',
    });
    const sub3Rec = coll('record').docs.find((r: any) => String(r._id) === sub3.recordId);
    assert.equal(await service.finalize(runningIdentity(sub3Rec), 4, { verdict: 'WA', stars: 1, monthlyCostUsd: 999 }), true);
    assert.equal(sub3Rec.codenavi.stars, undefined);
    assert.equal(sub3Rec.codenavi.monthlyCostUsd, undefined);

    const sub4 = await service.submit('one', 3, 'submit', {
        problemId: 31,
        revisionId: draft.revisionId,
        runtimeId: 'sysdesign_sim',
        source: manifest.referenceSolutions.sysdesign_sim,
        idempotencyKey: 'sd-sub-4',
    });
    const sub4Rec = coll('record').docs.find((r: any) => String(r._id) === sub4.recordId);
    await assert.rejects(() => service.finalize(runningIdentity(sub4Rec), 4, { verdict: 'AC', stars: 4 }), { code: 'INVALID_WORKER_RESULT' });
});

test('design_pattern execution strips hidden Phase C probes on run and attaches sanitized preview on authorized detail DTO', async () => {
    const { service, coll } = await setup();
    const manifest = domain.validateManifest(designPatternManifest());
    const draft = await service.createDraft('one', 41, 9, manifest);
    const runtimeDigest = `sha256:${'d'.repeat(64)}`;
    const seenJobs: any[] = [];
    for (const rt of manifest.runtimes) {
        await service.registerExecutor('design_pattern', rt, {
            verified: true,
            cancellationSafe: true,
            version: 'dp-v1',
            runtimeDigest,
            evidenceRef: 'unit:dp',
            execute: async (job) => {
                seenJobs.push(job);
                if (job.purpose === 'validate') return { verdict: job.source === manifest.referenceSolutions[rt] ? 'AC' : 'WA' };
                if (job.purpose === 'run') {
                    return {
                        verdict: 'AC',
                        timeMs: 8,
                        memoryKiB: 64,
                        designPatternPreview: {
                            patternId: 'strategy',
                            phases: { phaseA: { passed: true }, phaseB: { passed: true } },
                            structuralChecks: [{ ruleId: 'no-type-branch', kind: 'ast_branch', passed: true }],
                        },
                    };
                }
                return {
                    verdict: 'AC',
                    timeMs: 14,
                    memoryKiB: 96,
                    designPatternPreview: {
                        patternId: 'strategy',
                        phases: {
                            phaseA: { passed: true, passedCount: 1, totalCount: 1 },
                            phaseB: { passed: true, passedCount: 1, totalCount: 1 },
                            phaseC: { passed: true, passedCount: 2, totalCount: 2, reasonCode: 'OCP_PASSED' },
                        },
                        metrics: { scoreDelta: -0 },
                    },
                };
            },
        });
    }
    await service.validateDraft('one', 41, draft.revisionId, 9);
    await service.publish('one', 41, draft.revisionId, 9);

    const runAccepted = await service.submit('one', 3, 'run', {
        problemId: 41,
        revisionId: draft.revisionId,
        runtimeId: 'python',
        source: manifest.starterCode.python,
        idempotencyKey: 'dp-run-1',
    });
    await service.executeTask(coll('task').docs.find((t: any) => String(t.rid) === runAccepted.recordId));
    const runJob = seenJobs.find((j) => j.purpose === 'run');
    assert.equal(JSON.stringify(runJob.execution.designPattern).includes('DO_NOT_LEAK'), false);
    assert.equal(Object.hasOwn(runJob.execution.designPattern.phases.phaseC, 'probeHarness'), false);

    const subAccepted = await service.submit('one', 3, 'submit', {
        problemId: 41,
        revisionId: draft.revisionId,
        runtimeId: 'python',
        source: manifest.referenceSolutions.python,
        idempotencyKey: 'dp-sub-1',
    });
    await service.executeTask(coll('task').docs.find((t: any) => String(t.rid) === subAccepted.recordId));
    const subRecord = await service.getRecord('one', subAccepted.recordId, 3);
    const history = await service.history('one', 3, 41);
    assert.equal(Object.hasOwn(history.items[0], 'designPatternPreview'), false);
    const detail = domain.publicRecord(subRecord, true);
    assert.equal(detail.designPatternPreview.phases.phaseC.passed, true);
    assert.ok(Object.is(detail.designPatternPreview.metrics.scoreDelta, -0));
});

test('catalog projection enforces mode filter, world, patternFamily, bestStars, and strips hidden sections', async () => {
    const { service, coll } = await setup();
    const sdManifest = domain.validateManifest(systemDesignManifest());
    const dpManifest = domain.validateManifest(designPatternManifest());
    await service.createProblemDoc('one', 9, sdManifest, { problemId: 51 });
    await service.createProblemDoc('one', 9, dpManifest, { problemId: 52 });
    const sdRev = { _id: 'rev-cat-sd', domainId: 'one', problemId: 51, status: 'published', manifest: sdManifest, digest: domain.digest(sdManifest) };
    const dpRev = { _id: 'rev-cat-dp', domainId: 'one', problemId: 52, status: 'published', manifest: dpManifest, digest: domain.digest(dpManifest) };
    await coll('codenavi.revisions').insertOne(sdRev);
    await coll('codenavi.revisions').insertOne(dpRev);
    await coll('codenavi.publications').insertOne({ domainId: 'one', problemId: 51, revisionId: sdRev._id });
    await coll('codenavi.publications').insertOne({ domainId: 'one', problemId: 52, revisionId: dpRev._id });
    await coll('record').insertOne({
        domainId: 'one',
        pid: 51,
        uid: 3,
        codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', stars: 3 },
    });

    const sdCatalog = await service.catalog('one', { id: 3, permissions: { viewProblem: true, viewHidden: true } } as any, { mode: 'system_design' });
    assert.equal(sdCatalog.total, 1);
    assert.equal(sdCatalog.items[0].world, 'world-1-surge');
    assert.equal(sdCatalog.items[0].bestStars, 3);
    assert.equal(sdCatalog.items[0].progress, 'solved');
    assert.equal(JSON.stringify(sdCatalog).includes('DO_NOT_LEAK'), false);

    const dpCatalog = await service.catalog('one', { id: 3, permissions: { viewProblem: true, viewHidden: true } } as any, { mode: 'design_pattern' });
    assert.equal(dpCatalog.total, 1);
    assert.equal(dpCatalog.items[0].patternFamily, 'behavioral');
    assert.equal(dpCatalog.items[0].bestStars, null);
    assert.equal(dpCatalog.items[0].progress, 'unattempted');
});

test('memory store enforces TTL expiry deterministically', async () => {
    const store = new MemoryStore();
    const sessions = store.collection('ttl.sessions') as any;
    await sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await sessions.insertOne({ _id: 'expired', expiresAt: new Date(Date.now() - 1000), marker: true });
    await sessions.insertOne({ _id: 'active', expiresAt: new Date(Date.now() + 60000), marker: true });

    assert.equal(await sessions.findOne({ _id: 'expired' }), null);
    assert.equal((await sessions.findOne({ _id: 'active' }))?.marker, true);
    assert.equal(await sessions.countDocuments(), 1);
    assert.deepEqual((await sessions.find().toArray()).map((doc: any) => doc._id), ['active']);

    await sessions.updateOne({ _id: 'active' }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal(await sessions.countDocuments(), 0);

    const delayed = store.collection('ttl.delayed') as any;
    await delayed.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 30 });
    await delayed.insertOne({ _id: 'within-ttl', expiresAt: new Date(Date.now() - 1000) });
    await delayed.insertOne({ _id: 'beyond-ttl', expiresAt: new Date(Date.now() - 31000) });
    assert.deepEqual((await delayed.find().sort({ _id: 1 }).toArray()).map((doc: any) => doc._id), ['within-ttl']);

    await sessions.insertOne({ _id: 'array-ttl', expiresAt: [new Date(Date.now() + 60000), new Date(Date.now() - 1000)] });
    assert.equal(await sessions.findOne({ _id: 'array-ttl' }), null);
    await assert.rejects(() => sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: Number.NaN }), /finite non-negative/);
});
