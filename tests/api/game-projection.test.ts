import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../apps/api/src/app.ts';
import { ObjectId } from '../../apps/api/src/platform/store.ts';

function gameRecord(pid: number, stars: number, mode: string, createdAt: Date, suffix: number) {
    return {
        _id: new ObjectId(String(suffix).padStart(24, '0')),
        domainId: 'default',
        pid,
        uid: 1,
        lang: 'python',
        code: '',
        codenavi: {
            purpose: 'submit',
            lifecycle: 'finished',
            verdict: stars > 0 ? 'AC' : 'WA',
            mode,
            stars,
            createdAt,
            updatedAt: createdAt,
        },
    };
}

async function session(app: any) {
    const base = (await app.start()).origin;
    const res = await fetch(`${base}/codenavi/api/v1/session`);
    assert.equal(res.status, 200);
    const json: any = await res.json();
    const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
    return { base, csrf: json.csrfToken, cookie };
}

test('the game projections replay finished records instead of storing counters', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false });
    const { base, csrf } = await session(app);
    try {
        const now = new Date();
        const headers = { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': csrf };
        await app.service.records.insertOne(gameRecord(41, 3, 'system_design', now, 900001));
        await app.service.records.insertOne(gameRecord(41, 2, 'system_design', new Date(+now - 60000), 900002));
        await app.service.records.insertOne(gameRecord(53, 1, 'design_pattern', now, 900003));

        const profile: any = await (await fetch(`${base}/codenavi/api/v1/game/profile`)).json();
        assert.equal(profile.signedIn, true);
        // Best award per level, not a sum of attempts: 41 keeps 3 stars, 53 keeps 1.
        assert.equal(profile.totalStars, 4);
        assert.equal(profile.rank, 'bronze');
        assert.ok(Array.isArray(profile.worlds) && profile.worlds.length > 0, 'campaign worlds come from the catalogs');
        assert.equal(typeof profile.weekKey, 'string');

        const map: any = await (await fetch(`${base}/codenavi/api/v1/game/map`)).json();
        assert.equal(map.totalStars, 4);
        assert.ok(map.levels.length >= 27, 'every published system-design and pattern level is addressable');
        const solved = map.levels.find((level: any) => level.levelId === '41');
        assert.equal(solved.stars, 3);
        assert.equal(solved.title, 'Viral Tech Blog Launch', 'public catalog metadata survives campaign loading');
        assert.equal(solved.difficulty, 'easy');
        assert.ok(Array.isArray(solved.topics) && solved.topics.includes('cache'));
        assert.deepEqual(solved.hintTiers, []);
        assert.ok(map.worlds.some((world: any) => world.id === 'world-1-surge' && world.title === 'Nền tảng'));
        assert.equal(map.levels.find((level: any) => level.levelId === '53').stars, 1);
        assert.ok(map.levels.some((level: any) => level.stars === 0), 'unsolved levels still appear on the map');

        // Replaying the same records must not double-count a level the player solved twice.
        const again: any = await (await fetch(`${base}/codenavi/api/v1/game/profile`, { headers })).json();
        assert.equal(again.totalStars, 4);
    } finally {
        await app.close();
    }
});

test('all-pillar campaign maps algorithm and SQL records and unlocks worlds per pillar', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false });
    const { base } = await session(app);
    try {
        const now = new Date();
        await app.service.records.insertOne(gameRecord(1, 3, 'stdin_stdout', now, 910001));
        await app.service.records.insertOne(gameRecord(21, 3, 'sql_query', now, 910002));
        await app.service.records.insertOne(gameRecord(41, 3, 'system_design', now, 910003));

        const profile: any = await (await fetch(`${base}/codenavi/api/v1/game/profile`)).json();
        assert.equal(profile.signedIn, true);
        assert.equal(profile.totalStars, 9, 'accepted algorithm and SQL submits join the same star spine');
        const world = (id: string) => profile.worlds.find((entry: any) => entry.id === id);
        assert.equal(world('algo-1-foundations').pillar, 'algorithm');
        assert.equal(world('algo-1-foundations').earned, 3);
        assert.equal(world('algo-1-foundations').levels, 20);
        assert.equal(world('algo-1-foundations').unlocked, true);
        assert.equal(world('algo-2-advanced').unlocked, false, 'other pillars cannot open the next algorithm world');
        assert.equal(world('sql-1-analytics').earned, 3);
        assert.equal(world('sql-2-advanced').unlocked, false);
        assert.equal(world('world-2-bottleneck').unlocked, false);

        const map: any = await (await fetch(`${base}/codenavi/api/v1/game/map`)).json();
        assert.equal(map.levels.length, 99, 'every published problem is addressable in the campaign');
        assert.equal(map.worlds.length, 12);
        assert.deepEqual(
            [...new Set(map.worlds.map((entry: any) => entry.pillar))].sort(),
            ['algorithm', 'design_pattern', 'sql', 'system_design'],
        );
        const algorithm = map.levels.find((level: any) => level.levelId === '1');
        assert.equal(algorithm.pillar, 'algorithm');
        assert.equal(algorithm.worldId, 'algo-1-foundations');
        assert.equal(algorithm.stars, 3);
        assert.equal(algorithm.title, 'Tổng kiện hàng tại các kho');
        assert.equal(algorithm.difficulty, 'medium');
        assert.ok(algorithm.topics.includes('array'));
        const sql = map.levels.find((level: any) => level.levelId === '21');
        assert.equal(sql.pillar, 'sql');
        assert.equal(sql.worldId, 'sql-1-analytics');
        assert.equal(sql.stars, 3);
        assert.equal(sql.title, 'Đơn hàng đã thanh toán');
        assert.ok(map.levels.some((level: any) => level.levelId === '68' && level.worldId === 'algo-2-advanced'));
        assert.ok(map.levels.some((level: any) => level.levelId === '80' && level.worldId === 'sql-2-advanced'));
        assert.equal(map.levels.find((level: any) => level.levelId === '68').stars, 0, 'unsolved algorithm levels stay starless');
    } finally {
        await app.close();
    }
});

test('an unknown level never invents stars and the map stays deterministic', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false });
    const { base } = await session(app);
    try {
        const first: any = await (await fetch(`${base}/codenavi/api/v1/game/map`)).json();
        const second: any = await (await fetch(`${base}/codenavi/api/v1/game/map`)).json();
        assert.deepEqual(second.levels, first.levels);
        assert.equal(first.totalStars, 0);
        assert.ok(first.levels.every((level: any) => level.stars === 0));
        assert.ok(first.levels.every((level: any) => typeof level.levelId === 'string' && level.worldId));
    } finally {
        await app.close();
    }
});

test('a guest can read the public map while the personal profile stays protected', async () => {
    const app = createApp({
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: true,
        sessionSecret: 'x'.repeat(32),
    });
    const info = await app.start();
    try {
        const sessionResponse = await fetch(`${info.origin}/codenavi/api/v1/session`);
        assert.equal(sessionResponse.status, 200);
        const guest = await sessionResponse.json();
        assert.equal(guest.user, null);
        const cookie = (sessionResponse.headers.get('set-cookie') || '').split(';')[0];
        const mapResponse = await fetch(`${info.origin}/codenavi/api/v1/game/map`, { headers: { Cookie: cookie } });
        assert.equal(mapResponse.status, 200);
        const map: any = await mapResponse.json();
        assert.ok(map.levels.length >= 27);
        assert.ok(map.worlds.length > 0);
        const profileResponse = await fetch(`${info.origin}/codenavi/api/v1/game/profile`, { headers: { Cookie: cookie } });
        assert.equal(profileResponse.status, 401);
    } finally {
        await app.close();
    }
});

test('weekly leaderboard caps stars at 1 for levels with an opened solution hint', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false });
    const { base, csrf, cookie } = await session(app);
    try {
        const now = new Date();
        const headers = { 'Content-Type': 'application/json', Origin: base, Cookie: cookie, 'X-CodeNavi-CSRF': csrf };
        // Player 1 earns 3 AC stars on level 41 (system_design) and level 42 (system_design).
        await app.service.records.insertOne(gameRecord(41, 3, 'system_design', now, 920001));
        await app.service.records.insertOne(gameRecord(42, 3, 'system_design', now, 920002));
        // Player 2 earns 3 AC stars on level 41 without opening any solution hint.
        await app.service.records.insertOne({ ...gameRecord(41, 3, 'system_design', now, 920003), uid: 2 });

        // Open a solution hint on level 41 and only a nudge hint on level 42 for player 1.
        const solRes = await fetch(`${base}/codenavi/api/v1/game/hints`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ levelId: 41, tier: 'solution' }),
        });
        assert.equal(solRes.status, 200);
        const nudgeRes = await fetch(`${base}/codenavi/api/v1/game/hints`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ levelId: 42, tier: 'nudge' }),
        });
        assert.equal(nudgeRes.status, 200);

        const weekly: any = await (await fetch(`${base}/codenavi/api/v1/game/weekly`)).json();
        // Level 41 is capped 3 -> 1 by solution hint; level 42 stays 3 (non-solution hint).
        assert.equal(weekly.viewer?.points, 4, 'solution hint caps level 41 at 1 weekly point while level 42 stays 3');
        assert.equal(weekly.viewer?.clearedLevels, 2);
        const player2 = weekly.entries.find((entry: any) => entry.uid === 2);
        assert.equal(player2?.points, 3, 'other players without a solution hint keep full 3 weekly points');
    } finally {
        await app.close();
    }
});
