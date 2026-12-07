import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../backend/src/app.ts';
import { MemoryStore } from '../../backend/src/repositories/store.ts';

class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;

    constructor(origin: string, cookie = '') {
        this.origin = origin;
        this.cookie = cookie;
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
        if (json?.csrfToken) this.csrfToken = json.csrfToken;
        return { status: res.status, headers: res.headers, json, text };
    }

    async refreshSession() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

const strongPassword = 'Correct-Horse-42!';
const newerPassword = 'Newer-Horse-84?';

test('identity registration, persistent sessions, revocation, reset and suspension are production-safe', async () => {
    const store = new MemoryStore();
    let resetToken = '';
    const mailer = {
        async sendPasswordReset(_email: string, token: string) {
            resetToken = token;
        },
    };
    let firstLoginCookie = '';
    const app = createApp({
        store,
        port: 0,
        worker: false,
        devLocal: false,
        seedProblems: false,
        mailer,
        bootstrapAdmin: { email: 'admin@example.com', password: strongPassword, name: 'Root Admin' },
    });
    const info = await app.start();

    try {
        const guest = new ClientJar(info.origin);
        const guestSession = await guest.refreshSession();
        assert.equal(guestSession.user, null);
        const protectedBeforeLogin = await guest.req('GET', '/codenavi/api/v1/submissions');
        assert.equal(protectedBeforeLogin.status, 401);

        const weak = await guest.req('POST', '/codenavi/api/v1/auth/register', {
            name: 'Learner One',
            email: 'learner@example.com',
            password: 'short',
        });
        assert.equal(weak.status, 400);
        assert.equal(weak.json.error.code, 'WEAK_PASSWORD');

        const registered = await guest.req('POST', '/codenavi/api/v1/auth/register', {
            name: 'Learner One',
            email: 'Learner@Example.com',
            password: strongPassword,
        });
        assert.equal(registered.status, 201);
        assert.equal(registered.json.user.name, 'Learner One');
        assert.match(registered.headers.get('set-cookie') || '', /HttpOnly/);
        assert.match(registered.headers.get('set-cookie') || '', /Max-Age=/);
        assert.equal(registered.json.csrfToken.length > 20, true);

        const duplicate = await guest.req('POST', '/codenavi/api/v1/auth/register', {
            name: 'Learner Two',
            email: 'learner@example.com',
            password: strongPassword,
        });
        assert.equal(duplicate.status, 409);
        assert.equal(duplicate.json.error.code, 'EMAIL_ALREADY_REGISTERED');

        const authedHistory = await guest.req('GET', '/codenavi/api/v1/submissions');
        assert.equal(authedHistory.status, 200);
        const authCookie = guest.cookie;

        const wrongLogin = await guest.req('POST', '/codenavi/api/v1/auth/login', {
            email: 'learner@example.com',
            password: 'wrong-password',
        });
        assert.equal(wrongLogin.status, 401);
        assert.equal(wrongLogin.json.error.code, 'INVALID_CREDENTIALS');

        const resetRequest = await guest.req('POST', '/codenavi/api/v1/auth/password/reset/request', {
            email: 'learner@example.com',
        });
        assert.equal(resetRequest.status, 200);
        assert.equal(resetToken.length > 20, true);

        const reset = await guest.req('POST', '/codenavi/api/v1/auth/password/reset/confirm', {
            token: resetToken,
            password: newerPassword,
        });
        assert.equal(reset.status, 200);
        await guest.refreshSession();
        const reusedReset = await guest.req('POST', '/codenavi/api/v1/auth/password/reset/confirm', {
            token: resetToken,
            password: newerPassword,
        });
        assert.equal(reusedReset.status, 400);

        const revokedByReset = new ClientJar(info.origin, authCookie);
        const revokedSession = await revokedByReset.refreshSession();
        assert.equal(revokedSession.user, null);

        const login = await guest.req('POST', '/codenavi/api/v1/auth/login', {
            email: 'learner@example.com',
            password: newerPassword,
        });
        assert.equal(login.status, 200);
        assert.equal(login.json.user.name, 'Learner One');
        firstLoginCookie = guest.cookie;
    } finally {
        await app.close();
    }

    const restarted = createApp({ store, port: 0, worker: false, devLocal: false, seedProblems: false });
    const restartedInfo = await restarted.start();
    try {
        const admin = new ClientJar(restartedInfo.origin);
        await admin.refreshSession();
        const adminLogin = await admin.req('POST', '/codenavi/api/v1/auth/login', {
            email: 'admin@example.com',
            password: strongPassword,
        });
        assert.equal(adminLogin.status, 200);
        assert.equal(adminLogin.json.user.name, 'Root Admin');

        const restartClient = new ClientJar(restartedInfo.origin, firstLoginCookie);
        const persisted = await restartClient.refreshSession();
        assert.equal(persisted.user.name, 'Learner One');
        const learnerId = persisted.user.id;

        const learnerLoginClient = new ClientJar(restartedInfo.origin, firstLoginCookie);
        learnerLoginClient.csrfToken = persisted.csrfToken;

        const forbiddenUsers = await restartClient.req('GET', '/codenavi/api/v1/admin/users');
        assert.equal(forbiddenUsers.status, 403);
        const users = await admin.req('GET', '/codenavi/api/v1/admin/users');
        assert.equal(users.status, 200);
        assert.equal(users.json.items.some((row: any) => row.id === learnerId), true);

        const invalidRole = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerId}/role`, {
            role: 'owner',
        });
        assert.equal(invalidRole.status, 400);
        const promoted = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerId}/role`, {
            role: 'reviewer',
        });
        assert.equal(promoted.status, 200);
        assert.equal(promoted.json.role, 'reviewer');
        const promotedSession = await restartClient.refreshSession();
        assert.equal(promotedSession.user.role, 'reviewer');
        assert.equal(promotedSession.permissions.publish, true);

        const suspended = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerId}/suspension`, {
            suspended: true,
        });
        assert.equal(suspended.status, 200);
        const afterSuspend = await restartClient.refreshSession();
        assert.equal(afterSuspend.user, null);
        await learnerLoginClient.refreshSession();

        const suspendedLogin = await learnerLoginClient.req('POST', '/codenavi/api/v1/auth/login', {
            email: 'learner@example.com',
            password: newerPassword,
        });
        assert.equal(suspendedLogin.status, 401);

        const unsuspended = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerId}/suspension`, {
            suspended: false,
        });
        assert.equal(unsuspended.status, 200);
        const relogin = await learnerLoginClient.req('POST', '/codenavi/api/v1/auth/login', {
            email: 'learner@example.com',
            password: newerPassword,
        });
        assert.equal(relogin.status, 200);

        const forbiddenAudit = await restartClient.req('GET', '/codenavi/api/v1/admin/audit');
        assert.equal(forbiddenAudit.status, 403);
        const invalidAuditAction = await admin.req('GET', '/codenavi/api/v1/admin/audit?action=BAD');
        assert.equal(invalidAuditAction.status, 400);
        const roleAudit = await admin.req('GET', '/codenavi/api/v1/admin/audit?action=identity.user.role&limit=10');
        assert.equal(roleAudit.status, 200);
        assert.equal(roleAudit.json.items.some((row: any) => row.uid === learnerId && row.subject === `${learnerId}:reviewer`), true);
        const identityAudit = await admin.req('GET', `/codenavi/api/v1/admin/audit?uid=${learnerId}&limit=100`);
        assert.equal(identityAudit.status, 200);
        assert.equal(identityAudit.json.items.some((row: any) => row.action === 'identity.user.suspend'), true);
        assert.equal(identityAudit.json.items.some((row: any) => row.action === 'identity.login'), true);

        const logout = await learnerLoginClient.req('POST', '/codenavi/api/v1/auth/logout', {});
        assert.equal(logout.status, 200);
        assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/);
        const afterLogout = await learnerLoginClient.refreshSession();
        assert.equal(afterLogout.user, null);
    } finally {
        await restarted.close();
    }
});
