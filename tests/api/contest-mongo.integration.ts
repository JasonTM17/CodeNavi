/** Real Mongo contest registration concurrency drill. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../apps/api/src/repositories/store.ts';
import { CodeNaviService } from '../../apps/api/src/modules/core/codenavi-service.ts';

const databaseName = `codenavi_contest_${randomUUID().replaceAll('-', '')}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let uri = '';

function user(uid: number) {
    return { id: uid, name: `User ${uid}`, permissions: { submit: true } } as any;
}

describe('Mongo concurrent contest registration', { concurrency: false, timeout: 60000 }, () => {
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

    it('keeps same-user registration idempotent and distinct-user registration exactly once', async () => {
        const client = await MongoClient.connect(uri);
        try {
            const db = client.db(databaseName);
            const store = new MongoStore(db, client);
            const service = new CodeNaviService(store, { worker: false });
            await service.initialize();
            const now = Date.now();
            const contestId = randomUUID();
            await service.contests.insertOne({
                _id: contestId,
                domainId: 'one',
                title: 'Concurrency Cup',
                description: '',
                problemIds: [1],
                startAt: new Date(now - 60000),
                endAt: new Date(now + 60000),
                freezeAt: null,
                penaltyMinutes: 20,
                status: 'published',
                createdBy: 1,
                createdAt: new Date(now - 60000),
                updatedAt: new Date(now - 60000),
            });

            const sameUser = await Promise.all(Array.from({ length: 16 }, () => service.registerContest('one', contestId, user(2))));
            assert.equal(await service.contestRegistrations.countDocuments({ domainId: 'one', contestId, uid: 2 }), 1);
            assert.ok(sameUser.every((result) => result.registered === true && result.participantCount === 1));
            assert.equal(new Set(sameUser.map((result) => new Date(result.joinedAt).getTime())).size, 1);

            const distinct = await Promise.all(Array.from({ length: 16 }, (_, index) => service.registerContest('one', contestId, user(10 + index))));
            assert.equal(await service.contestRegistrations.countDocuments({ domainId: 'one', contestId }), 17);
            const rows = await service.contestRegistrations.find({ domainId: 'one', contestId }).sort({ uid: 1 }).toArray();
            assert.equal(new Set(rows.map((row) => row.uid)).size, 17);
            assert.deepEqual(rows.filter((row) => row.uid >= 10).map((row) => row.uid), Array.from({ length: 16 }, (_, index) => 10 + index));
        } finally {
            try {
                await client.db(databaseName).dropDatabase();
            } finally {
                await client.close();
            }
        }
    });
});
