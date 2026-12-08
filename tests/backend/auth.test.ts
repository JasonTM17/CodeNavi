import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../backend/src/app.ts';
import { MemoryStore } from '../../backend/src/repositories/store.ts';

class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;
    constructor(origin: string) { this.origin = origin; }
    async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
        const requestHeaders: Record<string, string> = { ...headers };
        if (this.cookie) requestHeaders.Cookie = this.cookie;
        let payload: string | undefined;
        if (method === 'POST') {
            requestHeaders.Origin ||= this.origin;
            requestHeaders['Content-Type'] ||= 'application/json';
            if (this.csrfToken) requestHeaders['X-CodeNavi-CSRF'] ||= this.csrfToken;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers: requestHeaders, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try { json = JSON.parse(text); } catch {}
        return { status: res.status, headers: res.headers, json, text };
    }
    async session() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

test('real local auth registers, persists sessions, logs in/out and revokes on password change', async () => {
    const app = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false });
    const info = await app.start();
    const client = new ClientJar(info.origin);
    try {
        const guest = await client.session();
        assert.equal(guest.user, null);
        assert.ok(guest.csrfToken.length >= 32);

        const registered = await client.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'Learner.One',
            displayName: 'Learner One',
            password: 'correct horse battery staple',
        });
        assert.equal(registered.status, 201);
        assert.equal(registered.json.user.name, 'Learner One');
        assert.ok(registered.json.user.id >= 1001);
        assert.notEqual(registered.json.csrfToken, guest.csrfToken);
        client.csrfToken = registered.json.csrfToken;

        const afterRegister = await client.session();
        assert.equal(afterRegister.user.name, 'Learner One');
        const authenticatedCookie = client.cookie;

        const duplicate = new ClientJar(info.origin);
        await duplicate.session();
        const duplicateRegister = await duplicate.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'learner.one',
            displayName: 'Copycat',
            password: 'another strong password',
        });
        assert.equal(duplicateRegister.status, 409);
        assert.equal(duplicateRegister.json.error.code, 'USERNAME_UNAVAILABLE');

        const badLogin = await duplicate.req('POST', '/codenavi/api/v1/auth/login', {
            username: 'learner.one',
            password: 'wrong password value',
        });
        assert.equal(badLogin.status, 401);
        assert.equal(badLogin.json.error.code, 'INVALID_CREDENTIALS');

        const login = await duplicate.req('POST', '/codenavi/api/v1/auth/login', {
            username: 'learner.one',
            password: 'correct horse battery staple',
        });
        assert.equal(login.status, 200);
        assert.equal(login.json.user.name, 'Learner One');
        duplicate.csrfToken = login.json.csrfToken;
        assert.equal((await duplicate.session()).user.name, 'Learner One');

        const logout = await duplicate.req('POST', '/codenavi/api/v1/auth/logout', {});
        assert.equal(logout.status, 200);
        assert.equal((await duplicate.session()).user, null);

        const changed = await client.req('POST', '/codenavi/api/v1/auth/password/change', {
            currentPassword: 'correct horse battery staple',
            newPassword: 'a much stronger replacement password',
        });
        assert.equal(changed.status, 200);
        client.cookie = authenticatedCookie;
        const revoked = await client.req('GET', '/codenavi/api/v1/session');
        assert.equal(revoked.json.user, null);

        const freshLoginClient = new ClientJar(info.origin);
        await freshLoginClient.session();
        const freshLogin = await freshLoginClient.req('POST', '/codenavi/api/v1/auth/login', {
            username: 'learner.one',
            password: 'a much stronger replacement password',
        });
        assert.equal(freshLogin.status, 200);
    } finally {
        await app.close();
    }
});

test('auth mutations reject bad payloads and bootstrap admin is created only from explicit password', async () => {
    const password = 'bootstrap password with enough length';
    const app = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false, bootstrapAdminPassword: password });
    const info = await app.start();
    const client = new ClientJar(info.origin);
    try {
        await client.session();
        const invalid = await client.req('POST', '/codenavi/api/v1/auth/register', { username: 'x', password: 'short' });
        assert.equal(invalid.status, 400);
        const login = await client.req('POST', '/codenavi/api/v1/auth/login', { username: 'admin', password });
        assert.equal(login.status, 200);
        assert.equal(login.json.user.name, 'CodeNavi Administrator');
    } finally {
        await app.close();
    }
});


test('admin suspension revokes sessions, blocks login, and fences authorization', async () => {
    const adminPassword = 'bootstrap password with enough length';
    const learnerPassword = 'learner password with enough length';
    const store = new MemoryStore();
    const app = createApp({ store, devLocal: false, port: 0, worker: false, seedProblems: false, bootstrapAdminPassword: adminPassword });
    const info = await app.start();
    const learner = new ClientJar(info.origin);
    const admin = new ClientJar(info.origin);
    try {
        await learner.session();
        const registered = await learner.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'suspend-me', displayName: 'Suspend Me', password: learnerPassword,
        });
        assert.equal(registered.status, 201);
        const learnerUid = registered.json.user.id;
        assert.equal((await learner.session()).user.name, 'Suspend Me');

        // Non-admin cannot reach the endpoint at all.
        const forbidden = await learner.req('POST', `/codenavi/api/v1/admin/users/${learnerUid}/status`, { status: 'suspended' });
        assert.equal(forbidden.status, 403);

        await admin.session();
        const adminLogin = await admin.req('POST', '/codenavi/api/v1/auth/login', { username: 'admin', password: adminPassword });
        assert.equal(adminLogin.status, 200);
        admin.csrfToken = adminLogin.json.csrfToken;

        // Admin suspension revokes the learner's live session and blocks fresh login.
        const suspended = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerUid}/status`, { status: 'suspended' });
        assert.equal(suspended.status, 200);
        assert.equal(suspended.json.changed, true);
        assert.equal((await learner.session()).user, null);
        const blockedLogin = await learner.req('POST', '/codenavi/api/v1/auth/login', { username: 'suspend-me', password: learnerPassword });
        assert.equal(blockedLogin.status, 401);

        // Idempotent replay, validation, and authorization fences.
        const replay = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerUid}/status`, { status: 'suspended' });
        assert.equal(replay.status, 200);
        assert.equal(replay.json.changed, false);
        const badStatus = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerUid}/status`, { status: 'banned' });
        assert.equal(badStatus.status, 400);
        const extraField = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerUid}/status`, { status: 'active', reason: 'x' });
        assert.equal(extraField.status, 400);
        const missing = await admin.req('POST', '/codenavi/api/v1/admin/users/999999/status', { status: 'suspended' });
        assert.equal(missing.status, 404);
        const adminUid = adminLogin.json.user.id;
        const selfSuspend = await admin.req('POST', `/codenavi/api/v1/admin/users/${adminUid}/status`, { status: 'suspended' });
        assert.equal(selfSuspend.status, 409);
        assert.equal(selfSuspend.json.error.code, 'CANNOT_SUSPEND_SELF');

        // Reactivation restores login.
        const reactivated = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerUid}/status`, { status: 'active' });
        assert.equal(reactivated.status, 200);
        assert.equal(reactivated.json.changed, true);
        const relogin = await learner.req('POST', '/codenavi/api/v1/auth/login', { username: 'suspend-me', password: learnerPassword });
        assert.equal(relogin.status, 200);

        // Admin-role accounts cannot be suspended through this endpoint, even by another admin.
        await store.collection('codenavi.auth.users').insertOne({
            domainId: 'default',
            uid: 7001,
            username: 'second-admin',
            displayName: 'Second Admin',
            role: 'admin',
            status: 'active',
            passwordHash: 'scrypt$16384$8$1$94HeFW/E4u46RwiGo5uAwQ==$Mn58sWHwV/PZRXB3dw+G77AiAKpbW8Zx9I3mLjp22Mw=',
            passwordVersion: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
        });
        const adminTarget = await admin.req('POST', '/codenavi/api/v1/admin/users/7001/status', { status: 'suspended' });
        assert.equal(adminTarget.status, 409);
        assert.equal(adminTarget.json.error.code, 'ADMIN_STATUS_IMMUTABLE');
    } finally {
        await app.close();
    }
});

test('store-backed session survives an application restart when the configured secret is stable', async () => {
    const store = new MemoryStore();
    const sessionSecret = 'test-only-session-secret-with-at-least-32-chars';
    const password = 'restart resistant password';
    const app1 = createApp({ store, devLocal: false, port: 0, worker: false, seedProblems: false, sessionSecret });
    const info1 = await app1.start();
    const client = new ClientJar(info1.origin);
    await client.session();
    const registered = await client.req('POST', '/codenavi/api/v1/auth/register', {
        username: 'restart-user', displayName: 'Restart User', password,
    });
    assert.equal(registered.status, 201);
    const cookie = client.cookie;
    await app1.close();

    const app2 = createApp({ store, devLocal: false, port: 0, worker: false, seedProblems: false, sessionSecret });
    const info2 = await app2.start();
    try {
        const res = await fetch(`${info2.origin}/codenavi/api/v1/session`, { headers: { Cookie: cookie } });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.user.name, 'Restart User');
    } finally {
        await app2.close();
    }
});

test('readiness, secure cookie option and security headers are exposed', async () => {
    const app = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false, secureCookies: true });
    const info = await app.start();
    try {
        const ready = await fetch(`${info.origin}/readyz`);
        assert.equal(ready.status, 200);
        const session = await fetch(`${info.origin}/codenavi/api/v1/session`);
        assert.match(session.headers.get('set-cookie') || '', /Secure/);
        const html = await fetch(`${info.origin}/codenavi`);
        assert.match(html.headers.get('content-security-policy') || '', /script-src 'self'/);
        assert.equal(html.headers.get('x-frame-options'), 'DENY');
        assert.ok(html.headers.get('x-request-id'));
    } finally {
        await app.close();
    }
});
