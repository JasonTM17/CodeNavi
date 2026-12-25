/** Real Mongo game run-budget drill: two independent processes must share one daily budget. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../apps/api/src/platform/store.ts';
import { GameContext } from '../../apps/api/src/contexts/game/service/game-context.ts';
import { SubmissionRepository } from '../../apps/api/src/contexts/submission/repository/submission-repository.ts';

const databaseName = `codenavi_game_${randomUUID().replaceAll('-', '')}`;
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let uri = '';

const campaign = {
    worlds: [{ id: 'world-1-surge', maxStars: 3 }],
    levels: [{ levelId: '41', worldId: 'world-1-surge', chapterId: 'world-1-surge-c01', isBoss: false, pillar: 'system_design' }],
};

function contextFor(store: any) {
    return new GameContext(store, { records: new SubmissionRepository(store), campaign: () => campaign });
}

describe('Mongo shared game run budget', { concurrency: false, timeout: 60000 }, () => {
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
        uri = mongod!.getUri();
    });

    after(async () => {
        if (mongod) await mongod.stop();
    });

    it('two processes spend and refuse the same daily budget', async () => {
        const now = new Date('2026-04-08T02:00:00Z');
        const clientA = await MongoClient.connect(uri, { serverSelectionTimeoutMS: 10000 });
        const clientB = await MongoClient.connect(uri, { serverSelectionTimeoutMS: 10000 });
        const db = databaseName;
        const storeA = new MongoStore(clientA.db(db));
        const storeB = new MongoStore(clientB.db(db));
        const gameA = contextFor(storeA);
        const gameB = contextFor(storeB);
        await gameA.createIndexes();

        try {
            const first = await gameA.reserveRun('default', 21, '41', 'design-shared', now);
            assert.equal(first.counted, true, 'the first process consumes a run');
            const seenByOther = await gameB.reserveRun('default', 21, '41', 'design-shared', now);
            assert.equal(seenByOther.counted, false, 'the second process recognises the same design and spends nothing');
            assert.equal(seenByOther.runsUsed, 1, 'the budget is read from shared storage, not process memory');

            const distinct = await gameB.reserveRun('default', 21, '41', 'design-other', now);
            assert.equal(distinct.counted, true);
            assert.equal(await gameA.runsToday('default', 21, now), 2, 'both processes see the same day count');

            // Concurrent first-use of the same key must not double-charge: one insert wins,
            // the other falls back to the existing row.
            const raced = await Promise.all([
                gameA.reserveRun('default', 22, '41', 'design-race', now),
                gameB.reserveRun('default', 22, '41', 'design-race', now),
            ]);
            assert.equal(raced.filter((entry) => entry.counted).length, 1, 'exactly one attempt is charged');
            assert.equal(await gameA.runsToday('default', 22, now), 1);
        } finally {
            await Promise.all([storeA.close(), storeB.close(), clientA.close(), clientB.close()]);
        }
    });

    it('hint unlocks are unique per tier across processes', async () => {
        const client = await MongoClient.connect(uri, { serverSelectionTimeoutMS: 10000 });
        const game = contextFor(new MongoStore(client.db(databaseName)));
        try {
            const opened = await game.openHint('default', 31, '41', 'solution', new Date());
            assert.equal(opened.capped, true);
            const again = await game.openHint('default', 31, '41', 'solution', new Date());
            assert.equal(again.opened, false, 'the unique index keeps a tier from being opened twice');
        } finally {
            await client.close();
        }
    });
});
