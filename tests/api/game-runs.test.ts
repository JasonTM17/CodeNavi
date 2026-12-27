import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../apps/api/src/app.ts';
import { GameContext } from '../../apps/api/src/contexts/game/service/game-context.ts';
import { SubmissionRepository } from '../../apps/api/src/contexts/submission/repository/submission-repository.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

const DAY_MS = 86400000;

/** Minimal cookie+CSRF client so one test can walk a real account lifecycle. */
class ClientJar {
    cookie = '';
    csrfToken = '';
    origin: string;

    constructor(origin: string) {
        this.origin = origin;
    }

    async req(method: string, path: string, body?: unknown) {
        const headers: Record<string, string> = {};
        if (this.cookie) headers.Cookie = this.cookie;
        let payload: string | undefined;
        if (method === 'POST') {
            headers.Origin = this.origin;
            headers['Content-Type'] = 'application/json';
            if (this.csrfToken) headers['X-CodeNavi-CSRF'] = this.csrfToken;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try { json = JSON.parse(text); } catch {}
        return { status: res.status, json, text };
    }

    async session() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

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
    const game = new GameContext(store, { records: new SubmissionRepository(store), campaign: () => campaign });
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
    const reservation = await game.reserveRun('default', 12, '41', 'broken-client', now);
    assert.equal(await game.runsToday('default', 12, now), 1);
    const released = await game.releaseReservation('default', 12, reservation, now);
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
    assert.deepEqual(map.levels.find((level: any) => level.levelId === '41').hintTiers, ['solution']);
    const profile = await game.profile('default', { id: 13, name: 'Player', role: 'learner', permissions: { submit: true } } as any, now);
    assert.equal(profile.totalStars, 1);
    await assert.rejects(() => game.openHint('default', 13, '41', 'answer', now), { code: 'INVALID_HINT_TIER' });
});

test('runs and hints require a verified email on a real account, while the map stays public', async () => {
    const delivered: Array<{ username: string; email: string; token: string }> = [];
    const app = createApp({
        store: new MemoryStore(),
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: true,
        sessionSecret: 'x'.repeat(32),
        emailVerificationDelivery: async (_d: string, username: string, email: string, token: string) => {
            delivered.push({ username, email, token });
        },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const reg = await jar.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'campaign-runner',
            password: 'a long enough passphrase',
            email: 'runner@example.test',
        });
        assert.equal(reg.status, 201);
        jar.csrfToken = reg.json.csrfToken;

        const map = await jar.req('GET', '/codenavi/api/v1/game/map');
        assert.equal(map.status, 200, 'an unverified account still reads the map');

        const blocked = await jar.req('POST', '/codenavi/api/v1/game/runs', {
            levelId: 41,
            topology: '{"nodes":[],"edges":[]}',
            runtimeId: 'sysdesign_sim',
        });
        assert.equal(blocked.status, 403);
        assert.equal(blocked.json.error.code, 'EMAIL_VERIFICATION_REQUIRED');

        const hintBlocked = await jar.req('POST', '/codenavi/api/v1/game/hints', { levelId: 41, tier: 'nudge' });
        assert.equal(hintBlocked.status, 403);

        await jar.req('POST', '/codenavi/api/v1/auth/email/verify/request', {});
        assert.equal(delivered.length, 1, 'the verification hook delivered a token');
        const verified = await jar.req('POST', '/codenavi/api/v1/auth/email/verify', { token: delivered[0].token });
        assert.equal(verified.status, 200);

        const levelDoc = await jar.req('GET', '/codenavi/api/v1/problems/41');
        assert.equal(levelDoc.status, 200, JSON.stringify(levelDoc.json));
        const topology = JSON.stringify({ nodes: [{ id: 'ingress', type: 'client_ingress' }], edges: [] });
        const allowed = await jar.req('POST', '/codenavi/api/v1/game/runs', {
            levelId: 41,
            topology,
            runtimeId: (levelDoc.json.runtimes || ['sysdesign_sim'])[0],
            revisionId: levelDoc.json.revisionId,
            idempotencyKey: 'verified-run-1',
        });
        assert.equal(allowed.status, 202, JSON.stringify(allowed.json));
        assert.equal(allowed.json.quota.counted, true);
        assert.equal(allowed.json.quota.runsUsed, 1);

        const rerun = await jar.req('POST', '/codenavi/api/v1/game/runs', {
            levelId: 41,
            topology,
            runtimeId: (levelDoc.json.runtimes || ['sysdesign_sim'])[0],
            revisionId: levelDoc.json.revisionId,
            idempotencyKey: 'verified-run-2',
        });
        assert.equal(rerun.status, 202);
        assert.equal(rerun.json.quota.counted, false, 'the same design on the same day is free');

        const hint = await jar.req('POST', '/codenavi/api/v1/game/hints', { levelId: 41, tier: 'solution' });
        assert.equal(hint.status, 200);
        assert.equal(hint.json.capped, true);
        const profile = await jar.req('GET', '/codenavi/api/v1/game/profile');
        assert.equal(profile.status, 200);
    } finally {
        await app.close();
    }
});

async function pollFinished(jar: ClientJar, recordId: string, label: string) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        const res = await jar.req('GET', `/codenavi/api/v1/submissions/${recordId}`);
        assert.equal(res.status, 200, JSON.stringify(res.json));
        if (res.json.lifecycle === 'finished' || res.json.lifecycle === 'canceled') return res.json;
        await delay(25);
    }
    assert.fail(`Timed out waiting for ${label}`);
}

test('design pattern game submit awards stars for AC only; run and WA stay starless and hints cap the level', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: true });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const revision: any = await app.service.activeRevision('default', 53);
        assert.ok(revision, 'pattern problem 53 must be seeded');
        const reference = revision.manifest.referenceSolutions.javascript;
        const starter = revision.manifest.starterCode.javascript;

        const submit = await jar.req('POST', '/codenavi/api/v1/game/runs', {
            levelId: 53,
            topology: reference,
            runtimeId: 'javascript',
            revisionId: revision._id,
            idempotencyKey: 'pattern-submit-ac-1',
        });
        assert.equal(submit.status, 202, JSON.stringify(submit.json));
        const finished = await pollFinished(jar, submit.json.recordId, 'pattern AC submit');
        assert.equal(finished.verdict, 'AC');
        assert.equal(finished.stars, 3, 'pattern submit AC records three stars');
        assert.equal(finished.designPatternPreview?.phases?.phaseC?.passed, true);

        const map = await jar.req('GET', '/codenavi/api/v1/game/map');
        assert.equal(map.status, 200);
        assert.equal(map.json.levels.find((level: any) => level.levelId === '53').stars, 3);
        const profile = await jar.req('GET', '/codenavi/api/v1/game/profile');
        assert.equal(profile.status, 200);
        assert.equal(profile.json.totalStars, 3);

        const wa = await jar.req('POST', '/codenavi/api/v1/game/runs', {
            levelId: 53,
            topology: starter,
            runtimeId: 'javascript',
            revisionId: revision._id,
            idempotencyKey: 'pattern-submit-wa-1',
        });
        assert.equal(wa.status, 202, JSON.stringify(wa.json));
        const waFinished = await pollFinished(jar, wa.json.recordId, 'pattern starter WA');
        assert.equal(waFinished.verdict, 'WA');
        assert.equal(Object.hasOwn(waFinished, 'stars'), false, 'WA submit never projects stars');

        const run = await jar.req('POST', '/codenavi/api/v1/runs', {
            problemId: 53,
            revisionId: revision._id,
            runtimeId: 'javascript',
            source: reference,
            idempotencyKey: 'pattern-run-1',
        });
        assert.equal(run.status, 202, JSON.stringify(run.json));
        const runFinished = await pollFinished(jar, run.json.recordId, 'pattern run');
        assert.equal(runFinished.verdict, 'AC');
        assert.equal(Object.hasOwn(runFinished, 'stars'), false, 'run purpose never projects stars');

        const hint = await jar.req('POST', '/codenavi/api/v1/game/hints', { levelId: 53, tier: 'solution' });
        assert.equal(hint.status, 200);
        assert.equal(hint.json.capped, true);
        const cappedMap = await jar.req('GET', '/codenavi/api/v1/game/map');
        assert.equal(cappedMap.json.levels.find((level: any) => level.levelId === '53').stars, 1);
        const cappedProfile = await jar.req('GET', '/codenavi/api/v1/game/profile');
        assert.equal(cappedProfile.json.totalStars, 1, 'solution hint caps effective pattern stars to one');
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('algorithm game submit awards three stars for AC only and code levels reject hints', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: true });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const revision: any = await app.service.activeRevision('default', 1);
        assert.ok(revision, 'algorithm problem 1 must be seeded');
        const reference = revision.manifest.referenceSolutions.javascript;
        const starter = revision.manifest.starterCode.javascript;

        const submit = await jar.req('POST', '/codenavi/api/v1/game/runs', {
            levelId: 1,
            topology: reference,
            runtimeId: 'javascript',
            revisionId: revision._id,
            idempotencyKey: 'algorithm-submit-ac-1',
        });
        assert.equal(submit.status, 202, JSON.stringify(submit.json));
        const finished = await pollFinished(jar, submit.json.recordId, 'algorithm AC submit');
        assert.equal(finished.verdict, 'AC');
        assert.equal(
            Object.hasOwn(finished, 'stars'),
            false,
            'code verdict DTOs keep their existing starless contract; the game map is the star projection',
        );

        const map = await jar.req('GET', '/codenavi/api/v1/game/map');
        assert.equal(map.status, 200);
        assert.equal(map.json.levels.find((level: any) => level.levelId === '1').stars, 3);
        assert.equal(map.json.levels.find((level: any) => level.levelId === '1').pillar, 'algorithm');
        const profile = await jar.req('GET', '/codenavi/api/v1/game/profile');
        assert.equal(profile.status, 200);
        assert.equal(profile.json.totalStars, 3);
        const algoWorld = profile.json.worlds.find((world: any) => world.id === 'algo-1-foundations');
        assert.equal(algoWorld.earned, 3);
        assert.equal(
            profile.json.worlds.find((world: any) => world.id === 'algo-2-advanced').unlocked,
            false,
            'algorithm worlds unlock only from algorithm stars',
        );

        const wrong = await jar.req('POST', '/codenavi/api/v1/game/runs', {
            levelId: 1,
            topology: starter,
            runtimeId: 'javascript',
            revisionId: revision._id,
            idempotencyKey: 'algorithm-submit-wa-1',
        });
        assert.equal(wrong.status, 202, JSON.stringify(wrong.json));
        const wrongFinished = await pollFinished(jar, wrong.json.recordId, 'algorithm starter WA');
        assert.notEqual(wrongFinished.verdict, 'AC');
        assert.equal(Object.hasOwn(wrongFinished, 'stars'), false, 'non-AC algorithm submit stays starless');

        const run = await jar.req('POST', '/codenavi/api/v1/runs', {
            problemId: 1,
            revisionId: revision._id,
            runtimeId: 'javascript',
            source: reference,
            idempotencyKey: 'algorithm-run-1',
        });
        assert.equal(run.status, 202, JSON.stringify(run.json));
        const runFinished = await pollFinished(jar, run.json.recordId, 'algorithm run');
        assert.equal(runFinished.verdict, 'AC');
        assert.equal(Object.hasOwn(runFinished, 'stars'), false, 'run purpose never projects stars');

        const hint = await jar.req('POST', '/codenavi/api/v1/game/hints', { levelId: 1, tier: 'nudge' });
        assert.equal(hint.status, 400);
        assert.equal(hint.json.error.code, 'HINT_UNSUPPORTED');
        const unknownHint = await jar.req('POST', '/codenavi/api/v1/game/hints', { levelId: 9999, tier: 'nudge' });
        assert.equal(unknownHint.status, 404);
        assert.equal(unknownHint.json.error.code, 'LEVEL_NOT_FOUND');
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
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

test('a JSON null body answers 400 INVALID_JSON instead of a 500', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const headers = {
            'Content-Type': 'application/json',
            Origin: info.origin,
            Cookie: (sessionRes.headers.get('set-cookie') || '').split(';')[0],
            'X-CodeNavi-CSRF': session.csrfToken,
        };
        const res = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, { method: 'POST', headers, body: 'null' });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).error.code, 'INVALID_JSON');
    } finally {
        await app.close();
    }
});

test('a run rejected by problem authorization never consumes the daily budget', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false });
    const info = await app.start();
    try {
        const sessionRes = await fetch(`${info.origin}/codenavi/api/v1/session`);
        const session: any = await sessionRes.json();
        const cookie = (sessionRes.headers.get('set-cookie') || '').split(';')[0];
        const profile = async () => {
            const res = await fetch(`${info.origin}/codenavi/api/v1/game/profile`, { headers: { Cookie: cookie } });
            assert.equal(res.status, 200);
            return res.json() as Promise<any>;
        };
        assert.equal((await profile()).runsUsed, 0, 'the account starts with a full budget');

        const rejected = await fetch(`${info.origin}/codenavi/api/v1/game/runs`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Origin: info.origin,
                Cookie: cookie,
                'X-CodeNavi-CSRF': session.csrfToken,
            },
            body: JSON.stringify({
                levelId: 9999,
                revisionId: 'rev-9999',
                runtimeId: 'sysdesign_sim',
                topology: '{"nodes":[],"edges":[]}',
                idempotencyKey: 'quota-leak-1',
            }),
        });
        const rejectedBody: any = await rejected.json();
        assert.equal(rejected.status, 404, JSON.stringify(rejectedBody));
        assert.match(rejectedBody.error.code, /NOT_FOUND/);
        assert.equal((await profile()).runsUsed, 0, 'the 404 reserved nothing for the rest of the day');
    } finally {
        await app.close();
    }
});
