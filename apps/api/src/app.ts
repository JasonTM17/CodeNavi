import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { resolve, sep } from 'node:path';
import { buildUser, type AuthUser } from './domain/constants.ts';
import { MemoryStore, type Store } from './platform/store.ts';
import { CodeNaviService } from './application/codenavi-service.ts';
import { AuthService } from './contexts/identity/service/auth-service.ts';
import { registerJudgeRoster } from './bootstrap/judge/judge-runtime.ts';
import type { AlgorithmPluginConfig } from './executors/algorithm-executor.ts';
import type { PatternPluginConfig } from './executors/pattern-executor.ts';
import type { SqlConfig } from './executors/sql-executor.ts';
import { ROSTER_GRACE_MS, seedDevCatalog } from './bootstrap/content/problem-seeder.ts';
import { parseCookies } from './platform/http/request.ts';
import { sendJson, serveStaticFile, staticSecurityHeaders } from './platform/http/response.ts';
import {
    MetricsRegistry,
    StructuredLogger,
    createNoopLogger,
    normalizeRouteTemplate,
    resolveRequestId,
    sanitizeMetricCode,
    verifyMetricsAuth,
} from './platform/observability/index.ts';
import { MongoSlidingRateLimiter, RATE_LIMIT_COLLECTION, SlidingRateLimiter } from './platform/http/rate-limit.ts';
import { OidcService, type OidcProviderConfig } from './contexts/identity/service/oidc-service.ts';
import { API_BASE_PATH, createApiRouter, type ApiSession } from './transport/api-context.ts';
import { createSessionCookie } from './contexts/identity/controller/cookie.ts';
import { handleIdentityApi } from './contexts/identity/http.ts';
import { handleAuditApi } from './contexts/audit/http.ts';
import { handleJudgingApi } from './contexts/judging/http.ts';
import { handleLeaderboardApi } from './contexts/leaderboard/http.ts';
import { handleContestHttpApi } from './contexts/contest/http.ts';
import { handleCatalogApi } from './contexts/catalog/http.ts';
import { handleSubmissionApi } from './contexts/submission/http.ts';
import { handleAuthoringApi } from './contexts/authoring/http.ts';
import { handleGameApi } from './contexts/game/http.ts';

export interface AppOptions {
    store?: Store;
    host?: string;
    port?: number;
    domainId?: string;
    devLocal?: boolean;
    passwordResetDelivery?: ((domainId: string, username: string, email: string | null, token: string) => Promise<void>) | null;
    emailVerificationDelivery?: ((domainId: string, username: string, email: string, token: string) => Promise<void>) | null;
    oidcProviders?: Record<string, OidcProviderConfig>;
    publicBaseUrl?: string;
    secureCookies?: boolean;
    sessionSecret?: string;
    bootstrapAdminPassword?: string;
    seedProblems?: boolean;
    worker?: boolean;
    // Only a process that dispatches may advertise an executor: the shared registry is what the
    // admission path trusts, and a capability nobody claims strands accepted work in the queue.
    judgeRoster?: boolean;
    concurrency?: number;
    leaseMs?: number;
    maxPending?: number;
    maxPendingPerUser?: number;
    rootDir?: string;
    frontendDir?: string;
    problemsDir?: string;
    /** Generated campaign manifest path, defaults to `content/game/campaign.json`. */
    campaignFile?: string;
    goJudge?: AlgorithmPluginConfig;
    patternJudge?: PatternPluginConfig;
    sql?: SqlConfig;
    authenticate?: (req: IncomingMessage) => Promise<AuthUser | null> | AuthUser | null;
    logger?: StructuredLogger;
    metrics?: MetricsRegistry;
    metricsToken?: string;
    shutdownTimeoutMs?: number;
}

// Re-exported so the transport extraction stays backwards compatible with the
// established `app.ts` import path used by the hardening tests.
export { SlidingRateLimiter } from './platform/http/rate-limit.ts';
export type { ApiRouteHandler, ApiContext } from './transport/api-context.ts';

/**
 * Mount order is the API surface declaration: one entry per bounded context.
 * Adding a service later means removing one entry here and pointing the client
 * at that service's own edge; no context code moves.
 */
const API_ROUTES = [
    handleIdentityApi,
    handleAuditApi,
    handleJudgingApi,
    handleLeaderboardApi,
    handleContestHttpApi,
    handleCatalogApi,
    handleSubmissionApi,
    handleAuthoringApi,
    handleGameApi,
];

const SPA_ROUTES: RegExp[] = [
    /^\/codenavi$/,
    /^\/codenavi\/$/,
    /^\/codenavi\/problems\/\d+$/,
    /^\/codenavi\/contests$/,
    /^\/codenavi\/contests\/$/,
    /^\/codenavi\/contests\/[a-f0-9-]{36}$/,
    /^\/codenavi\/leaderboard$/,
    /^\/codenavi\/author$/,
    /^\/codenavi\/history$/,
    /^\/codenavi\/account$/,
    /^\/codenavi\/game$/,
    /^\/codenavi\/game\/level\/\d+$/,
];

export function createApp(options: AppOptions = {}) {
    const devLocal = options.devLocal ?? process.env.CODENAVI_DEV_LOCAL === '1';
    const domainId = options.domainId || 'default';
    const rootDir = options.rootDir || resolve(import.meta.dirname, '../../..');
    const frontendDir = options.frontendDir || resolve(rootDir, 'apps/web');
    const frontendSrcDir = resolve(frontendDir, 'src');
    const problemsDir = options.problemsDir || resolve(rootDir, 'content/problems');

    const store = options.store || new MemoryStore();
    const ownsStore = !options.store;
    const startedAtMs = Date.now();
    const logger = options.logger || createNoopLogger();
    const metrics = options.metrics || new MetricsRegistry(startedAtMs);
    const metricsToken = options.metricsToken ?? (process.env.CODENAVI_METRICS_TOKEN || undefined);
    const shutdownTimeoutMs = Math.max(1000, Math.min(60000, options.shutdownTimeoutMs ?? 10000));
    let draining = false;
    let inflightRequests = 0;
    let closingPromise: Promise<void> | null = null;
    const drainWaiters = new Set<() => void>();
    const notifyIfDrained = () => {
        if (inflightRequests === 0) {
            for (const wake of drainWaiters) wake();
            drainWaiters.clear();
        }
    };

    const service = new CodeNaviService(store, {
        worker: options.worker ?? true,
        concurrency: options.concurrency ?? 2,
        leaseMs: options.leaseMs ?? 30000,
        maxPending: options.maxPending ?? 1000,
        maxPendingPerUser: options.maxPendingPerUser ?? 10,
        problemsDir,
        campaignFile: options.campaignFile || resolve(rootDir, 'content/game/campaign.json'),
        telemetry: {
            onAdmission: (event) => {
                metrics.incCounter('codenavi_submission_admissions_total', {
                    outcome: event.outcome,
                    purpose: event.purpose,
                });
            },
            onLockWait: (event) => {
                metrics.observeHistogram('codenavi_submission_admission_lock_wait_seconds', event.waitSeconds, {
                    tier: event.tier,
                });
            },
            onVerdict: (event) => {
                metrics.incCounter('codenavi_submission_verdicts_total', {
                    mode: event.mode,
                    purpose: event.purpose,
                    verdict: event.verdict,
                });
            },
        },
    });

    const devResetOutbox: Array<{ username: string; token: string }> = [];
    const resetDelivery =
        options.passwordResetDelivery ||
        (devLocal
            ? async (_d: string, username: string, _e: string | null, token: string) => {
                  devResetOutbox.push({ username, token });
                  if (devResetOutbox.length > 50) devResetOutbox.shift();
              }
            : null);
    const devEmailOutbox: Array<{ username: string; email: string; token: string }> = [];
    const oidc = new OidcService(store, options.oidcProviders || {}, options.sessionSecret || '');
    const oidcRedirectUri = (providerKey: string, host?: string) => {
        const suffix = `${API_BASE_PATH}/auth/oidc/${providerKey}/callback`;
        const publicBaseUrl = options.publicBaseUrl;
        if (typeof publicBaseUrl === 'string' && /^https?:\/\/[a-zA-Z0-9.:-]+/.test(publicBaseUrl)) {
            return `${publicBaseUrl.replace(/\/+$/, '')}${suffix}`;
        }
        return `http://${host}${suffix}`;
    };
    const auth = new AuthService(store, options.sessionSecret, resetDelivery);
    auth.setEmailDelivery(
        options.emailVerificationDelivery ||
            (devLocal
                ? async (_d: string, username: string, email: string, token: string) => {
                      devEmailOutbox.push({ username, email, token });
                      if (devEmailOutbox.length > 50) devEmailOutbox.shift();
                  }
                : null),
    );
    // One limiter contract, two backends: the Mongo-backed limiter is what makes
    // the budget joint across processes, so the http and worker roles cannot
    // over-admit between them.
    const rateLimiter =
        store.kind === 'mongo' ? new MongoSlidingRateLimiter(store.collection(RATE_LIMIT_COLLECTION)) : new SlidingRateLimiter();
    if (store.kind === 'mongo') {
        // Best-effort TTL index so idle rate-limit keys are reaped; correctness never
        // depends on TTL timing because window filtering happens inside the pipeline.
        store
            .collection(RATE_LIMIT_COLLECTION)
            .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
            .catch(() => {});
    }
    const sessionCookie = createSessionCookie(!!options.secureCookies);
    const cleanups: Array<() => Promise<void> | void> = [];

    async function getOrCreateSession(req: IncomingMessage): Promise<{ session: ApiSession; isNew: boolean }> {
        const cookies = parseCookies(req.headers.cookie);
        const sid = cookies.codenavi_sid;
        if (sid) {
            const existing = await auth.resolveSession(domainId, sid, devLocal);
            if (existing) {
                const state: ApiSession = {
                    sid: existing.sid,
                    domainId,
                    csrfToken: existing.csrfToken,
                    user: existing.user,
                };
                return { session: state, isNew: false };
            }
        }
        await rateLimiter.check(`session-create:${req.socket.remoteAddress || 'unknown'}`, 60, 30);
        const user = devLocal ? buildUser(1, 'Dev Engineer', 'admin') : buildUser(0, 'Guest', 'guest');
        const created = await auth.createSession(domainId, user, { devUser: devLocal && user.id !== 0 });
        const state: ApiSession = { sid: created.sid, domainId, csrfToken: created.csrfToken, user };
        return { session: state, isNew: true };
    }

    async function resolveSession(req: IncomingMessage): Promise<{ session: ApiSession; baseHeaders: Record<string, string> }> {
        const { session, isNew } = await getOrCreateSession(req);
        if (options.authenticate) {
            const authenticated = await options.authenticate(req);
            if (authenticated) session.user = authenticated;
        }
        if (session.user.id) await service.touchUser(session.domainId, session.user);
        const baseHeaders = isNew ? { 'Set-Cookie': sessionCookie(session.sid) } : {};
        return { session, baseHeaders };
    }

    const handleApi = createApiRouter(
        {
            service,
            auth,
            oidc,
            rateLimiter,
            domainId,
            devLocal,
            sessionCookie,
            oidcRedirectUri,
            devOutbox: () => ({ passwordResets: [...devResetOutbox], emailVerifications: [...devEmailOutbox] }),
            onError: ({ status, code, error, path, method, uid, requestId }) => {
                const route = normalizeRouteTemplate(`${API_BASE_PATH}${path}`);
                const safeCode = sanitizeMetricCode(code);
                metrics.incCounter('codenavi_http_errors_total', { route, status: String(status), code: safeCode });
                logger.log(status >= 500 ? 'error' : 'warn', 'http.error', {
                    requestId,
                    method,
                    route,
                    status,
                    code: safeCode,
                    uid,
                    ...(status >= 500 ? { errorName: error instanceof Error ? error.name : 'UnknownError' } : {}),
                });
            },
        },
        API_ROUTES,
    );

    async function handleApiRequest(req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) {
        const { session, baseHeaders } = await resolveSession(req);
        await handleApi(req, res, url, session, baseHeaders, { requestId });
    }

    const server: Server = createServer(async (req, res) => {
        const requestId = resolveRequestId(req.headers['x-request-id']);
        const method = (req.method || 'GET').toUpperCase();
        const startedNs = process.hrtime.bigint();
        let routeTemplate = '/__unmatched__';
        let finalized = false;
        inflightRequests += 1;
        metrics.setGauge('codenavi_http_inflight_requests', inflightRequests);

        const finishTelemetry = () => {
            if (finalized) return;
            finalized = true;
            inflightRequests = Math.max(0, inflightRequests - 1);
            metrics.setGauge('codenavi_http_inflight_requests', inflightRequests);
            const durationSec = Number(process.hrtime.bigint() - startedNs) / 1e9;
            const status = res.statusCode || 500;
            metrics.incCounter('codenavi_http_requests_total', {
                method,
                route: routeTemplate,
                status: String(status),
            });
            metrics.observeHistogram('codenavi_http_request_duration_seconds', Math.max(0, durationSec), {
                method,
                route: routeTemplate,
            });
            const isStaticAsset = routeTemplate === '/codenavi/src/*' || routeTemplate === '/codenavi/assets/*';
            if (!isStaticAsset || status >= 400) {
                logger.log(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'http.request', {
                    requestId,
                    method,
                    route: routeTemplate,
                    status,
                    durationMs: Math.round(durationSec * 1000 * 100) / 100,
                });
            }
            if (draining && inflightRequests === 0) {
                server.closeIdleConnections?.();
            }
            notifyIfDrained();
        };
        res.once('finish', finishTelemetry);
        res.once('close', finishTelemetry);

        try {
            for (const [name, value] of Object.entries(staticSecurityHeaders({ hsts: !!options.secureCookies }))) res.setHeader(name, value);
            res.setHeader('X-Request-Id', requestId);
            const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
            const pathname = url.pathname;
            routeTemplate = normalizeRouteTemplate(pathname);

            if (pathname === '/') {
                res.writeHead(302, { Location: '/codenavi', 'Cache-Control': 'no-store' });
                res.end();
                return;
            }

            if (pathname === '/healthz') {
                return sendJson(res, 200, {
                    ok: true,
                    store: store.kind,
                    capabilities: (await service.listSharedCapabilities()).length,
                    devLocal,
                });
            }

            if (pathname === '/readyz') {
                const uptimeSec = Math.floor((Date.now() - startedAtMs) / 1000);
                if (draining) {
                    metrics.setGauge('codenavi_ready_state', 0);
                    return sendJson(res, 503, {
                        ok: false,
                        store: store.kind,
                        draining: true,
                        uptimeSec,
                        error: { code: 'SHUTTING_DOWN', requestId },
                    });
                }
                try {
                    await store.ping();
                    const capabilities = (await service.listSharedCapabilities()).length;
                    metrics.setGauge('codenavi_capabilities_live', capabilities);
                    if (url.searchParams.get('strict') === '1' && capabilities === 0) {
                        metrics.setGauge('codenavi_ready_state', 0);
                        return sendJson(res, 503, {
                            ok: false,
                            store: store.kind,
                            draining: false,
                            uptimeSec,
                            capabilities,
                            error: { code: 'CAPABILITIES_EMPTY', requestId },
                        });
                    }
                    metrics.setGauge('codenavi_ready_state', 1);
                    return sendJson(res, 200, { ok: true, store: store.kind, draining: false, uptimeSec, capabilities });
                } catch {
                    metrics.setGauge('codenavi_ready_state', 0);
                    return sendJson(res, 503, {
                        ok: false,
                        store: store.kind,
                        draining: false,
                        uptimeSec,
                        error: { code: 'STORE_NOT_READY', requestId },
                    });
                }
            }

            if (pathname === '/metrics') {
                const authResult = verifyMetricsAuth(req, { devLocal, metricsToken });
                if (!authResult.allowed) {
                    metrics.incCounter('codenavi_http_errors_total', {
                        route: '/metrics',
                        status: String(authResult.status),
                        code: sanitizeMetricCode(authResult.code),
                    });
                    return sendJson(res, authResult.status, {
                        error: { code: authResult.code, requestId },
                    });
                }
                const capabilities = (await service.listSharedCapabilities()).length;
                metrics.setGauge('codenavi_capabilities_live', capabilities);
                metrics.setGauge('codenavi_ready_state', draining ? 0 : 1);
                const payload = metrics.renderPrometheus();
                res.writeHead(200, {
                    'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
                    'Cache-Control': 'no-store',
                });
                res.end(payload);
                return;
            }

            if (pathname.startsWith('/codenavi/api/v1')) {
                await handleApiRequest(req, res, url, requestId);
                return;
            }

            if (pathname.startsWith('/codenavi/src/') || pathname.startsWith('/codenavi/assets/')) {
                const rawRel = pathname.startsWith('/codenavi/src/')
                    ? pathname.slice('/codenavi/src/'.length)
                    : pathname.slice('/codenavi/assets/'.length);
                let rel = rawRel;
                try {
                    rel = decodeURIComponent(rawRel);
                } catch {
                    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('Bad request');
                    return;
                }
                const resolved = resolve(frontendSrcDir, rel);
                if (!resolved.startsWith(frontendSrcDir + sep)) {
                    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('Forbidden');
                    return;
                }
                await serveStaticFile(res, resolved, devLocal ? 'no-store' : 'public, max-age=300', { hsts: !!options.secureCookies });
                return;
            }

            if (SPA_ROUTES.some((pattern) => pattern.test(pathname))) {
                await serveStaticFile(res, resolve(frontendDir, 'index.html'), 'no-store', { hsts: !!options.secureCookies });
                return;
            }

            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
        } catch (error) {
            metrics.incCounter('codenavi_http_errors_total', {
                route: routeTemplate,
                status: '500',
                code: 'INTERNAL_ERROR',
            });
            logger.error('http.error', {
                requestId,
                method,
                route: routeTemplate,
                status: 500,
                code: 'INTERNAL_ERROR',
                errorName: error instanceof Error ? error.name : 'UnknownError',
            });
            if (!res.headersSent) {
                sendJson(res, 500, { error: { code: 'INTERNAL_ERROR', requestId } });
            }
        }
    });

    async function start(): Promise<{ port: number; origin: string; seeded?: any }> {
        await Promise.all([service.initialize(), auth.initialize()]);
        if (options.bootstrapAdminPassword) {
            await auth.ensureBootstrapAdmin(domainId, options.bootstrapAdminPassword);
        }
        if (options.judgeRoster ?? true) {
            cleanups.push(
                ...(await registerJudgeRoster(service, {
                    devLocal,
                    goJudge: options.goJudge,
                    patternJudge: options.patternJudge,
                    sql: options.sql,
                })),
            );
        }

        let seeded: any = null;
        if (options.seedProblems ?? devLocal) {
            seeded = await seedDevCatalog(service, {
                domainId,
                ownerUid: 1,
                problemsDir,
                // A role-http container shares the catalog with a judging tier it does not own, so let
                // the shared registry fill before certificates are pinned. The monolith stays instant.
                rosterGraceMs: options.judgeRoster === false ? ROSTER_GRACE_MS : 0,
            });
        }

        const listenHost = options.host || process.env.HOST || '127.0.0.1';
        const listenPort = options.port ?? (process.env.PORT ? Number(process.env.PORT) : 8888);
        await new Promise<void>((resolveListen, rejectListen) => {
            server.once('error', rejectListen);
            server.listen(listenPort, listenHost, () => {
                server.removeListener('error', rejectListen);
                resolveListen();
            });
        });
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : listenPort;
        metrics.setGauge('codenavi_ready_state', 1);
        return { port, origin: `http://${listenHost}:${port}`, seeded };
    }

    async function close() {
        if (closingPromise) return closingPromise;
        closingPromise = (async () => {
            const closeStart = Date.now();
            draining = true;
            metrics.setGauge('codenavi_ready_state', 0);
            logger.info('codenavi.shutdown.start', { inflightRequests, shutdownTimeoutMs });

            const serverClosed = server.listening
                ? new Promise<void>((done) => {
                      server.close(() => done());
                      server.closeIdleConnections?.();
                  })
                : Promise.resolve();

            let timedOut = false;
            let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
            if (inflightRequests > 0 || server.listening) {
                const drained = new Promise<void>((done) => {
                    if (inflightRequests === 0) {
                        done();
                        return;
                    }
                    drainWaiters.add(done);
                });
                const timeout = new Promise<void>((done) => {
                    timeoutTimer = setTimeout(() => {
                        timedOut = true;
                        done();
                    }, shutdownTimeoutMs);
                    timeoutTimer.unref?.();
                });
                await Promise.race([Promise.all([drained, serverClosed]), timeout]);
                if (timeoutTimer) clearTimeout(timeoutTimer);
                if (timedOut) {
                    logger.warn('codenavi.shutdown.timeout', { inflightRequests, shutdownTimeoutMs });
                    server.closeAllConnections?.();
                    await Promise.race([serverClosed, new Promise<void>((done) => setTimeout(done, 500).unref?.())]);
                }
            }

            await service.destroy();
            for (const fn of cleanups.splice(0)) {
                await fn();
            }
            if (ownsStore) await store.close();
            logger.info('codenavi.shutdown.done', { durationMs: Date.now() - closeStart, timedOut });
        })();
        return closingPromise;
    }

    return {
        server,
        service,
        store,
        metrics,
        logger,
        start,
        close,
    };
}
