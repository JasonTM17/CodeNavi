import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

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
        const text = await res.text();
        let json: any = null;
        try { json = JSON.parse(text); } catch {}
        return { status: res.status, json, text };
    }
    async session() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

test('admin audit read filters, orders and bounds rows without exposing persistence fields', async () => {
    const store = new MemoryStore();
    const fixtures = [
        { _id: 'a', domainId: 'default', uid: 1001, action: 'identity.login', subject: '1001:login', createdAt: new Date('2026-01-01T00:00:00Z') },
        { _id: 'b', domainId: 'default', uid: 1001, action: 'identity.user.role', subject: '1001:reviewer', createdAt: new Date('2026-01-03T00:00:00Z') },
        { _id: 'c', domainId: 'default', uid: 1002, action: 'identity.user.role', subject: '1002:author', createdAt: new Date('2026-01-03T00:00:00Z') },
        { _id: 'd', domainId: 'default', uid: 1002, action: 'admin.user.status', subject: '1002:suspended', createdAt: new Date('2026-01-02T00:00:00Z') },
        { _id: 'other-domain', domainId: 'other', uid: 1001, action: 'identity.login', subject: 'hidden', createdAt: new Date('2026-01-04T00:00:00Z') },
    ];
    for (const row of fixtures) await store.collection('codenavi.audit').insertOne(row);

    const adminPassword = 'bootstrap password with enough length';
    const app = createApp({ store, devLocal: false, port: 0, worker: false, seedProblems: false, bootstrapAdminPassword: adminPassword });
    const info = await app.start();
    const guest = new ClientJar(info.origin);
    const learner = new ClientJar(info.origin);
    const admin = new ClientJar(info.origin);
    try {
        await guest.session();
        assert.equal((await guest.req('GET', '/codenavi/api/v1/admin/audit')).status, 403);

        await learner.session();
        const registered = await learner.req('POST', '/codenavi/api/v1/auth/register', {
            username: 'audit-learner', displayName: 'Audit Learner', password: 'learner password with enough length',
        });
        assert.equal(registered.status, 201);
        assert.equal((await learner.req('GET', '/codenavi/api/v1/admin/audit')).status, 403);

        await admin.session();
        const login = await admin.req('POST', '/codenavi/api/v1/auth/login', { username: 'admin', password: adminPassword });
        assert.equal(login.status, 200);
        admin.csrfToken = login.json.csrfToken;

        const response = await admin.req('GET', '/codenavi/api/v1/admin/audit');
        assert.equal(response.status, 200);
        assert.equal(response.json.limit, 50);
        assert.deepEqual(response.json.items.map((row: any) => row.subject), ['1002:author', '1001:reviewer', '1002:suspended', '1001:login']);
        assert.deepEqual(Object.keys(response.json.items[0]).sort(), ['action', 'createdAt', 'subject', 'uid']);
        assert.equal(response.json.items.some((row: any) => row.subject === 'hidden'), false, 'domain isolation is enforced');

        const filtered = await admin.req('GET', '/codenavi/api/v1/admin/audit?action=identity.user.role&limit=1');
        assert.equal(filtered.status, 200);
        assert.equal(filtered.json.limit, 1);
        assert.deepEqual(filtered.json.items.map((row: any) => row.subject), ['1002:author'], 'createdAt and _id tie-break is deterministic');

        const byUser = await admin.req('GET', '/codenavi/api/v1/admin/audit?uid=1001');
        assert.equal(byUser.status, 200);
        assert.deepEqual(byUser.json.items.map((row: any) => row.subject), ['1001:reviewer', '1001:login']);

        const clamped = await admin.req('GET', '/codenavi/api/v1/admin/audit?limit=500');
        assert.equal(clamped.status, 200);
        assert.equal(clamped.json.limit, 100);

        const invalidAction = await admin.req('GET', '/codenavi/api/v1/admin/audit?action=BAD');
        assert.equal(invalidAction.status, 400);
        assert.equal(invalidAction.json.error.code, 'INVALID_AUDIT_ACTION');
        for (const query of ['uid=0', 'limit=0', 'limit=abc']) {
            const invalid = await admin.req('GET', `/codenavi/api/v1/admin/audit?${query}`);
            assert.equal(invalid.status, 400, `invalid query ${query} is rejected`);
        }
    } finally {
        await app.close();
    }
});
