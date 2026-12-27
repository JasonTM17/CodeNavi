/**
 * Route-level distributed rate-limit drill on a real MongoDB.
 *
 * Two independent app instances (separate MongoClient, MongoStore and
 * MongoSlidingRateLimiter; separate HTTP servers and session secrets) share one
 * database. Each route below must enforce its bucket jointly across both
 * instances, never per process.
 *
 * Covered keys:
 *   - `game-run:<uid>`      POST /game/runs                    (20 / 60s)
 *   - `auth-forgot:<ip>`    POST /auth/password/forgot         (5 / 60s)
 *   - `auth-reset:<ip>`     POST /auth/password/reset          (10 / 60s)
 *   - `author:<uid>`        POST /authoring/problems           (10 / 60s)
 *
 * Export gap: GET /authoring/problems/:pid/revisions/:rid/export currently
 * makes no `ctx.rateLimiter.check(...)` call (see
 * apps/api/src/contexts/authoring/controller/authoring-controller.ts, export
 * branch), so no export bucket exists to prove without a product change. That
 * case is intentionally not faked here.
 *
 * Synthetic fixture data only; no production source is modified.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { createApp } from '../../apps/api/src/app.ts';

const API = '/codenavi/api/v1';
const databaseName = `codenavi_ratelimit_routes_${randomUUID().replaceAll('-', '')}`;

let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let clientA: MongoClient;
let clientB: MongoClient;
let db: any;
let appA: any;
let appB: any;
let infoA: any;
let infoB: any;

class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;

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
        try {
            json = JSON.parse(text);
        } catch {}
        return { status: res.status, json, text };
    }

    async session() {
        const res = await this.req('GET', `${API}/session`);
        assert.equal(res.status, 200, `GET /session must succeed (${res.status}: ${res.text})`);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

function limiterDoc(id: string) {
    return db.collection('codenavi.ratelimits').findOne({ _id: id });
}

async function singleLimiterDoc(prefix: string) {
    const docs = await db
        .collection('codenavi.ratelimits')
        .find({ _id: { $regex: `^${prefix}` } })
        .toArray();
    assert.equal(docs.length, 1, `exactly one shared Mongo bucket exists for ${prefix}<scope>`);
    assert.ok(String(docs[0]._id).length > prefix.length, 'bucket key includes its scope (uid or remote address)');
    assert.ok(Array.isArray(docs[0].entries), 'bucket document stores its entries array');
    return docs[0];
}

describe('route-level distributed rate limiting on real mongo', { concurrency: false, timeout: 120000 }, () => {
    let jarA: ClientJar;
    let jarB: ClientJar;
    let sessionA: any;
    let sessionB: any;

    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        let uri: string;
        if (externalMongoUrl) {
            uri = externalMongoUrl;
        } else {
            const { MongoMemoryServer } = await import('mongodb-memory-server');
            mongod = await MongoMemoryServer.create({
                binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
                instance: { dbName: databaseName },
            });
            uri = mongod.getUri();
        }
        clientA = await MongoClient.connect(uri);
        clientB = await MongoClient.connect(uri);
        db = clientA.db(databaseName);
        const { MongoStore } = await import('../../apps/api/src/platform/store.ts');
        const storeA = new MongoStore(db, clientA);
        const storeB = new MongoStore(clientB.db(databaseName), clientB);
        const common = {
            devLocal: true,
            port: 0,
            worker: false,
            seedProblems: false,
            judgeRoster: false,
            bootstrapAdminPassword: 'ratelimit route admin password',
            passwordResetDelivery: async () => {},
        };
        // Independent instances: different session secrets, stores, clients and limiters.
        appA = createApp({ ...common, store: storeA, sessionSecret: 'ratelimit-routes-secret-A-0123456789' });
        appB = createApp({ ...common, store: storeB, sessionSecret: 'ratelimit-routes-secret-B-9876543210' });
        infoA = await appA.start();
        infoB = await appB.start();
        jarA = new ClientJar(infoA.origin);
        jarB = new ClientJar(infoB.origin);
        sessionA = await jarA.session();
        sessionB = await jarB.session();
    }, { timeout: 90000 });

    after(async () => {
        await appA?.close();
        await appB?.close();
        try {
            await clientA?.db(databaseName).dropDatabase();
        } catch {}
        await clientA?.close();
        await clientB?.close();
        await mongod?.stop();
    });

    it('POST /game/runs shares the 20/60s game-run:<uid> bucket across instances', async () => {
        const uidA = sessionA.user?.id;
        const uidB = sessionB.user?.id;
        assert.ok(Number.isSafeInteger(uidA) && uidA > 0, 'instance A resolves a signed-in identity');
        assert.equal(uidA, uidB, 'both instances resolve the same account id, so both use one limiter key');
        const key = `game-run:${uidA}`;
        const runBody = () => ({
            levelId: 999999,
            topology: '{"nodes":[],"edges":[]}',
            revisionId: 'rev-ratelimit-1',
            runtimeId: 'sysdesign_sim',
            idempotencyKey: `game-run-${randomUUID()}`,
        });

        // 20 requests alternate instances. The body passes the DTO/required-field
        // checks and consumes the limiter; authorizeProblem then refuses the
        // non-seeded level with 404 before any budget reservation or submit side effect.
        const statuses: number[] = [];
        for (let index = 0; index < 20; index += 1) {
            const instance = index % 2 === 0 ? 'A' : 'B';
            const jar = index % 2 === 0 ? jarA : jarB;
            const res = await jar.req('POST', `${API}/game/runs`, runBody());
            statuses.push(res.status);
            assert.equal(
                res.status,
                404,
                `attempt ${index + 1} on ${instance} passes the shared limiter and fails authorization (${res.status}: ${res.text})`,
            );
            assert.equal(res.json?.error?.code, 'PROBLEM_NOT_FOUND', 'refusal is authorization, not rate limit');
        }
        assert.equal(statuses.filter((status) => status === 429).length, 0, 'no per-process 429 inside the joint budget');
        assert.equal(statuses.filter((status) => status >= 500).length, 0, 'no server error during the joint budget');

        const overflowA = await jarA.req('POST', `${API}/game/runs`, runBody());
        const overflowB = await jarB.req('POST', `${API}/game/runs`, runBody());
        assert.equal(overflowA.status, 429, `the 21st game run on A is refused (${overflowA.status})`);
        assert.equal(overflowA.json?.error?.code, 'RATE_LIMITED', 'refusal is the shared rate limit, not a game quota');
        assert.equal(overflowB.status, 429, `the 22nd game run on B is refused (${overflowB.status})`);
        assert.equal(overflowB.json?.error?.code, 'RATE_LIMITED', 'refusal is the shared rate limit, not a game quota');

        const doc = await singleLimiterDoc('game-run:');
        assert.equal(doc._id, key, 'the limiter document uses the signed-in uid key');
        assert.equal(doc.entries.length, 20, 'Mongo records exactly the 20 jointly admitted timestamps');
        assert.equal(
            await db.collection('codenavi.operations').countDocuments({}),
            0,
            'no admission operation was created by 404 or 429 game runs',
        );
        assert.equal(await db.collection('records').countDocuments({}), 0, 'no record was created by 404 or 429 game runs');
    });

    it('POST /auth/password/forgot shares the 5/60s auth-forgot:<ip> bucket with an enumeration-safe response', async () => {
        const known = await jarA.req('POST', `${API}/auth/password/forgot`, { username: 'admin' });
        const missingName = `missing-${randomUUID().slice(0, 8)}`;
        const unknown = await jarB.req('POST', `${API}/auth/password/forgot`, { username: missingName });
        assert.equal(known.status, 200, `known account forgot must answer 200 (${known.status}: ${known.text})`);
        assert.equal(unknown.status, 200, `unknown account forgot must answer 200 (${unknown.status}: ${unknown.text})`);
        assert.equal(known.text, unknown.text, 'known and unknown accounts return byte-identical bodies');
        assert.deepEqual(known.json, { ok: true });
        assert.deepEqual(unknown.json, { ok: true });

        // Three more attempts alternate instances to reach the joint budget of 5.
        for (let index = 2; index < 5; index += 1) {
            const jar = index % 2 === 0 ? jarA : jarB;
            const res = await jar.req('POST', `${API}/auth/password/forgot`, { username: missingName });
            assert.equal(res.status, 200, `forgot attempt ${index + 1} stays within the joint budget (${res.status}: ${res.text})`);
            assert.equal(res.text, unknown.text, 'all enumeration-safe forgot responses stay byte-identical');
        }

        const overflowA = await jarA.req('POST', `${API}/auth/password/forgot`, { username: missingName });
        const overflowB = await jarB.req('POST', `${API}/auth/password/forgot`, { username: `other-${randomUUID().slice(0, 8)}` });
        assert.equal(overflowA.status, 429, `the 6th forgot attempt on A is refused (${overflowA.status})`);
        assert.equal(overflowA.json?.error?.code, 'RATE_LIMITED');
        assert.equal(overflowB.status, 429, `the 7th forgot attempt on B is refused (${overflowB.status})`);
        assert.equal(overflowB.json?.error?.code, 'RATE_LIMITED');

        const doc = await singleLimiterDoc('auth-forgot:');
        assert.equal(doc.entries.length, 5, 'Mongo records exactly the 5 jointly admitted timestamps');
    });

    it('POST /auth/password/reset shares the 10/60s auth-reset:<ip> bucket across instances', async () => {
        const body = { token: '0'.repeat(64), password: 'ratelimit reset password long' };
        const resetsBefore = await db.collection('codenavi.auth.resets').countDocuments({});

        // 10 invalid-token attempts alternate instances; each passes the limiter
        // and is refused by the reset-token claim with 400 INVALID_RESET_TOKEN.
        for (let index = 0; index < 10; index += 1) {
            const instance = index % 2 === 0 ? 'A' : 'B';
            const jar = index % 2 === 0 ? jarA : jarB;
            const res = await jar.req('POST', `${API}/auth/password/reset`, body);
            assert.equal(
                res.status,
                400,
                `reset attempt ${index + 1} on ${instance} passes the shared limiter and fails the token claim (${res.status}: ${res.text})`,
            );
            assert.equal(res.json?.error?.code, 'INVALID_RESET_TOKEN', 'refusal is the token claim, not the limiter');
        }

        const overflowA = await jarA.req('POST', `${API}/auth/password/reset`, body);
        const overflowB = await jarB.req('POST', `${API}/auth/password/reset`, body);
        assert.equal(overflowA.status, 429, `the 11th reset attempt on A is refused (${overflowA.status})`);
        assert.equal(overflowA.json?.error?.code, 'RATE_LIMITED');
        assert.equal(overflowB.status, 429, `the 12th reset attempt on B is refused (${overflowB.status})`);
        assert.equal(overflowB.json?.error?.code, 'RATE_LIMITED');

        const doc = await singleLimiterDoc('auth-reset:');
        assert.equal(doc.entries.length, 10, 'Mongo records exactly the 10 jointly admitted timestamps');
        assert.equal(
            await db.collection('codenavi.auth.resets').countDocuments({}),
            resetsBefore,
            'the invalid reset tokens persisted no reset state',
        );
    });

    it('POST /authoring/problems shares the 10/60s author:<uid> bucket across instances', async () => {
        const uid = sessionA.user?.id;
        const key = `author:${uid}`;

        // An empty body reaches the limiter before manifest DTO validation and is
        // refused with 400, consuming the authoring bucket the same way an
        // authoring mutation (or a future export limiter reusing this key) would.
        for (let index = 0; index < 10; index += 1) {
            const instance = index % 2 === 0 ? 'A' : 'B';
            const jar = index % 2 === 0 ? jarA : jarB;
            const res = await jar.req('POST', `${API}/authoring/problems`, {});
            assert.equal(
                res.status,
                400,
                `authoring attempt ${index + 1} on ${instance} passes the shared limiter and fails the manifest DTO (${res.status}: ${res.text})`,
            );
            assert.equal(res.json?.error?.code, 'INVALID_JSON', 'the body reached manifest validation after the limiter');
        }

        const overflowA = await jarA.req('POST', `${API}/authoring/problems`, {});
        const overflowB = await jarB.req('POST', `${API}/authoring/problems`, {});
        assert.equal(overflowA.status, 429, `the 11th authoring attempt on A is refused (${overflowA.status})`);
        assert.equal(overflowA.json?.error?.code, 'RATE_LIMITED');
        assert.equal(overflowB.status, 429, `the 12th authoring attempt on B is refused (${overflowB.status})`);
        assert.equal(overflowB.json?.error?.code, 'RATE_LIMITED');

        const doc = await limiterDoc(key);
        assert.ok(doc, `shared limiter document exists for ${key}`);
        assert.equal(doc.entries.length, 10, 'Mongo records exactly the 10 jointly admitted timestamps');
        assert.equal(await db.collection('problems').countDocuments({}), 0, 'no problem row was created by refused bodies');
    });
});
