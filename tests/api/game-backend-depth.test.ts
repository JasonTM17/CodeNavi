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

function headersCookie(sessionRes: Response) {
    return (sessionRes.headers.get('set-cookie') || '').split(';')[0];
}
