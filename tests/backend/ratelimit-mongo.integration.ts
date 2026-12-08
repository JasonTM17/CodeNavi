/** Real Mongo distributed rate-limit drill: independent app instances sharing one
 * database must enforce rate limits jointly rather than per-process. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { createApp } from '../../backend/src/app.ts';

const databaseName = `codenavi_ratelimit_${randomUUID().replaceAll('-', '')}`;
let mongod: { getUri: () => string, stop: () => Promise<void> } | undefined;
let clientA: MongoClient;
let clientB: MongoClient;
let appA: any;
let appB: any;
let infoA: any;
let infoB: any;

class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;
    constructor(origin: string) { this.origin = origin; }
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
        await res.text();
        return res.status;
    }
    async session() {
        const res = await fetch(`${this.origin}/codenavi/api/v1/session`, {
            headers: this.cookie ? { Cookie: this.cookie } : {},
        });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        this.csrfToken = (await res.json()).csrfToken;
    }
}

async function loginAttempt(jar: ClientJar, username: string) {
    return jar.req('POST', '/codenavi/api/v1/auth/login', { username, password: 'wrong-password' });
}

describe('distributed rate limiting on real mongo', () => {
    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        let uri = externalMongoUrl;
        if (!uri) {
            const { MongoMemoryServer } = await import('mongodb-memory-server');
            mongod = await MongoMemoryServer.create({
                binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
                instance: { dbName: databaseName },
            });
            uri = mongod.getUri();
        }
        clientA = await MongoClient.connect(uri as string);
        clientB = await MongoClient.connect(uri as string);
        const { MongoStore } = await import('../../backend/src/repositories/store.ts');
        const storeA = new MongoStore(clientA.db(databaseName), clientA);
        const storeB = new MongoStore(clientB.db(databaseName), clientB);
        appA = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false, store: storeA });
        appB = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false, store: storeB });
        infoA = await appA.start();
        infoB = await appB.start();
    }, { timeout: 60000 });

    after(async () => {
        await appA?.close();
        await appB?.close();
        await clientA?.close();
        await clientB?.close();
        await mongod?.stop();
    });

    it('login attempts are limited jointly across independent app instances', async () => {
        const jarA = new ClientJar(infoA.origin);
        const jarB = new ClientJar(infoB.origin);
        await jarA.session();
        await jarB.session();
        const username = `victim-${randomUUID().slice(0, 8)}`;
        // Limit is 10 per 60s per IP+username. Consume 6 through instance A.
        for (let i = 0; i < 6; i++) {
            const status = await loginAttempt(jarA, username);
            assert.notEqual(status, 429, `attempt ${i + 1} on A within joint budget`);
            assert.notEqual(status, 403, `attempt ${i + 1} on A passes CSRF (non-vacuous drill)`);
        }
        // 4 more through instance B: joint budget reaches exactly 10.
        for (let i = 0; i < 4; i++) {
            const status = await loginAttempt(jarB, username);
            assert.notEqual(status, 429, `attempt ${i + 7} on B within joint budget`);
            assert.notEqual(status, 403, `attempt ${i + 7} on B passes CSRF (non-vacuous drill)`);
        }
        // The 11th attempt must be rejected no matter which instance receives it —
        // per-process limiting would wrongly admit it on both.
        assert.equal(await loginAttempt(jarB, username), 429, '11th attempt on B is rejected');
        assert.equal(await loginAttempt(jarA, username), 429, '12th attempt on A is rejected');
    });

    it('concurrent first-use burst across instances admits exactly the joint limit', async () => {
        const jarA = new ClientJar(infoA.origin);
        const jarB = new ClientJar(infoB.origin);
        await jarA.session();
        await jarB.session();
        const username = `burst-${randomUUID().slice(0, 8)}`;
        // Fire 8 concurrent attempts through A and 8 through B at a brand-new key:
        // the first upsert races both insertions, yet exactly 10 total may be admitted
        // past the rate check and none may surface a raw duplicate-key failure.
        const attempts = await Promise.all([
            ...Array.from({ length: 8 }, () => loginAttempt(jarA, username)),
            ...Array.from({ length: 8 }, () => loginAttempt(jarB, username)),
        ]);
        const rejected = attempts.filter((status) => status === 429).length;
        const admitted = attempts.filter((status) => status !== 429).length;
        assert.ok(!attempts.some((status) => status >= 500), `no raw server errors, got: ${attempts.join(',')}`);
        assert.equal(admitted, 10, `exactly the joint limit admitted, got ${admitted} (statuses: ${attempts.join(',')})`);
        assert.equal(rejected, 6, 'the remaining concurrent attempts are rejected');
    });

    it('distinct keys remain independent under shared limiting', async () => {
        const jarA = new ClientJar(infoA.origin);
        await jarA.session();
        const other = `bystander-${randomUUID().slice(0, 8)}`;
        const status = await loginAttempt(jarA, other);
        assert.notEqual(status, 429, 'a different username has its own budget');
        assert.notEqual(status, 403, 'CSRF passes (non-vacuous drill)');
    });
});
