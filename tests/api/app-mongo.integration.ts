/** Mongo-backed HTTP readiness/persistence proof. */
import { it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { createApp } from '../../apps/api/src/app.ts';
import { MongoStore } from '../../apps/api/src/platform/store.ts';

const databaseName = `codenavi_ready_${randomUUID().replaceAll('-', '')}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let uri = '';

before(async () => {
    const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
    if (externalMongoUrl) {
        uri = externalMongoUrl;
        return;
    }
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongod = await MongoMemoryServer.create({
        binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
        instance: { dbName: databaseName },
    });
    uri = mongod.getUri();
}, { timeout: 60000 });

after(async () => {
    if (mongod) await mongod.stop();
});

it('reports mongo readiness and fails closed with 503 after dependency loss', async () => {
    const client = await MongoClient.connect(uri);
    const store = new MongoStore(client.db(databaseName), client);
    const app = createApp({ store, devLocal: false, seedProblems: false, worker: false, port: 0, sessionSecret: 'readyz-test-secret-with-at-least-32-chars' });
    const info = await app.start();
    try {
        const ready = await fetch(`${info.origin}/readyz`);
        assert.equal(ready.status, 200);
        assert.equal((await ready.json()).store, 'mongo');
        await client.close();
        const degraded = await fetch(`${info.origin}/readyz`);
        assert.equal(degraded.status, 503);
        assert.equal((await degraded.json()).error.code, 'STORE_NOT_READY');
    } finally {
        await app.close();
        if (!client.closed) await client.close();
    }
});

it('matches catalog tags with the same input-trimmed, case-insensitive, literal exact-label contract as MemoryStore', async () => {
    const client = await MongoClient.connect(uri);
    const db = client.db(databaseName);
    const store = new MongoStore(db, client);
    const domainId = `catalog-${randomUUID()}`;
    const fixtures = [
        { problemId: 1, tags: ['Array', 'literal.+'] },
        { problemId: 2, tags: ['array', 'literalZZ'] },
        { problemId: 3, tags: ['other'] },
        { problemId: 4, tags: [' Array '] },
    ];
    const idsFor = async (tag: string) => {
        const result = await store.catalogQuery({
            domainId,
            uid: 9,
            includeHidden: true,
            tag,
            page: 1,
            pageSize: 20,
        });
        return result.items.map((item: any) => item.pdoc.docId);
    };

    try {
        for (const fixture of fixtures) {
            const revisionId = `rev-${fixture.problemId}`;
            await db.collection('problems').insertOne({ domainId, docId: fixture.problemId, owner: 9, hidden: false });
            await db.collection('codenavi.revisions').insertOne({
                _id: revisionId,
                domainId,
                problemId: fixture.problemId,
                status: 'published',
                manifest: {
                    title: `Problem ${fixture.problemId}`,
                    tags: fixture.tags,
                    mode: 'stdin_stdout',
                    difficulty: 'easy',
                },
            });
            await db.collection('codenavi.publications').insertOne({ domainId, problemId: fixture.problemId, revisionId });
        }

        assert.deepEqual(await idsFor('array'), [1, 2], 'stored labels are exact; only filter input is trimmed');
        assert.deepEqual(await idsFor('ARRAY'), [1, 2]);
        assert.deepEqual(await idsFor('  array  '), [1, 2]);
        assert.deepEqual(await idsFor('literal.+'), [1], 'regex characters must be literal, not a wildcard');
        assert.deepEqual(await idsFor(' LITERAL.+ '), [1]);
        assert.deepEqual(await idsFor('   '), [1, 2, 3, 4]);
        assert.deepEqual(await idsFor('missing'), []);
    } finally {
        await Promise.all([
            db.collection('problems').deleteMany({ domainId }),
            db.collection('codenavi.revisions').deleteMany({ domainId }),
            db.collection('codenavi.publications').deleteMany({ domainId }),
        ]);
        await client.close();
    }
});
