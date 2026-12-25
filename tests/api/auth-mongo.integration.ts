/** Real MongoDB persistence proof for the auth/session slice. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../apps/api/src/platform/store.ts';
import { AuthService } from '../../apps/api/src/contexts/identity/service/auth-service.ts';
import { createApp } from '../../apps/api/src/app.ts';

const databaseName = `codenavi_auth_${randomUUID().replaceAll('-', '')}`;
const sessionSecret = 'mongo-auth-test-secret-with-at-least-32-chars';
let mongod: { getUri: () => string; stop: () => Promise<void> } | undefined;
let uri = '';

async function connectStore() {
    const client = await MongoClient.connect(uri);
    const db = client.db(databaseName);
    return { client, db, store: new MongoStore(db, client) };
}

describe('Mongo-backed auth and sessions', { concurrency: false, timeout: 60000 }, () => {
    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        if (externalMongoUrl) {
            uri = externalMongoUrl;
            return;
        }
        try {
            const { MongoMemoryServer } = await import('mongodb-memory-server');
            mongod = await MongoMemoryServer.create({
                binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
                instance: { dbName: databaseName },
            });
            uri = mongod.getUri();
        } catch (error: any) {
            throw new Error(`MONGO_AUTH_INTEGRATION_BLOCKED: ${error.message}.`, { cause: error });
        }
    }, { timeout: 60000 });

    after(async () => {
        if (mongod) await mongod.stop();
    });

    it('persists login state across a full store/client restart and installs the TTL session index', async () => {
        const first = await connectStore();
        const app1 = createApp({ store: first.store, devLocal: false, port: 0, worker: false, seedProblems: false, sessionSecret });
        const info1 = await app1.start();
        const password = 'mongo restart resistant password';
        const register = await fetch(`${info1.origin}/codenavi/api/v1/session`);
        assert.equal(register.status, 200);
        const guestCookie = register.headers.get('set-cookie')?.split(';')[0] || '';
        const guestBody = await register.json();
        const response = await fetch(`${info1.origin}/codenavi/api/v1/auth/register`, {
            method: 'POST',
            headers: {
                Cookie: guestCookie,
                Origin: info1.origin,
                'Content-Type': 'application/json',
                'X-CodeNavi-CSRF': guestBody.csrfToken,
            },
            body: JSON.stringify({ username: 'mongo-user', displayName: 'Mongo User', password }),
        });
        assert.equal(response.status, 201);
        const authCookie = response.headers.get('set-cookie')?.split(';')[0] || '';
        assert.ok(authCookie.startsWith('codenavi_sid='));
        await app1.close();
        await first.client.close();

        const second = await connectStore();
        try {
            const app2 = createApp({ store: second.store, devLocal: false, port: 0, worker: false, seedProblems: false, sessionSecret });
            const info2 = await app2.start();
            const resumed = await fetch(`${info2.origin}/codenavi/api/v1/session`, { headers: { Cookie: authCookie } });
            assert.equal(resumed.status, 200);
            const body = await resumed.json();
            assert.equal(body.user.name, 'Mongo User');
            await app2.close();

            const indexes = await second.db.collection('codenavi.auth.sessions').indexes();
            const ttl = indexes.find((index: any) => index.key?.expiresAt === 1);
            assert.equal(ttl?.expireAfterSeconds, 0);
        } finally {
            await second.client.close();
        }
    });

    it('allocates unique uids under concurrent registrations', async () => {
        const { client, store } = await connectStore();
        try {
            const auth = new AuthService(store, sessionSecret);
            await auth.initialize();
            const users = await Promise.all(Array.from({ length: 8 }, (_, index) => auth.register('default', {
                username: `parallel-user-${index}`,
                displayName: `Parallel ${index}`,
                password: `parallel password ${index} long enough`,
            })));
            assert.equal(new Set(users.map((user) => user.id)).size, users.length);
        } finally {
            await client.close();
        }
    });
});
