import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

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


test('password reset tokens are single-use, expiring, revoking, and enumeration-safe', async () => {
    const learnerPassword = 'learner password with enough length';
    const delivered: Array<{ username: string, token: string }> = [];
    const app = createApp({
        devLocal: false, port: 0, worker: false, seedProblems: false,
        passwordResetDelivery: async (_d: string, username: string, _email: string | null, token: string) => { delivered.push({ username, token }); },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const registered = await jar.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'reset-me', displayName: 'Reset Me', password: learnerPassword,
        });
        assert.equal(registered.status, 201);
        jar.csrfToken = registered.json.csrfToken;

        // Uniform response regardless of account existence: no user enumeration.
        const unknown = await jar.req('POST', '/codenavi/api/v1/auth/password/forgot', { username: 'no-such-user' });
        assert.equal(unknown.status, 200);
        const known = await jar.req('POST', '/codenavi/api/v1/auth/password/forgot', { username: 'reset-me' });
        assert.equal(known.status, 200);
        assert.deepEqual(Object.keys(unknown.json).sort(), Object.keys(known.json).sort());

        // The delivery hook fires exactly once, for the real user only.
        assert.equal(delivered.length, 1);
        assert.equal(delivered[0].username, 'reset-me');
        const token = delivered[0].token;
        assert.match(token, /^[a-f0-9]{64}$/);

        // Malformed tokens are rejected before any lookup.
        const malformed = await jar.req('POST', '/codenavi/api/v1/auth/password/reset', { token: 'x'.repeat(64), password: 'new password long enough' });
        assert.equal(malformed.status, 400);

        // Valid reset: new password works, old one fails, live session is revoked.
        const newPassword = 'replacement password with enough length';
        const reset = await jar.req('POST', '/codenavi/api/v1/auth/password/reset', { token, password: newPassword });
        assert.equal(reset.status, 200);
        assert.equal((await jar.session()).user, null);
        const oldLogin = await jar.req('POST', '/codenavi/api/v1/auth/login', { username: 'reset-me', password: learnerPassword });
        assert.equal(oldLogin.status, 401);
        const newLogin = await jar.req('POST', '/codenavi/api/v1/auth/login', { username: 'reset-me', password: newPassword });
        assert.equal(newLogin.status, 200);
        jar.csrfToken = newLogin.json.csrfToken;

        // Single-use: replaying the same token is rejected.
        const replay = await jar.req('POST', '/codenavi/api/v1/auth/password/reset', { token, password: 'another password long enough' });
        assert.equal(replay.status, 400);

        // A fresh forgot invalidates the previous unused token: only the newest is live.
        await jar.req('POST', '/codenavi/api/v1/auth/password/forgot', { username: 'reset-me' });
        assert.equal(delivered.length, 2);
        const firstToken = delivered[1].token;
        jar.csrfToken = (await jar.req('GET', '/codenavi/api/v1/session')).json.csrfToken;
        await jar.req('POST', '/codenavi/api/v1/auth/password/forgot', { username: 'reset-me' });
        assert.equal(delivered.length, 3);
        const stale = await jar.req('POST', '/codenavi/api/v1/auth/password/reset', { token: firstToken, password: 'stale token password long enough' });
        assert.equal(stale.status, 400);
        const newest = await jar.req('POST', '/codenavi/api/v1/auth/password/reset', { token: delivered[2].token, password: 'newest token password long enough' });
        assert.equal(newest.status, 200);
    } finally {
        await app.close();
    }
});

test('concurrent password reset re-issue leaves exactly one live token', async () => {
    const delivered: Array<{ username: string, token: string }> = [];
    const app = createApp({
        devLocal: false, port: 0, worker: false, seedProblems: false,
        passwordResetDelivery: async (_d: string, username: string, _email: string | null, token: string) => { delivered.push({ username, token }); },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const registered = await jar.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'race-reset', displayName: 'Race Reset', password: 'race reset password long enough',
        });
        assert.equal(registered.status, 201);
        jar.csrfToken = registered.json.csrfToken;

        // Four concurrent re-issues (inside the forgot rate limit): every request delivers
        // an email, but the atomic per-account upsert means exactly one token can be live.
        const results = await Promise.all([1, 2, 3, 4].map(() => jar.req('POST', '/codenavi/api/v1/auth/password/forgot', { username: 'race-reset' })));
        for (const result of results) assert.equal(result.status, 200);
        assert.equal(delivered.length, 4, 'every re-issue request delivers its email');
        assert.equal(new Set(delivered.map((entry) => entry.token)).size, 4, 'each delivery carries a distinct token');

        const outcomes = [];
        for (const entry of delivered) {
            const attempt = await jar.req('POST', '/codenavi/api/v1/auth/password/reset', {
                token: entry.token, password: 'replacement password long enough',
            });
            outcomes.push(attempt.status);
        }
        assert.equal(outcomes.filter((status) => status === 200).length, 1, 'exactly one of the concurrently issued tokens is live');
        assert.equal(outcomes.filter((status) => status !== 200).length, 3, 'the other three tokens are dead');
    } finally {
        await app.close();
    }
});

test('dev-local outbox captures password reset tokens', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: false });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const reg = await jar.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'outbox-me', displayName: 'Outbox Me', password: 'learner password with enough length',
        });
        assert.equal(reg.status, 201);
        jar.csrfToken = reg.json.csrfToken;
        const forgot = await jar.req('POST', '/codenavi/api/v1/auth/password/forgot', { username: 'outbox-me' });
        assert.equal(forgot.status, 200);
        const outbox = await jar.req('GET', '/codenavi/api/v1/dev/outbox');
        assert.equal(outbox.status, 200);
        assert.equal(outbox.json.passwordResets.length, 1);
        assert.equal(outbox.json.passwordResets[0].username, 'outbox-me');
        assert.match(outbox.json.passwordResets[0].token, /^[a-f0-9]{64}$/);
    } finally {
        await app.close();
    }
});

test('expired reset tokens are rejected', async () => {
    const store = new MemoryStore();
    const delivered: Array<{ username: string, token: string }> = [];
    const app = createApp({
        store, devLocal: false, port: 0, worker: false, seedProblems: false,
        passwordResetDelivery: async (_d: string, username: string, _email: string | null, token: string) => { delivered.push({ username, token }); },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const reg = await jar.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'expire-me', displayName: 'Expire Me', password: 'learner password with enough length',
        });
        assert.equal(reg.status, 201);
        jar.csrfToken = reg.json.csrfToken;
        await jar.req('POST', '/codenavi/api/v1/auth/password/forgot', { username: 'expire-me' });
        const token = delivered[0].token;
        const resets = store.collection('codenavi.auth.resets');
        const doc = await resets.findOne({});
        assert.ok(doc, 'reset row exists');
        await resets.updateOne({ _id: doc._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
        const expired = await jar.req('POST', '/codenavi/api/v1/auth/password/reset', { token, password: 'replacement password long enough' });
        assert.equal(expired.status, 400);
        const stillWorks = await jar.req('POST', '/codenavi/api/v1/auth/login', { username: 'expire-me', password: 'learner password with enough length' });
        assert.equal(stillWorks.status, 200);
    } finally {
        await app.close();
    }
});

test('email verification tokens are single-use, email-bound, and re-issue invalidating', async () => {
    const delivered: Array<{ username: string, email: string, token: string }> = [];
    const store = new MemoryStore();
    const app = createApp({
        store, devLocal: false, port: 0, worker: false, seedProblems: false,
        emailVerificationDelivery: async (_d: string, username: string, email: string, token: string) => { delivered.push({ username, email, token }); },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const reg = await jar.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'verify-me', displayName: 'Verify Me', password: 'learner password with enough length',
        });
        assert.equal(reg.status, 201);
        jar.csrfToken = reg.json.csrfToken;

        // No email set yet: request is a deliverable:false no-op and creates no token.
        const noEmail = await jar.req('POST', '/codenavi/api/v1/auth/email/verify/request', {});
        assert.equal(noEmail.status, 200);
        assert.equal(noEmail.json.deliverable, false);
        assert.equal(delivered.length, 0);

        // Invalid email formats are rejected at update time.
        for (const bad of ['plainstring', 'a@b', '@x.com', 'a b@c.com']) {
            const rejected = await jar.req('POST', '/codenavi/api/v1/auth/email/update', { email: bad });
            assert.equal(rejected.status, 400, `rejects ${bad}`);
        }

        // Set a valid email, request verification, complete it.
        const updated = await jar.req('POST', '/codenavi/api/v1/auth/email/update', { email: 'User@Example.com' });
        assert.equal(updated.status, 200);
        const requested = await jar.req('POST', '/codenavi/api/v1/auth/email/verify/request', {});
        assert.equal(requested.status, 200);
        assert.equal(requested.json.deliverable, true);
        assert.equal(delivered.length, 1);
        assert.equal(delivered[0].email, 'user@example.com');
        const token = delivered[0].token;
        assert.match(token, /^[a-f0-9]{64}$/);

        // Malformed and unknown tokens are rejected uniformly.
        const malformed = await jar.req('POST', '/codenavi/api/v1/auth/email/verify', { token: 'z'.repeat(64) });
        assert.equal(malformed.status, 400);

        const verified = await jar.req('POST', '/codenavi/api/v1/auth/email/verify', { token });
        assert.equal(verified.status, 200);
        const account = await store.collection('codenavi.auth.users').findOne({ username: 'verify-me' });
        assert.ok(account.emailVerifiedAt instanceof Date, 'emailVerifiedAt stamped');
        assert.equal(account.email, 'user@example.com');

        // Single-use: replay rejected.
        const replay = await jar.req('POST', '/codenavi/api/v1/auth/email/verify', { token });
        assert.equal(replay.status, 400);

        // Re-issue invalidates the previous unused token.
        await jar.req('POST', '/codenavi/api/v1/auth/email/update', { email: 'second@example.com' });
        const unverified = await store.collection('codenavi.auth.users').findOne({ username: 'verify-me' });
        assert.equal(unverified.emailVerifiedAt, null, 'email change clears verification');
        await jar.req('POST', '/codenavi/api/v1/auth/email/verify/request', {});
        await jar.req('POST', '/codenavi/api/v1/auth/email/verify/request', {});
        assert.equal(delivered.length, 3);
        const stale = await jar.req('POST', '/codenavi/api/v1/auth/email/verify', { token: delivered[1].token });
        assert.equal(stale.status, 400, 'earlier token invalidated by re-issue');

        // Email change after issuance fences the outstanding token.
        const newest = delivered[2].token;
        await jar.req('POST', '/codenavi/api/v1/auth/email/update', { email: 'third@example.com' });
        const fenced = await jar.req('POST', '/codenavi/api/v1/auth/email/verify', { token: newest });
        assert.equal(fenced.status, 400, 'token bound to superseded email cannot verify');
    } finally {
        await app.close();
    }
});

test('expired email verification tokens are rejected', async () => {
    const store = new MemoryStore();
    const delivered: Array<{ username: string, email: string, token: string }> = [];
    const app = createApp({
        store, devLocal: false, port: 0, worker: false, seedProblems: false,
        emailVerificationDelivery: async (_d: string, username: string, email: string, token: string) => { delivered.push({ username, email, token }); },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const reg = await jar.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'expire-verify', password: 'learner password with enough length', email: 'expire@example.com',
        });
        assert.equal(reg.status, 201);
        jar.csrfToken = reg.json.csrfToken;
        await jar.req('POST', '/codenavi/api/v1/auth/email/verify/request', {});
        assert.equal(delivered.length, 1, 'registration email is usable for verification');
        const doc = await store.collection('codenavi.auth.emailtokens').findOne({});
        assert.ok(doc, 'verification token row exists');
        await store.collection('codenavi.auth.emailtokens').updateOne({ _id: doc._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
        const expired = await jar.req('POST', '/codenavi/api/v1/auth/email/verify', { token: delivered[0].token });
        assert.equal(expired.status, 400);
        const account = await store.collection('codenavi.auth.users').findOne({ username: 'expire-verify' });
        assert.equal(account.emailVerifiedAt, null, 'expired token verifies nothing');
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
        const extraField = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerUid}/status`, { status: 'active', note: 'x' });
        assert.equal(extraField.status, 400);
        const overlongReason = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerUid}/status`, { status: 'active', reason: 'x'.repeat(201) });
        assert.equal(overlongReason.status, 400);
        const controlCharReason = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerUid}/status`, { status: 'active', reason: 'line one\nforged row' });
        assert.equal(controlCharReason.status, 400);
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

        // Successful transition with a reason is audited with the reason embedded.
        const reasoned = await admin.req('POST', `/codenavi/api/v1/admin/users/${learnerUid}/status`, { status: 'suspended', reason: 'repeated abuse' });
        assert.equal(reasoned.status, 200);
        const auditRows = await store.collection('codenavi.audit').find({ action: 'admin.user.status' }).toArray();
        const reasonedRow = auditRows.find((row: any) => row.subject === `${learnerUid}:suspended:repeated abuse`);
        assert.ok(reasonedRow, 'successful transition audited with reason');
        assert.equal(reasonedRow.uid, adminUid);

        // Denied transitions are audited with their error codes.
        const deniedRows = await store.collection('codenavi.audit').find({ action: 'admin.user.status.denied' }).toArray();
        const deniedCodes = deniedRows.map((row: any) => row.subject.split(':').slice(2).join(':'));
        assert.ok(deniedCodes.includes('INVALID_USER_STATUS'), 'bad status denial audited');
        assert.ok(deniedCodes.includes('USER_NOT_FOUND'), 'missing user denial audited');
        assert.ok(deniedCodes.includes('CANNOT_SUSPEND_SELF'), 'self suspension denial audited');
        assert.ok(deniedCodes.includes('ADMIN_STATUS_IMMUTABLE'), 'admin target denial audited');
    } finally {
        await app.close();
    }
});

test('admin user list is read-only, bounded and restricted to operational admins', async () => {
    const adminPassword = 'bootstrap password with enough length';
    const learnerPassword = 'learner password with enough length';
    const app = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false, bootstrapAdminPassword: adminPassword });
    const info = await app.start();
    const guest = new ClientJar(info.origin);
    const learner = new ClientJar(info.origin);
    const admin = new ClientJar(info.origin);
    try {
        await guest.session();
        const guestRead = await guest.req('GET', '/codenavi/api/v1/admin/users');
        assert.equal(guestRead.status, 403);

        await learner.session();
        const registered = await learner.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'list-learner', displayName: 'List Learner', password: learnerPassword,
        });
        assert.equal(registered.status, 201);
        const learnerUid = registered.json.user.id;
        const learnerRead = await learner.req('GET', '/codenavi/api/v1/admin/users');
        assert.equal(learnerRead.status, 403);

        await admin.session();
        const adminLogin = await admin.req('POST', '/codenavi/api/v1/auth/login', { username: 'admin', password: adminPassword });
        assert.equal(adminLogin.status, 200);
        admin.csrfToken = adminLogin.json.csrfToken;

        const response = await admin.req('GET', '/codenavi/api/v1/admin/users');
        assert.equal(response.status, 200);
        assert.equal(response.json.limit, 50);
        const item = response.json.items.find((row: any) => row.id === learnerUid);
        assert.ok(item, 'registered user is visible to the operational admin');
        assert.deepEqual(Object.keys(item).sort(), ['createdAt', 'email', 'id', 'name', 'role', 'status', 'suspended', 'username'].sort());
        assert.equal(item.username, 'list-learner');
        assert.equal(item.name, 'List Learner');
        assert.equal(item.role, 'learner');
        assert.equal(item.status, 'active');
        assert.equal(item.suspended, false);
        assert.equal(JSON.stringify(response.json).includes('passwordHash'), false, 'credential material never crosses the DTO');

        const limited = await admin.req('GET', '/codenavi/api/v1/admin/users?limit=1');
        assert.equal(limited.status, 200);
        assert.equal(limited.json.limit, 1);
        assert.equal(limited.json.items.length, 1);
        const clamped = await admin.req('GET', '/codenavi/api/v1/admin/users?limit=500');
        assert.equal(clamped.status, 200);
        assert.equal(clamped.json.limit, 100);
        for (const raw of ['0', 'abc', '1.5']) {
            const invalid = await admin.req('GET', `/codenavi/api/v1/admin/users?limit=${raw}`);
            assert.equal(invalid.status, 400, `invalid limit ${raw} is rejected`);
        }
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

test('changing email invalidates pending verification token even when switching back to the original address', async () => {
    const delivered: Array<{ email: string; token: string }> = [];
    const app = createApp({
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        emailVerificationDelivery: async (_d, _u, email, token) => {
            delivered.push({ email, token });
        },
    });
    const info = await app.start();
    const jar = new ClientJar(info.origin);
    try {
        await jar.session();
        const reg = await jar.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'email-revert-user',
            password: 'correct horse battery staple',
            email: 'a@example.com',
        });
        assert.equal(reg.status, 201);
        jar.csrfToken = reg.json.csrfToken;

        const reqVerify = await jar.req('POST', '/codenavi/api/v1/auth/email/verify/request', {});
        assert.equal(reqVerify.status, 200);
        assert.equal(delivered.length, 1);
        const oldToken = delivered[0].token;

        // Change email A -> B -> A; old token issued for A must no longer verify.
        assert.equal((await jar.req('POST', '/codenavi/api/v1/auth/email/update', { email: 'b@example.com' })).status, 200);
        assert.equal((await jar.req('POST', '/codenavi/api/v1/auth/email/update', { email: 'a@example.com' })).status, 200);

        const reused = await jar.req('POST', '/codenavi/api/v1/auth/email/verify', { token: oldToken });
        assert.equal(reused.status, 400);
        assert.equal(reused.json.error.code, 'INVALID_VERIFICATION_TOKEN');
        const status = await jar.req('GET', '/codenavi/api/v1/auth/email/status');
        assert.equal(status.json.verified, false);
    } finally {
        await app.close();
    }
});

test('admin user status endpoint returns 400 instead of 500 for non-object JSON body', async () => {
    const adminPassword = 'bootstrap password with enough length';
    const app = createApp({
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        bootstrapAdminPassword: adminPassword,
    });
    const info = await app.start();
    const admin = new ClientJar(info.origin);
    try {
        await admin.session();
        const login = await admin.req('POST', '/codenavi/api/v1/auth/login', {
            username: 'admin',
            password: adminPassword,
        });
        assert.equal(login.status, 200);
        admin.csrfToken = login.json.csrfToken;

        const res = await fetch(`${info.origin}/codenavi/api/v1/admin/users/2/status`, {
            method: 'POST',
            headers: {
                Cookie: admin.cookie,
                Origin: info.origin,
                'Content-Type': 'application/json',
                'X-CodeNavi-CSRF': admin.csrfToken,
            },
            body: '"hello"',
        });
        assert.equal(res.status, 400);
        const json = await res.json();
        assert.equal(json.error.code, 'INVALID_JSON');
    } finally {
        await app.close();
    }
});

test('auth rejects oversized passwords, non-string changePassword currentPassword, and wrong scrypt key length', async () => {
    const { AuthService } = await import('../../apps/api/src/contexts/identity/service/auth-service.ts');
    const store = new MemoryStore();
    const auth = new AuthService(store);
    await auth.initialize();
    const user = await auth.register('default', {
        username: 'bounded.user',
        displayName: 'Bounded User',
        password: 'valid strong password value',
    });

    await assert.rejects(
        () => auth.authenticate('default', { username: 'bounded.user', password: 'a'.repeat(257) }),
        (err: any) => err.code === 'INVALID_CREDENTIALS' && err.status === 401,
    );
    await assert.rejects(
        () => auth.authenticate('default', { username: 'bounded.user', password: 'é'.repeat(257) }),
        (err: any) => err.code === 'INVALID_CREDENTIALS' && err.status === 401,
    );
    await assert.rejects(
        () => auth.changePassword('default', user.id, { bad: true } as any, 'replacement valid password'),
        (err: any) => err.code === 'INVALID_CREDENTIALS' && err.status === 401,
    );
    await assert.rejects(
        () => auth.changePassword('default', user.id, 'a'.repeat(257), 'replacement valid password'),
        (err: any) => err.code === 'INVALID_CREDENTIALS' && err.status === 401,
    );

    const shortHash = 'scrypt$16384$8$1$94HeFW/E4u46RwiGo5uAwQ==$AA==';
    await store.collection('codenavi.auth.users').updateOne(
        { domainId: 'default', uid: user.id },
        { $set: { passwordHash: shortHash } },
    );
    await assert.rejects(
        () => auth.authenticate('default', { username: 'bounded.user', password: 'valid strong password value' }),
        (err: any) => err.code === 'INVALID_CREDENTIALS' && err.status === 401,
    );
});
