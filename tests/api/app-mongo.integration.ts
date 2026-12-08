/** Mongo-backed HTTP readiness/persistence proof. */
import { it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { createApp } from '../../apps/api/src/app.ts';
import { MongoStore } from '../../apps/api/src/repositories/store.ts';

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
