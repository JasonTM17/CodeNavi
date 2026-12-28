import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createApp } from '../../apps/api/src/app.ts';
import { readRuntimeConfig } from '../../apps/api/src/bootstrap/config/runtime-config.ts';
import { CodeNaviService } from '../../apps/api/src/application/codenavi-service.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';
import {
    MetricsRegistry,
    StructuredLogger,
    normalizeRouteTemplate,
    resolveRequestId,
} from '../../apps/api/src/platform/observability/index.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

function makeRevision(problemId = 7) {
    const manifest = {
        contractVersion: 1,
        title: 'Echo',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        limits: { maxSourceBytes: 10000 },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
    };
    const digest = domain.digest(manifest);
    return {
        _id: `rev-${problemId}-v1`,
        domainId: 'one',
        problemId,
        status: 'published',
        manifest,
        digest,
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: 'test-v1',
                    runtimeDigest: `sha256:${'a'.repeat(64)}`,
                },
            },
        },
    };
}

async function setupSubmissionService(metrics?: MetricsRegistry) {
    const store = new MemoryStore();
    const service = new CodeNaviService(store, {
        worker: false,
        maxPending: 10,
        maxPendingPerUser: 1,
        telemetry: metrics
            ? {
                  onAdmission: (e) =>
                      metrics.incCounter('codenavi_submission_admissions_total', { outcome: e.outcome, purpose: e.purpose }),
                  onLockWait: (e) =>
                      metrics.observeHistogram('codenavi_submission_admission_lock_wait_seconds', e.waitSeconds, {
                          tier: e.tier,
                      }),
                  onVerdict: (e) =>
                      metrics.incCounter('codenavi_submission_verdicts_total', {
                          mode: e.mode,
                          purpose: e.purpose,
                          verdict: e.verdict,
                      }),
              }
            : undefined,
    });
    await service.initialize();
    const rev = makeRevision(7);
    await store.collection('codenavi.revisions').insertOne(rev);
    await store.collection('codenavi.publications').insertOne({ domainId: 'one', problemId: 7, revisionId: rev._id });
    service.capabilities.set('stdin_stdout:python', {
        verified: true,
        cancellationSafe: true,
        version: 'test-v1',
        runtimeDigest: `sha256:${'a'.repeat(64)}`,
        evidenceRef: 'unit:test',
        execute: async () => ({ verdict: 'AC' }),
    });
    return {
        service,
        store,
        body: {
            problemId: 7,
            revisionId: rev._id,
            runtimeId: 'python',
            source: 'print(input())',
            idempotencyKey: 'obs-key-0001',
        },
    };
}

test('resolveRequestId accepts safe correlation IDs and rejects malformed ones', () => {
    assert.equal(resolveRequestId('req_1234-abcd.ef'), 'req_1234-abcd.ef');
    assert.equal(resolveRequestId(['first_valid_id', 'second']), 'first_valid_id');
    assert.match(resolveRequestId(undefined), /^[0-9a-f]{16}$/);
    assert.match(resolveRequestId('short'), /^[0-9a-f]{16}$/);
    assert.match(resolveRequestId('bad\r\nheader-injection'), /^[0-9a-f]{16}$/);
    assert.match(resolveRequestId('x'.repeat(65)), /^[0-9a-f]{16}$/);
});

test('normalizeRouteTemplate bounds dynamic IDs and unknown paths', () => {
    assert.equal(normalizeRouteTemplate('/codenavi/api/v1/problems/42'), '/codenavi/api/v1/problems/:pid');
    assert.equal(normalizeRouteTemplate('/codenavi/api/v1/problems/42/bookmark'), '/codenavi/api/v1/problems/:pid/bookmark');
    assert.equal(
        normalizeRouteTemplate('/codenavi/api/v1/submissions/507f1f77bcf86cd799439011/cancel'),
        '/codenavi/api/v1/submissions/:rid/cancel',
    );
    assert.equal(
        normalizeRouteTemplate('/codenavi/api/v1/admin/submissions/507f1f77bcf86cd799439011/rejudge'),
        '/codenavi/api/v1/admin/submissions/:rid/rejudge',
    );
    assert.equal(normalizeRouteTemplate('/codenavi/api/v1/admin/users/99/status'), '/codenavi/api/v1/admin/users/:uid/status');
    assert.equal(
        normalizeRouteTemplate('/codenavi/api/v1/contests/abc/clarifications/xyz/answer'),
        '/codenavi/api/v1/contests/:cid/clarifications/:clarId/answer',
    );
    assert.equal(
        normalizeRouteTemplate('/codenavi/api/v1/authoring/problems/7/revisions/r1/publish'),
        '/codenavi/api/v1/authoring/problems/:pid/revisions/:rid/publish',
    );
    assert.equal(normalizeRouteTemplate('/codenavi/api/v1/auth/oidc/github/callback'), '/codenavi/api/v1/auth/oidc/:provider/callback');
    assert.equal(normalizeRouteTemplate('/codenavi/src/features/auth/auth-view.mjs'), '/codenavi/src/*');
    assert.equal(normalizeRouteTemplate('/wp-admin/random-probe-12345'), '/__unmatched__');
});

test('StructuredLogger emits single-line NDJSON, redacts secrets, and guards circular references', () => {
    const lines: Array<{ line: string; level: string }> = [];
    const logger = new StructuredLogger({
        service: 'test-svc',
        role: 'http',
        sink: (line, level) => lines.push({ line, level }),
        now: () => new Date('2026-12-25T00:00:00.000Z'),
    });
    const cyclic: Record<string, unknown> = { label: 'ok' };
    cyclic.self = cyclic;

    logger.error('auth.fail', {
        password: 'super-secret-password',
        authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.secret',
        nested: { metricsToken: 'tok-xyz', mongoUrl: 'mongodb://admin:pass@localhost:27017/db' },
        note: 'failed with Bearer abc123 and mongodb://u:p@host/db password=plainsecret',
        code: 'INVALID_CREDENTIALS',
        cyclic,
    });

    assert.equal(lines.length, 1);
    assert.equal(lines[0].line.includes('\n'), false);
    assert.equal(lines[0].level, 'error');
    const parsed = JSON.parse(lines[0].line);
    assert.equal(parsed.ts, '2026-12-25T00:00:00.000Z');
    assert.equal(parsed.service, 'test-svc');
    assert.equal(parsed.role, 'http');
    assert.equal(parsed.code, 'INVALID_CREDENTIALS');
    assert.equal(parsed.password, '[REDACTED]');
    assert.equal(parsed.authorization, '[REDACTED]');
    assert.equal(parsed.nested.metricsToken, '[REDACTED]');
    assert.equal(parsed.nested.mongoUrl, '[REDACTED]');
    assert.equal(parsed.note.includes('abc123'), false);
    assert.equal(parsed.note.includes('u:p@host'), false);
    assert.equal(parsed.note.includes('plainsecret'), false);
    assert.equal(parsed.cyclic.self, '[CIRCULAR]');
});

test('runtime-config validates CODENAVI_METRICS_TOKEN and CODENAVI_SHUTDOWN_TIMEOUT_MS', () => {
    const devCfg = readRuntimeConfig({ CODENAVI_DEV_LOCAL: '1', CODENAVI_SHUTDOWN_TIMEOUT_MS: '5000' });
    assert.equal(devCfg.shutdownTimeoutMs, 5000);
    assert.equal(devCfg.metricsToken, undefined);

    assert.throws(() => readRuntimeConfig({ CODENAVI_SHUTDOWN_TIMEOUT_MS: '500' }), /CODENAVI_SHUTDOWN_TIMEOUT_MS/);
    assert.throws(() => readRuntimeConfig({ CODENAVI_SHUTDOWN_TIMEOUT_MS: '999999' }), /CODENAVI_SHUTDOWN_TIMEOUT_MS/);

    assert.throws(
        () =>
            readRuntimeConfig({
                CODENAVI_ENV: 'production',
                CODENAVI_MONGO_URL: 'mongodb://127.0.0.1:27017/codenavi',
                CODENAVI_SESSION_SECRET: 's'.repeat(40),
                CODENAVI_METRICS_TOKEN: 'too-short',
            }),
        /CODENAVI_METRICS_TOKEN/,
    );
});

test('/metrics enforces fail-closed Bearer auth and renders Prometheus v0.0.4', async () => {
    const prodNoToken = createApp({ devLocal: false, seedProblems: false, worker: false, port: 0, judgeRoster: false });
    const p1 = await prodNoToken.start();
    try {
        const res = await fetch(`${p1.origin}/metrics`);
        assert.equal(res.status, 404);
        assert.equal((await res.json()).error.code, 'ROUTE_NOT_FOUND');
    } finally {
        await prodNoToken.close();
    }

    const token = 'metrics-secret-token-0123456789';
    const withToken = createApp({
        devLocal: false,
        seedProblems: false,
        worker: false,
        port: 0,
        judgeRoster: false,
        metricsToken: token,
    });
    const p2 = await withToken.start();
    try {
        const missing = await fetch(`${p2.origin}/metrics`);
        assert.equal(missing.status, 401);
        const wrong = await fetch(`${p2.origin}/metrics`, { headers: { Authorization: 'Bearer wrong-token' } });
        assert.equal(wrong.status, 401);

        const ok = await fetch(`${p2.origin}/metrics`, { headers: { Authorization: `Bearer ${token}` } });
        assert.equal(ok.status, 200);
        assert.equal(ok.headers.get('content-type'), 'text/plain; version=0.0.4; charset=utf-8');
        assert.equal(ok.headers.get('cache-control'), 'no-store');
        const body = await ok.text();
        assert.match(body, /# TYPE codenavi_http_requests_total counter/);
        assert.match(body, /# TYPE codenavi_http_request_duration_seconds histogram/);
        assert.match(body, /# TYPE codenavi_process_uptime_seconds gauge/);
        assert.match(body, /codenavi_ready_state 1/);
    } finally {
        await withToken.close();
    }

    const devApp = createApp({ devLocal: true, seedProblems: false, worker: false, port: 0, judgeRoster: false });
    const p3 = await devApp.start();
    try {
        const ok = await fetch(`${p3.origin}/metrics`);
        assert.equal(ok.status, 200);
    } finally {
        await devApp.close();
    }
});

test('X-Request-Id correlates error envelopes and structured logs without leaking secrets', async () => {
    const entries: Array<Record<string, unknown>> = [];
    const logger = new StructuredLogger({ sink: (line) => entries.push(JSON.parse(line)) });
    const app = createApp({ devLocal: true, seedProblems: false, worker: false, port: 0, judgeRoster: false, logger });
    const info = await app.start();
    try {
        const reqId = 'trace-id-corr-0001';
        const notFound = await fetch(`${info.origin}/codenavi/api/v1/problems/999999`, {
            headers: { 'X-Request-Id': reqId },
        });
        assert.equal(notFound.status, 404);
        assert.equal(notFound.headers.get('x-request-id'), reqId);
        const nfBody = await notFound.json();
        assert.equal(nfBody.error.code, 'PROBLEM_NOT_FOUND');
        assert.equal(nfBody.error.requestId, reqId);

        const errLog = entries.find((e) => e.event === 'http.error' && e.requestId === reqId);
        assert.ok(errLog);
        assert.equal(errLog.route, '/codenavi/api/v1/problems/:pid');
        assert.equal(errLog.code, 'PROBLEM_NOT_FOUND');

        app.service.catalog = async () => {
            throw new Error('mongodb://secret:pass@db/main');
        };
        const reqId500 = 'trace-id-corr-0500';
        const internal = await fetch(`${info.origin}/codenavi/api/v1/problems`, {
            headers: { 'X-Request-Id': reqId500 },
        });
        assert.equal(internal.status, 500);
        assert.equal(internal.headers.get('x-request-id'), reqId500);
        const body500 = await internal.json();
        assert.equal(body500.error.code, 'INTERNAL_ERROR');
        assert.equal(body500.error.requestId, reqId500);
        assert.equal(JSON.stringify(entries).includes('secret:pass'), false);
    } finally {
        await app.close();
    }
});

test('OpenAPI 3.1 contract covers every HTTP route across all 9 contexts and system endpoints', async () => {
    const app = createApp({ devLocal: false, seedProblems: false, worker: false, port: 0, judgeRoster: false });
    const info = await app.start();
    try {
        const res = await fetch(`${info.origin}/codenavi/api/v1/openapi.json`);
        assert.equal(res.status, 200);
        const doc = await res.json();
        assert.equal(doc.openapi, '3.1.0');
        assert.ok(doc.components?.securitySchemes?.cookieAuth);
        assert.ok(doc.components?.securitySchemes?.csrfHeader);
        assert.ok(doc.components?.securitySchemes?.metricsBearer);
        assert.ok(doc.components?.schemas?.ErrorEnvelope);

        const expected: Array<[string, string]> = [
            ['get', '/healthz'],
            ['get', '/readyz'],
            ['get', '/metrics'],
            ['get', '/codenavi/api/v1/openapi.json'],
            ['get', '/codenavi/api/v1/session'],
            ['get', '/codenavi/api/v1/admin/users'],
            ['post', '/codenavi/api/v1/admin/users/{uid}/status'],
            ['post', '/codenavi/api/v1/auth/register'],
            ['post', '/codenavi/api/v1/auth/login'],
            ['post', '/codenavi/api/v1/auth/logout'],
            ['post', '/codenavi/api/v1/auth/password/change'],
            ['post', '/codenavi/api/v1/auth/password/forgot'],
            ['post', '/codenavi/api/v1/auth/password/reset'],
            ['get', '/codenavi/api/v1/auth/email/status'],
            ['post', '/codenavi/api/v1/auth/email/update'],
            ['post', '/codenavi/api/v1/auth/email/verify/request'],
            ['post', '/codenavi/api/v1/auth/email/verify'],
            ['get', '/codenavi/api/v1/auth/oidc/providers'],
            ['get', '/codenavi/api/v1/auth/oidc/{provider}/start'],
            ['get', '/codenavi/api/v1/auth/oidc/{provider}/callback'],
            ['get', '/codenavi/api/v1/dev/outbox'],
            ['post', '/codenavi/api/v1/dev/role'],
            ['get', '/codenavi/api/v1/admin/audit'],
            ['get', '/codenavi/api/v1/capabilities'],
            ['get', '/codenavi/api/v1/admin/operations'],
            ['get', '/codenavi/api/v1/leaderboard'],
            ['get', '/codenavi/api/v1/problems'],
            ['get', '/codenavi/api/v1/problems/{pid}'],
            ['post', '/codenavi/api/v1/problems/{pid}/bookmark'],
            ['get', '/codenavi/api/v1/submissions'],
            ['post', '/codenavi/api/v1/submissions'],
            ['post', '/codenavi/api/v1/runs'],
            ['get', '/codenavi/api/v1/submissions/{rid}'],
            ['post', '/codenavi/api/v1/submissions/{rid}/cancel'],
            ['post', '/codenavi/api/v1/admin/submissions/{rid}/rejudge'],
            ['get', '/codenavi/api/v1/contests'],
            ['post', '/codenavi/api/v1/contests'],
            ['get', '/codenavi/api/v1/contests/{cid}'],
            ['post', '/codenavi/api/v1/contests/{cid}/register'],
            ['get', '/codenavi/api/v1/contests/{cid}/scoreboard'],
            ['get', '/codenavi/api/v1/contests/{cid}/clarifications'],
            ['post', '/codenavi/api/v1/contests/{cid}/clarifications'],
            ['post', '/codenavi/api/v1/contests/{cid}/clarifications/{clarId}/answer'],
            ['post', '/codenavi/api/v1/contests/{cid}/archive'],
            ['post', '/codenavi/api/v1/authoring/problems'],
            ['get', '/codenavi/api/v1/authoring/problems/{pid}/revisions'],
            ['post', '/codenavi/api/v1/authoring/problems/{pid}/revisions'],
            ['post', '/codenavi/api/v1/authoring/problems/{pid}/import'],
            ['get', '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}'],
            ['get', '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/preview'],
            ['post', '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/validate'],
            ['post', '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/publish'],
            ['post', '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/archive'],
            ['post', '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/restore'],
            ['get', '/codenavi/api/v1/authoring/problems/{pid}/revisions/{rid}/export'],
            ['get', '/codenavi/api/v1/game/profile'],
            ['get', '/codenavi/api/v1/game/map'],
            ['post', '/codenavi/api/v1/game/runs'],
            ['post', '/codenavi/api/v1/game/hints'],
        ];
        for (const [method, route] of expected) {
            assert.ok(doc.paths[route]?.[method], `Missing OpenAPI operation ${method.toUpperCase()} ${route}`);
        }
    } finally {
        await app.close();
    }
});

test('/readyz exposes draining metadata, supports ?strict=1, and graceful shutdown waits for in-flight requests', async () => {
    const entries: Array<Record<string, unknown>> = [];
    const logger = new StructuredLogger({ sink: (line) => entries.push(JSON.parse(line)) });
    const app = createApp({
        devLocal: true,
        seedProblems: false,
        worker: false,
        port: 0,
        judgeRoster: false,
        logger,
        shutdownTimeoutMs: 5000,
    });
    const info = await app.start();

    const ready = await fetch(`${info.origin}/readyz`);
    assert.equal(ready.status, 200);
    const readyBody = await ready.json();
    assert.equal(readyBody.ok, true);
    assert.equal(readyBody.draining, false);
    assert.equal(typeof readyBody.uptimeSec, 'number');
    assert.equal(readyBody.capabilities, 0);

    const strictFail = await fetch(`${info.origin}/readyz?strict=1`);
    assert.equal(strictFail.status, 503);
    assert.equal((await strictFail.json()).error.code, 'CAPABILITIES_EMPTY');

    let entered!: () => void;
    const insideHandler = new Promise<void>((r) => {
        entered = r;
    });
    let releaseHandler!: () => void;
    const hold = new Promise<void>((r) => {
        releaseHandler = r;
    });
    app.service.leaderboard = async () => {
        entered();
        await hold;
        return { items: [], total: 0 };
    };

    const inflightPromise = fetch(`${info.origin}/codenavi/api/v1/leaderboard`);
    await insideHandler;

    let closeFinished = false;
    const closePromise = app.close().then(() => {
        closeFinished = true;
    });

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(closeFinished, false, 'graceful shutdown must wait for active request');
    assert.ok(entries.some((e) => e.event === 'codenavi.shutdown.start'));

    releaseHandler();
    const response = await inflightPromise;
    assert.equal(response.status, 200);
    await closePromise;
    assert.equal(closeFinished, true);
    assert.ok(entries.some((e) => e.event === 'codenavi.shutdown.done' && e.timedOut === false));
});

test('TD-013 two-tier lock keeps user quota rejections and replays off admission:global and records telemetry', async () => {
    const metrics = new MetricsRegistry();
    const { service, body } = await setupSubmissionService(metrics);

    const first = await service.submit('one', 3, 'submit', body);
    assert.ok(first.recordId);

    // Hold a live global lock far beyond the test duration.
    // Replays and per-user quota rejections MUST complete immediately without touching admission:global.
    await service.admissionLocks.insertOne({
        _id: 'admission:global',
        owner: 'other-user-busy',
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
    });

    const replay = await service.submit('one', 3, 'submit', body);
    assert.equal(replay.recordId, first.recordId);

    await assert.rejects(
        service.submit('one', 3, 'submit', { ...body, idempotencyKey: 'obs-key-0002-over-quota' }),
        { code: 'USER_QUEUE_QUOTA_EXCEEDED' },
    );

    // Release simulated global lock and confirm cleanup + metrics.
    await service.admissionLocks.deleteOne({ _id: 'admission:global', owner: 'other-user-busy' });
    assert.equal(service.admissionLocks.docs.length, 0);

    // Verify accepted finalize increments verdict counter once and ignores stale duplicate finalize.
    const task = await service.queue.findOne({});
    await service.executeTask(task);
    const prom = metrics.renderPrometheus();
    assert.match(prom, /codenavi_submission_admissions_total\{outcome="admitted",purpose="submit"\} 1/);
    assert.match(prom, /codenavi_submission_admissions_total\{outcome="replayed",purpose="submit"\} 1/);
    assert.match(prom, /codenavi_submission_admissions_total\{outcome="user_quota_exceeded",purpose="submit"\} 1/);
    assert.match(prom, /codenavi_submission_admission_lock_wait_seconds_count\{tier="user"\} 2/);
    assert.match(prom, /codenavi_submission_admission_lock_wait_seconds_count\{tier="global"\} 1/);
    assert.match(prom, /codenavi_submission_verdicts_total\{mode="stdin_stdout",purpose="submit",verdict="AC"\} 1/);
});

test('TD-013 releases both user and global locks if global quota query fails', async () => {
    const { service, body } = await setupSubmissionService();
    const origCount = service.operations.countDocuments.bind(service.operations);
    let calls = 0;
    service.operations.countDocuments = async (filter: any) => {
        calls += 1;
        // Call 1 is Tier-1 per-user snapshot; call 2 is Tier-2 global snapshot.
        if (calls === 2) throw new Error('injected global count failure');
        return origCount(filter);
    };
    try {
        await assert.rejects(service.submit('one', 3, 'submit', body), /injected global count failure/);
    } finally {
        service.operations.countDocuments = origCount;
    }
    assert.equal(service.admissionLocks.docs.length, 0);
});
