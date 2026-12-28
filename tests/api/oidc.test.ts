import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { createApp } from '../../apps/api/src/app.ts';

function b64url(input: string): string {
    return Buffer.from(input).toString('base64url');
}

async function startMockProvider() {
    const makeKey = (kid: string) => {
        const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
        const jwk: any = pair.publicKey.export({ format: 'jwk' });
        jwk.kid = kid;
        jwk.alg = 'RS256';
        jwk.use = 'sig';
        return { kid, jwk, privateKey: pair.privateKey };
    };
    const firstKey = makeKey('mock-key-1');
    const state: any = {
        codes: new Map(), tokens: [], jwksCalls: 0, tamper: null, issuer: '',
        activeKey: firstKey, publishedJwks: [firstKey.jwk],
    };
    const server = createServer((req, res) => {
        const url = new URL(req.url || '/', 'http://localhost');
        if (url.pathname === '/authorize') {
            const redirect = new URL(url.searchParams.get('redirect_uri') || '');
            redirect.searchParams.set('code', `code-${url.searchParams.get('nonce')}`);
            redirect.searchParams.set('state', url.searchParams.get('state') || '');
            state.codes.set(`code-${url.searchParams.get('nonce')}`, {
                nonce: url.searchParams.get('nonce'),
                challenge: url.searchParams.get('code_challenge'),
            });
            res.writeHead(302, { Location: redirect.toString() });
            return res.end();
        }
        if (url.pathname === '/token' && req.method === 'POST') {
            let body = '';
            req.on('data', (chunk) => { body += chunk; });
            req.on('end', () => {
                const params = new URLSearchParams(body);
                const code = state.codes.get(params.get('code'));
                state.tokens.push(Object.fromEntries(params.entries()));
                if (!code) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    return res.end(JSON.stringify({ error: 'invalid_grant' }));
                }
                const header = b64url(JSON.stringify({ alg: 'RS256', kid: state.activeKey.kid, typ: 'JWT' }));
                const payload = b64url(JSON.stringify({
                    iss: state.issuer,
                    sub: state.tamper?.sub || 'subject-123',
                    aud: state.tamper?.extraAud ? ['codenavi-test', 'other-audience'] : 'codenavi-test',
                    exp: Math.floor(Date.now() / 1000) + 600,
                    nonce: state.tamper?.nonce || code.nonce,
                    name: 'OIDC Learner',
                    email: 'oidc@example.com',
                    ...(state.tamper?.azp !== undefined ? { azp: state.tamper.azp } : {}),
                    ...(state.tamper?.iat !== undefined ? { iat: state.tamper.iat } : {}),
                    ...(state.tamper?.nbf !== undefined ? { nbf: state.tamper.nbf } : {}),
                }));
                const signer = createSign('RSA-SHA256');
                signer.update(`${header}.${payload}`);
                const signature = signer.sign(state.tamper?.wrongKey || state.activeKey.privateKey, 'base64url');
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ id_token: `${header}.${payload}.${signature}`, token_type: 'Bearer' }));
            });
            return;
        }
        if (url.pathname === '/jwks') {
            state.jwksCalls += 1;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ keys: state.publishedJwks }));
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;
    state.issuer = `http://127.0.0.1:${port}`;
    return {
        state,
        rotate: () => {
            const next = makeKey(`mock-key-rotated-${state.jwksCalls + 1}`);
            state.activeKey = next;
            state.publishedJwks = [next.jwk];
        },
        activateUnpublishedKey: () => {
            state.activeKey = makeKey('never-published');
        },
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
        config: {
            issuer: state.issuer,
            clientId: 'codenavi-test',
            authorizeUrl: `${state.issuer}/authorize`,
            tokenUrl: `${state.issuer}/token`,
            jwksUrl: `${state.issuer}/jwks`,
        },
    };
}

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
        let json: any = null;
        try { json = await res.json(); } catch {}
        return { status: res.status, headers: res.headers, json };
    }
    async session() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

async function driveOidcFlow(provider: any, jar: ClientJar) {
    const start = await jar.req('GET', '/codenavi/api/v1/auth/oidc/mock/start');
    assert.equal(start.status, 302);
    const authorizeUrl = start.headers.get('location');
    assert.ok(authorizeUrl.startsWith(provider.config.authorizeUrl), 'redirect targets the configured provider');
    const authorizeParams = new URL(authorizeUrl).searchParams;
    assert.equal(authorizeParams.get('code_challenge_method'), 'S256');
    assert.ok(authorizeParams.get('code_challenge'));
    assert.equal(authorizeParams.get('scope'), 'openid');
    const authorizeResponse = await fetch(authorizeUrl, { redirect: 'manual' });
    assert.equal(authorizeResponse.status, 302);
    return authorizeResponse.headers.get('location') as string;
}

test('oidc authorization-code flow with real RSA-signed tokens creates and links accounts', async () => {
    const provider = await startMockProvider();
    const app = createApp({
        devLocal: false, port: 0, worker: false, seedProblems: false,
        oidcProviders: { mock: provider.config },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const callbackUrl = await driveOidcFlow(provider, jar);
        const callback = await fetch(callbackUrl, { redirect: 'manual', headers: { Cookie: jar.cookie } });
        assert.equal(callback.status, 302);
        assert.equal(new URL(callback.headers.get('location') || '', info.origin).pathname, '/codenavi/account');
        const cookie = callback.headers.get('set-cookie');
        assert.ok(cookie?.includes('codenavi_sid'), 'session cookie issued');
        jar.cookie = (cookie as string).split(';')[0];

        const session = await jar.session();
        assert.equal(session.user.name, 'OIDC Learner');

        // Repeat login resolves the same account rather than duplicating it.
        const firstUid = session.user.id;
        const secondCallbackUrl = await driveOidcFlow(provider, jar);
        const second = await fetch(secondCallbackUrl, { redirect: 'manual', headers: { Cookie: jar.cookie } });
        assert.equal(second.status, 302);
        jar.cookie = (second.headers.get('set-cookie') as string).split(';')[0];
        const relogin = await jar.session();
        assert.equal(relogin.user.id, firstUid, 'same external identity links to the same account');

        // PKCE verifier was actually transmitted in the token exchange.
        assert.ok(provider.state.tokens.every((params: any) => typeof params.code_verifier === 'string' && params.code_verifier.length > 32));
    } finally {
        await app.close();
        await provider.close();
    }
});

test('oidc callback rejects tampered signatures, wrong nonce, unknown state and replay', async () => {
    const provider = await startMockProvider();
    const app = createApp({
        devLocal: false, port: 0, worker: false, seedProblems: false,
        oidcProviders: { mock: provider.config },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    async function expectFailure(callbackUrl: string, label: string) {
        const response = await fetch(callbackUrl, { redirect: 'manual', headers: { Cookie: jar.cookie } });
        assert.equal(response.status, 302, label);
        const location = new URL(response.headers.get('location') || '', info.origin);
        assert.equal(location.pathname, '/codenavi/account', label);
        assert.ok(location.searchParams.get('authError'), `${label}: error code present`);
        // Note: a set-cookie may still be present — the first successful consume revokes the
        // jar's original session, so the error response legitimately carries a fresh guest
        // session cookie. The authError redirect is the proof no authenticated session was issued.
    }
    try {
        await jar.session();

        // Tampered signature: valid flow shape but signed with a different key.
        const wrong = generateKeyPairSync('rsa', { modulusLength: 2048 });
        provider.state.tamper = { wrongKey: wrong.privateKey };
        await expectFailure(await driveOidcFlow(provider, jar), 'tampered signature');
        provider.state.tamper = null;

        // Wrong nonce inside an otherwise validly signed id_token.
        provider.state.tamper = { nonce: 'attacker-nonce' };
        await expectFailure(await driveOidcFlow(provider, jar), 'wrong nonce');
        provider.state.tamper = null;

        // Forged state never reaches the token exchange.
        const forged = `${info.origin}/codenavi/api/v1/auth/oidc/mock/callback?code=x&state=${'a'.repeat(64)}`;
        await expectFailure(forged, 'forged state');

        // Single-use state: consume a genuine callback once, then its replay must fail.
        const genuine = await driveOidcFlow(provider, jar);
        const firstUse = await fetch(genuine, { redirect: 'manual', headers: { Cookie: jar.cookie } });
        assert.equal(firstUse.status, 302);
        assert.ok(firstUse.headers.get('set-cookie')?.includes('codenavi_sid'), 'first use issues a session');
        await expectFailure(genuine, 'replayed callback');
    } finally {
        await app.close();
        await provider.close();
    }
});

test('oidc state is bound to the initiating session - cross-session login CSRF rejected', async () => {
    const provider = await startMockProvider();
    const app = createApp({
        devLocal: false, port: 0, worker: false, seedProblems: false,
        oidcProviders: { mock: provider.config },
    });
    const info = await app.start();
    const attacker = new ClientJar(info.origin);
    const victim = new ClientJar(info.origin);
    try {
        await attacker.session();
        await victim.session();
        // Attacker initiates and completes a legitimate flow at the IdP.
        const callbackUrl = await driveOidcFlow(provider, attacker);
        // Victim is tricked into opening the attacker's callback URL with the victim's cookie.
        const response = await fetch(callbackUrl, { redirect: 'manual', headers: { Cookie: victim.cookie } });
        assert.equal(response.status, 302);
        const location = new URL(response.headers.get('location') || '', info.origin);
        assert.ok(location.searchParams.get('authError'), 'cross-session callback rejected with an error');
        assert.equal(location.searchParams.get('authError'), 'OIDC_STATE_INVALID');
        const victimSession = await victim.session();
        assert.equal(victimSession.user, null, 'victim is not logged in as the attacker');
    } finally {
        await app.close();
        await provider.close();
    }
});

test('oidc providers endpoint lists configured providers without secrets', async () => {
    const provider = await startMockProvider();
    const app = createApp({
        devLocal: false, port: 0, worker: false, seedProblems: false,
        oidcProviders: { mock: { ...provider.config, displayName: 'Mock SSO', clientSecret: 'secret-value' } },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const res = await jar.req('GET', '/codenavi/api/v1/auth/oidc/providers');
        assert.equal(res.status, 200);
        assert.deepEqual(res.json.providers, [{ key: 'mock', displayName: 'Mock SSO' }]);
        assert.ok(!JSON.stringify(res.json).includes('secret-value'), 'no client secret leaks');

        // Empty when nothing is configured — verified in the fail-closed app below.
    } finally {
        await app.close();
        await provider.close();
    }
    const bare = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false });
    const bareInfo = await bare.start();
    try {
        const res = await fetch(`${bareInfo.origin}/codenavi/api/v1/auth/oidc/providers`);
        assert.equal(res.status, 200);
        assert.deepEqual((await res.json()).providers, []);
    } finally {
        await bare.close();
    }
});

test('oidc endpoints fail closed when no provider is configured', async () => {
    const app = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const start = await jar.req('GET', '/codenavi/api/v1/auth/oidc/mock/start');
        assert.equal(start.status, 404);
    } finally {
        await app.close();
    }
});

test('oidc rejects wrong azp, future nbf/iat, and multi-audience tokens without azp', async () => {
    const provider = await startMockProvider();
    const app = createApp({
        devLocal: false, port: 0, worker: false, seedProblems: false,
        oidcProviders: { mock: provider.config },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    const future = Math.floor(Date.now() / 1000) + 3600;
    try {
        await jar.session();

        const attempt = async () => {
            const callbackUrl = await driveOidcFlow(provider, jar);
            const response = await fetch(callbackUrl, { redirect: 'manual', headers: { Cookie: jar.cookie } });
            return new URL(response.headers.get('location') || '', info.origin).searchParams.get('authError');
        };

        // Baseline sanity: untampered login succeeds.
        provider.state.tamper = null;
        assert.equal(await attempt(), null, 'untampered login succeeds');

        // Wrong azp is rejected.
        provider.state.tamper = { azp: 'not-the-client' };
        assert.equal(await attempt(), 'OIDC_TOKEN_INVALID', 'wrong azp rejected');

        // Correct azp is accepted.
        provider.state.tamper = { azp: 'codenavi-test' };
        assert.equal(await attempt(), null, 'matching azp accepted');

        // Multi-audience token without azp is rejected even though clientId is in aud.
        provider.state.tamper = { extraAud: true };
        assert.equal(await attempt(), 'OIDC_TOKEN_INVALID', 'multi-audience without azp rejected');

        // Future nbf is rejected.
        provider.state.tamper = { nbf: future };
        assert.equal(await attempt(), 'OIDC_TOKEN_INVALID', 'future nbf rejected');

        // Future iat is rejected.
        provider.state.tamper = { iat: future };
        assert.equal(await attempt(), 'OIDC_TOKEN_INVALID', 'future iat rejected');

        // Present-but-valid nbf/iat are accepted.
        provider.state.tamper = { nbf: Math.floor(Date.now() / 1000) - 10, iat: Math.floor(Date.now() / 1000) - 10 };
        assert.equal(await attempt(), null, 'valid nbf/iat accepted');
    } finally {
        provider.state.tamper = null;
        await app.close();
        await provider.close();
    }
});

test('oidc jwks unknown kid triggers one bounded forced refetch, enabling key rotation', async () => {
    const provider = await startMockProvider();
    const app = createApp({
        devLocal: false, port: 0, worker: false, seedProblems: false,
        oidcProviders: { mock: provider.config },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();

        // First login populates the JWKS cache with the original key.
        const first = await fetch(await driveOidcFlow(provider, jar), { redirect: 'manual', headers: { Cookie: jar.cookie } });
        assert.equal(first.status, 302);
        assert.ok(!new URL(first.headers.get('location') || '', info.origin).searchParams.get('authError'), 'first login succeeds');
        jar.cookie = (first.headers.get('set-cookie') as string).split(';')[0];
        const callsAfterFirstLogin = provider.state.jwksCalls;

        // Provider rotates keys: the cached JWKS no longer contains the signing kid.
        provider.rotate();

        // Second login must still succeed — the unknown kid forces one cache-bypassing refetch.
        const second = await fetch(await driveOidcFlow(provider, jar), { redirect: 'manual', headers: { Cookie: jar.cookie } });
        assert.equal(second.status, 302);
        const secondTarget = new URL(second.headers.get('location') || '', info.origin);
        assert.ok(!secondTarget.searchParams.get('authError'), 'login after key rotation succeeds via forced refetch');
        jar.cookie = (second.headers.get('set-cookie') as string).split(';')[0];
        assert.ok(provider.state.jwksCalls > callsAfterFirstLogin, 'forced refetch hit the provider');
        const session = await jar.session();
        assert.equal(session.user.name, 'OIDC Learner', 'rotated-key login resolves the same linked account');

        // A token signed by a key that is never published fails even after a refetch.
        provider.activateUnpublishedKey();
        const callsBeforeBadKid = provider.state.jwksCalls;
        const third = await fetch(await driveOidcFlow(provider, jar), { redirect: 'manual', headers: { Cookie: jar.cookie } });
        assert.equal(third.status, 302);
        assert.equal(new URL(third.headers.get('location') || '', info.origin).searchParams.get('authError'), 'OIDC_TOKEN_INVALID');
        const callsAfterBadKid = provider.state.jwksCalls;
        assert.ok(callsAfterBadKid - callsBeforeBadKid <= 1, 'at most one forced refetch per unknown-kid attempt');

        // Rate limiting: a further unknown-kid attempt inside the 30s window does not refetch again.
        const fourth = await fetch(await driveOidcFlow(provider, jar), { redirect: 'manual', headers: { Cookie: jar.cookie } });
        assert.equal(fourth.status, 302);
        assert.equal(new URL(fourth.headers.get('location') || '', info.origin).searchParams.get('authError'), 'OIDC_TOKEN_INVALID');
        assert.equal(provider.state.jwksCalls, callsAfterBadKid, 'forced refetch is rate-limited inside the window');
    } finally {
        await app.close();
        await provider.close();
    }
});

test('app.start initializes codenavi.auth.oidcstates TTL index and concurrent OIDC link leaves no orphan user', async () => {
    const { MemoryStore } = await import('../../apps/api/src/platform/store.ts');
    const { AuthService } = await import('../../apps/api/src/contexts/identity/service/auth-service.ts');
    const store = new MemoryStore();
    const app = createApp({ store, devLocal: false, port: 0, worker: false, seedProblems: false });
    await app.start();
    try {
        // Insert an already-expired OIDC state; TTL index created at boot must purge it on next read.
        const states = store.collection('codenavi.auth.oidcstates');
        await states.insertOne({
            _id: 'expired-state-id',
            domainId: 'default',
            expiresAt: new Date(Date.now() - 60_000),
        });
        assert.equal(await states.findOne({ _id: 'expired-state-id' }), null, 'expired oidc state purged by TTL index');

        // Race two concurrent first-time external logins for the same (issuer, sub).
        const auth = new AuthService(store, 'test-secret-key-at-least-32-chars-long');
        await auth.initialize();
        const identity = { issuer: 'https://idp.example.test', sub: 'race-subject-1' };
        const profile = { displayName: 'Race User', email: null };
        const [u1, u2] = await Promise.all([
            auth.resolveExternalIdentity('default', identity, profile),
            auth.resolveExternalIdentity('default', identity, profile),
        ]);
        assert.equal(u1.id, u2.id, 'both concurrent callers resolve the same linked user');
        const usersCount = await store.collection('codenavi.auth.users').countDocuments({ domainId: 'default' });
        assert.equal(usersCount, 1, 'losing racer cleans up its orphan user');
        const linksCount = await store.collection('codenavi.auth.externals').countDocuments({ domainId: 'default' });
        assert.equal(linksCount, 1, 'exactly one external link exists');
    } finally {
        await app.close();
    }
});
