import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { ContractError } from '@codenavi/contracts';
import { buildUser, type AuthUser, type RoleName } from './domain/constants.ts';
import { MemoryStore, type Store } from './repositories/store.ts';
import { CodeNaviService } from './modules/core/codenavi-service.ts';
import { registerAlgorithmExecutors, type AlgorithmPluginConfig } from './modules/judges/algorithm-executor.ts';
import { registerPatternExecutors, type PatternPluginConfig } from './modules/judges/pattern-executor.ts';
import { registerSqlExecutors, type SqlConfig } from './modules/judges/sql-executor.ts';
import { registerSysDesignExecutor } from './modules/judges/sysdesign-executor.ts';
import { seedDevCatalog } from './modules/seed/problem-seeder.ts';
import type { ApiRouteContext, SessionState } from './http/api-context.ts';
import { handleLiveContestApi } from './modules/contest/live-routes.ts';
import { handleProblemApi } from './modules/problems/routes.ts';
import { handleSubmissionApi } from './modules/submissions/routes.ts';
import { handleAuthoringApi } from './modules/authoring/routes.ts';
import { handleAuditApi } from './modules/audit/routes.ts';
import { IdentityService, type PasswordMailer } from './modules/identity/identity-service.ts';
import { handleIdentityApi } from './modules/identity/routes.ts';
import { securityHeaders } from './http/security.ts';

const require = createRequire(import.meta.url);
const domain = require('./domain/validation.cjs');

export interface AppOptions {
    store?: Store;
    host?: string;
    port?: number;
    domainId?: string;
    devLocal?: boolean;
    seedProblems?: boolean;
    worker?: boolean;
    concurrency?: number;
    leaseMs?: number;
    maxPending?: number;
    rootDir?: string;
    frontendDir?: string;
    problemsDir?: string;
    goJudge?: AlgorithmPluginConfig;
    patternJudge?: PatternPluginConfig;
    sql?: SqlConfig;
    authenticate?: (req: IncomingMessage) => Promise<AuthUser | null> | AuthUser | null;
    secureCookies?: boolean;
    trustProxy?: boolean;
    sessionTtlMs?: number;
    sessionRotateMs?: number;
    bootstrapAdmin?: { email: string; password: string; name?: string };
    mailer?: PasswordMailer;
}

const MIME_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
};

function parseCookies(header?: string): Record<string, string> {
    const cookies: Record<string, string> = {};
    if (!header) return cookies;
    for (const part of header.split(';')) {
        const idx = part.indexOf('=');
        if (idx <= 0) continue;
        const key = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        try {
            cookies[key] = decodeURIComponent(val);
        } catch {
            cookies[key] = val;
        }
    }
    return cookies;
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<any> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.byteLength;
        if (total > maxBytes) domain.fail('PAYLOAD_TOO_LARGE', 413);
        chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (!text.trim()) return {};
    try {
        return JSON.parse(text);
    } catch {
        domain.fail('INVALID_JSON', 400);
    }
}

function positiveInt(value: unknown, name: string): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1) domain.fail(`INVALID_${name}`, 400);
    return n;
}

class SlidingRateLimiter {
    private buckets = new Map<string, number[]>();

    check(key: string, windowSeconds: number, limit: number) {
        const now = Date.now();
        const cutoff = now - windowSeconds * 1000;
        const times = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
        if (times.length >= limit) domain.fail('RATE_LIMITED', 429);
        times.push(now);
        this.buckets.set(key, times);
    }
}

export function createApp(options: AppOptions = {}) {
    const devLocal = options.devLocal ?? process.env.CODENAVI_DEV_LOCAL === '1';
    const domainId = options.domainId || 'default';
    const rootDir = options.rootDir || resolve(import.meta.dirname, '../..');
    const frontendDir = options.frontendDir || resolve(rootDir, 'frontend');
    const frontendSrcDir = resolve(frontendDir, 'src');
    const problemsDir = options.problemsDir || resolve(rootDir, 'problems');

    const store = options.store || new MemoryStore();
    const ownsStore = !options.store;
    const service = new CodeNaviService(store, {
        worker: options.worker ?? true,
        concurrency: options.concurrency ?? 2,
        leaseMs: options.leaseMs ?? 30000,
        maxPending: options.maxPending ?? 1000,
    });

    const identity = new IdentityService(
        store.collection('codenavi.identity.users'),
        store.collection('codenavi.identity.sessions'),
        store.collection('codenavi.identity.tokens'),
        { sessionTtlMs: options.sessionTtlMs, sessionRotateMs: options.sessionRotateMs },
        (auditDomain, uid, action, subject) => service.log(auditDomain, uid, action, subject),
    );
    const sessions = new Map<string, SessionState>();
    const rateLimiter = new SlidingRateLimiter();
    const cleanups: Array<() => Promise<void> | void> = [];
    const secureCookies = options.secureCookies ?? false;
    const memorySessionTtlMs = 24 * 60 * 60 * 1000;

    function sessionCookie(sid: string, maxAgeSeconds = identity.sessionTtlSeconds): string {
        const parts = [
            `codenavi_sid=${sid}`,
            'HttpOnly',
            'SameSite=Lax',
            'Path=/',
            `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
        ];
        if (secureCookies) parts.push('Secure');
        return parts.join('; ');
    }

    function clearSessionCookie(): string {
        return `codenavi_sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureCookies ? '; Secure' : ''}`;
    }

    function clientAddress(req: IncomingMessage): string {
        if (options.trustProxy) {
            const forwarded = req.headers['x-forwarded-for'];
            const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
            if (first) return first.split(',')[0].trim().slice(0, 120);
        }
        return req.socket.remoteAddress || 'unknown';
    }

    function createMemorySession(): SessionState {
        const newSid = randomBytes(24).toString('hex');
        if (sessions.size >= 10000) {
            const oldest = sessions.keys().next().value;
            if (oldest) sessions.delete(oldest);
        }
        const created: SessionState = {
            sid: newSid,
            domainId,
            csrfToken: randomBytes(32).toString('hex'),
            user: devLocal ? buildUser(1, 'Dev Engineer', 'admin') : buildUser(0, 'Guest', 'guest'),
            expiresAt: new Date(Date.now() + memorySessionTtlMs),
            persistent: false,
        };
        sessions.set(newSid, created);
        return created;
    }

    async function resolveSession(req: IncomingMessage): Promise<{ session: SessionState; setCookieHeader?: string }> {
        const cookies = parseCookies(req.headers.cookie);
        const sid = cookies.codenavi_sid;
        let session: SessionState | undefined;
        let setCookieHeader: string | undefined;

        if (sid) {
            const memory = sessions.get(sid);
            if (memory && (!memory.expiresAt || memory.expiresAt.getTime() > Date.now())) {
                session = memory;
            } else if (memory) {
                sessions.delete(sid);
            }

            // Embedded deployments may provide their own principal. In that mode
            // the memory session remains the integration boundary; CodeNavi's
            // persistent identity store is intentionally bypassed.
            if (!session && !options.authenticate) {
                const persisted = await identity.resolveSession(domainId, sid);
                if (persisted) {
                    session = {
                        sid: persisted.sid,
                        domainId,
                        csrfToken: persisted.csrfToken,
                        user: persisted.user,
                        expiresAt: persisted.expiresAt,
                        persistent: true,
                    };
                    if (persisted.rotated) setCookieHeader = sessionCookie(persisted.sid);
                }
            }
        }

        if (!session) {
            session = createMemorySession();
            setCookieHeader = sessionCookie(session.sid, memorySessionTtlMs / 1000);
        }

        if (options.authenticate) {
            const authenticated = await options.authenticate(req);
            if (authenticated) session.user = authenticated;
        }
        if (session.user.id) await service.touchUser(session.domainId, session.user);
        return { session, setCookieHeader };
    }

    function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}) {
        const encoded = domain.apiJson(body);
        res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            ...extraHeaders,
        });
        res.end(encoded);
    }

    function sendError(
        res: ServerResponse,
        error: any,
        extraHeaders: Record<string, string> = {},
        logContext: { requestId?: string; method?: string; path?: string } = {},
    ) {
        const known = error instanceof domain.CodeNaviError || error instanceof ContractError;
        const status = known
            ? error.status || 400
            : [400, 401, 403, 404, 413, 415, 422, 429].includes(Number(error?.code))
              ? Number(error.code)
              : 500;
        const code = known ? error.code : status === 500 ? 'INTERNAL_ERROR' : 'ACCESS_DENIED';
        if (status >= 500) {
            console.error(
                JSON.stringify({
                    event: 'http.request_failed',
                    requestId: logContext.requestId,
                    method: logContext.method,
                    path: logContext.path,
                    status,
                    error: error?.code || error?.name || 'Error',
                }),
            );
        }
        sendJson(
            res,
            status,
            { error: { code, ...(logContext.requestId ? { requestId: logContext.requestId } : {}) } },
            extraHeaders,
        );
    }

    async function authorizeProblem(problemId: number, user: AuthUser) {
        const pdoc = await service.getProblemDoc(domainId, problemId);
        if (!pdoc || !service.canViewProblem(pdoc, user)) domain.fail('PROBLEM_NOT_FOUND', 404);
        return pdoc;
    }

    function requirePerm(allowed: boolean) {
        if (!allowed) domain.fail('PERMISSION_DENIED', 403);
    }

    function requireSignedIn(user: AuthUser) {
        if (!user.id || user.role === 'guest') domain.fail('AUTHENTICATION_REQUIRED', 401);
    }

    function sessionPayload(session: SessionState) {
        return {
            domainId: session.domainId,
            csrfToken: session.csrfToken,
            user: session.user.id ? { id: session.user.id, name: session.user.name, role: session.user.role } : null,
            permissions: {
                author: session.user.permissions.author,
                publish: session.user.permissions.publish,
                rejudge: session.user.permissions.rejudge,
                manageContests: session.user.permissions.manageContests,
                moderate: session.user.permissions.moderate,
                manageUsers: session.user.permissions.manageUsers,
            },
            ...(devLocal ? { role: session.user.role, devLocal: true } : {}),
        };
    }

    async function authenticatedResult(user: AuthUser, status = 200) {
        const persisted = await identity.createSession(domainId, user);
        const nextSession: SessionState = {
            sid: persisted.sid,
            domainId,
            csrfToken: persisted.csrfToken,
            user,
            expiresAt: persisted.expiresAt,
            persistent: true,
        };
        return {
            status,
            body: sessionPayload(nextSession),
            headers: { 'Set-Cookie': sessionCookie(persisted.sid) },
        };
    }

    async function authorizeAuthorProblem(pidRaw: string, user: AuthUser) {
        requireSignedIn(user);
        const pid = positiveInt(pidRaw, 'PROBLEM_ID');
        const pdoc = await authorizeProblem(pid, user);
        const owns = pdoc.owner === user.id;
        if (!(owns && user.permissions.author) && !user.permissions.publish) {
            domain.fail('PERMISSION_DENIED', 403);
        }
        return pdoc;
    }

    async function authorizePrivateProblem(pidRaw: string, user: AuthUser) {
        const pdoc = await authorizeAuthorProblem(pidRaw, user);
        requirePerm(user.permissions.readProblemData);
        return pdoc;
    }

    async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) {
        const { session, setCookieHeader } = await resolveSession(req);
        const baseHeaders: Record<string, string> = setCookieHeader ? { 'Set-Cookie': setCookieHeader } : {};
        const method = (req.method || 'GET').toUpperCase();
        const path = url.pathname.slice('/codenavi/api/v1'.length) || '/';

        try {
            requirePerm(session.user.permissions.view);
            if (method === 'POST') {
                const publicPostPaths = new Set([
                    '/dev/role',
                    '/auth/register',
                    '/auth/login',
                    '/auth/password/reset/request',
                    '/auth/password/reset/confirm',
                ]);
                if (!publicPostPaths.has(path)) {
                    requireSignedIn(session.user);
                }
                domain.assertSameOrigin(
                    { headers: req.headers, host: req.headers.host },
                    session.csrfToken,
                    req.headers['x-codenavi-csrf'],
                );
            }

            if (method === 'GET' && path === '/session') {
                return sendJson(res, 200, sessionPayload(session), baseHeaders);
            }

            if (method === 'POST' && path === '/dev/role') {
                if (!devLocal) domain.fail('ROUTE_NOT_FOUND', 404);
                const body = await readJsonBody(req, 16 * 1024);
                const role = body.role as RoleName;
                if (!['guest', 'learner', 'author', 'reviewer', 'contestManager', 'moderator', 'admin'].includes(role)) {
                    domain.fail('INVALID_ROLE', 400);
                }
                const uid =
                    role === 'guest'
                        ? 0
                        : Number.isSafeInteger(body.id) && body.id >= 1
                          ? body.id
                          : role === 'learner'
                            ? 2
                            : 1;
                const defaultNames: Record<RoleName, string> = {
                    guest: 'Guest',
                    learner: 'Học viên CodeNavi',
                    author: 'Biên soạn viên',
                    reviewer: 'Reviewer',
                    contestManager: 'Contest Manager',
                    moderator: 'Moderator',
                    admin: 'Dev Engineer',
                };
                const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 64) : defaultNames[role];
                session.user = buildUser(uid, name, role);
                return sendJson(
                    res,
                    200,
                    {
                        domainId: session.domainId,
                        csrfToken: session.csrfToken,
                        user: session.user.id ? { id: session.user.id, name: session.user.name, role: session.user.role } : null,
                        permissions: {
                            author: session.user.permissions.author,
                            publish: session.user.permissions.publish,
                            rejudge: session.user.permissions.rejudge,
                            manageContests: session.user.permissions.manageContests,
                            moderate: session.user.permissions.moderate,
                            manageUsers: session.user.permissions.manageUsers,
                        },
                        role: session.user.role,
                        devLocal: true,
                    },
                    baseHeaders,
                );
            }

            if (method === 'GET' && path === '/capabilities') {
                return sendJson(
                    res,
                    200,
                    { contractVersion: 1, capabilities: service.listCapabilities() },
                    baseHeaders,
                );
            }

            let match: RegExpExecArray | null;
            if (method === 'GET' && path === '/leaderboard') {
                const limit = Math.max(1, Math.min(100, Math.floor(Number(url.searchParams.get('limit'))) || 50));
                const result = await service.leaderboard(session.domainId, limit);
                return sendJson(res, 200, result, baseHeaders);
            }

            const auth = {
                register: async (body: any) => {
                    const user = await identity.register(session.domainId, body);
                    sessions.delete(session.sid);
                    return authenticatedResult(user, 201);
                },
                login: async (body: any) => {
                    const user = await identity.authenticate(session.domainId, body.email, body.password);
                    sessions.delete(session.sid);
                    return authenticatedResult(user, 200);
                },
                logout: async () => {
                    await identity.revokeSession(session.domainId, session.sid);
                    sessions.delete(session.sid);
                    return {
                        status: 200,
                        body: { ok: true },
                        headers: { 'Set-Cookie': clearSessionCookie() },
                    };
                },
                changePassword: async (body: any) => {
                    requireSignedIn(session.user);
                    await identity.changePassword(
                        session.domainId,
                        session.user.id,
                        body.currentPassword,
                        body.newPassword,
                    );
                    sessions.delete(session.sid);
                    return authenticatedResult(session.user, 200);
                },
                requestPasswordReset: async (body: any) => {
                    await identity.requestPasswordReset(session.domainId, body.email, options.mailer);
                    return { status: 200, body: { ok: true } };
                },
                confirmPasswordReset: async (body: any) => {
                    await identity.confirmPasswordReset(session.domainId, body.token, body.password);
                    return { status: 200, body: { ok: true } };
                },
                setSuspended: async (uid: number, suspended: boolean) => ({
                    status: 200,
                    body: await identity.setSuspended(session.domainId, uid, suspended),
                }),
                setRole: async (uid: number, role: any) => ({
                    status: 200,
                    body: await identity.setRole(session.domainId, uid, role),
                }),
                listUsers: async (limit: number) => ({
                    status: 200,
                    body: await identity.listUsers(session.domainId, limit),
                }),
            };

            const routeContext: ApiRouteContext = {
                method,
                path,
                url,
                clientAddress: clientAddress(req),
                session,
                service,
                auth,
                readJsonBody: (maxBytes) => readJsonBody(req, maxBytes),
                sendJson: (status, body, extraHeaders = {}) =>
                    sendJson(res, status, body, { ...baseHeaders, ...extraHeaders }),
                requirePerm,
                requireSignedIn,
                authorizeProblem,
                authorizeAuthorProblem,
                authorizePrivateProblem,
                rateLimit: (key, windowSeconds, limit) => rateLimiter.check(key, windowSeconds, limit),
                positiveInt,
            };
            if (await handleIdentityApi(routeContext)) return;
            if (await handleAuditApi(routeContext)) return;
            if (await handleLiveContestApi(routeContext)) return;
            if (await handleProblemApi(routeContext)) return;
            if (await handleSubmissionApi(routeContext)) return;
            if (await handleAuthoringApi(routeContext)) return;

            domain.fail('ROUTE_NOT_FOUND', 404);
        } catch (error) {
            return sendError(res, error, baseHeaders, { requestId, method, path });
        }
    }

    async function serveStaticFile(res: ServerResponse, filePath: string, cacheControl: string) {
        try {
            const content = await readFile(filePath);
            const ext = extname(filePath).toLowerCase();
            res.writeHead(200, {
                'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
                'Cache-Control': cacheControl,
                'X-Content-Type-Options': 'nosniff',
            });
            res.end(content);
        } catch {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
        }
    }

    const server: Server = createServer(async (req, res) => {
        const requestId = randomUUID();
        res.setHeader('X-Request-Id', requestId);
        for (const [name, value] of Object.entries(securityHeaders({ hsts: secureCookies }))) {
            res.setHeader(name, value);
        }
        try {
            const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
            const pathname = url.pathname;

            if (pathname === '/') {
                res.writeHead(302, { Location: '/codenavi', 'Cache-Control': 'no-store' });
                res.end();
                return;
            }

            if (pathname === '/livez') {
                return sendJson(res, 200, { ok: true, live: true });
            }

            if (pathname === '/healthz' || pathname === '/readyz') {
                let storeReady = true;
                try {
                    await store.ping();
                } catch {
                    storeReady = false;
                }
                return sendJson(res, storeReady ? 200 : 503, {
                    ok: storeReady,
                    ready: storeReady,
                    store: store.kind,
                    capabilities: service.listCapabilities().length,
                    devLocal,
                });
            }

            if (pathname.startsWith('/codenavi/api/v1')) {
                await handleApi(req, res, url, requestId);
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
                await serveStaticFile(
                    res,
                    resolved,
                    devLocal ? 'no-store' : 'public, max-age=300',
                );
                return;
            }

            if (
                pathname === '/codenavi' ||
                pathname === '/codenavi/' ||
                /^\/codenavi\/problems\/\d+$/.test(pathname) ||
                pathname === '/codenavi/contests' ||
                /^\/codenavi\/contests\/[a-f0-9-]{36}$/.test(pathname) ||
                pathname === '/codenavi/leaderboard' ||
                pathname === '/codenavi/author' ||
                pathname === '/codenavi/history' ||
                pathname === '/codenavi/signin' ||
                pathname === '/codenavi/contests/'
            ) {
                await serveStaticFile(res, resolve(frontendDir, 'index.html'), 'no-store');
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
        await identity.initialize();
        if (options.bootstrapAdmin) {
            await identity.bootstrapAdmin(
                domainId,
                options.bootstrapAdmin.email,
                options.bootstrapAdmin.password,
                options.bootstrapAdmin.name,
            );
        }
        await service.initialize();
        cleanups.push(registerSysDesignExecutor(service));
        cleanups.push(
            await registerAlgorithmExecutors(service, {
                ...(options.goJudge || {}),
                devLocal,
            }),
        );
        cleanups.push(
            await registerPatternExecutors(service, {
                ...(options.patternJudge || {}),
                devLocal,
            }),
        );
        if (options.sql?.certificateFile) {
            cleanups.push(await registerSqlExecutors(service, options.sql));
        }

        let seeded: any = null;
        if (options.seedProblems ?? devLocal) {
            seeded = await seedDevCatalog(service, { domainId, ownerUid: 1, problemsDir });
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
        sessions,
        start,
        close,
    };
}
