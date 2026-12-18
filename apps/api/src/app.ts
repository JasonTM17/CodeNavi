import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { resolve, sep } from 'node:path';
import { buildUser, type AuthUser } from './domain/constants.ts';
import { MemoryStore, type Store } from './platform/store.ts';
import { CodeNaviService } from './application/codenavi-service.ts';
import { AuthService } from './contexts/identity/auth-service.ts';
import { registerJudgeRoster } from './bootstrap/judge-runtime.ts';
import type { AlgorithmPluginConfig } from './executors/algorithm-executor.ts';
import type { PatternPluginConfig } from './executors/pattern-executor.ts';
import type { SqlConfig } from './executors/sql-executor.ts';
import { ROSTER_GRACE_MS, seedDevCatalog } from './bootstrap/problem-seeder.ts';
import { parseCookies, sendJson, serveStaticFile, staticSecurityHeaders } from './platform/http.ts';
import { MongoSlidingRateLimiter, RATE_LIMIT_COLLECTION, SlidingRateLimiter } from './platform/rate-limit.ts';
import { OidcService, type OidcProviderConfig } from './contexts/identity/oidc-service.ts';
import { API_BASE_PATH, createApiRouter, type ApiSession } from './transport/api-context.ts';
import { createSessionCookie } from './contexts/identity/cookie.ts';
import { handleIdentityApi } from './contexts/identity/http.ts';
import { handleAuditApi } from './contexts/audit/controller/audit-controller.ts';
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
}

// Re-exported so the transport extraction stays backwards compatible with the
// established `app.ts` import path used by the hardening tests.
export { SlidingRateLimiter } from './platform/rate-limit.ts';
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
    const service = new CodeNaviService(store, {
        worker: options.worker ?? true,
        concurrency: options.concurrency ?? 2,
        leaseMs: options.leaseMs ?? 30000,
        maxPending: options.maxPending ?? 1000,
        maxPendingPerUser: options.maxPendingPerUser ?? 10,
        problemsDir,
        campaignFile: options.campaignFile || resolve(rootDir, 'content/game/campaign.json'),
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
        },
        API_ROUTES,
    );

    async function handleApiRequest(req: IncomingMessage, res: ServerResponse, url: URL) {
        const { session, baseHeaders } = await resolveSession(req);
        await handleApi(req, res, url, session, baseHeaders);
    }

    const server: Server = createServer(async (req, res) => {
        try {
            for (const [name, value] of Object.entries(staticSecurityHeaders({ hsts: !!options.secureCookies }))) res.setHeader(name, value);
            res.setHeader('X-Request-Id', randomBytes(8).toString('hex'));
            const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
            const pathname = url.pathname;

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
                try {
                    await store.ping();
                    return sendJson(res, 200, { ok: true, store: store.kind });
                } catch {
                    return sendJson(res, 503, { ok: false, error: { code: 'STORE_NOT_READY' } });
                }
            }

            if (pathname.startsWith('/codenavi/api/v1')) {
                await handleApiRequest(req, res, url);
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
        } catch {
            if (!res.headersSent) {
                sendJson(res, 500, { error: { code: 'INTERNAL_ERROR' } });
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
        return { port, origin: `http://${listenHost}:${port}`, seeded };
    }

    async function close() {
        await service.destroy();
        for (const fn of cleanups.splice(0)) {
            await fn();
        }
        await new Promise<void>((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
        });
        if (ownsStore) await store.close();
    }

    return {
        server,
        service,
        store,
        start,
        close,
    };
}
