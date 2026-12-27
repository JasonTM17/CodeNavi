/** Real MongoDB persistence proof for the auth/session slice. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../apps/api/src/platform/store.ts';
import { AuthService } from '../../apps/api/src/contexts/identity/service/auth-service.ts';
import { OidcService } from '../../apps/api/src/contexts/identity/service/oidc-service.ts';
import { OidcStateRepository } from '../../apps/api/src/contexts/identity/repository/oidc-state-repository.ts';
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

/** Non-`_id_` indexes on `codenavi.auth.oidcstates`. A boot that never calls
 * `oidc.init()` never creates the namespace, so this answers `[]` instead of
 * throwing NamespaceNotFound and lets the assertion name the missing TTL. */
async function oidcStateIndexes(db: any): Promise<any[]> {
    const collectionName = 'codenavi.auth.oidcstates';
    const exists = (await db.listCollections({ name: collectionName }, { nameOnly: true }).toArray()).length > 0;
    if (!exists) return [];
    return (await db.collection(collectionName).indexes()).filter((index: any) => index.name !== '_id_');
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

    // Regression: `start()` must run `oidc.init()` beside
    // `service.initialize()` and `auth.initialize()`. Without it Mongo has no TTL
    // on `codenavi.auth.oidcstates`, so a booted app is here required to expose
    // exactly one `expiresAt` TTL index, and a second boot on the same database
    // (plus repeated `OidcService.init()`) must not fail or duplicate it.
    it('installs the oidcstates TTL index at startup and stays idempotent across restarts', async () => {
        const first = await connectStore();
        try {
            const app1 = createApp({ store: first.store, devLocal: false, port: 0, worker: false, seedProblems: false, sessionSecret });
            await app1.start();
            await app1.close();

            const indexes = await oidcStateIndexes(first.db);
            assert.equal(indexes.length, 1, `exactly one index on codenavi.auth.oidcstates: ${JSON.stringify(indexes)}`);
            assert.deepEqual(indexes[0].key, { expiresAt: 1 }, 'the index is on expiresAt');
            assert.equal(indexes[0].expireAfterSeconds, 0, 'expiresAt is a TTL field, deleted at its own value');
        } finally {
            await first.client.close();
        }

        const second = await connectStore();
        try {
            const app2 = createApp({ store: second.store, devLocal: false, port: 0, worker: false, seedProblems: false, sessionSecret });
            await app2.start();
            const oidc = new OidcService(second.store, {}, sessionSecret);
            await oidc.init();
            await oidc.init();
            await app2.close();

            const indexes = await oidcStateIndexes(second.db);
            assert.equal(indexes.length, 1, `re-init kept exactly one index: ${JSON.stringify(indexes)}`);
            assert.deepEqual(indexes[0].key, { expiresAt: 1 });
            assert.equal(indexes[0].expireAfterSeconds, 0);
        } finally {
            await second.client.close();
        }
    });

    it('persists oidc authorization state with a 10 minute expiresAt and refuses expired claims', async () => {
        const { client, db, store } = await connectStore();
        try {
            const oidc = new OidcService(
                store,
                {
                    school: {
                        issuer: 'http://127.0.0.1:1',
                        clientId: 'codenavi-mongo-test',
                        authorizeUrl: 'http://127.0.0.1:1/authorize',
                        tokenUrl: 'http://127.0.0.1:1/token',
                        jwksUrl: 'http://127.0.0.1:1/jwks',
                    },
                },
                sessionSecret,
            );
            await oidc.init();
            const authorizeUrl = new URL(await oidc.startAuth('default', 'school', 'http://127.0.0.1/callback', 'sid-mongo-state'));
            assert.equal(authorizeUrl.searchParams.get('client_id'), 'codenavi-mongo-test');

            const states = await db.collection('codenavi.auth.oidcstates').find({}).toArray();
            assert.equal(states.length, 1, 'one authorization state is stored');
            const state = states[0];
            assert.equal(state.domainId, 'default');
            assert.equal(state.provider, 'school');
            assert.equal(state.sid, 'sid-mongo-state');
            assert.equal(state.usedAt, null);
            assert.equal(state.expiresAt.getTime() - state.createdAt.getTime(), 10 * 60 * 1000, 'expiresAt is the 10 minute state window');

            const repository = new OidcStateRepository(store);
            const claim = {
                id: state._id,
                domainId: 'default',
                provider: 'school',
                sid: 'sid-mongo-state',
            };
            const live = await repository.claimState({ ...claim, now: state.createdAt });
            assert.ok(live, 'a live state is claimable once');
            assert.equal(live.nonce, state.nonce);
            assert.equal(live.verifier, state.verifier);
            const replay = await repository.claimState({ ...claim, now: state.createdAt });
            assert.equal(replay, null, 'the claimed state cannot be consumed twice, even with TTL purge absent');

            // Expiry must be proven on its own with never-claimed states: reusing the
            // already-claimed state past expiresAt would pass on usedAt alone and stay
            // green if the expiresAt predicate were removed.
            const futureExpiresAt = new Date(Date.now() + 5 * 60 * 1000);
            const unusedState = {
                id: 'unused-state-expiry-boundary',
                domainId: 'default',
                provider: 'school',
                nonce: 'unused-nonce-boundary',
                verifier: 'unused-verifier-boundary',
                sid: 'sid-mongo-unused',
                createdAt: new Date(futureExpiresAt.getTime() - 10 * 60 * 1000),
                expiresAt: futureExpiresAt,
            };
            await repository.insertState(unusedState);
            const boundaryClaim = await repository.claimState({
                id: unusedState.id,
                domainId: unusedState.domainId,
                provider: unusedState.provider,
                sid: unusedState.sid,
                now: new Date(unusedState.expiresAt.getTime() - 1),
            });
            assert.ok(boundaryClaim, 'an unused state is claimable while now < expiresAt');
            assert.equal(boundaryClaim.nonce, unusedState.nonce);

            const expiringState = {
                ...unusedState,
                id: 'unused-state-past-expiry',
                nonce: 'unused-nonce-expired',
                verifier: 'unused-verifier-expired',
                sid: 'sid-mongo-expired',
            };
            await repository.insertState(expiringState);
            const expired = await repository.claimState({
                id: expiringState.id,
                domainId: expiringState.domainId,
                provider: expiringState.provider,
                sid: expiringState.sid,
                now: new Date(expiringState.expiresAt.getTime() + 1),
            });
            assert.equal(expired, null, 'an unused state past expiresAt is not claimable');
            const expiredRow = await db.collection('codenavi.auth.oidcstates').findOne({ _id: expiringState.id });
            assert.ok(expiredRow, 'the rejected state is still stored (TTL purge has not run)');
            assert.equal(expiredRow.usedAt, null, 'rejection came from expiresAt, not from a prior claim');
        } finally {
            await client.close();
        }
    });
});
