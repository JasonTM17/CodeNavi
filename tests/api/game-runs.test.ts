import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../../apps/api/src/app.ts';
import { GameContext } from '../../apps/api/src/contexts/game/game-context.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

const DAY_MS = 86400000;
const campaign = {
    worlds: [{ id: 'world-1-surge', maxStars: 9 }],
    levels: [
        { levelId: '41', worldId: 'world-1-surge', chapterId: 'world-1-surge-c01', isBoss: false, pillar: 'system_design' },
        { levelId: '42', worldId: 'world-1-surge', chapterId: 'world-1-surge-c01', isBoss: false, pillar: 'system_design' },
        { levelId: '43', worldId: 'world-1-surge', chapterId: 'world-1-surge-c01', isBoss: true, pillar: 'system_design' },
    ],
};

function setup() {
    const store = new MemoryStore();
    const game = new GameContext(store, { records: store.collection('records'), campaign: () => campaign });
    return { store, game };
}

test('the daily budget counts distinct designs, so replaying one is free', async () => {
    const { game } = setup();
    const now = new Date('2026-03-04T03:00:00Z');
    const first = await game.reserveRun('default', 7, '41', 'A', now);
    assert.equal(first.counted, true);
    const replay = await game.reserveRun('default', 7, '41', 'A', now);
    assert.equal(replay.counted, false, 'the same topology on the same Vietnam day costs no run');
    assert.equal(replay.runsUsed, 1);
    const other = await game.reserveRun('default', 7, '41', 'B', now);
    assert.equal(other.counted, true);
    assert.equal(other.runsUsed, 2);
});

test('the hundred-and-first distinct design of a Vietnam day is refused', async () => {
    const { game } = setup();
    const noon = new Date('2026-03-04T05:00:00Z');
    for (let index = 0; index < 100; index += 1) {
        const reserved = await game.reserveRun('default', 9, '41', `design-${index}`, noon);
        assert.equal(reserved.counted, true, `run ${index}`);
    }
    await assert.rejects(() => game.reserveRun('default', 9, '41', 'design-100', noon), { code: 'GAME_DAILY_RUN_QUOTA' });
    // Refusing must not leave the rejected attempt parked in the ledger.
    assert.equal(await game.runsToday('default', 9, noon), 100);
    // Replaying something already run still works after the budget is spent.
    const replay = await game.reserveRun('default', 9, '41', 'design-0', noon);
    assert.equal(replay.counted, false);
});

test('the quota day follows Vietnam time, not UTC or the process clock', async () => {
    const { game } = setup();
    const beforeFlip = new Date('2026-03-03T16:59:00Z');
    const afterFlip = new Date('2026-03-03T17:00:00Z');
    await game.reserveRun('default', 11, '41', 'same-design', beforeFlip);
    const nextDay = await game.reserveRun('default', 11, '41', 'same-design', afterFlip);
    assert.equal(nextDay.counted, true, 'the same design on the next Vietnam day is a fresh run');
    assert.equal(await game.runsToday('default', 11, beforeFlip), 1);
    assert.equal(await game.runsToday('default', 11, afterFlip), 1);
});

test('a released reservation returns the budget to the player', async () => {
    const { game } = setup();
    const now = new Date('2026-03-05T02:00:00Z');
    await game.reserveRun('default', 12, '41', 'broken-client', now);
    assert.equal(await game.runsToday('default', 12, now), 1);
    const released = await game.releaseRun('default', 12, '41', 'broken-client', now);
    assert.equal(released.released, true);
    assert.equal(await game.runsToday('default', 12, now), 0);
});

test('hint unlocking is idempotent and the solution tier caps the level at one star', async () => {
    const { game, store } = setup();
    const now = new Date('2026-03-06T02:00:00Z');
    await store.collection('records').insertOne({
        _id: 'r1',
        domainId: 'default',
        uid: 13,
        pid: 41,
        codenavi: { purpose: 'submit', lifecycle: 'finished', verdict: 'AC', mode: 'system_design', stars: 3, createdAt: now },
    });
    const first = await game.openHint('default', 13, '41', 'solution', now);
    assert.equal(first.opened, true);
    assert.equal(first.capped, true);
    const again = await game.openHint('default', 13, '41', 'solution', new Date(+now + DAY_MS));
    assert.equal(again.opened, false, 'a tier is never opened twice');
    assert.deepEqual(again.tiers, ['solution']);
    const map = await game.map('default', { id: 13, name: 'Player', role: 'learner', permissions: { submit: true } } as any, now);
    assert.equal(map.levels.find((level: any) => level.levelId === '41').stars, 1, 'the engine said 3, the solution tier caps it to 1');
    const profile = await game.profile('default', { id: 13, name: 'Player', role: 'learner', permissions: { submit: true } } as any, now);
    assert.equal(profile.totalStars, 1);
    await assert.rejects(() => game.openHint('default', 13, '41', 'answer', now), { code: 'INVALID_HINT_TIER' });
});

test('runs and hints need a verified email while the map stays public', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const cookie = (sessionRes.headers.get('set-cookie') || '').split(';')[0];
        const headers = { 'Content-Type': 'application/json', Origin: info.origin, Cookie: cookie, 'X-CodeNavi-CSRF': session.csrfToken };
        const run = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ levelId: 41, topology: '{"nodes":[],"edges":[]}' }),
        });
        assert.equal(run.status, 403, 'a dev session without a verified email cannot spend runs');
        assert.equal((await run.json()).error.code, 'EMAIL_VERIFICATION_REQUIRED');

        const hint = await fetch(`${info.origin}/codenavi/api/v1/game/hints`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ levelId: 41, tier: 'nudge' }),
        });
        assert.equal(hint.status, 403);

        const map = await fetch(`${info.origin}/codenavi/api/v1/game/map`);
        assert.equal(map.status, 200, 'reading the map never requires verification');
    } finally {
        await app.close();
    }
});

test('a game run rejects malformed bodies before spending any budget', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const cookie = (sessionRes.headers.get('set-cookie') || '').split(';')[0];
        const headers = { 'Content-Type': 'application/json', Origin: info.origin, Cookie: cookie, 'X-CodeNavi-CSRF': session.csrfToken };
        const cases: Array<[string, number, string]> = [
            [JSON.stringify({ levelId: 41, topology: '{}', extra: 1 }), 400, 'UNEXPECTED_FIELD'],
            [JSON.stringify({ levelId: 0, topology: '{}' }), 400, 'INVALID_PROBLEM_ID'],
            [JSON.stringify({ levelId: 41 }), 400, 'INVALID_TOPOLOGY'],
        ];
        for (const [body, status, code] of cases) {
            const res = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, { method: 'POST', headers, body });
            assert.equal(res.status, status, body);
            assert.equal((await res.json()).error.code, code, body);
        }
    } finally {
        await app.close();
    }
});
