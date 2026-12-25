/** Real Mongo operational-inventory drill for backup/restore count verification. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { MongoClient } from 'mongodb';

const databaseName = `codenavi_ops_${randomUUID().replaceAll('-', '')}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let uri = '';

function inspect(mode: 'inspect' | 'drain') {
    return spawnSync(process.execPath, ['infra/scripts/ops/ops-data.cjs', mode], {
        encoding: 'utf8',
        env: { ...process.env, CODENAVI_MONGO_URL: uri, CODENAVI_MONGO_DB: databaseName },
    });
}

describe('Mongo operational inventory', { concurrency: false, timeout: 60000 }, () => {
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

    it('counts every non-system collection dynamically and fails drain while work is unsafe', async () => {
        const client = await MongoClient.connect(uri);
        try {
            const db = client.db(databaseName);
            await db.collection('records').insertOne({ codenavi: { lifecycle: 'running', cleanupPending: true } });
            await db.collection('codenavi.operations').insertOne({ keyHash: 'pending' });
            await db.collection('codenavi.revisions').insertOne({ validationActive: true });
            await db.collection('codenavi.future.inventory').insertOne({ value: 1 });

            const active = inspect('drain');
            assert.equal(active.status, 3, active.stderr);
            const activeBody = JSON.parse(active.stdout);
            assert.equal(activeBody.activeOrCleanupPending, 1);
            assert.equal(activeBody.pendingReservations, 1);
            assert.equal(activeBody.activeValidations, 1);
            assert.equal(activeBody.counts['codenavi.future.inventory'], 1);
            assert.equal(activeBody.counts.records, 1);
            assert.ok(Object.keys(activeBody.counts).every((name) => !name.startsWith('system.')));

            await db.collection('records').updateOne({}, { $set: { 'codenavi.lifecycle': 'finished', 'codenavi.cleanupPending': false } });
            await db.collection('codenavi.operations').updateOne({}, { $set: { readyAt: new Date() } });
            await db.collection('codenavi.revisions').updateOne({}, { $set: { validationActive: false } });
            const drained = inspect('drain');
            assert.equal(drained.status, 0, drained.stderr);
            assert.deepEqual(JSON.parse(drained.stdout).counts, JSON.parse(active.stdout).counts);
        } finally {
            try {
                await client.db(databaseName).dropDatabase();
            } finally {
                await client.close();
            }
        }
    });
});
