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
    return { base, csrf: json.csrfToken };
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
        assert.deepEqual(profile.rankProgress, {
            rank: 'bronze', minStars: 0, nextRank: 'silver', nextMinStars: 20, starsToNext: 16, percent: 20,
        });
        assert.ok(Array.isArray(profile.worlds) && profile.worlds.length > 0, 'campaign worlds come from the catalogs');
        assert.equal(typeof profile.weekKey, 'string');

        const map: any = await (await fetch(`${base}/codenavi/api/v1/game/map`)).json();
        assert.equal(map.totalStars, 4);
        assert.equal(map.rankProgress.starsToNext, 16);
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
