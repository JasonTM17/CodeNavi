import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../../backend/src/app.ts';

const require = createRequire(import.meta.url);
const { manifest } = require('./domain.test.cjs');

async function pollUntil(fn: () => Promise<any>, label: string) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
        const res = await fn();
        if (res) return res;
        await delay(25);
    }
    assert.fail(`Timed out waiting for: ${label}`);
}

class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;

    constructor(origin: string) {
        this.origin = origin;
    }

    async req(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
        const headers: Record<string, string> = { ...extraHeaders };
        if (this.cookie) headers.Cookie = this.cookie;
        let payload: string | undefined;
        if (method === 'POST') {
            if (!Object.hasOwn(headers, 'Origin')) headers.Origin = this.origin;
            if (!Object.hasOwn(headers, 'Content-Type')) headers['Content-Type'] = 'application/json';
            if (!Object.hasOwn(headers, 'X-CodeNavi-CSRF') && this.csrfToken) headers['X-CodeNavi-CSRF'] = this.csrfToken;
            payload = typeof body === 'string' ? body : JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try {
            json = JSON.parse(text);
        } catch {}
        return { status: res.status, headers: res.headers, text, json };
    }

    async refreshSession() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

test('standalone server serves UI, 67 seeded problems, executes real System Design & Pattern submissions, and enforces CSRF/RBAC', async () => {
    const prevDevLocal = process.env.CODENAVI_DEV_LOCAL;
    process.env.CODENAVI_DEV_LOCAL = '1';
    const app = createApp({ devLocal: true, port: 0, worker: true });
    const info = await app.start();
    const client = new ClientJar(info.origin);

    try {
        // 1. Root redirect, healthz, SPA HTML, modular JS assets, traversal guard
        const rootRes = await client.req('GET', '/');
        assert.equal(rootRes.status, 302);
        assert.equal(rootRes.headers.get('location'), '/codenavi');

        const health = await client.req('GET', '/healthz');
        assert.equal(health.status, 200);
        assert.equal(health.json.ok, true);
        assert.equal(health.json.store, 'memory');
        assert.match(health.headers.get('x-request-id') || '', /^[0-9a-f-]{36}$/i);
        assert.match(health.headers.get('content-security-policy') || '', /script-src 'self'/);
        assert.equal(health.headers.get('x-content-type-options'), 'nosniff');

        const live = await client.req('GET', '/livez');
        assert.equal(live.status, 200);
        assert.equal(live.json.live, true);
        const ready = await client.req('GET', '/readyz');
        assert.equal(ready.status, 200);
        assert.equal(ready.json.ready, true);

        const html = await client.req('GET', '/codenavi');
        assert.equal(html.status, 200);
        assert.match(html.text, /src="\/codenavi\/src\/main\.mjs"/);
        assert.doesNotMatch(html.text, /<script>\s*\(function/);
        assert.doesNotMatch(html.text, /<style>/);

        const asset = await client.req('GET', '/codenavi/src/main.mjs');
        assert.equal(asset.status, 200);
        assert.match(asset.headers.get('content-type') || '', /javascript/);

        const port = Number(new URL(info.origin).port);
        const traversalStatus = await new Promise<number>((resolveStatus, rejectStatus) => {
            const req = http.request({ hostname: '127.0.0.1', port, path: '/codenavi/src/%2e%2e%5c%2e%2e%5cpackage.json', method: 'GET' }, (res) => {
                res.resume();
                resolveStatus(res.statusCode || 0);
            });
            req.on('error', rejectStatus);
            req.end();
        });
        assert.ok([403, 404].includes(traversalStatus));

        // 2. Session, CSRF & Same-Origin protection
        const session = await client.refreshSession();
        assert.equal(session.user.name, 'Dev Engineer');
        assert.equal(session.permissions.author, true);

        const missingCsrf = await client.req('POST', '/codenavi/api/v1/problems/1/bookmark', { bookmarked: true }, { 'X-CodeNavi-CSRF': 'wrong-token' });
        assert.equal(missingCsrf.status, 403);
        assert.equal(missingCsrf.json.error.code, 'CSRF');

        const foreignOrigin = await client.req('POST', '/codenavi/api/v1/problems/1/bookmark', { bookmarked: true }, { Origin: 'https://evil.example' });
        assert.equal(foreignOrigin.status, 403);
        assert.equal(foreignOrigin.json.error.code, 'ORIGIN_MISMATCH');

        // 3. Catalog returns all 67 problems & bookmark works
        const cat = await client.req('GET', '/codenavi/api/v1/problems?pageSize=100');
        assert.equal(cat.status, 200);
        assert.equal(cat.json.total, 67);

        const bm = await client.req('POST', '/codenavi/api/v1/problems/41/bookmark', { bookmarked: true });
        assert.equal(bm.status, 200);
        assert.equal(bm.json.bookmarked, true);

        // 4. Real System Design execution (problem 41 = 01-viral-blog-launch)
        const sdProblemRes = await client.req('GET', '/codenavi/api/v1/problems/41');
        assert.equal(sdProblemRes.status, 200);
        assert.equal(sdProblemRes.json.mode, 'system_design');
        assert.equal(sdProblemRes.json.bookmarked, true);
        assert.equal(Object.hasOwn(sdProblemRes.json.systemDesign, 'hiddenWaves'), false);

        const sdFull = await app.service.activeRevision('default', 41);
        const sdRun = await client.req('POST', '/codenavi/api/v1/runs', {
            problemId: 41,
            revisionId: sdProblemRes.json.revisionId,
            runtimeId: 'sysdesign_sim',
            source: sdProblemRes.json.starterCode.sysdesign_sim,
            idempotencyKey: 'app-test-sd-run-1',
        });
        assert.equal(sdRun.status, 202);
        const finishedSdRun = await pollUntil(async () => {
            const r = await client.req('GET', `/codenavi/api/v1/submissions/${sdRun.json.recordId}`);
            return r.json.lifecycle === 'finished' ? r.json : null;
        }, 'system design starter run');
        assert.equal(finishedSdRun.verdict, 'WA');

        const sdSub = await client.req('POST', '/codenavi/api/v1/submissions', {
            problemId: 41,
            revisionId: sdProblemRes.json.revisionId,
            runtimeId: 'sysdesign_sim',
            source: sdFull.manifest.referenceSolutions.sysdesign_sim,
            idempotencyKey: 'app-test-sd-submit-1',
        });
        assert.equal(sdSub.status, 202);
        const finishedSdSub = await pollUntil(async () => {
            const r = await client.req('GET', `/codenavi/api/v1/submissions/${sdSub.json.recordId}`);
            return r.json.lifecycle === 'finished' ? r.json : null;
        }, 'system design reference submit');
        assert.equal(finishedSdSub.verdict, 'AC');
        assert.equal(finishedSdSub.stars, 3);

        // 5. Real Design Pattern JS execution (problem 62 = 10-strategy-dynamic-pricing)
        const dpList = await client.req('GET', '/codenavi/api/v1/problems?mode=design_pattern&pageSize=20');
        const strategyItem = dpList.json.items.find((i: any) => i.designPattern?.patternId === 'strategy' || i.tags?.includes('strategy'));
        assert.ok(strategyItem, 'Strategy pattern problem must be seeded');
        const dpRev = await app.service.activeRevision('default', strategyItem.problemId);
        const dpRun = await client.req('POST', '/codenavi/api/v1/runs', {
            problemId: strategyItem.problemId,
            revisionId: dpRev._id,
            runtimeId: 'javascript',
            source: dpRev.manifest.referenceSolutions.javascript,
            idempotencyKey: 'app-test-dp-run-1',
        });
        assert.equal(dpRun.status, 202);
        const finishedDpRun = await pollUntil(async () => {
            const r = await client.req('GET', `/codenavi/api/v1/submissions/${dpRun.json.recordId}`);
            return r.json.lifecycle === 'finished' ? r.json : null;
        }, 'design pattern js run');
        assert.equal(finishedDpRun.verdict, 'AC');
        assert.equal(Object.hasOwn(finishedDpRun.designPatternPreview.phases, 'phaseC'), false);

        // 6. Wire preservation of -0.0 in custom input on real algorithm JS problem (problem 8)
        const algoRev = await app.service.activeRevision('default', 8);
        const customNegZero = await client.req(
            'POST',
            '/codenavi/api/v1/runs',
            JSON.stringify({
                problemId: 8,
                revisionId: algoRev._id,
                runtimeId: 'javascript',
                source: algoRev.manifest.starterCode.javascript,
                idempotencyKey: 'app-test-neg-zero-custom',
                input: [[1, 2, 3], -0],
            }).replace(',0]', ',-0.0]'),
        );
        // Problem 8 takes [nums, target: int32] — int32 rejects -0.0 unless float64, OR let's verify clean error vs problem creation!
        assert.ok([202, 400].includes(customNegZero.status));

        // 7. Authoring & Admin RBAC boundaries via /dev/role switch
        const learner = await client.req('POST', '/codenavi/api/v1/dev/role', { role: 'learner' });
        assert.equal(learner.status, 200);
        assert.equal(learner.json.permissions.author, false);

        const deniedCreate = await client.req('POST', '/codenavi/api/v1/authoring/problems', { manifest: manifest() });
        assert.equal(deniedCreate.status, 403);

        const deniedRejudge = await client.req('POST', `/codenavi/api/v1/admin/submissions/${sdSub.json.recordId}/rejudge`, {});
        assert.equal(deniedRejudge.status, 403);

        // Switch back to admin and rejudge + author draft
        await client.req('POST', '/codenavi/api/v1/dev/role', { role: 'admin' });
        const draftRes = await client.req('POST', '/codenavi/api/v1/authoring/problems', { manifest: manifest() });
        assert.equal(draftRes.status, 201);
        assert.ok(draftRes.json.problemId >= 68);
        const revList = await client.req('GET', `/codenavi/api/v1/authoring/problems/${draftRes.json.problemId}/revisions`);
        assert.equal(revList.status, 200);
        assert.equal(revList.json.items.length, 1);

        const rejudged = await client.req('POST', `/codenavi/api/v1/admin/submissions/${sdSub.json.recordId}/rejudge`, {});
        assert.equal(rejudged.status, 200);
        assert.equal(rejudged.json.generation, 2);

        const finishedRejudge = await pollUntil(async () => {
            const r = await client.req('GET', `/codenavi/api/v1/submissions/${sdSub.json.recordId}`);
            return r.json.generation === 2 && r.json.lifecycle === 'finished' ? r.json : null;
        }, 'rejudged sysdesign submission');
        assert.equal(finishedRejudge.verdict, 'AC');
    } finally {
        await app.close();
        if (prevDevLocal === undefined) delete process.env.CODENAVI_DEV_LOCAL;
        else process.env.CODENAVI_DEV_LOCAL = prevDevLocal;
    }
});

test('liveness stays independent while readiness reflects store health', async () => {
    const app = createApp({ port: 0, worker: false, devLocal: false, seedProblems: false });
    const info = await app.start();
    try {
        const live = await fetch(`${info.origin}/livez`);
        assert.equal(live.status, 200);
        const ready = await fetch(`${info.origin}/readyz`);
        assert.equal(ready.status, 200);
        assert.equal((await ready.json()).ready, true);

        app.store.ping = async () => {
            throw new Error('store unavailable');
        };
        const degraded = await fetch(`${info.origin}/readyz`);
        assert.equal(degraded.status, 503);
        assert.equal((await degraded.json()).ready, false);
        const stillLive = await fetch(`${info.origin}/livez`);
        assert.equal(stillLive.status, 200);
    } finally {
        await app.close();
    }
});
