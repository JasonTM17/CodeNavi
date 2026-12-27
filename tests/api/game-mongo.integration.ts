/** Real Mongo game run-budget drill: two independent processes must share one daily budget. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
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

function contextFor(store: any, manifest: any = campaign) {
    return new GameContext(store, { records: new SubmissionRepository(store), campaign: () => manifest });
}

async function twoClients() {
    const clientA = await MongoClient.connect(uri, { serverSelectionTimeoutMS: 10000 });
    const clientB = await MongoClient.connect(uri, { serverSelectionTimeoutMS: 10000 });
    return {
        clientA,
        clientB,
        storeA: new MongoStore(clientA.db(databaseName)),
        storeB: new MongoStore(clientB.db(databaseName)),
    };
}

describe('Mongo shared game run budget', { concurrency: false, timeout: 90000 }, () => {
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

    it('concurrent hint upserts across two Mongo clients open exactly once without duplicate-key errors', async () => {
        const { clientA, clientB, storeA, storeB } = await twoClients();
        const gameA = contextFor(storeA);
        const gameB = contextFor(storeB);
        await gameA.createIndexes();
        try {
            const calls = Array.from({ length: 12 }, (_, i) =>
                (i % 2 === 0 ? gameA : gameB).openHint('default', 4101, '41', 'solution', new Date()));
            const results = await Promise.all(calls);
            assert.equal(results.filter((entry) => entry.opened).length, 1);
            assert.equal(results.filter((entry) => !entry.opened).length, 11);
            assert.equal(
                await storeA.collection('codenavi.game.hintunlocks').countDocuments({ domainId: 'default', uid: 4101 }),
                1,
            );
        } finally {
            await Promise.all([clientA.close(), clientB.close()]);
        }
    });

    it('releasing one process hold does not delete another process hold and commit settles durably', async () => {
        const { clientA, clientB, storeA, storeB } = await twoClients();
        const gameA = contextFor(storeA);
        const gameB = contextFor(storeB);
        await gameA.createIndexes();
        const now = new Date('2026-04-08T03:00:00Z');
        try {
            const first = await gameA.reserveRun('default', 4201, '41', 'shared-inflight-design', now);
            const second = await gameB.reserveRun('default', 4201, '41', 'shared-inflight-design', now);
            assert.equal(first.counted, true);
            assert.equal(second.counted, false);

            await gameA.releaseReservation('default', 4201, first, now);
            assert.equal(await gameB.runsToday('default', 4201, now), 1, 'process B still holds its ref after A fails');

            const settled = await gameB.commitRun('default', 4201, second, 'mongo-record-4201', now);
            assert.equal(settled.settled, true);
            assert.equal(settled.runsUsed, 1);

            const replayAfterSettle = await gameA.reserveRun('default', 4201, '41', 'shared-inflight-design', now);
            assert.equal(replayAfterSettle.counted, false);
            assert.equal(await gameA.runsToday('default', 4201, now), 1);
        } finally {
            await Promise.all([clientA.close(), clientB.close()]);
        }
    });

    it('keyset campaign record reads paginate exact BSON ObjectId ties without drops or duplicates', async () => {
        const clientA = await MongoClient.connect(uri, { serverSelectionTimeoutMS: 10000 });
        const storeA = new MongoStore(clientA.db(databaseName));
        const sub = new SubmissionRepository(storeA as any) as any;
        try {
            const uid = 9901;
            const total = 2105;
            const ids = Array.from({ length: total }, () => new ObjectId()).sort((a, b) => (a.toHexString() < b.toHexString() ? -1 : 1));
            const baseTime = Date.parse('2026-04-06T00:00:00Z'); // Monday in Vietnam (W15)
            for (let start = 0; start < total; start += 100) {
                const batch = [];
                for (let i = start; i < Math.min(total, start + 100); i += 1) {
                    const createdAt = new Date(baseTime + Math.floor(i / 7) * 1000); // 7 docs share each createdAt ms
                    batch.push(storeA.collection('records').insertOne({
                        _id: ids[i],
                        domainId: 'default',
                        uid,
                        pid: 41,
                        code: '',
                        codenavi: {
                            purpose: 'submit',
                            lifecycle: 'finished',
                            verdict: 'AC',
                            mode: 'system_design',
                            stars: i >= 2000 ? 3 : 1,
                            createdAt,
                            updatedAt: createdAt,
                        },
                    }));
                }
                await Promise.all(batch);
            }

            const rows = await sub.finishedCampaignRecords('default', uid, ['system_design']);
            assert.equal(rows.length, total, 'all pages returned, no 5000 or 1000 cap');
            assert.equal(new Set(rows.map((r: any) => String(r._id))).size, total, 'zero duplicates and zero skips at tie boundaries');
            assert.equal(Math.max(...rows.map((r: any) => r.codenavi.stars)), 3, 'newest stars after row 2000 included');

            const game = contextFor(storeA);
            const weekly = await game.weekly('default', { id: uid, name: 'Weekly Tester', role: 'learner', permissions: { submit: true } } as any, new Date(baseTime + 3600000));
            assert.equal(weekly.viewer?.points, 3, 'weekly dedup takes max 3 stars for level 41');
            assert.equal(weekly.viewer?.clearedLevels, 1);
        } finally {
            await clientA.close();
        }
    });

    it('quota ceiling from manifest rules holds under cross-process bursts without leaking rejected holds', async () => {
        const { clientA, clientB, storeA, storeB } = await twoClients();
        const limitedCampaign = { ...campaign, rules: { dailyRunQuota: 4, worldUnlockStarRatio: 0.7 } };
        const gameA = contextFor(storeA, limitedCampaign);
        const gameB = contextFor(storeB, limitedCampaign);
        await gameA.createIndexes();
        const now = new Date('2026-04-08T04:00:00Z');
        try {
            // Sequential fill reaches the exact limit deterministically.
            for (let i = 0; i < 4; i += 1) {
                const reserved = await gameA.reserveRun('default', 4301, '41', `prefill-${i}`, now);
                assert.equal(reserved.counted, true);
            }
            const afterLimit = await gameB.reserveRun('default', 4301, '41', 'one-too-many', now).then(
                () => null,
                (error: any) => error,
            );
            assert.equal(afterLimit?.code, 'GAME_DAILY_RUN_QUOTA');
            assert.equal(afterLimit?.status, 429);
            assert.equal(await gameA.runsToday('default', 4301, now), 4);

            // Ten concurrent brand-new designs against an already-full budget all fail 429 cleanly.
            const burstFull = await Promise.allSettled(
                Array.from({ length: 10 }, (_, i) =>
                    (i % 2 === 0 ? gameA : gameB).reserveRun('default', 4301, '41', `burst-full-${i}`, now)),
            );
            assert.equal(burstFull.filter((entry) => entry.status === 'fulfilled').length, 0);
            for (const entry of burstFull) {
                assert.equal(entry.status, 'rejected');
                if (entry.status === 'rejected') assert.equal(entry.reason?.code, 'GAME_DAILY_RUN_QUOTA');
            }
            assert.equal(await gameB.runsToday('default', 4301, now), 4, 'rejected bursts leave zero parked rows');

            // Mixed simultaneous thundering herd from empty: survivors never exceed limit and
            // surviving row count equals the exact number of admitted reservations.
            const herd = await Promise.allSettled(
                Array.from({ length: 12 }, (_, i) =>
                    (i % 2 === 0 ? gameA : gameB).reserveRun('default', 4302, '41', `herd-${i}`, now)),
            );
            const admitted = herd.filter((entry) => entry.status === 'fulfilled').length;
            const remaining = await gameA.runsToday('default', 4302, now);
            assert.ok(remaining <= 4, `daily budget 4 never overshoots under race, saw ${remaining}`);
            assert.equal(remaining, admitted, 'every admitted reservation accounts for exactly one surviving row');
        } finally {
            await Promise.all([clientA.close(), clientB.close()]);
        }
    });
});
