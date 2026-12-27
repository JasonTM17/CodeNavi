import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { createApp } from '../../apps/api/src/app.ts';
import { CodeNaviService } from '../../apps/api/src/application/codenavi-service.ts';
import { GameContext } from '../../apps/api/src/contexts/game/service/game-context.ts';
import { SubmissionRepository } from '../../apps/api/src/contexts/submission/repository/submission-repository.ts';
import { campaignFromCatalogs } from '../../apps/api/src/bootstrap/content/campaign-catalog.ts';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import domain from '../../apps/api/src/domain/bridge.ts';

const require = createRequire(import.meta.url);
const progression = require('../../apps/api/src/domain/progression.cjs') as any;

const REAL_CAMPAIGN = JSON.parse(readFileSync('content/game/campaign.json', 'utf8'));

function modeForPillar(pillar: string) {
    if (pillar === 'system_design') return 'system_design';
    if (pillar === 'design_pattern') return 'design_pattern';
    if (pillar === 'sql') return 'sql_query';
    return 'stdin_stdout';
}

function makeRecord(uid: number, pid: number, stars: number, mode: string, createdAt: Date, verdict = 'AC') {
    return {
        _id: new ObjectId(),
        domainId: 'default',
        uid,
        pid,
        lang: 'sysdesign_sim',
        code: '',
        status: 0,
        score: 0,
        codenavi: {
            purpose: 'submit',
            lifecycle: 'finished',
            verdict,
            mode,
            stars,
            createdAt,
            updatedAt: createdAt,
        },
    };
}

function contextOn(store: MemoryStore, campaign: any, sources: Record<string, unknown> = {}) {
    return new GameContext(store, { records: new SubmissionRepository(store), campaign: () => campaign, ...sources } as any);
}

function submissionKeyHash(uid: number, idempotencyKey: string) {
    return domain.digest(['default', uid, 'submit', idempotencyKey]);
}

async function seedAdmissionOperation(
    store: MemoryStore,
    operation: { uid: number; keyHash: string; recordId: string; quotaUnitRef?: string },
) {
    await store.collection('codenavi.operations').insertOne({
        domainId: 'default',
        uid: operation.uid,
        purpose: 'submit',
        keyHash: operation.keyHash,
        fingerprint: 'test-fingerprint',
        recordId: operation.recordId,
        ...(operation.quotaUnitRef !== undefined ? { quotaUnitRef: operation.quotaUnitRef } : {}),
        createdAt: new Date('2026-03-01T00:00:00Z'),
    });
}

function campaignWithQuota(dailyRunQuota: number) {
    return {
        rules: { dailyRunQuota, worldUnlockStarRatio: 0.7 },
        worlds: [{ id: 'w1', maxStars: 9 }],
        levels: [{ levelId: '41', worldId: 'w1', chapterId: 'w1-c01', isBoss: false, pillar: 'system_design' }],
    };
}

function gameSessionHeaders(origin: string, sessionRes: Response, csrf: string) {
    return {
        'Content-Type': 'application/json',
        Origin: origin,
        Cookie: (sessionRes.headers.get('set-cookie') || '').split(';')[0],
        'X-CodeNavi-CSRF': csrf,
    };
}

test('unit: identical design on different campaign levels each consumes budget', async () => {
    const now = new Date('2026-03-04T03:00:00Z');
    const game = contextOn(new MemoryStore(), REAL_CAMPAIGN);
    await game.createIndexes();
    const first = await game.reserveRun('default', 7, '41', '{"nodes":[{"id":"a"}],"edges":[]}', now);
    const second = await game.reserveRun('default', 7, '42', '{"nodes":[{"id":"a"}],"edges":[]}', now);
    assert.equal(first.counted, true);
    assert.equal(second.counted, true, 'level 42 has its own design identity; it must not ride level 41 free replay');
    assert.equal(second.runsUsed, 2);
    assert.equal(await game.runsToday('default', 7, now), 2);
});

test('unit: whitespace and key order of JSON topology do not create new budget charges', async () => {
    const now = new Date('2026-03-04T03:00:00Z');
    const game = contextOn(new MemoryStore(), REAL_CAMPAIGN);
    await game.createIndexes();
    const compact = await game.reserveRun('default', 8, '41', '{"nodes":[{"type":"client","id":"c1"}],"edges":[]}', now);
    const pretty = await game.reserveRun(
        'default',
        8,
        '41',
        '{\n  "edges": [],\n  "nodes": [ { "id": "c1", "type": "client" } ]\n}\n',
        now,
    );
    assert.equal(compact.counted, true);
    assert.equal(compact.designDigest, pretty.designDigest, 'canonical JSON digest ignores formatting and key order');
    assert.equal(pretty.counted, false);
    assert.equal(pretty.runsUsed, 1);
});

test('unit: hold release is isolated per holder and commit settles the shared budget unit', async () => {
    const now = new Date('2026-03-04T05:00:00Z');
    const game = contextOn(new MemoryStore(), REAL_CAMPAIGN);
    await game.createIndexes();

    const first = await game.reserveRun('default', 21, '41', 'iso-design', now);
    const second = await game.reserveRun('default', 21, '41', 'iso-design', now);
    assert.equal(first.counted, true);
    assert.equal(second.counted, false);

    const releasedFirst = await game.releaseReservation('default', 21, first, now);
    assert.equal(releasedFirst.released, true);
    assert.equal(await game.runsToday('default', 21, now), 1, 'second in-flight holder still owns its ref');

    // Double release on the same reservation handle must be a no-op (never steal another holder ref).
    await game.releaseReservation('default', 21, first, now);
    const committed = await game.commitRun('default', 21, second, 'rec-iso-1', now);
    assert.equal(committed.settled, true);
    assert.equal(committed.runsUsed, 1);
    assert.equal(await game.runsToday('default', 21, now), 1);

    const laterReplay = await game.reserveRun('default', 21, '41', 'iso-design', now);
    assert.equal(laterReplay.counted, false);
    assert.equal(laterReplay.holdsRef, false);
});

test('unit: abandoned in-flight holds older than 15 minutes are swept on logical clock', async () => {
    const now = new Date('2026-03-04T05:00:00Z'); // 12:00 VN time
    const game = contextOn(new MemoryStore(), REAL_CAMPAIGN);
    await game.createIndexes();
    await game.reserveRun('default', 22, '41', 'crashed-worker-hold', now);
    const later = new Date(now.getTime() + 16 * 60000); // 16 minutes later, same VN day
    const next = await game.reserveRun('default', 22, '41', 'fresh-design-after-crash', later);
    assert.equal(next.counted, true);
    assert.equal(next.runsUsed, 1, 'abandoned hold from crashed process is reclaimed so budget is not leaked for a day');
});

test('unit: an admitted hold survives the stale sweep and settles with its record id (quota 2)', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, campaignWithQuota(2), { records: repo, admission: repo });
    const uid = 701;
    const t0 = new Date('2026-03-04T05:00:00Z');
    const first = await game.reserveRun('default', uid, '41', 'design-A', t0, 'q4-key-A');
    assert.equal(first.counted, true);
    assert.equal(first.keyHash, submissionKeyHash(uid, 'q4-key-A'));
    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, 'q4-key-A'),
        recordId: 'rec-A',
        quotaUnitRef: first.usageId,
    });

    const later = new Date(t0.getTime() + 16 * 60000);
    const second = await game.reserveRun('default', uid, '41', 'design-B', later, 'q4-key-B');
    assert.equal(second.counted, true);
    assert.equal(second.runsUsed, 2);

    const rowA = await store.collection('codenavi.game.runs').findOne({ _id: first.usageId });
    assert.ok(rowA, 'admitted hold row must not be deleted as an abandoned hold');
    assert.equal(rowA.settled, true, 'stale admitted hold is settled from admission evidence');
    assert.equal(rowA.recordId, 'rec-A');
    assert.equal(rowA.refs, 1, 'reconciling settlement preserves the existing refs');
    assert.equal(await game.runsToday('default', uid, later), 2);
});

test('unit: quota 1 refuses a new design after the admitted stale hold settles', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, campaignWithQuota(1), { records: repo, admission: repo });
    const uid = 702;
    const t0 = new Date('2026-03-04T05:10:00Z');
    const first = await game.reserveRun('default', uid, '41', 'design-A', t0, 'q4-quota1-key-A');
    assert.equal(first.counted, true);
    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, 'q4-quota1-key-A'),
        recordId: 'rec-quota1-A',
        quotaUnitRef: first.usageId,
    });

    const later = new Date(t0.getTime() + 16 * 60000);
    await assert.rejects(
        () => game.reserveRun('default', uid, '41', 'design-B', later, 'q4-quota1-key-B'),
        { code: 'GAME_DAILY_RUN_QUOTA' },
    );
    const rowA = await store.collection('codenavi.game.runs').findOne({ _id: first.usageId });
    assert.ok(rowA, 'admitted hold row stays after the refused follow-up');
    assert.equal(rowA.settled, true);
    assert.equal(rowA.recordId, 'rec-quota1-A');
    assert.equal(await game.runsToday('default', uid, later), 1);
});

test('unit: same-key replay skips the hold and release settles matching admission evidence', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, REAL_CAMPAIGN, { records: repo, admission: repo });
    const uid = 703;
    const now = new Date('2026-03-04T06:00:00Z');
    const key = 'q4-replay-key';
    const first = await game.reserveRun('default', uid, '41', 'design-replay', now, key);
    assert.equal(first.counted, true);
    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, key),
        recordId: 'rec-replay',
        quotaUnitRef: first.usageId,
    });
    const rowsBefore = await store.collection('codenavi.game.runs').countDocuments({ domainId: 'default', uid });

    const replay = await game.reserveRun('default', uid, '41', 'design-replay', now, key);
    assert.equal(replay.counted, false);
    assert.equal(replay.holdsRef, false);
    assert.equal(replay.usageId, first.usageId);
    assert.equal(replay.runsUsed, 1);
    assert.equal(
        await store.collection('codenavi.game.runs').countDocuments({ domainId: 'default', uid }),
        rowsBefore,
        'same-key replay with admission evidence creates no new row',
    );

    const released = await game.releaseReservation('default', uid, first, now);
    assert.equal(released.released, false);
    assert.equal(released.settled, true);
    const row = await store.collection('codenavi.game.runs').findOne({ _id: first.usageId });
    assert.ok(row, 'release with matching evidence settles instead of deleting');
    assert.equal(row.settled, true);
    assert.equal(row.recordId, 'rec-replay');
    assert.equal(await game.runsToday('default', uid, now), 1);

    // Evidence pointing at a different budget unit releases this duplicate hold instead of settling it.
    const duplicate = await game.reserveRun('default', uid, '41', 'design-duplicate', now, 'q4-dup-key');
    assert.equal(duplicate.counted, true);
    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, 'q4-dup-key'),
        recordId: 'rec-other-unit',
        quotaUnitRef: 'another-day-unit',
    });
    const releasedDuplicate = await game.releaseReservation('default', uid, duplicate, now);
    assert.equal(releasedDuplicate.released, true);
    assert.equal(
        await store.collection('codenavi.game.runs').findOne({ _id: duplicate.usageId }),
        null,
        'different-unit evidence releases the duplicate hold',
    );
});

test('unit: admission read failures fail closed in pre-check, sweep and release', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    let failReads = false;
    const admission = {
        async submitAdmissionByKeyHash(domainId: string, uid: number, keyHash: string) {
            if (failReads) throw new Error('admission port unavailable');
            return repo.submitAdmissionByKeyHash(domainId, uid, keyHash);
        },
    };
    const game = contextOn(store, REAL_CAMPAIGN, { records: repo, admission });
    const uid = 704;
    const t0 = new Date('2026-03-04T07:00:00Z');
    const first = await game.reserveRun('default', uid, '41', 'stale-design', t0, 'q4-fail-key');
    assert.equal(first.counted, true);
    const later = new Date(t0.getTime() + 16 * 60000);

    failReads = true;
    await assert.rejects(
        () => game.commitRun('default', uid, first, 'rec-never', t0),
        /admission port unavailable/,
    );
    let row = await store.collection('codenavi.game.runs').findOne({ _id: first.usageId });
    assert.ok(row, 'commit read failure leaves the hold untouched');
    assert.equal(row.settled, false);
    assert.equal(row.refs, 1);
    assert.ok(!first.closed, 'reservation stays open when commit fails closed');
    await assert.rejects(
        () => game.releaseReservation('default', uid, first, t0),
        /admission port unavailable/,
    );
    row = await store.collection('codenavi.game.runs').findOne({ _id: first.usageId });
    assert.ok(row, 'release read failure leaves the hold untouched');
    assert.equal(row.settled, false);
    assert.equal(row.refs, 1);
    assert.ok(!first.closed, 'reservation stays open when release fails closed');

    await assert.rejects(
        () => game.reserveRun('default', uid, '41', 'other-design', later, 'q4-fail-key-2'),
        /admission port unavailable/,
    );
    assert.ok(
        await store.collection('codenavi.game.runs').findOne({ _id: first.usageId }),
        'pre-check read failure deletes nothing and inserts nothing',
    );

    await assert.rejects(
        () => game.reserveRun('default', uid, '41', 'other-design', later),
        /admission port unavailable/,
    );
    row = await store.collection('codenavi.game.runs').findOne({ _id: first.usageId });
    assert.ok(row, 'sweep read failure leaves the stale row in place');
    assert.equal(row.settled, false);
    assert.equal(await store.collection('codenavi.game.runs').countDocuments({ domainId: 'default', uid }), 1);

    failReads = false;
    const recovered = await game.reserveRun('default', uid, '41', 'other-design', later);
    assert.equal(recovered.counted, true);
    assert.equal(
        await store.collection('codenavi.game.runs').findOne({ _id: first.usageId }),
        null,
        'without evidence the stale keyed hold is swept once reads succeed',
    );
    assert.equal(recovered.runsUsed, 1);
});

test('unit: multi-holder row settles from the remaining holder admission evidence after a release', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, REAL_CAMPAIGN, { records: repo, admission: repo });
    const uid = 705;
    const t0 = new Date('2026-03-04T08:00:00Z');
    const first = await game.reserveRun('default', uid, '41', 'shared-design', t0, 'q4-holder-key-1');
    const second = await game.reserveRun('default', uid, '41', 'shared-design', t0, 'q4-holder-key-2');
    assert.equal(first.counted, true);
    assert.equal(second.counted, false);
    assert.equal(second.holdsRef, true);
    assert.equal(second.usageId, first.usageId);

    const releasedFirst = await game.releaseReservation('default', uid, first, t0);
    assert.equal(releasedFirst.released, true);
    let row = await store.collection('codenavi.game.runs').findOne({ _id: first.usageId });
    assert.equal(row.refs, 1, 'second holder still owns its ref');

    // Second key was admitted (evidence stored) but its commit blipped: no commitRun call.
    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, 'q4-holder-key-2'),
        recordId: 'rec-second',
        quotaUnitRef: second.usageId,
    });

    const later = new Date(t0.getTime() + 16 * 60000);
    const fresh = await game.reserveRun('default', uid, '41', 'fresh-design', later, 'q4-holder-key-3');
    assert.equal(fresh.counted, true);
    row = await store.collection('codenavi.game.runs').findOne({ _id: first.usageId });
    assert.ok(row, 'shared admitted row stays after the sweep');
    assert.equal(row.settled, true);
    assert.equal(row.recordId, 'rec-second');
    assert.equal(row.refs, 1);
    assert.equal(await game.runsToday('default', uid, later), 2, 'shared row counts once plus the fresh design');
});

test('unit: same-key replay after Vietnam midnight reuses the old-day receipt without charging the new day', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, REAL_CAMPAIGN, { records: repo, admission: repo });
    const uid = 706;
    const tBefore = new Date('2026-03-03T16:59:00Z');
    const tAfter = new Date('2026-03-03T17:00:00Z');
    const replayIdentity = 'midnight-replay-alpha';
    const before = await game.reserveRun('default', uid, '41', 'same-design', tBefore, replayIdentity);
    assert.equal(before.counted, true);
    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, replayIdentity),
        recordId: 'rec-midnight',
        quotaUnitRef: before.usageId,
    });
    const committed = await game.commitRun('default', uid, before, 'rec-midnight', tAfter);
    assert.equal(committed.settled, true);
    assert.equal(await game.runsToday('default', uid, tBefore), 1);
    assert.equal(await game.runsToday('default', uid, tAfter), 0);

    const replay = await game.reserveRun('default', uid, '41', 'same-design', tAfter, replayIdentity);
    assert.equal(replay.counted, false);
    assert.equal(replay.holdsRef, false);
    assert.equal(replay.usageId, before.usageId);
    assert.equal(replay.runsUsed, 0, 'old-day replay does not charge the new day');
    assert.equal(
        await store.collection('codenavi.game.runs').countDocuments({
            domainId: 'default',
            uid,
            dayKey: progression.dayKeyOf(tAfter),
        }),
        0,
        'no new-day hold row is created for the replay',
    );
    assert.equal(await game.runsToday('default', uid, tBefore), 1);

    const next = await game.reserveRun('default', uid, '41', 'same-design', tAfter, 'midnight-replay-beta');
    assert.equal(next.counted, true);
    assert.equal(next.runsUsed, 1);
    assert.equal(await game.runsToday('default', uid, tBefore), 1, 'old-day unit remains counted');
    assert.equal(await game.runsToday('default', uid, tAfter), 1);
});

test('unit: submitAdmissionByKeyHash projects recordId and quotaUnitRef scoped to uid and submit purpose', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store) as any;
    const operations = store.collection('codenavi.operations');
    await operations.insertOne({
        domainId: 'default',
        uid: 801,
        purpose: 'submit',
        keyHash: 'hash-a',
        fingerprint: 'fp-a',
        recordId: 'rec-op',
        quotaUnitRef: 'unit-op',
        pendingRecord: { large: true },
        createdAt: new Date(),
    });
    await operations.insertOne({
        domainId: 'default',
        uid: 802,
        purpose: 'submit',
        keyHash: 'hash-a',
        recordId: 'rec-other-uid',
        quotaUnitRef: 'unit-other',
        createdAt: new Date(),
    });
    await operations.insertOne({
        domainId: 'default',
        uid: 801,
        purpose: 'run',
        keyHash: 'hash-a',
        recordId: 'rec-other-purpose',
        quotaUnitRef: 'unit-run',
        createdAt: new Date(),
    });
    await operations.insertOne({
        domainId: 'default',
        uid: 803,
        purpose: 'submit',
        keyHash: 'hash-b',
        recordId: 'rec-no-unit',
        createdAt: new Date(),
    });

    assert.deepEqual(await repo.submitAdmissionByKeyHash('default', 801, 'hash-a'), {
        recordId: 'rec-op',
        quotaUnitRef: 'unit-op',
    });
    assert.deepEqual(await repo.submitAdmissionByKeyHash('default', 803, 'hash-b'), {
        recordId: 'rec-no-unit',
    });
    assert.equal(await repo.submitAdmissionByKeyHash('default', 801, 'missing'), null);
});

test('unit: reserve pre-check fails closed when the key belongs to a non-game submit operation', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, REAL_CAMPAIGN, { records: repo, admission: repo });
    const uid = 711;
    const now = new Date('2026-03-04T09:00:00Z');
    const key = 'non-game-key-1';
    await seedAdmissionOperation(store, { uid, keyHash: submissionKeyHash(uid, key), recordId: 'rec-nongame' });

    await assert.rejects(
        () => game.reserveRun('default', uid, '41', 'design-A', now, key),
        { code: 'IDEMPOTENCY_CONFLICT' },
    );
    assert.equal(await store.collection('codenavi.game.runs').countDocuments({ domainId: 'default', uid }), 0);
    assert.equal(await game.runsToday('default', uid, now), 0);
    const operation = await store.collection('codenavi.operations').findOne({
        domainId: 'default',
        uid,
        purpose: 'submit',
    });
    assert.equal(Object.hasOwn(operation, 'quotaUnitRef'), false);
});

test('unit: evidence without quotaUnitRef never settles or preserves a game hold', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, REAL_CAMPAIGN, { records: repo, admission: repo });
    const uid = 712;
    const t0 = new Date('2026-03-04T09:10:00Z');

    const first = await game.reserveRun('default', uid, '41', 'design-release', t0, 'noref-release-key');
    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, 'noref-release-key'),
        recordId: 'rec-nongame-release',
    });
    const released = await game.releaseReservation('default', uid, first, t0);
    assert.equal(released.released, true, 'no-ref evidence must not settle the hold instead of releasing it');
    assert.equal(await store.collection('codenavi.game.runs').findOne({ _id: first.usageId }), null);
    assert.equal(await game.runsToday('default', uid, t0), 0);

    const stale = await game.reserveRun('default', uid, '41', 'design-stale', t0, 'noref-stale-key');
    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, 'noref-stale-key'),
        recordId: 'rec-nongame-stale',
    });
    const later = new Date(t0.getTime() + 16 * 60000);
    const fresh = await game.reserveRun('default', uid, '41', 'design-fresh', later);
    assert.equal(fresh.counted, true);
    assert.equal(
        await store.collection('codenavi.game.runs').findOne({ _id: stale.usageId }),
        null,
        'no-ref evidence never preserves a stale hold row',
    );
    assert.equal(await game.runsToday('default', uid, later), 1);
});

test('unit: commit treats no-ref operation evidence as a duplicate and releases its own hold', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, REAL_CAMPAIGN, { records: repo, admission: repo });
    const uid = 713;
    const now = new Date('2026-03-04T09:20:00Z');
    const reservation = await game.reserveRun('default', uid, '41', 'design-dup', now, 'noref-commit-key');
    assert.equal(reservation.counted, true);
    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, 'noref-commit-key'),
        recordId: 'rec-nongame-commit',
    });

    const committed = await game.commitRun('default', uid, reservation, 'rec-nongame-commit', now);
    assert.equal(committed.settled, false);
    assert.equal(committed.counted, false);
    assert.equal(committed.duplicate, true);
    assert.equal(committed.released, true);
    assert.equal(committed.runsUsed, 0);
    assert.equal(await store.collection('codenavi.game.runs').findOne({ _id: reservation.usageId }), null);
});

test('unit: cross-midnight duplicate same-key holds release the non-admitted day instead of double settling', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, REAL_CAMPAIGN, { records: repo, admission: repo });
    const tDay1 = new Date('2026-03-03T16:59:59.900Z');
    const tDay2 = new Date('2026-03-03T17:00:00.100Z');

    // Day 1 is the admitted charge; the day 2 hold was created before evidence existed.
    const uid1 = 714;
    const key1 = 'q5-interleave-key';
    const day1 = await game.reserveRun('default', uid1, '41', 'midnight-design', tDay1, key1);
    const day2 = await game.reserveRun('default', uid1, '41', 'midnight-design', tDay2, key1);
    assert.equal(day1.counted, true);
    assert.equal(day2.counted, true);
    assert.notEqual(day1.usageId, day2.usageId);
    await seedAdmissionOperation(store, {
        uid: uid1,
        keyHash: submissionKeyHash(uid1, key1),
        recordId: 'rec-day1',
        quotaUnitRef: day1.usageId,
    });
    const committedDay1 = await game.commitRun('default', uid1, day1, 'rec-day1', tDay1);
    assert.equal(committedDay1.settled, true);
    const committedDay2 = await game.commitRun('default', uid1, day2, 'rec-day1', tDay2);
    assert.equal(committedDay2.settled, false);
    assert.equal(committedDay2.counted, false);
    assert.equal(committedDay2.duplicate, true);
    assert.equal(committedDay2.released, true);
    assert.equal(committedDay2.runsUsed, 0, 'day 2 duplicate hold is released');
    assert.equal(await store.collection('codenavi.game.runs').findOne({ _id: day2.usageId }), null);
    const rowDay1 = await store.collection('codenavi.game.runs').findOne({ _id: day1.usageId });
    assert.ok(rowDay1);
    assert.equal(rowDay1.settled, true);
    assert.equal(rowDay1.recordId, 'rec-day1');
    assert.equal(await game.runsToday('default', uid1, tDay1), 1);
    assert.equal(await game.runsToday('default', uid1, tDay2), 0);

    // Reverse order: day 2 is admitted; the earlier day 1 hold is the duplicate.
    const uid2 = 715;
    const key2 = 'q5-interleave-reverse-key';
    const rDay1 = await game.reserveRun('default', uid2, '41', 'midnight-reverse', tDay1, key2);
    const rDay2 = await game.reserveRun('default', uid2, '41', 'midnight-reverse', tDay2, key2);
    assert.equal(rDay1.counted, true);
    assert.equal(rDay2.counted, true);
    await seedAdmissionOperation(store, {
        uid: uid2,
        keyHash: submissionKeyHash(uid2, key2),
        recordId: 'rec-day2b',
        quotaUnitRef: rDay2.usageId,
    });
    const settledDay2 = await game.commitRun('default', uid2, rDay2, 'rec-day2b', tDay2);
    assert.equal(settledDay2.settled, true);
    const duplicateDay1 = await game.commitRun('default', uid2, rDay1, 'rec-day2b', tDay1);
    assert.equal(duplicateDay1.settled, false);
    assert.equal(duplicateDay1.duplicate, true);
    assert.equal(duplicateDay1.released, true);
    assert.equal(await store.collection('codenavi.game.runs').findOne({ _id: rDay1.usageId }), null);
    const rowDay2 = await store.collection('codenavi.game.runs').findOne({ _id: rDay2.usageId });
    assert.ok(rowDay2);
    assert.equal(rowDay2.settled, true);
    assert.equal(rowDay2.recordId, 'rec-day2b');
    assert.equal(await game.runsToday('default', uid2, tDay2), 1);
    assert.equal(await game.runsToday('default', uid2, tDay1), 0);
});

test('unit: delayed commit restores a swept settled row with its record id', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, REAL_CAMPAIGN, { records: repo, admission: repo });
    const uid = 716;
    const t0 = new Date('2026-03-04T10:00:00Z');
    const reservation = await game.reserveRun('default', uid, '41', 'delayed-design', t0, 'delayed-key');
    assert.equal(reservation.counted, true);
    assert.equal(reservation.levelId, '41');
    assert.ok(reservation.dayKey);

    const later = new Date(t0.getTime() + 16 * 60000);
    const fresh = await game.reserveRun('default', uid, '41', 'fresh-design', later, 'fresh-key');
    assert.equal(fresh.counted, true);
    assert.equal(
        await store.collection('codenavi.game.runs').findOne({ _id: reservation.usageId }),
        null,
        'the stale pre-admission hold was swept before admission evidence existed',
    );

    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, 'delayed-key'),
        recordId: 'rec-delayed',
        quotaUnitRef: reservation.usageId,
    });
    const committed = await game.commitRun('default', uid, reservation, 'rec-delayed', later);
    assert.equal(committed.settled, true);
    assert.equal(committed.runsUsed, 2, 'restored admitted row is counted alongside the fresh design');
    const restored = await store.collection('codenavi.game.runs').findOne({ _id: reservation.usageId });
    assert.ok(restored, 'delayed commit recreates the swept settled row');
    assert.equal(restored.settled, true);
    assert.equal(restored.recordId, 'rec-delayed');
    assert.equal(restored.refs, 0);
    assert.equal(restored.domainId, 'default');
    assert.equal(restored.uid, uid);
    assert.equal(restored.levelId, '41');
    assert.equal(restored.dayKey, reservation.dayKey);
    assert.equal(restored.designDigest, reservation.designDigest);
    assert.equal(await game.runsToday('default', uid, later), 2);
});

test('unit: release admission-settle restores a swept settled row when the hold vanished', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const game = contextOn(store, REAL_CAMPAIGN, { records: repo, admission: repo });
    const uid = 717;
    const t0 = new Date('2026-03-04T10:20:00Z');
    const reservation = await game.reserveRun('default', uid, '41', 'release-delayed-design', t0, 'release-delayed-key');
    const later = new Date(t0.getTime() + 16 * 60000);
    const fresh = await game.reserveRun('default', uid, '41', 'release-fresh-design', later);
    assert.equal(fresh.counted, true);
    assert.equal(await store.collection('codenavi.game.runs').findOne({ _id: reservation.usageId }), null);

    await seedAdmissionOperation(store, {
        uid,
        keyHash: submissionKeyHash(uid, 'release-delayed-key'),
        recordId: 'rec-release-delayed',
        quotaUnitRef: reservation.usageId,
    });
    const released = await game.releaseReservation('default', uid, reservation, later);
    assert.equal(released.released, false);
    assert.equal(released.settled, true);
    const restored = await store.collection('codenavi.game.runs').findOne({ _id: reservation.usageId });
    assert.ok(restored);
    assert.equal(restored.settled, true);
    assert.equal(restored.recordId, 'rec-release-delayed');
    assert.equal(await game.runsToday('default', uid, later), 2);
});

test('unit: stale sweep re-reads admission evidence and settles late admission instead of deleting', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const uid = 718;
    const t0 = new Date('2026-03-04T11:00:00Z');
    const writer = contextOn(store, REAL_CAMPAIGN, { records: repo });
    const stale = await writer.reserveRun('default', uid, '41', 'late-admitted-design', t0, 'late-key');
    assert.equal(stale.counted, true);
    assert.ok(stale.keyHash);

    let reads = 0;
    const admission = {
        async submitAdmissionByKeyHash(domainId: string, uidArg: number, keyHash: string) {
            if (uidArg !== uid || keyHash !== stale.keyHash) return null;
            reads += 1;
            return reads === 1 ? null : { recordId: 'rec-late', quotaUnitRef: stale.usageId };
        },
    };
    const sweeper = contextOn(store, REAL_CAMPAIGN, { records: repo, admission });
    const later = new Date(t0.getTime() + 16 * 60000);
    const fresh = await sweeper.reserveRun('default', uid, '41', 'late-fresh-design', later);
    assert.equal(fresh.counted, true);
    assert.equal(reads, 2, 'a stale candidate with no first-read evidence is re-read before deletion');
    const row = await store.collection('codenavi.game.runs').findOne({ _id: stale.usageId });
    assert.ok(row, 'late admission evidence preserves the row');
    assert.equal(row.settled, true);
    assert.equal(row.recordId, 'rec-late');
    assert.equal(await sweeper.runsToday('default', uid, later), 2);
});

test('unit: stale sweep second evidence read failure fails closed without deleting or inserting', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const uid = 719;
    const t0 = new Date('2026-03-04T11:20:00Z');
    const writer = contextOn(store, REAL_CAMPAIGN, { records: repo });
    const stale = await writer.reserveRun('default', uid, '41', 'late-error-design', t0, 'late-error-key');
    let reads = 0;
    const admission = {
        async submitAdmissionByKeyHash() {
            reads += 1;
            if (reads === 1) return null;
            throw new Error('second admission read failed');
        },
    };
    const sweeper = contextOn(store, REAL_CAMPAIGN, { records: repo, admission });
    const later = new Date(t0.getTime() + 16 * 60000);
    await assert.rejects(
        () => sweeper.reserveRun('default', uid, '41', 'fresh-after-error', later),
        /second admission read failed/,
    );
    assert.equal(reads, 2);
    assert.ok(await store.collection('codenavi.game.runs').findOne({ _id: stale.usageId }));
    assert.equal(await sweeper.runsToday('default', uid, later), 1);
});

test('unit: join path over quota releases the joining ref and refuses with 429', async () => {
    const store = new MemoryStore();
    const repo = new SubmissionRepository(store);
    const uid = 720;
    const t0 = new Date('2026-03-04T12:00:00Z');
    const limited = contextOn(store, campaignWithQuota(1), { records: repo });
    const wide = contextOn(store, REAL_CAMPAIGN, { records: repo });

    const settled = await limited.reserveRun('default', uid, '41', 'settled-design', t0);
    assert.equal(settled.counted, true);
    const committed = await limited.commitRun('default', uid, settled, 'rec-settled', t0);
    assert.equal(committed.settled, true);
    assert.equal(await limited.runsToday('default', uid, t0), 1);

    const held = await wide.reserveRun('default', uid, '41', 'joining-design', t0);
    assert.equal(held.counted, true);
    assert.equal(await limited.runsToday('default', uid, t0), 2);

    await assert.rejects(
        () => limited.reserveRun('default', uid, '41', 'joining-design', t0, 'join-over-quota-key'),
        { code: 'GAME_DAILY_RUN_QUOTA' },
    );
    const row = await store.collection('codenavi.game.runs').findOne({ _id: held.usageId });
    assert.ok(row, 'existing holder keeps its ref on the design row');
    assert.equal(row.refs, 1, 'joining holder ref was released after quota check');
    assert.equal(row.settled, false);
    assert.deepEqual(Object.keys(row.holdKeys ?? {}), [], 'joining holder key was removed on release');
    assert.equal(await limited.runsToday('default', uid, t0), 2);
});

test('unit: concurrent openHint across two GameContext instances never throws and opens once', async () => {
    const store = new MemoryStore();
    const gameA = contextOn(store, REAL_CAMPAIGN);
    const gameB = contextOn(store, REAL_CAMPAIGN);
    await gameA.createIndexes();
    await gameB.createIndexes();
    const now = new Date('2026-03-06T02:00:00Z');

    const results = await Promise.all([
        gameA.openHint('default', 13, '41', 'solution', now),
        gameB.openHint('default', 13, '41', 'solution', now),
        gameA.openHint('default', 13, '41', 'solution', now),
        gameB.openHint('default', 13, '41', 'solution', now),
    ]);
    assert.equal(results.filter((r) => r.opened).length, 1, 'exactly one caller opens the tier');
    assert.equal(results.filter((r) => !r.opened).length, 3);
    for (const r of results) {
        assert.deepEqual(r.tiers, ['solution']);
        assert.equal(r.capped, true);
    }
    assert.equal(await store.collection('codenavi.game.hintunlocks').countDocuments({ domainId: 'default', uid: 13 }), 1);
});

test('unit: campaign rules drive daily quota limit, unlock ratio and hint cap; catalog loader preserves rules', async () => {
    const loaded = campaignFromCatalogs('content', 'content/game/campaign.json');
    assert.ok(loaded.rules, 'campaign.json rules are preserved on the manifest');
    assert.equal(loaded.rules?.dailyRunQuota, 100);
    assert.equal(loaded.rules?.worldUnlockStarRatio, 0.7);

    const custom = {
        rules: { dailyRunQuota: 3, worldUnlockStarRatio: 0.5, solutionHintStarCap: 1, timezone: 'Asia/Ho_Chi_Minh' },
        worlds: [{ id: 'w1', maxStars: 6, pillar: 'system_design' }],
        levels: [
            { levelId: '41', worldId: 'w1', chapterId: 'w1-c01', isBoss: false, pillar: 'system_design' },
            { levelId: '42', worldId: 'w1', chapterId: 'w1-c01', isBoss: false, pillar: 'system_design' },
        ],
    };
    const now = new Date('2026-03-04T05:00:00Z');
    const game = contextOn(new MemoryStore(), custom);
    await game.createIndexes();
    const user = { id: 55, name: 'U', role: 'learner', permissions: { submit: true } } as any;
    const profile = await game.profile('default', user, now);
    assert.equal(profile.runLimit, 3);

    await game.reserveRun('default', 55, '41', 'one', now);
    await game.reserveRun('default', 55, '41', 'two', now);
    await game.reserveRun('default', 55, '41', 'three', now);
    await assert.rejects(() => game.reserveRun('default', 55, '41', 'four', now), { code: 'GAME_DAILY_RUN_QUOTA' });
    assert.equal(await game.runsToday('default', 55, now), 3);
});

test('unit: finishedCampaignRecords keyset paginates past 5000 rows so newest AC stars never drop', async () => {
    const store = new MemoryStore();
    const sub = new SubmissionRepository(store);
    const uid = 777;
    const baseTime = Date.parse('2026-03-01T00:00:00Z');
    const total = 5051;
    for (let i = 0; i < total; i += 1) {
        const record = makeRecord(uid, 41, i === total - 1 ? 3 : 1, 'system_design', new Date(baseTime + i * 1000));
        record._id = (i + 1).toString(16).padStart(24, '0') as any;
        await store.collection('records').insertOne(record);
    }
    const rows = await sub.finishedCampaignRecords('default', uid, ['system_design']);
    assert.equal(rows.length, total, 'positive control: dataset exceeds 5000 and repository returns all rows');
    const game = contextOn(store, REAL_CAMPAIGN, { records: sub });
    const best = await game.bestStarsByLevel('default', uid);
    assert.equal(best['41'], 3, 'newest 3-star AC after row 5000 is reflected in the replay projection');
});

test('http: opened world never re-locks after solution hint caps prior world stars below gate', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const uid = session.user.id as number;
        const world1Id = 'world-1-surge';
        const world2Id = 'world-2-bottleneck';
        const world1Levels = REAL_CAMPAIGN.levels.filter((l: any) => l.worldId === world1Id);
        const world1Max = world1Levels.length * 3;
        const gate = Math.ceil(world1Max * REAL_CAMPAIGN.rules.worldUnlockStarRatio);
        assert.ok(world1Levels.length >= 4, 'instrument control: world 1 has enough levels for cap to drop below gate');

        const seededAt = new Date(Date.now() - 60000);
        for (const [index, level] of world1Levels.entries()) {
            await app.service.records.insertOne(
                makeRecord(uid, Number(level.levelId), 3, modeForPillar(level.pillar), new Date(seededAt.getTime() + index * 100)),
            );
        }
        const headers = { Cookie: (sessionRes.headers.get('set-cookie') || '').split(';')[0] };
        const beforeMap = await (await fetch(`${info.origin}/codenavi/api/v1/game/map`, { headers })).json();
        assert.equal(beforeMap.worlds.find((w: any) => w.id === world2Id).unlocked, true, 'control: world 2 initially unlocked');

        // Open solution hints on enough levels to drop effective stars below the unlock gate.
        for (const level of world1Levels.slice(0, 3)) {
            await app.service.gameOpenHint('default', uid, String(level.levelId), 'solution');
        }

        const afterMap = await (await fetch(`${info.origin}/codenavi/api/v1/game/map`, { headers })).json();
        const afterProfile = await (await fetch(`${info.origin}/codenavi/api/v1/game/profile`, { headers })).json();
        const cappedLevels = world1Levels.slice(0, 3);
        for (const level of cappedLevels) {
            const row = afterMap.levels.find((l: any) => l.levelId === level.levelId);
            assert.equal(row.stars, 1);
            assert.equal(row.engineStars, 3, 'engineStars exposes raw engine award separately from capped stars');
        }
        assert.equal(afterMap.worlds.find((w: any) => w.id === world2Id).unlocked, true, 'map world never re-locks');
        assert.equal(afterProfile.worlds.find((w: any) => w.id === world2Id).unlocked, true, 'profile world never re-locks');
        assert.equal(
            afterMap.levels.find((l: any) => String(l.worldId) === world2Id).worldUnlocked,
            true,
            'map levels carry explicit worldUnlocked flag',
        );
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('http: profile awards boss and topic badges and honors rank progress from replay', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const uid = session.user.id as number;
        const world1Id = 'world-1-surge';
        const bossIds = REAL_CAMPAIGN.levels
            .filter((l: any) => l.worldId === world1Id && l.isBoss)
            .map((l: any) => Number(l.levelId));
        assert.ok(bossIds.length >= 1, 'instrument control: world 1 has a boss level');
        const queueLevels = REAL_CAMPAIGN.levels.filter((l: any) => (l.topics || []).includes('queue'));
        assert.ok(queueLevels.length >= 5, 'instrument control: queue topic has at least 5 levels');

        const now = new Date(Date.now() - 60000);
        const seen = new Set<number>();
        const toSeed = [
            ...bossIds.map((pid: number) => ({ pid, mode: 'system_design' })),
            ...queueLevels.slice(0, 5).map((l: any) => ({ pid: Number(l.levelId), mode: modeForPillar(l.pillar) })),
        ];
        for (const item of toSeed) {
            if (seen.has(item.pid)) continue;
            seen.add(item.pid);
            await app.service.records.insertOne(makeRecord(uid, item.pid, 3, item.mode, now));
        }

        const profile = await (await fetch(`${info.origin}/codenavi/api/v1/game/profile`, {
            headers: { Cookie: (sessionRes.headers.get('set-cookie') || '').split(';')[0] },
        })).json();
        assert.ok(
            profile.badges.some((b: any) => b.kind === 'boss' && b.worldId === world1Id),
            'boss clear badge is derived from campaign boss levels',
        );
        assert.ok(
            profile.badges.some((b: any) => b.kind === 'topic' && b.topic === 'queue' && b.tier === 'bronze'),
            'topic mastery badge is derived from distinct cleared topic levels',
        );
        assert.ok(profile.rankProgress && profile.rankProgress.rankId === profile.rank);
        assert.ok(Number.isSafeInteger(profile.rankProgress.starsToNextRank) && profile.rankProgress.starsToNextRank > 0);
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('http: malformed run DTOs fail 400 before touching reservation budget', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
    const info = await app.start();
    let reserveCalls = 0;
    const originalReserve = (app.service as any).gameReserveRun.bind(app.service);
    (app.service as any).gameReserveRun = (...args: any[]) => {
        reserveCalls += 1;
        return originalReserve(...args);
    };
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const headers = gameSessionHeaders(info.origin, sessionRes, session.csrfToken);
        const base = {
            levelId: 41,
            topology: '{"nodes":[],"edges":[]}',
            revisionId: 'rev-valid_1',
            runtimeId: 'sysdesign_sim',
            idempotencyKey: 'a'.repeat(12),
        };
        const badBodies: any[] = [
            { ...base, idempotencyKey: undefined },
            { ...base, idempotencyKey: 'short' },
            { ...base, idempotencyKey: 'has spaces inside' },
            { ...base, idempotencyKey: 'x'.repeat(129) },
            { ...base, runtimeId: 'cobol' },
            { ...base, runtimeId: undefined },
            { ...base, revisionId: 'bad revision!' },
            { ...base, revisionId: undefined },
        ];
        for (const body of badBodies) {
            const res = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, { method: 'POST', headers, body: JSON.stringify(body) });
            assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}, got ${res.status} ${await res.clone().text()}`);
        }
        assert.equal(reserveCalls, 0, 'reservation budget must never be reserved for invalid submission fields');

        const hintRes = await fetch(`${info.origin}/codenavi/api/v1/game/hints`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ levelId: 41, tier: 123 }),
        });
        assert.equal(hintRes.status, 400);
        assert.equal((await hintRes.json()).error.code, 'INVALID_HINT_TIER');
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('http: game run commits budget on admission success and compensates on revision failure', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const headers = gameSessionHeaders(info.origin, sessionRes, session.csrfToken);
        const revision = await app.service.activeRevision('default', 41);
        assert.ok(revision, 'instrument control: problem 41 has active revision');

        const badRevision = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                levelId: 41,
                topology: '{"nodes":[{"id":"n1","type":"client_ingress"}],"edges":[]}',
                revisionId: 'nonexistent-revision',
                runtimeId: 'sysdesign_sim',
                idempotencyKey: 'fail-admission-1',
            }),
        });
        assert.equal(badRevision.status, 409, 'stale/non-active revision is refused by submit admission');
        const profileAfterFail = await (await fetch(`${info.origin}/codenavi/api/v1/game/profile`, { headers: { Cookie: headers.Cookie } })).json();
        assert.equal(profileAfterFail.runsUsed, 0, 'failed submit admission returns the reserved budget unit');

        const okBody = {
            levelId: 41,
            topology: '{"nodes":[{"id":"n1","type":"client_ingress"}],"edges":[]}',
            revisionId: revision._id,
            runtimeId: 'sysdesign_sim',
            idempotencyKey: 'admit-commit-1',
        };
        const okRes = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, { method: 'POST', headers, body: JSON.stringify(okBody) });
        assert.equal(okRes.status, 202, await okRes.clone().text());
        const okJson = await okRes.json();
        assert.equal(okJson.quota.counted, true);
        assert.equal(okJson.quota.runsUsed, 1);

        const replayRes = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...okBody, idempotencyKey: 'admit-commit-2' }),
        });
        assert.equal(replayRes.status, 202);
        const replayJson = await replayRes.json();
        assert.equal(replayJson.quota.counted, false);
        assert.equal(replayJson.quota.runsUsed, 1, 'settled reservation keeps the budget unit counted');
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('http: transient commit failure after successful admission still returns 202 and keeps budget unit', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const headers = gameSessionHeaders(info.origin, sessionRes, session.csrfToken);
        const revision = await app.service.activeRevision('default', 41);
        assert.ok(revision, 'instrument control: problem 41 active revision exists');

        let commitAttempts = 0;
        const originalCommit = (app.service as any).gameCommitRun.bind(app.service);
        (app.service as any).gameCommitRun = (...args: any[]) => {
            commitAttempts += 1;
            if (commitAttempts === 1) return Promise.reject(new Error('synthetic commit network blip'));
            return originalCommit(...args);
        };

        const res = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                levelId: 41,
                topology: '{"nodes":[{"id":"n2","type":"client_ingress"}],"edges":[]}',
                revisionId: revision._id,
                runtimeId: 'sysdesign_sim',
                idempotencyKey: 'commit-blip-1',
            }),
        });
        assert.equal(res.status, 202, 'admitted submission is never turned into a 500 by a post-admission commit blip');
        assert.equal(commitAttempts, 1, 'positive control: synthetic commit failure actually fired once');
        const body = await res.json();
        assert.equal(body.quota.counted, true);
        assert.equal(body.quota.runsUsed, 1);
        const profile = await (await fetch(`${info.origin}/codenavi/api/v1/game/profile`, { headers: { Cookie: headers.Cookie } })).json();
        assert.equal(profile.runsUsed, 1, 'budget unit stays occupied after commit blip');
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('http: weekly board ranks Vietnam week AC max stars with boss bonus, ties, viewer and displayName', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const viewerUid = session.user.id as number;
        const rivalUid = viewerUid + 50001;
        const tiedUid = viewerUid + 50002;
        const now = new Date();

        await app.service.userProfiles.insertOne({
            domainId: 'default',
            uid: rivalUid,
            displayName: 'Rival Designer',
            firstSeenAt: now,
            lastSeenAt: now,
        });

        const win = progression.weekWindowOf(now);
        const inWeek = new Date(win.start.getTime() + Math.min(3600000, Math.floor((now.getTime() - win.start.getTime()) / 2) + 1000));
        const inWeekClamped = inWeek.getTime() < now.getTime() ? inWeek : now;
        const lastWeek = new Date(win.start.getTime() - 3600000); // strictly before this VN week

        // Viewer: level 41 improves 1 -> 3 stars (dedup max = 3), boss level 93 earns 2 (+2 bonus = 4) -> 7 points.
        await app.service.records.insertOne(makeRecord(viewerUid, 41, 1, 'system_design', inWeekClamped));
        await app.service.records.insertOne(makeRecord(viewerUid, 41, 3, 'system_design', now));
        await app.service.records.insertOne(makeRecord(viewerUid, 93, 2, 'system_design', inWeekClamped));
        // WA + last-week AC must not add points.
        await app.service.records.insertOne(makeRecord(viewerUid, 42, 0, 'system_design', inWeekClamped, 'WA'));
        await app.service.records.insertOne(makeRecord(viewerUid, 53, 3, 'design_pattern', lastWeek));

        // Rival: 3 levels at 3 stars = 9 points.
        for (const [idx, pid] of [41, 42, 53].entries()) {
            await app.service.records.insertOne(
                makeRecord(rivalUid, pid, 3, pid === 53 ? 'design_pattern' : 'system_design', new Date(inWeekClamped.getTime() + idx)),
            );
        }
        // Tied peer: same 7 points as viewer.
        await app.service.records.insertOne(makeRecord(tiedUid, 41, 3, 'system_design', inWeekClamped));
        await app.service.records.insertOne(makeRecord(tiedUid, 93, 2, 'system_design', inWeekClamped));

        const res = await fetch(`${info.origin}/codenavi/api/v1/game/weekly`, { headers: { Cookie: headersCookie(sessionRes) } });
        assert.equal(res.status, 200, `expected 200 weekly board, got ${res.status}`);
        const json = await res.json();
        assert.equal(json.weekKey, progression.weekKeyOf(now));
        assert.equal(json.window.start, win.start.toISOString());
        assert.equal(json.window.end, win.end.toISOString());
        assert.equal(json.totalPlayers, 3);

        const rival = json.entries.find((e: any) => e.uid === rivalUid);
        const me = json.entries.find((e: any) => e.uid === viewerUid);
        const peer = json.entries.find((e: any) => e.uid === tiedUid);
        assert.ok(rival && me && peer, 'all three active players appear in weekly entries');
        assert.deepEqual([rival.points, rival.rank], [9, 1]);
        assert.equal(rival.displayName, 'Rival Designer');
        assert.equal(rival.isMe, false);
        assert.deepEqual([me.points, me.rank, me.clearedLevels, me.bossClears], [7, 2, 2, 1]);
        assert.equal(me.isMe, true);
        assert.deepEqual([peer.points, peer.rank], [7, 2]);
        assert.ok(json.viewer && json.viewer.uid === viewerUid && json.viewer.points === 7 && json.viewer.isMe === true);
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('bare CodeNaviService without problemsDir resolves default content root instead of throwing on join', async () => {
    const service = new CodeNaviService(new MemoryStore(), { worker: false });
    const guest = { id: 0, role: 'guest', permissions: { submit: false } } as any;
    const map = await service.gameMap('default', guest);
    assert.ok(map.worlds.length > 0, 'default content root yields campaign worlds');
    assert.ok(map.levels.length > 0, 'default content root yields campaign levels');
    const signedIn = { ...guest, id: 4242, role: 'learner' };
    const profile = await service.gameProfile('default', signedIn);
    assert.equal(profile.signedIn, true);
    assert.equal(profile.worlds.length, map.worlds.length);
    assert.equal(profile.totalStars, map.totalStars);
});

test('http: sql campaign run fails closed without capability, then judges AC for 3 map stars once an executor is attached', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: true, seedProblems: true });
    const info = await app.start();
    const unregisterAll: Array<() => Promise<void>> = [];
    const pollFinished = async (recordId: string) => {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            const res = await fetch(`${info.origin}/codenavi/api/v1/submissions/${recordId}`);
            assert.equal(res.status, 200);
            const body: any = await res.json();
            if (body.lifecycle === 'finished' || body.lifecycle === 'canceled') return body;
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error(`Timed out polling SQL submission ${recordId}`);
    };
    const profileRunsUsed = async (headers: Record<string, string>) => {
        const res = await fetch(`${info.origin}/codenavi/api/v1/game/profile`, { headers });
        assert.equal(res.status, 200);
        return ((await res.json()) as any).runsUsed as number;
    };
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const uid = session.user.id as number;
        const headers = gameSessionHeaders(info.origin, sessionRes, session.csrfToken);
        const rev21 = await app.service.activeRevision('default', 21);
        assert.ok(rev21, 'SQL revision 21 seeded');
        const refSql = rev21.manifest.referenceSolutions.postgresql as string;
        assert.equal(typeof refSql, 'string');
        const sqlLevel = REAL_CAMPAIGN.levels.find((l: any) => Number(l.levelId) === 21);
        assert.ok(sqlLevel && sqlLevel.pillar === 'sql', 'instrument control: level 21 is a SQL campaign level');

        // 1) Native dev-local has no SQL executor: admission fails closed 503 with zero budget spent.
        const runsBefore = await profileRunsUsed(headers);
        const closedRes = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                levelId: 21,
                topology: refSql,
                runtimeId: 'postgresql',
                revisionId: rev21._id,
                idempotencyKey: randomUUID(),
            }),
        });
        const closedBody: any = await closedRes.json();
        assert.equal(closedRes.status, 503, JSON.stringify(closedBody));
        assert.equal(closedBody.error.code, 'CAPABILITY_UNAVAILABLE');
        assert.equal(await profileRunsUsed(headers), runsBefore, 'fail-closed SQL admission spends zero budget');

        // 2) Attach SQL executors through the public port and run the real validate + publish pipeline.
        const seenJobs: any[] = [];
        for (const [dialect, hexChar] of [['postgresql', 'd'], ['mysql', 'e']] as const) {
            unregisterAll.push(await app.service.registerExecutor('sql_query', dialect, {
                version: `sql-${dialect}-campaign-test-v1`,
                verified: true,
                cancellationSafe: true,
                runtimeDigest: `sha256:${hexChar.repeat(64)}`,
                evidenceRef: `test:sql-campaign-${dialect}`,
                execute: async (job: any) => {
                    seenJobs.push({ purpose: job.purpose, runtimeId: job.runtimeId });
                    const ac = job.source === rev21.manifest.referenceSolutions[dialect];
                    return {
                        verdict: ac ? 'AC' : 'WA',
                        reasonCode: ac ? 'AC' : 'WA',
                        timeMs: 4,
                        memoryKiB: 64,
                        passed: ac ? 3 : 1,
                        total: 3,
                    };
                },
            }));
        }
        const draft = await app.service.createDraft('default', 21, uid, structuredClone(rev21.manifest));
        const validated = await app.service.validateDraft('default', 21, draft.revisionId, uid);
        assert.deepEqual([...validated.runtimes].sort(), ['mysql', 'postgresql'], 'both SQL dialects validated by reference/mutant loop');
        await app.service.publish('default', 21, draft.revisionId, uid);
        const publishedRev = await app.service.activeRevision('default', 21);
        assert.equal(publishedRev._id, draft.revisionId, 'newly validated SQL revision is active');
        assert.equal(publishedRev.certificate.runtimes.postgresql.referencePassed, true);

        const acRes = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                levelId: 21,
                topology: refSql,
                runtimeId: 'postgresql',
                revisionId: publishedRev._id,
                idempotencyKey: randomUUID(),
            }),
        });
        const acSubmit: any = await acRes.json();
        assert.equal(acRes.status, 202, JSON.stringify(acSubmit));
        assert.equal(acSubmit.mode, 'sql_query');
        assert.equal(acSubmit.quota.counted, true);
        const acFin = await pollFinished(acSubmit.recordId);
        assert.equal(acFin.lifecycle, 'finished');
        assert.equal(acFin.verdict, 'AC');
        assert.equal(Object.hasOwn(acFin, 'stars'), false, 'SQL verdict DTO stays starless like algorithm per ADR 0013');
        assert.ok(seenJobs.some((j) => j.purpose === 'submit' && j.runtimeId === 'postgresql'), 'SQL executor actually judged submit job');

        let map = await (await fetch(`${info.origin}/codenavi/api/v1/game/map`, { headers })).json() as any;
        const level21 = map.levels.find((l: any) => l.levelId === '21');
        assert.deepEqual([level21.stars, level21.engineStars], [3, 3], 'SQL AC submit awards 3 stars on map');
        assert.equal(await profileRunsUsed(headers), runsBefore + 1, 'admitted SQL run budget settled once');

        const sqlHint = await fetch(`${info.origin}/codenavi/api/v1/game/hints`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ levelId: 21, tier: 'nudge' }),
        });
        assert.equal(sqlHint.status, 400);
        assert.equal(((await sqlHint.json()) as any).error.code, 'HINT_UNSUPPORTED');

        // 3) WA SQL submit consumes a budget unit and never lowers the best 3 stars on the map.
        const waRes = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                levelId: 21,
                topology: refSql === 'SELECT 1' ? 'SELECT 2' : 'SELECT 1',
                runtimeId: 'postgresql',
                revisionId: publishedRev._id,
                idempotencyKey: randomUUID(),
            }),
        });
        assert.equal(waRes.status, 202);
        const waSubmit: any = await waRes.json();
        const waFin = await pollFinished(waSubmit.recordId);
        assert.notEqual(waFin.verdict, 'AC');
        assert.equal(Object.hasOwn(waFin, 'stars'), false);
        map = await (await fetch(`${info.origin}/codenavi/api/v1/game/map`, { headers })).json() as any;
        assert.equal(map.levels.find((l: any) => l.levelId === '21').stars, 3, 'WA SQL submit never lowers best stars');
        assert.equal(await profileRunsUsed(headers), runsBefore + 2, 'WA SQL run also accounts for its reserved unit');

        const weekly = await (await fetch(`${info.origin}/codenavi/api/v1/game/weekly`, { headers })).json() as any;
        assert.ok(weekly.viewer && weekly.viewer.points >= 3 + (sqlLevel.isBoss ? 2 : 0), 'SQL AC contributes to weekly board');
    } finally {
        for (const unregister of unregisterAll.reverse()) await unregister();
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('http: a non-game /submissions operation blocks the same-key /game/runs call with 409 and leaks no budget', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const uid = session.user.id as number;
        const headers = gameSessionHeaders(info.origin, sessionRes, session.csrfToken);
        const revision = await app.service.activeRevision('default', 41);
        assert.ok(revision, 'instrument control: problem 41 active revision exists');
        const topology = '{"nodes":[{"id":"n1","type":"client_ingress"}],"edges":[]}';
        const key = 'shared-submit-game-key-1';

        const submitRes = await fetch(`${info.origin}/codenavi/api/v1/submissions`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                problemId: 41,
                revisionId: revision._id,
                runtimeId: 'sysdesign_sim',
                source: topology,
                idempotencyKey: key,
            }),
        });
        const submitBody = await submitRes.clone().json();
        assert.equal(submitRes.status, 202, JSON.stringify(submitBody));
        const keyHash = domain.digest(['default', uid, 'submit', key]);
        const operation = await app.service.operations.findOne({
            domainId: 'default',
            uid,
            purpose: 'submit',
            keyHash,
        });
        assert.ok(operation, 'the /submissions route admitted the operation');
        assert.equal(Object.hasOwn(operation, 'quotaUnitRef'), false, 'non-game operation carries no budget unit');

        const gameRes = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                levelId: 41,
                topology,
                revisionId: revision._id,
                runtimeId: 'sysdesign_sim',
                idempotencyKey: key,
            }),
        });
        const gameBody: any = await gameRes.json();
        assert.equal(gameRes.status, 409, JSON.stringify(gameBody));
        assert.equal(gameBody.error.code, 'IDEMPOTENCY_CONFLICT');
        assert.equal(
            await app.service.gameRuns.countDocuments({ domainId: 'default', uid }),
            0,
            'the conflict inserts no game run row',
        );
        const profile: any = await (
            await fetch(`${info.origin}/codenavi/api/v1/game/profile`, { headers: { Cookie: headers.Cookie } })
        ).json();
        assert.equal(profile.runsUsed, 0, 'no game budget leaked to the rejected call');
        assert.equal(
            await app.service.operations.countDocuments({ domainId: 'default', uid, purpose: 'submit' }),
            1,
            'no second operation was inserted',
        );
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('http: /game/runs stores quotaUnitRef on the submit operation and same-key replay is free with one row', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const uid = session.user.id as number;
        const headers = gameSessionHeaders(info.origin, sessionRes, session.csrfToken);
        const revision = await app.service.activeRevision('default', 41);
        assert.ok(revision, 'instrument control: problem 41 active revision exists');
        const topology = '{"nodes":[{"id":"n2","type":"client_ingress"}],"edges":[]}';
        const key = 'game-op-ref-key-1';
        const body = {
            levelId: 41,
            topology,
            revisionId: revision._id,
            runtimeId: 'sysdesign_sim',
            idempotencyKey: key,
        };

        const firstRes = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });
        const firstJson: any = await firstRes.json();
        assert.equal(firstRes.status, 202, JSON.stringify(firstJson));
        assert.equal(firstJson.quota.counted, true);
        assert.equal(firstJson.quota.runsUsed, 1);

        const keyHash = domain.digest(['default', uid, 'submit', key]);
        const operations = await app.service.operations
            .find({ domainId: 'default', uid, purpose: 'submit', keyHash })
            .toArray();
        assert.equal(operations.length, 1);
        assert.equal(typeof operations[0].quotaUnitRef, 'string', 'operation stores the reserved usageId');
        const gameRows = await app.service.gameRuns.find({ domainId: 'default', uid }).toArray();
        assert.equal(gameRows.length, 1);
        assert.equal(gameRows[0]._id, operations[0].quotaUnitRef, 'operation quotaUnitRef equals the reserved usageId');
        assert.equal(gameRows[0].settled, true);
        assert.equal(String(gameRows[0].recordId), String(firstJson.recordId));

        const replayRes = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });
        const replayJson: any = await replayRes.json();
        assert.equal(replayRes.status, 202, JSON.stringify(replayJson));
        assert.equal(replayJson.quota.counted, false);
        assert.equal(replayJson.quota.runsUsed, 1);
        assert.equal(
            await app.service.operations.countDocuments({ domainId: 'default', uid, purpose: 'submit', keyHash }),
            1,
        );
        assert.equal(await app.service.gameRuns.countDocuments({ domainId: 'default', uid }), 1);
        const replayOperation = await app.service.operations.findOne({
            domainId: 'default',
            uid,
            purpose: 'submit',
            keyHash,
        });
        assert.equal(replayOperation.quotaUnitRef, operations[0].quotaUnitRef);
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('http: duplicate commit evidence propagates counted false and releases the hold to the response', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const uid = session.user.id as number;
        const headers = gameSessionHeaders(info.origin, sessionRes, session.csrfToken);
        const revision = await app.service.activeRevision('default', 41);
        assert.ok(revision, 'instrument control: problem 41 active revision exists');

        let commitCalls = 0;
        const originalCommit = (app.service as any).gameCommitRun.bind(app.service);
        (app.service as any).gameCommitRun = async (...args: any[]) => {
            commitCalls += 1;
            if (commitCalls === 1) {
                const [domainId, commitUid, reservation] = args;
                // Simulate the admitted operation belonging to another day's budget unit.
                const updated = await app.service.operations.updateOne(
                    { domainId, uid: commitUid, purpose: 'submit', quotaUnitRef: reservation.usageId },
                    { $set: { quotaUnitRef: 'prior-day-unit' } },
                );
                assert.equal(updated.matchedCount, 1, 'instrument control: rewrote the operation unit ref');
            }
            return originalCommit(...args);
        };

        const res = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                levelId: 41,
                topology: '{"nodes":[{"id":"n3","type":"client_ingress"}],"edges":[]}',
                revisionId: revision._id,
                runtimeId: 'sysdesign_sim',
                idempotencyKey: 'dup-commit-http-key-1',
            }),
        });
        const body: any = await res.json();
        assert.equal(res.status, 202, JSON.stringify(body));
        assert.equal(commitCalls, 1);
        assert.equal(body.quota.counted, false, 'duplicate commit clears the counted flag in the response');
        assert.equal(body.quota.runsUsed, 0, 'released duplicate hold leaves no new-day run counted');
        assert.equal(await app.service.gameRuns.countDocuments({ domainId: 'default', uid }), 0);
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

function headersCookie(sessionRes: Response) {
    return (sessionRes.headers.get('set-cookie') || '').split(';')[0];
}
