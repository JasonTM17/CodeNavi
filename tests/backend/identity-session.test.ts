import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../backend/src/app.ts';

test('persistent session rotation replaces the cookie, revokes the predecessor, and emits secure production cookies', async () => {
    const app = createApp({
        port: 0,
        worker: false,
        devLocal: false,
        seedProblems: false,
        secureCookies: true,
        sessionRotateMs: 1,
    });
    const info = await app.start();
    const jar = { cookie: '', csrf: '' };
    const req = async (method: string, path: string, body?: any) => {
        const headers: Record<string, string> = {};
        if (jar.cookie) headers.Cookie = jar.cookie;
        if (method === 'POST') {
            headers.Origin = info.origin;
            headers['Content-Type'] = 'application/json';
            if (jar.csrf) headers['X-CodeNavi-CSRF'] = jar.csrf;
        }
        const res = await fetch(`${info.origin}${path}`, {
            method,
            headers,
            body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
        });
        const setCookie = res.headers.get('set-cookie');
        const json = await res.json().catch(() => null);
        if (setCookie) jar.cookie = setCookie.split(';')[0];
        if (json?.csrfToken) jar.csrf = json.csrfToken;
        return { status: res.status, json, setCookie };
    };

    try {
        const initial = await req('GET', '/codenavi/api/v1/session');
        assert.equal(initial.status, 200);
        const registered = await req('POST', '/codenavi/api/v1/auth/register', {
            name: 'Rotate User',
            email: 'rotate@example.com',
            password: 'Correct-Horse-42!',
        });
        assert.equal(registered.status, 201);
        assert.match(registered.setCookie || '', /Secure/);
        const firstCookie = jar.cookie;
        const rotated = await req('GET', '/codenavi/api/v1/session');
        assert.equal(rotated.status, 200);
        assert.notEqual(jar.cookie, firstCookie);
        assert.equal(rotated.json.user.name, 'Rotate User');

        const oldCookie = jar.cookie;
        jar.cookie = firstCookie;
        jar.csrf = '';
        const stale = await req('GET', '/codenavi/api/v1/session');
        assert.equal(stale.status, 200);
        assert.equal(stale.json.user, null);
        jar.cookie = oldCookie;
    } finally {
        await app.close();
    }
});
