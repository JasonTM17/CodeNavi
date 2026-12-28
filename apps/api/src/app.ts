import { createServer, type IncomingMessage, type Server } from 'node:http';
import { resolve } from 'node:path';
import type { AuthUser } from './domain/constants.ts';
import { MemoryStore, type Store } from './platform/store.ts';
import { CodeNaviService } from './application/codenavi-service.ts';
import { AuthService } from './contexts/identity/service/auth-service.ts';
import { OidcService, type OidcProviderConfig } from './contexts/identity/service/oidc-service.ts';
import { createSessionCookie } from './contexts/identity/controller/cookie.ts';
import { registerJudgeRoster } from './bootstrap/judge/judge-runtime.ts';
import { ROSTER_GRACE_MS, seedDevCatalog } from './bootstrap/content/problem-seeder.ts';
import type { AlgorithmPluginConfig } from './executors/algorithm-executor.ts';
import type { PatternPluginConfig } from './executors/pattern-executor.ts';
import type { SqlConfig } from './executors/sql-executor.ts';
import {
    MetricsRegistry,
    StructuredLogger,
    createNoopLogger,
    normalizeRouteTemplate,
    sanitizeMetricCode,
} from './platform/observability/index.ts';
import { JudgeMetrics } from './platform/observability/judge-metrics.ts';
import { MongoSlidingRateLimiter, RATE_LIMIT_COLLECTION, SlidingRateLimiter } from './platform/http/rate-limit.ts';
import { API_BASE_PATH, createApiRouter } from './transport/api-context.ts';
import {
    createHttpErrorHandlerMiddleware,
    createSecurityHeadersMiddleware,
    createSessionResolver,
    createTelemetryMiddleware,
} from './transport/middleware/index.ts';
import { createSystemController } from './transport/controllers/system-controller.ts';
import { createStaticController } from './transport/controllers/static-controller.ts';
import { createHttpPipeline } from './transport/router/http-pipeline.ts';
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

export function createApp(options: AppOptions = {}) {
    const devLocal = options.devLocal ?? process.env.CODENAVI_DEV_LOCAL === '1';
    const domainId = options.domainId || 'default';
    const rootDir = options.rootDir || resolve(import.meta.dirname, '../../..');
    const frontendDir = options.frontendDir || resolve(rootDir, 'apps/web');
    const frontendSrcDir = resolve(frontendDir, 'src');
    const frontendDistDir = resolve(frontendDir, 'dist');
    const problemsDir = options.problemsDir || resolve(rootDir, 'content/problems');

    const store = options.store || new MemoryStore();
    const ownsStore = !options.store;
    const startedAtMs = Date.now();
    const logger = options.logger || createNoopLogger();
    const metrics = options.metrics || new MetricsRegistry(startedAtMs);
    // One real O2 emitter: leaderboard reads are timed at the HTTP edge. Families
    // appear in /metrics only after this sink actually records a sample.
    const judgeMetrics = new JudgeMetrics(metrics);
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
        // The identity owner is the only layer that can say whether the session
        // that authorized this request still exists; the admission re-check
        // asks it immediately before writing the admission row.
        assertSessionActive: async (domainId, sid, uid) => {
            const resolved = await auth.resolveSession(domainId, sid, devLocal);
            // A guest row carries no identity to compare: an injected
            // authenticator (or the dev-local switch) owns the request user,
            // so only the row's survival is checked there.
            return !!resolved && (resolved.user.id === uid || ((!!options.authenticate || devLocal) && resolved.user.id === 0));
        },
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
            onClaim: (event) => {
                const [mode, runtimeId] = String(event.capabilityKey).split(':');
                const enqueuedAt = event.createdAt instanceof Date ? +event.createdAt : Number(event.createdAt);
                judgeMetrics.observeQueueAge(mode, runtimeId, enqueuedAt);
            },
            onPhase: (event) => {
                judgeMetrics.observePhaseDuration(event.mode, event.runtimeId, event.phase, event.seconds);
            },
            onLeaseLost: (event) => {
                judgeMetrics.recordLeaseLost(event.mode, event.runtimeId);
            },
            onCleanupUnconfirmed: (event) => {
                judgeMetrics.setCleanupUnconfirmed(event.mode, event.count);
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
    const rateLimiter =
        store.kind === 'mongo' ? new MongoSlidingRateLimiter(store.collection(RATE_LIMIT_COLLECTION)) : new SlidingRateLimiter();
    if (store.kind === 'mongo') {
        store
            .collection(RATE_LIMIT_COLLECTION)
            .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
            .catch(() => {});
    }
    const sessionCookie = createSessionCookie(!!options.secureCookies);
    const cleanups: Array<() => Promise<void> | void> = [];

    const resolveSession = createSessionResolver({
        auth,
        rateLimiter,
        domainId,
        devLocal,
        sessionCookie,
        touchUser: (d, user) => service.touchUser(d, user),
        authenticate: options.authenticate,
    });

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

    const systemController = createSystemController({
        store,
        service,
        metrics,
        devLocal,
        metricsToken,
        startedAtMs,
        isDraining: () => draining,
    });

    const staticController = createStaticController({
        frontendDir,
        frontendSrcDir,
        frontendDistDir,
        devLocal,
        secureCookies: !!options.secureCookies,
    });

    let server!: Server;
    const handleHttpRequest = createHttpPipeline({
        middlewares: [
            createTelemetryMiddleware({
                metrics,
                logger,
                isDraining: () => draining,
                onRequestStart: () => {
                    inflightRequests += 1;
                    return inflightRequests;
                },
                onRequestEnd: () => {
                    inflightRequests = Math.max(0, inflightRequests - 1);
                    notifyIfDrained();
                    return inflightRequests;
                },
                onDrainedIdle: () => {
                    server.closeIdleConnections?.();
                },
            }),
            createHttpErrorHandlerMiddleware({ metrics, logger }),
            createSecurityHeadersMiddleware({ hsts: !!options.secureCookies }),
        ],
        systemController,
        handleApiRequest: async (req, res, url, requestId) => {
            const { session, baseHeaders } = await resolveSession(req);
            const leaderboardRead = req.method === 'GET'
                && (url.pathname === `${API_BASE_PATH}/leaderboard`
                    || url.pathname === `${API_BASE_PATH}/leaderboard/practice`);
            if (!leaderboardRead) {
                await handleApi(req, res, url, session, baseHeaders, { requestId });
                return;
            }
            const startedNs = process.hrtime.bigint();
            try {
                await handleApi(req, res, url, session, baseHeaders, { requestId });
            } finally {
                judgeMetrics.observeLeaderboardUpdate(Number(process.hrtime.bigint() - startedNs) / 1e9);
            }
        },
        staticController,
    });
    server = createServer(handleHttpRequest);

    async function start(): Promise<{ port: number; origin: string; seeded?: any }> {
        await Promise.all([service.initialize(), auth.initialize(), oidc.init()]);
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
