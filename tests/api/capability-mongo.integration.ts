/** Real Mongo proof for shared executor capability registration and exact queue routing. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../apps/api/src/repositories/store.ts';
import { CodeNaviService } from '../../apps/api/src/modules/core/codenavi-service.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const databaseName = `codenavi_capability_${randomUUID().replaceAll('-', '')}`;
const runtimeDigest = `sha256:${'a'.repeat(64)}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let client: MongoClient;
let db: any;

function revision() {
    const manifest = {
        contractVersion: 1,
        title: 'Capability routing fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        limits: { maxSourceBytes: 10000 },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
    };
    const digest = domain.digest(manifest);
    return {
        _id: 'capability-revision-one',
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
                    executorVersion: 'mongo-capability-v1',
                    runtimeDigest,
                },
            },
        },
    };
}

function executor(version: string, execute: (job: any) => Promise<any>) {
    return {
        verified: true,
        cancellationSafe: true,
        version,
        runtimeDigest,
        evidenceRef: 'integration:capability-routing',
        execute,
    };
}

describe('Mongo shared capability registry and routing', { concurrency: false, timeout: 60000 }, () => {
    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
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
        db = client.db(databaseName);
    }, { timeout: 60000 });

    after(async () => {
        if (db) await db.dropDatabase().catch(() => {});
        if (client) await client.close();
        if (mongod) await mongod.stop();
    });

    it('admits through a fresh shared registration and routes only to the exact certified worker', async () => {
        const store = new MongoStore(db, client);
        const api = new CodeNaviService(store, { worker: false });
        const worker = new CodeNaviService(store, { worker: true, concurrency: 1 });
        const wrongVersion = new CodeNaviService(store, { worker: true, concurrency: 1 });
        const unrelated = new CodeNaviService(store, { worker: true, concurrency: 1 });
        await Promise.all([api.initialize(), worker.initialize(), wrongVersion.initialize(), unrelated.initialize()]);
        const rev = revision();
        await db.collection('codenavi.revisions').insertOne(rev);
        await db.collection('codenavi.publications').insertOne({ domainId: 'one', problemId: 7, revisionId: rev._id });
        let executions = 0;
        const unregister = await worker.registerExecutor('stdin_stdout', 'python', executor('mongo-capability-v1', async () => {
            executions++;
            return { verdict: 'AC', reasonCode: 'MONGO_CAPABILITY_TEST', timeMs: 1, memoryKiB: 1 };
        }));
        wrongVersion.capabilities.set('stdin_stdout:python', executor('mongo-capability-v2', async () => ({ verdict: 'AC' })));
        unrelated.capabilities.set('stdin_stdout:javascript', executor('mongo-capability-v1', async () => ({ verdict: 'AC' })));
        try {
            assert.equal(api.capabilities.size, 0);
            const advertised = await api.listSharedCapabilities();
            assert.equal(advertised.length, 1);
            assert.equal(advertised[0].version, 'mongo-capability-v1');
            const submitted = await api.submit('one', 3, 'submit', {
                problemId: 7,
                revisionId: rev._id,
                runtimeId: 'python',
                source: 'print(3)',
                idempotencyKey: randomUUID(),
            });
            const task = await db.collection('tasks').findOne({ type: 'codenavi', status: 'pending' });
            assert.ok(task);
            assert.equal(task.capabilityKey, 'stdin_stdout:python');
            assert.equal(task.executorVersion, 'mongo-capability-v1');
            assert.equal(task.runtimeDigest, runtimeDigest);

            await Promise.all([wrongVersion.drainQueue(), unrelated.drainQueue()]);
            assert.equal((await db.collection('tasks').findOne({ _id: task._id }))?.status, 'pending');
            await worker.drainQueue();
            let record: any = null;
            const deadline = Date.now() + 10000;
            while (Date.now() < deadline) {
                record = await api.getRecord('one', submitted.recordId, 3);
                if (record.codenavi.lifecycle === 'finished') break;
                await delay(25);
            }
            assert.equal(record?.codenavi?.lifecycle, 'finished');
            assert.equal(record?.codenavi?.verdict, 'AC');
            assert.equal(executions, 1);
            assert.equal(await db.collection('tasks').countDocuments({ _id: task._id }), 0);
        } finally {
            await unregister();
            await Promise.all([api.destroy(), worker.destroy(), wrongVersion.destroy(), unrelated.destroy()]);
        }
    });

    it('does not admit through an expired registration', async () => {
        const store = new MongoStore(db, client);
        const api = new CodeNaviService(store, { worker: false });
        const worker = new CodeNaviService(store, { worker: false });
        await Promise.all([api.initialize(), worker.initialize()]);
        const rev = revision();
        await db.collection('codenavi.revisions').deleteMany({});
        await db.collection('codenavi.publications').deleteMany({});
        await db.collection('codenavi.revisions').insertOne(rev);
        await db.collection('codenavi.publications').insertOne({ domainId: 'one', problemId: 7, revisionId: rev._id });
        const unregister = await worker.registerExecutor('stdin_stdout', 'python', executor('mongo-capability-v1', async () => ({ verdict: 'AC' })));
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
                    idempotencyKey: randomUUID(),
                }),
                { code: 'CAPABILITY_UNAVAILABLE' },
            );
        } finally {
            await unregister();
            await Promise.all([api.destroy(), worker.destroy()]);
        }
    });
});
