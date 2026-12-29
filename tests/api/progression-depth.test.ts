import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const progression = require('../../apps/api/src/domain/progression.cjs') as any;
const {
    weekKeyOf,
    dayKeyOf,
    worldUnlocked,
    perWorldTotals,
    effectiveStars,
    effectiveStarsFor,
    weekWindowOf,
    unlockedWorldIds,
    bossAndTopicStats,
    rankProgressOf,
    badgesOf,
    weeklyPointsOf,
    weeklyBoardOf,
} = progression;

const HOUR_MS = 3600000;

function level(levelId: string, worldId: string, extra: Record<string, unknown> = {}) {
    return {
        levelId,
        worldId,
        chapterId: `${worldId}-c01`,
        isBoss: false,
        pillar: 'system_design',
        ...extra,
    };
}

test('weekWindowOf returns the exact Vietnam ISO week window and flips on Monday midnight VN time', () => {
    const win = weekWindowOf('2026-01-02T02:00:00Z');
    assert.equal(win.weekKey, '2026-W01');
    assert.ok(win.start instanceof Date && win.end instanceof Date);
    assert.equal(win.end.getTime() - win.start.getTime(), 7 * 86400000);

    // Positive control on the instrument: prove start really is Monday 00:00 in Asia/Ho_Chi_Minh.
    const vnParts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        weekday: 'long',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).formatToParts(win.start);
    const partMap: Record<string, string> = {};
    for (const part of vnParts) partMap[part.type] = part.value;
    assert.equal(partMap.weekday, 'Monday');
    assert.equal(partMap.hour === '24' ? '00' : partMap.hour, '00');
    assert.equal(partMap.minute, '00');

    assert.equal(win.start.toISOString(), '2025-12-28T17:00:00.000Z');
    assert.equal(win.end.toISOString(), '2026-01-04T17:00:00.000Z');
    assert.equal(weekKeyOf(win.start), '2026-W01');
    assert.equal(weekKeyOf(new Date(win.end.getTime() - 1)), '2026-W01');
    assert.equal(weekKeyOf(new Date(win.start.getTime() - 1)), '2025-W52');
    assert.equal(dayKeyOf(new Date(win.start.getTime() - 1)), '2025-12-28');
    assert.equal(dayKeyOf(win.start), '2025-12-29');

    const beforeVnMidnight = weekWindowOf('2026-03-01T16:59:59.999Z');
    const afterVnMidnight = weekWindowOf('2026-03-01T17:00:00.000Z');
    assert.equal(beforeVnMidnight.weekKey, '2026-W09');
    assert.equal(afterVnMidnight.weekKey, '2026-W10');
    assert.equal(dayKeyOf(new Date('2026-03-01T16:59:59.999Z')), '2026-03-01');
    assert.equal(dayKeyOf(new Date('2026-03-01T17:00:00.000Z')), '2026-03-02');
});

test('worldUnlocked honors manifest worldUnlockStarRatio while default stays 0.7', () => {
    const campaign = {
        rules: { worldUnlockStarRatio: 0.5 },
        worlds: [
            { id: 'w1', maxStars: 12, pillar: 'system_design' },
            { id: 'w2', maxStars: 12, pillar: 'system_design' },
        ],
        levels: [
            level('l1', 'w1'),
            level('l2', 'w1'),
            level('l3', 'w1'),
            level('l4', 'w1'),
            level('m1', 'w2'),
        ],
    };
    const best = { l1: 3, l2: 3, l3: 0, l4: 0 }; // earned 6 / 12 = 50%
    const totals = perWorldTotals(campaign, best);
    assert.equal(worldUnlocked(campaign, totals, 'w2'), true, '50% rule unlocks w2 at 6 stars');
    const defaultCampaign = { ...campaign, rules: undefined };
    assert.equal(worldUnlocked(defaultCampaign, totals, 'w2'), false, 'default 70% rule needs 9 of 12 stars');
    assert.equal(worldUnlocked({ ...campaign, rules: { worldUnlockStarRatio: -2 } }, totals, 'w2'), false, 'invalid ratio falls back safely');
});

test('effectiveStarsFor applies manifest cap while 2-arg effectiveStars stays pinned at 1', () => {
    assert.equal(effectiveStars(3, ['solution']), 1);
    assert.equal(effectiveStars(3, ['solution'], 1), 1);
    assert.equal(effectiveStarsFor({ rules: { solutionHintStarCap: 2 } }, 3, ['solution']), 2);
    assert.equal(effectiveStarsFor({ rules: { solutionHintStarCap: 1 } }, 3, ['solution']), 1);
    assert.equal(effectiveStarsFor({}, 3, ['solution']), 1);
    assert.equal(effectiveStarsFor({ rules: { solutionHintStarCap: 2 } }, 3, []), 3);
    const campaign = {
        worlds: [{ id: 'w1', maxStars: 6 }],
        levels: [level('l1', 'w1'), level('l2', 'w1')],
        rules: { solutionHintStarCap: 0 },
    };
    assert.equal(
        progression.mapPosition(campaign, { l1: 3, 'l1:hints': ['solution'], l2: 3 }).levelId,
        'l1',
        'mapPosition must honor custom solutionHintStarCap=0',
    );
});

test('unlockedWorldIds derives never-relock from record and hint timestamps without stored counters', () => {
    const t0 = Date.parse('2026-03-02T02:00:00Z');
    const campaign = {
        worlds: [
            { id: 'w1', maxStars: 9, pillar: 'system_design' },
            { id: 'w2', maxStars: 9, pillar: 'system_design' },
        ],
        levels: [
            level('l1', 'w1'),
            level('l2', 'w1'),
            level('l3', 'w1'),
            level('m1', 'w2'),
        ],
    };
    const records = [
        { pid: 101, levelId: 'l1', stars: 3, createdAt: new Date(t0) },
        { pid: 102, levelId: 'l2', stars: 3, createdAt: new Date(t0) },
        { pid: 103, levelId: 'l3', stars: 3, createdAt: new Date(t0) },
    ].map((r) => ({ ...r, pid: undefined, levelId: r.levelId }));
    const hintRows = [
        { levelId: 'l1', tier: 'solution', openedAt: new Date(t0 + HOUR_MS) },
        { levelId: 'l2', tier: 'solution', openedAt: new Date(t0 + 2 * HOUR_MS) },
    ];
    const now = new Date(t0 + 3 * HOUR_MS);
    const nowBest = { l1: 1, l2: 1, l3: 3 };
    const nowTotals = perWorldTotals(campaign, nowBest);

    // Positive control: at `now` effective stars really have fallen below the 7-star gate.
    assert.equal(worldUnlocked(campaign, nowTotals, 'w2'), false, 'control: w2 re-locks without monotonic history');
    assert.deepEqual(unlockedWorldIds(campaign, [], [], now), ['w1']);
    assert.deepEqual(unlockedWorldIds(campaign, records, hintRows, now), ['w1', 'w2']);
});

test('unlockedWorldIds uses earned record stars before the solution hint drop instant', () => {
    const t0 = Date.parse('2026-03-02T02:00:00Z');
    const campaign = {
        worlds: [
            { id: 'w1', maxStars: 6, pillar: 'system_design' },
            { id: 'w2', maxStars: 6, pillar: 'system_design' },
        ],
        levels: [level('a', 'w1'), level('b', 'w1'), level('c', 'w2')],
    };
    // Two levels earned at different times, hint on `a` opens AFTER `b` was solved.
    const records = [
        { levelId: 'a', pid: 11, stars: 3, createdAt: new Date(t0 - 2 * HOUR_MS) },
        { levelId: 'b', pid: 12, stars: 3, createdAt: new Date(t0 - HOUR_MS) },
    ];
    const hints = [{ levelId: 'a', tier: 'solution', openedAt: new Date(t0) }];
    assert.deepEqual(unlockedWorldIds(campaign, records, hints, new Date(t0 + HOUR_MS)), ['w1', 'w2']);
});

test('bossAndTopicStats derives boss clears and distinct topic counts for real badges', () => {
    const campaign = {
        worlds: [{ id: 'w1', maxStars: 21, pillar: 'system_design' }],
        levels: [
            level('boss', 'w1', { isBoss: true, topics: ['cache'] }),
            level('n1', 'w1', { topics: ['queue', 'queue'] }),
            level('n2', 'w1', { topics: ['queue'] }),
            level('n3', 'w1', { topics: ['queue'] }),
            level('n4', 'w1', { topics: ['queue'] }),
            level('n5', 'w1', { topics: ['queue'] }),
            level('unplayed', 'w1', { topics: ['queue'] }),
        ],
    };
    const best = {
        boss: 2,
        n1: 3,
        n2: 3,
        n3: 3,
        n4: 3,
        'n4:hints': ['solution'], // capped to 1, still cleared (> 0)
        n5: 3,
        unplayed: 0,
    };
    best['n4:hints'] = ['solution'];
    const stats = bossAndTopicStats(campaign, best);
    assert.deepEqual(stats.bossClearedWorlds, ['w1']);
    assert.equal(stats.topicAcCounts.queue, 5, 'queue tag on n1..n5 counts each level once despite duplicate tag on n1 and excludes uncleared unplayed');
    assert.equal(stats.topicAcCounts.cache, 1);
    const totals = perWorldTotals(campaign, best);
    const badges = badgesOf(campaign, totals, stats);
    assert.ok(badges.some((b: any) => b.kind === 'boss' && b.worldId === 'w1'));
    assert.ok(badges.some((b: any) => b.kind === 'topic' && b.topic === 'queue' && b.tier === 'bronze'));
});

test('bossAndTopicStats awards gold topic mastery at 15 cleared levels and blocks boss badge when boss unbeaten', () => {
    const levels = [level('boss', 'w1', { isBoss: true })];
    for (let i = 1; i <= 15; i += 1) levels.push(level(`t${i}`, 'w1', { topics: ['recursion'] }));
    const campaign = { worlds: [{ id: 'w1', maxStars: 48 }], levels };
    const best: Record<string, number> = {};
    for (let i = 1; i <= 15; i += 1) best[`t${i}`] = 3;
    const stats = bossAndTopicStats(campaign, best);
    assert.deepEqual(stats.bossClearedWorlds, []);
    const badges = badgesOf(campaign, perWorldTotals(campaign, best), stats);
    assert.ok(badges.some((b: any) => b.kind === 'topic' && b.topic === 'recursion' && b.tier === 'gold'));
    assert.ok(!badges.some((b: any) => b.kind === 'boss'));
});

test('rankProgressOf reports exact distance to the next title rank and caps at grandmaster', () => {
    assert.deepEqual(rankProgressOf(0), {
        rankId: 'bronze',
        currentMinStars: 0,
        nextRankId: 'silver',
        nextRankMinStars: 20,
        starsToNextRank: 20,
    });
    const atSilver = rankProgressOf(20);
    assert.equal(atSilver.rankId, 'silver');
    assert.equal(atSilver.nextRankId, 'gold');
    assert.equal(atSilver.starsToNextRank, 25);
    assert.deepEqual(rankProgressOf(200), {
        rankId: 'grandmaster',
        currentMinStars: 185,
        nextRankId: null,
        nextRankMinStars: null,
        starsToNextRank: 0,
    });
});

test('weeklyPointsOf takes the best stars per level per week regardless of record order', () => {
    const now = '2026-01-02T02:00:00Z';
    const records = [
        { uid: 7, levelId: 'w1-l01', stars: 1, weekKey: '2026-W01' },
        { uid: 7, levelId: 'w1-l01', stars: 3, weekKey: '2026-W01' },
    ];
    assert.equal(weeklyPointsOf(records, now), 3, 'an early 1-star run must not hide a later 3-star run');
    assert.equal(weeklyPointsOf([...records].reverse(), now), 3, 'order invariance');
});

test('weeklyBoardOf ranks distinct users, handles ties, limits entries and keeps viewer summary', () => {
    const now = '2026-01-02T02:00:00Z';
    const records = [
        { uid: 10, levelId: 'a', stars: 1, weekKey: '2026-W01', isBoss: false },
        { uid: 10, levelId: 'a', stars: 3, weekKey: '2026-W01', isBoss: false },
        { uid: 10, levelId: 'boss', stars: 2, weekKey: '2026-W01', isBoss: true },
        { uid: 20, levelId: 'a', stars: 3, weekKey: '2026-W01' },
        { uid: 20, levelId: 'b', stars: 3, weekKey: '2026-W01' },
        { uid: 20, levelId: 'c', stars: 3, weekKey: '2026-W01' },
        { uid: 30, levelId: 'a', stars: 3, weekKey: '2026-W01' },
        { uid: 30, levelId: 'boss', stars: 2, weekKey: '2026-W01', isBoss: true },
        { uid: 40, levelId: 'last', stars: 3, weekKey: '2025-W52' },
        { uid: 40, levelId: 'zero', stars: 0, weekKey: '2026-W01' },
    ];
    const board = weeklyBoardOf(records, now, { limit: 2, viewerUid: 30 });
    assert.equal(board.weekKey, '2026-W01');
    assert.equal(board.totalPlayers, 3, 'uid 40 has zero in-week points and is not a ranked player');
    assert.deepEqual(board.entries.map((e: any) => [e.uid, e.points, e.rank]), [
        [20, 9, 1],
        [10, 7, 2],
    ]);
    assert.deepEqual(
        { points: board.viewer.points, rank: board.viewer.rank, clearedLevels: board.viewer.clearedLevels, bossClears: board.viewer.bossClears },
        { points: 7, rank: 2, clearedLevels: 2, bossClears: 1 },
    );
    assert.deepEqual(weeklyBoardOf(records, now, { limit: 10, viewerUid: 999 }).viewer, null);
});
