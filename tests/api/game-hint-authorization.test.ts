import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

const API = '/codenavi/api/v1';

/**
 * Collections whose row counts must be identical before and after a refused hint: an
 * unauthorized hint may not unlock a tier, spend a run, enqueue or record anything,
 * audit a denial, or leave an operation/rate-limit row behind.
 */
const SIDE_EFFECT_COLLECTIONS = [
    'codenavi.game.hintunlocks',
    'codenavi.game.runs',
    'records',
    'tasks',
    'codenavi.audit',
    'codenavi.operations',
    'codenavi.ratelimits',
];

/** Minimal cookie+CSRF client so the test can walk a real email-verified account lifecycle. */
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
        const res = await this.req('GET', `${API}/session`);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

function createFixture() {
    const delivered: string[] = [];
    const store = new MemoryStore();
    const app = createApp({
        store,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: true,
        sessionSecret: 'h'.repeat(32),
        emailVerificationDelivery: async (_domainId: string, _username: string, _email: string, token: string) => {
            delivered.push(token);
        },
    });
    return { store, app, delivered };
}

async function registerLearner(jar: ClientJar, username: string) {
    const reg = await jar.req('POST', `${API}/auth/register`, {
        username,
        password: 'a long enough passphrase',
        email: `${username}@example.test`,
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.json));
    jar.csrfToken = reg.json.csrfToken;
    return reg;
}

async function verifyEmail(jar: ClientJar, delivered: string[]) {
    const request = await jar.req('POST', `${API}/auth/email/verify/request`, {});
    assert.equal(request.status, 200, JSON.stringify(request.json));
    assert.ok(delivered.length >= 1, 'the verification hook delivered a token');
    const verified = await jar.req('POST', `${API}/auth/email/verify`, { token: delivered[delivered.length - 1] });
    assert.equal(verified.status, 200, JSON.stringify(verified.json));
}

async function sideEffectCounts(store: MemoryStore) {
    const counts: Record<string, number> = {};
    for (const name of SIDE_EFFECT_COLLECTIONS) {
        counts[name] = await store.collection(name).countDocuments();
    }
    return counts;
}

async function hintRows(store: MemoryStore, levelId: number | string) {
    return store.collection('codenavi.game.hintunlocks').countDocuments({ domainId: 'default', levelId: String(levelId) });
}

test('a verified learner opens visible hints, while a hidden level hint is refused with the read 404 and zero side effects', async () => {
    const { store, app, delivered } = createFixture();
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        await registerLearner(jar, 'hint-authorization-player');
        await verifyEmail(jar, delivered);

        // Positive control (system design): a visible campaign level opens its hint normally.
        const visibleDoc = await jar.req('GET', `${API}/problems/41`);
        assert.equal(visibleDoc.status, 200, JSON.stringify(visibleDoc.json));
        const allowed = await jar.req('POST', `${API}/game/hints`, { levelId: 41, tier: 'nudge' });
        assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
        assert.equal(allowed.json.opened, true);
        assert.deepEqual(allowed.json.tiers, ['nudge']);
        assert.equal(await hintRows(store, 41), 1, 'a visible hint writes exactly one unlock row');

        // Positive control (design pattern): the sibling hint pillar stays open.
        const patternDoc = await jar.req('GET', `${API}/problems/53`);
        assert.equal(patternDoc.status, 200, JSON.stringify(patternDoc.json));
        const pattern = await jar.req('POST', `${API}/game/hints`, { levelId: 53, tier: 'diagram' });
        assert.equal(pattern.status, 200, JSON.stringify(pattern.json));
        assert.equal(pattern.json.opened, true);
        assert.deepEqual(pattern.json.tiers, ['diagram']);

        // Unknown campaign level keeps the documented 404 LEVEL_NOT_FOUND contract.
        const unknown = await jar.req('POST', `${API}/game/hints`, { levelId: 9999, tier: 'nudge' });
        assert.equal(unknown.status, 404);
        assert.equal(unknown.json.error.code, 'LEVEL_NOT_FOUND');

        // Invalid tier membership is refused before problem authorization, even for unknown levels.
        const invalidTierUnknown = await jar.req('POST', `${API}/game/hints`, { levelId: 9999, tier: 'answer' });
        assert.equal(invalidTierUnknown.status, 400, JSON.stringify(invalidTierUnknown.json));
        assert.equal(invalidTierUnknown.json.error.code, 'INVALID_HINT_TIER');

        // Fixture: problem 43 is a visible campaign level until its publication pointer is removed.
        const unpublishedId = 43;
        const beforeUnpublish = await jar.req('GET', `${API}/problems/${unpublishedId}`);
        assert.equal(beforeUnpublish.status, 200, 'positive control: the level is readable before unpublishing');
        const removedPublication = await app.service.publications.deleteOne({
            domainId: 'default',
            problemId: unpublishedId,
        });
        assert.equal(removedPublication.deletedCount, 1, 'test setup removed the active publication pointer');
        const unpublishedRead = await jar.req('GET', `${API}/problems/${unpublishedId}`);
        assert.equal(unpublishedRead.status, 404, 'visible problem without active revision follows the read contract');
        assert.equal(unpublishedRead.json.error.code, 'PROBLEM_NOT_PUBLISHED');
        const countsBeforeUnpublished = await sideEffectCounts(store);
        const unpublishedHint = await jar.req('POST', `${API}/game/hints`, { levelId: unpublishedId, tier: 'nudge' });
        assert.equal(unpublishedHint.status, 404, JSON.stringify(unpublishedHint.json));
        assert.equal(unpublishedHint.json.error.code, 'PROBLEM_NOT_PUBLISHED');
        assert.deepEqual(await sideEffectCounts(store), countsBeforeUnpublished);
        assert.equal(await hintRows(store, unpublishedId), 0);

        // Fixture: problem 42 is a real seeded campaign level this learner may read, until it is hidden.
        const hiddenId = 42;
        const beforeHide = await jar.req('GET', `${API}/problems/${hiddenId}`);
        assert.equal(beforeHide.status, 200, 'positive control: the level is visible before hiding');
        const updated = await app.service.problems.updateOne(
            { domainId: 'default', docId: hiddenId },
            { $set: { hidden: true } },
        );
        assert.equal(updated.matchedCount, 1, 'test setup hid the existing campaign level');
        const afterHide = await jar.req('GET', `${API}/problems/${hiddenId}`);
        assert.equal(afterHide.status, 404, 'the level is genuinely unauthorized to read now');
        assert.equal(afterHide.json.error.code, 'PROBLEM_NOT_FOUND');

        // Invalid tier membership wins over the hidden-level 404 too.
        const invalidTierHidden = await jar.req('POST', `${API}/game/hints`, { levelId: hiddenId, tier: 'answer' });
        assert.equal(invalidTierHidden.status, 400, JSON.stringify(invalidTierHidden.json));
        assert.equal(invalidTierHidden.json.error.code, 'INVALID_HINT_TIER');

        const countsBefore = await sideEffectCounts(store);
        const auditBefore = await store.collection('codenavi.audit').countDocuments({
            domainId: 'default',
            action: 'game.hint.open',
            subject: `${hiddenId}:solution`,
        });
        const profileBefore = await jar.req('GET', `${API}/game/profile`);

        const blocked = await jar.req('POST', `${API}/game/hints`, { levelId: hiddenId, tier: 'solution' });
        assert.equal(blocked.status, 404, JSON.stringify(blocked.json));
        // Same public code as an unknown level: the response must not disclose that the problem exists.
        assert.equal(blocked.json.error.code, unknown.json.error.code);
        assert.equal(blocked.json.error.code, 'LEVEL_NOT_FOUND');

        const countsAfter = await sideEffectCounts(store);
        assert.deepEqual(countsAfter, countsBefore, 'a denied hint writes no unlock, run, record, task, audit or operation row');
        assert.equal(await hintRows(store, hiddenId), 0, 'a denied hint unlocks no tier of the hidden level');
        assert.equal(
            await store.collection('codenavi.audit').countDocuments({
                domainId: 'default',
                action: 'game.hint.open',
                subject: `${hiddenId}:solution`,
            }),
            auditBefore,
            'a denied hint writes no audit entry',
        );
        const profileAfter = await jar.req('GET', `${API}/game/profile`);
        assert.equal(profileAfter.json.runsUsed, profileBefore.json.runsUsed, 'a denied hint spends no run of the daily quota');
        assert.equal(profileAfter.json.totalStars, profileBefore.json.totalStars, 'a denied hint changes no star total');
    } finally {
        await app.close();
    }
});

test('a hint without a CSRF token is refused with 403 and unlocks nothing', async () => {
    const { store, app, delivered } = createFixture();
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        await registerLearner(jar, 'hint-csrf-player');
        await verifyEmail(jar, delivered);
        assert.equal((await jar.req('GET', `${API}/problems/41`)).status, 200, 'the level is visible to this learner');

        const countsBefore = await sideEffectCounts(store);
        const savedToken = jar.csrfToken;
        jar.csrfToken = '';
        const refused = await jar.req('POST', `${API}/game/hints`, { levelId: 41, tier: 'nudge' });
        jar.csrfToken = savedToken;
        assert.equal(refused.status, 403, JSON.stringify(refused.json));
        assert.equal(refused.json.error.code, 'CSRF');
        assert.deepEqual(await sideEffectCounts(store), countsBefore, 'the refused POST leaves no row behind');
        assert.equal(await hintRows(store, 41), 0);
    } finally {
        await app.close();
    }
});

test('a guest session cannot open a hint', async () => {
    const { store, app } = createFixture();
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const countsBefore = await sideEffectCounts(store);
        const refused = await jar.req('POST', `${API}/game/hints`, { levelId: 41, tier: 'nudge' });
        assert.equal(refused.status, 401, JSON.stringify(refused.json));
        assert.equal(refused.json.error.code, 'AUTHENTICATION_REQUIRED');
        assert.deepEqual(await sideEffectCounts(store), countsBefore, 'a guest hint attempt leaves no row behind');
        assert.equal(await hintRows(store, 41), 0);
    } finally {
        await app.close();
    }
});

test('invalid DTO and unverified email keep their existing precedence ahead of problem authorization', async () => {
    const { store, app, delivered } = createFixture();
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        await registerLearner(jar, 'hint-ordering-player');
        // Deliberately not verified yet; the DTO still runs before the email lookup.
        assert.equal(delivered.length, 0);

        const invalidCases: Array<[unknown, number, string]> = [
            [{ levelId: 0, tier: 'nudge' }, 400, 'INVALID_PROBLEM_ID'],
            [{ levelId: 41, tier: 7 }, 400, 'INVALID_HINT_TIER'],
            [{ levelId: 42, tier: 'nudge', extra: true }, 400, 'UNEXPECTED_FIELD'],
        ];
        for (const [body, status, code] of invalidCases) {
            const res = await jar.req('POST', `${API}/game/hints`, body);
            assert.equal(res.status, status, JSON.stringify(res.json));
            assert.equal(res.json.error.code, code, JSON.stringify(res.json));
        }

        const countsBefore = await sideEffectCounts(store);
        // A real hidden level with a valid DTO must still answer the email contract, not authority.
        await app.service.problems.updateOne({ domainId: 'default', docId: 42 }, { $set: { hidden: true } });
        const hiddenButUnverified = await jar.req('POST', `${API}/game/hints`, { levelId: 42, tier: 'nudge' });
        assert.equal(hiddenButUnverified.status, 403, JSON.stringify(hiddenButUnverified.json));
        assert.equal(hiddenButUnverified.json.error.code, 'EMAIL_VERIFICATION_REQUIRED');
        const visibleButUnverified = await jar.req('POST', `${API}/game/hints`, { levelId: 41, tier: 'nudge' });
        assert.equal(visibleButUnverified.status, 403, JSON.stringify(visibleButUnverified.json));
        assert.equal(visibleButUnverified.json.error.code, 'EMAIL_VERIFICATION_REQUIRED');
        const invalidTierButUnverified = await jar.req('POST', `${API}/game/hints`, { levelId: 9999, tier: 'answer' });
        assert.equal(invalidTierButUnverified.status, 403, JSON.stringify(invalidTierButUnverified.json));
        assert.equal(invalidTierButUnverified.json.error.code, 'EMAIL_VERIFICATION_REQUIRED');
        assert.deepEqual(await sideEffectCounts(store), countsBefore, 'refused hint attempts leave no row behind');
        assert.equal(await hintRows(store, 42), 0);
        assert.equal(await hintRows(store, 41), 0);

        // After verification, invalid tier membership still answers 400 before problem authorization.
        await verifyEmail(jar, delivered);
        const invalidTierUnknown = await jar.req('POST', `${API}/game/hints`, { levelId: 9999, tier: 'answer' });
        assert.equal(invalidTierUnknown.status, 400, JSON.stringify(invalidTierUnknown.json));
        assert.equal(invalidTierUnknown.json.error.code, 'INVALID_HINT_TIER');
        const invalidTierHidden = await jar.req('POST', `${API}/game/hints`, { levelId: 42, tier: 'answer' });
        assert.equal(invalidTierHidden.status, 400, JSON.stringify(invalidTierHidden.json));
        assert.equal(invalidTierHidden.json.error.code, 'INVALID_HINT_TIER');
        assert.equal(await hintRows(store, 42), 0);
        assert.equal(await hintRows(store, 41), 0);
    } finally {
        await app.close();
    }
});
