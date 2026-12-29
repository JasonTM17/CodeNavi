import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildUser } from '../../apps/api/src/domain/constants.ts';
import { MetricsRegistry, createNoopLogger } from '../../apps/api/src/platform/observability/index.ts';
import {
    composeMiddleware,
    createCsrfGuardMiddleware,
    createHttpErrorHandlerMiddleware,
    createPostAuthMiddleware,
    createSecurityHeadersMiddleware,
    createViewPermissionMiddleware,
} from '../../apps/api/src/transport/middleware/index.ts';
import { createSystemController } from '../../apps/api/src/transport/controllers/system-controller.ts';
import { createStaticController } from '../../apps/api/src/transport/controllers/static-controller.ts';
import { createApiRouter } from '../../apps/api/src/transport/router/api-router.ts';
import type { ApiContext, HttpRequestState } from '../../apps/api/src/transport/types.ts';

function mockRes() {
    const headers = new Map<string, string>();
    let body = '';
    const emitter = new EventEmitter();
    return Object.assign(emitter, {
        headersSent: false,
        statusCode: 200,
        setHeader(name: string, value: string) {
            headers.set(name.toLowerCase(), String(value));
        },
        getHeader(name: string) {
            return headers.get(name.toLowerCase());
        },
        writeHead(code: number, extra?: Record<string, string>) {
            this.statusCode = code;
            if (extra) {
                for (const [k, v] of Object.entries(extra)) headers.set(k.toLowerCase(), String(v));
            }
            this.headersSent = true;
            return this;
        },
        end(chunk?: string | Buffer) {
            if (chunk) body += String(chunk);
            this.headersSent = true;
            this.emit('finish');
            return this;
        },
        getBody: () => body,
        getHeaders: () => Object.fromEntries(headers.entries()),
    });
}

function makeEdgeState(pathname: string, method = 'GET', reqHeaders: Record<string, string> = {}): {
    state: HttpRequestState;
    res: ReturnType<typeof mockRes>;
} {
    const res = mockRes();
    const url = new URL(`http://127.0.0.1:8888${pathname}`);
    const state: HttpRequestState = {
        req: { url: pathname, method, headers: { host: '127.0.0.1:8888', ...reqHeaders } } as any,
        res: res as any,
        method,
        requestId: 'req-test-1',
        startedNs: process.hrtime.bigint(),
        routeTemplate: url.pathname,
        url,
        pathname: url.pathname,
    };
    return { state, res };
}

test('composeMiddleware executes in onion order and rejects double next()', async () => {
    const trace: string[] = [];
    const run = composeMiddleware<string[]>(
        [
            async (ctx, next) => {
                ctx.push('a:before');
                await next();
                ctx.push('a:after');
            },
            async (ctx, next) => {
                ctx.push('b:before');
                await next();
                ctx.push('b:after');
            },
        ],
        async (ctx) => {
            ctx.push('terminal');
        },
    );
    await run(trace);
    assert.deepEqual(trace, ['a:before', 'b:before', 'terminal', 'b:after', 'a:after']);

    const bad = composeMiddleware<null>(
        [
            async (_ctx, next) => {
                await next();
                await next();
            },
        ],
        async () => {},
    );
    await assert.rejects(() => bad(null), /multiple times/);
});

test('securityHeadersMiddleware applies baseline headers, X-Request-Id, and optional HSTS', async () => {
    const { state, res } = makeEdgeState('/healthz');
    let nextCalled = false;
    await createSecurityHeadersMiddleware({ hsts: true })(state, async () => {
        nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(res.getHeader('x-request-id'), 'req-test-1');
    assert.equal(res.getHeader('x-content-type-options'), 'nosniff');
    assert.ok(res.getHeader('strict-transport-security')?.includes('max-age='));
});

test('auth-guard and csrf-guard enforce permissions, sign-in, and CSRF tokens', async () => {
    const guest = buildUser(0, 'Guest', 'guest');
    const learner = buildUser(2, 'Learner', 'learner');
    const makeApiCtx = (method: string, path: string, user: any, headers: Record<string, string> = {}): ApiContext =>
        ({
            req: { headers: { host: '127.0.0.1:8888', ...headers } } as any,
            method,
            path,
            session: { sid: 's1', domainId: 'default', csrfToken: 'tok-123', user },
            get user() {
                return user;
            },
        }) as any;

    const viewMw = createViewPermissionMiddleware();
    const postAuthMw = createPostAuthMiddleware();
    const csrfMw = createCsrfGuardMiddleware();

    await viewMw(makeApiCtx('GET', '/problems', guest), async () => {});
    await assert.rejects(
        () => viewMw(makeApiCtx('GET', '/problems', { ...guest, permissions: { ...guest.permissions, view: false } }), async () => {}),
        (err: any) => err?.code === 'PERMISSION_DENIED' && err?.status === 403,
    );

    await assert.rejects(
        () => postAuthMw(makeApiCtx('POST', '/runs', guest), async () => {}),
        (err: any) => err?.code === 'AUTHENTICATION_REQUIRED' && err?.status === 401,
    );
    await postAuthMw(makeApiCtx('POST', '/auth/login', guest), async () => {});
    await postAuthMw(makeApiCtx('POST', '/runs', learner), async () => {});

    await assert.rejects(
        () => csrfMw(makeApiCtx('POST', '/runs', learner, { 'content-type': 'application/json', origin: 'http://evil.example' }), async () => {}),
        (err: any) => err?.status === 403,
    );
    await csrfMw(
        makeApiCtx('POST', '/runs', learner, {
            'content-type': 'application/json',
            origin: 'http://127.0.0.1:8888',
            'x-codenavi-csrf': 'tok-123',
        }),
        async () => {},
    );

    // Every unsafe method is guarded, not only POST: a tokenless PUT/DELETE is
    // refused here, while a tokened PUT passes the guard and reaches routing.
    let guardPassed = false;
    await assert.rejects(
        () => csrfMw(makeApiCtx('PUT', '/runs', learner, { 'content-type': 'application/json', origin: 'http://127.0.0.1:8888' }), async () => {}),
        (err: any) => err?.code === 'CSRF' && err?.status === 403,
    );
    await assert.rejects(
        () => csrfMw(makeApiCtx('DELETE', '/session', learner, { 'content-type': 'application/json', origin: 'http://127.0.0.1:8888' }), async () => {}),
        (err: any) => err?.code === 'CSRF' && err?.status === 403,
    );
    await csrfMw(
        makeApiCtx('PUT', '/runs', learner, {
            'content-type': 'application/json',
            origin: 'http://127.0.0.1:8888',
            'x-codenavi-csrf': 'tok-123',
        }),
        async () => {
            guardPassed = true;
        },
    );
    assert.equal(guardPassed, true, 'a tokened PUT is not refused by the guard');
    await csrfMw(makeApiCtx('GET', '/runs', learner), async () => {});

    // The token compare is constant-time, so a near-miss cannot leak a prefix.
    await assert.rejects(
        () => csrfMw(
            makeApiCtx('POST', '/runs', learner, {
                'content-type': 'application/json',
                origin: 'http://127.0.0.1:8888',
                'x-codenavi-csrf': 'tok-12',
            }),
            async () => {},
        ),
        (err: any) => err?.code === 'CSRF',
    );
});

test('systemController serves /, /healthz, /readyz (healthy/draining/strict), and fail-closed /metrics', async () => {
    let draining = false;
    let capabilities = [{ id: 'sysdesign' }];
    const metrics = new MetricsRegistry(Date.now());
    const controller = createSystemController({
        store: { kind: 'memory', ping: async () => {} },
        service: { listSharedCapabilities: async () => capabilities as any },
        metrics,
        devLocal: false,
        metricsToken: 'secret-metrics',
        startedAtMs: Date.now() - 5000,
        isDraining: () => draining,
    });

    const root = makeEdgeState('/');
    assert.equal(await controller(root.state), true);
    assert.equal(root.res.statusCode, 302);
    assert.equal(root.res.getHeader('location'), '/codenavi');

    const health = makeEdgeState('/healthz');
    assert.equal(await controller(health.state), true);
    assert.equal(health.res.statusCode, 200);
    assert.equal(JSON.parse(health.res.getBody()).capabilities, undefined, 'liveness must not read the capability registry');

    draining = true;
    const readyDraining = makeEdgeState('/readyz');
    assert.equal(await controller(readyDraining.state), true);
    assert.equal(readyDraining.res.statusCode, 503);
    assert.equal(JSON.parse(readyDraining.res.getBody()).error.code, 'SHUTTING_DOWN');

    draining = false;
    capabilities = [];
    const readyStrict = makeEdgeState('/readyz?strict=1');
    assert.equal(await controller(readyStrict.state), true);
    assert.equal(readyStrict.res.statusCode, 503);
    assert.equal(JSON.parse(readyStrict.res.getBody()).error.code, 'CAPABILITIES_EMPTY');

    const metricsDenied = makeEdgeState('/metrics');
    assert.equal(await controller(metricsDenied.state), true);
    assert.equal(metricsDenied.res.statusCode, 401);

    const metricsOk = makeEdgeState('/metrics', 'GET', { authorization: 'Bearer secret-metrics' });
    assert.equal(await controller(metricsOk.state), true);
    assert.equal(metricsOk.res.statusCode, 200);
    assert.ok(metricsOk.res.getBody().includes('codenavi_ready_state'));

    // Canonical explicit system routes mirror legacy edge probes
    const sysHealth = makeEdgeState('/system/health');
    assert.equal(await controller(sysHealth.state), true);
    assert.equal(sysHealth.res.statusCode, 200);
    assert.equal(JSON.parse(sysHealth.res.getBody()).ok, true);

    const sysReady = makeEdgeState('/system/ready?strict=1');
    assert.equal(await controller(sysReady.state), true);
    assert.equal(sysReady.res.statusCode, 503);
    assert.equal(JSON.parse(sysReady.res.getBody()).error.code, 'CAPABILITIES_EMPTY');

    const sysMetrics = makeEdgeState('/system/metrics', 'GET', { authorization: 'Bearer secret-metrics' });
    assert.equal(await controller(sysMetrics.state), true);
    assert.equal(sysMetrics.res.statusCode, 200);
    assert.ok(sysMetrics.res.getBody().includes('codenavi_ready_state'));
});

test('apiRouter serves structured domain-grouped catalog at GET /codenavi/api/v1/system/routes', async () => {
    const router = createApiRouter(
        {
            domainId: 'default',
            devLocal: true,
            service: {} as any,
            auth: {} as any,
            oidc: {} as any,
            rateLimiter: {} as any,
            sessionCookie: () => '',
            oidcRedirectUri: () => '',
            devOutbox: () => ({}),
        },
        [],
    );
    const res = mockRes();
    const url = new URL('http://127.0.0.1:8888/codenavi/api/v1/system/routes');
    const session = { sid: 's1', domainId: 'default', csrfToken: 'tok-123', user: buildUser(0, 'Guest', 'guest') };
    await router(
        { url: url.pathname, method: 'GET', headers: { host: '127.0.0.1:8888' } } as any,
        res as any,
        url,
        session,
        {},
        { requestId: 'req-routes-1' },
    );
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.getBody());
    assert.equal(body.basePath, '/codenavi/api/v1');
    assert.equal(body.version, 'v1');
    assert.equal(body.groups.length, 10);
    assert.deepEqual(
        body.groups.map((g: any) => g.domain),
        ['system', 'identity', 'catalog', 'authoring', 'submission', 'judging', 'contest', 'leaderboard', 'game', 'audit'],
    );
});

test('staticController rejects malformed URIs (400) and path traversal (403)', async () => {
    const frontendDir = resolve(import.meta.dirname, '../../apps/web');
    const controller = createStaticController({
        frontendDir,
        frontendSrcDir: resolve(frontendDir, 'src'),
        frontendDistDir: resolve(frontendDir, 'dist'),
        devLocal: true,
        secureCookies: false,
    });

    const malformed = makeEdgeState('/codenavi/src/%E0%A4%A');
    assert.equal(await controller(malformed.state), true);
    assert.equal(malformed.res.statusCode, 400);

    const traversal = makeEdgeState('/codenavi/src/..%2F..%2F..%2Fpackage.json');
    assert.equal(await controller(traversal.state), true);
    assert.equal(traversal.res.statusCode, 403);

    const unmatched = makeEdgeState('/unknown-path');
    assert.equal(await controller(unmatched.state), false);

    // A real module still serves through the realpath check.
    const asset = makeEdgeState('/codenavi/src/domain/server-time.mjs');
    assert.equal(await controller(asset.state), true);
    assert.equal(asset.res.statusCode, 200);
    assert.match(asset.res.getHeaders()['content-type'] || '', /javascript/, 'modules keep their MIME type');
});

test('staticController refuses a link that resolves outside the served root', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'codenavi-static-'));
    const srcDir = join(dir, 'src');
    const outsideDir = join(dir, 'outside');
    await mkdir(srcDir);
    await mkdir(outsideDir);
    await writeFile(join(outsideDir, 'secret.txt'), 'outside the root', 'utf8');
    await writeFile(join(srcDir, 'ok.mjs'), 'export default 1;\n', 'utf8');
    try {
        // A junction works without the symlink privilege on Windows; POSIX uses a dir link.
        await symlink(outsideDir, join(srcDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error: any) {
        await rm(dir, { recursive: true, force: true });
        t.skip(`links are not permitted in this environment: ${error?.code ?? error?.message}`);
        return;
    }
    try {
        const controller = createStaticController({
            frontendDir: dir,
            frontendSrcDir: srcDir,
            frontendDistDir: join(dir, 'dist'),
            devLocal: true,
            secureCookies: false,
        });

        const viaLink = makeEdgeState('/codenavi/src/linked/secret.txt');
        assert.equal(await controller(viaLink.state), true);
        assert.equal(viaLink.res.statusCode, 403, 'the real path is outside the root, so it is forbidden');
        assert.equal(viaLink.res.getBody().includes('outside the root'), false, 'no outside byte is served');

        const direct = makeEdgeState('/codenavi/src/ok.mjs');
        assert.equal(await controller(direct.state), true);
        assert.equal(direct.res.statusCode, 200, 'a file inside the root still serves');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('staticController serves the internal design-system page at its own URL only', async () => {
    const frontendDir = resolve(import.meta.dirname, '../../apps/web');
    const controller = createStaticController({
        frontendDir,
        frontendSrcDir: resolve(frontendDir, 'src'),
        frontendDistDir: resolve(frontendDir, 'dist'),
        devLocal: true,
        secureCookies: false,
    });

    for (const pathname of ['/codenavi/design-system', '/codenavi/design-system.html']) {
        const page = makeEdgeState(pathname);
        assert.equal(await controller(page.state), true, `${pathname} is handled by the static controller`);
        assert.equal(page.res.statusCode, 200, `${pathname} serves the page`);
        assert.match(page.res.getHeaders()['content-type'] || '', /text\/html/, `${pathname} is html`);
        assert.match(page.res.getBody(), /id="ds-gallery"/, `${pathname} serves the sample gallery, not the SPA entry`);
        assert.match(page.res.getBody(), /name="robots" content="noindex, nofollow"/, 'the page stays out of search indexes');
    }

    // The SPA entry is not served under the sample page's path.
    const nested = makeEdgeState('/codenavi/design-system/src/../index.html');
    assert.equal(await controller(nested.state), false, 'no nested path escapes the fixed page map');

    // Outside devLocal, the internal design-system sample page is not served.
    const prodController = createStaticController({
        frontendDir,
        frontendSrcDir: resolve(frontendDir, 'src'),
        frontendDistDir: resolve(frontendDir, 'dist'),
        devLocal: false,
        secureCookies: true,
    });
    for (const pathname of ['/codenavi/design-system', '/codenavi/design-system.html']) {
        const page = makeEdgeState(pathname);
        assert.equal(await prodController(page.state), false, `${pathname} is gated behind devLocal`);
    }
});

test('httpErrorHandlerMiddleware catches uncaught errors and returns sanitized 500 JSON', async () => {
    const metrics = new MetricsRegistry(Date.now());
    const logger = createNoopLogger();
    const { state, res } = makeEdgeState('/codenavi/boom');
    await createHttpErrorHandlerMiddleware({ metrics, logger })(state, async () => {
        throw new Error('sensitive internal message');
    });
    assert.equal(res.statusCode, 500);
    const body = JSON.parse(res.getBody());
    assert.equal(body.error.code, 'INTERNAL_ERROR');
    assert.equal(body.error.requestId, 'req-test-1');
    assert.equal(res.getBody().includes('sensitive'), false);
});

test('readJsonBody rejects a JSON null body as INVALID_JSON instead of surfacing a controller TypeError', async () => {
    const { readJsonBody } = await import('../../apps/api/src/platform/http/request.ts');
    for (const raw of ['null', '[]', '"hello"', '123', 'true']) {
        const req = Readable.from([Buffer.from(raw)]) as any;
        await assert.rejects(
            readJsonBody(req, 4096),
            (error: any) => /INVALID_JSON/.test(`${error?.code || ''} ${error?.message || error}`),
            `non-object JSON body ${raw} must be a 400 INVALID_JSON, never a 500`,
        );
    }
});

test('createPostAuthMiddleware rejects unauthenticated PUT and DELETE methods', async () => {
    const guard = createPostAuthMiddleware();
    const guest = buildUser(0, 'Guest', 'guest');
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
        let calledNext = false;
        const ctx = {
            method,
            path: '/problems/1',
            session: { user: guest, csrfToken: 't', sid: 's', domainId: 'default' },
        } as unknown as ApiContext;
        await assert.rejects(
            guard(ctx, async () => { calledNext = true; }),
            (error: any) => error?.code === 'AUTHENTICATION_REQUIRED' && error?.status === 401,
            `${method} must require sign-in`,
        );
        assert.equal(calledNext, false);
    }
});
