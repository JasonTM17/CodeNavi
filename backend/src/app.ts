import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, resolve, sep } from 'node:path';
import { ContractError } from '@codenavi/contracts';
import { buildUser, type AuthUser, type RoleName } from './domain/constants.ts';
import { MemoryStore, type Store } from './repositories/store.ts';
import { CodeNaviService } from './modules/core/codenavi-service.ts';
import { AuthService } from './modules/core/auth-service.ts';
import { OidcService, type OidcProviderConfig } from './modules/core/oidc-service.ts';
import { registerAlgorithmExecutors, type AlgorithmPluginConfig } from './modules/judges/algorithm-executor.ts';
import { registerPatternExecutors, type PatternPluginConfig } from './modules/judges/pattern-executor.ts';
import { registerSqlExecutors, type SqlConfig } from './modules/judges/sql-executor.ts';
import { registerSysDesignExecutor } from './modules/judges/sysdesign-executor.ts';
import { seedDevCatalog } from './modules/seed/problem-seeder.ts';

const require = createRequire(import.meta.url);
const domain = require('./domain/validation.cjs');
const { readManifestZip, MAX_ARCHIVE } = require('./domain/archive.cjs');

interface SessionState {
    sid: string;
    domainId: string;
    csrfToken: string;
    user: AuthUser;
}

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
    concurrency?: number;
    leaseMs?: number;
    maxPending?: number;
    maxPendingPerUser?: number;
    rootDir?: string;
    frontendDir?: string;
    problemsDir?: string;
    goJudge?: AlgorithmPluginConfig;
    patternJudge?: PatternPluginConfig;
    sql?: SqlConfig;
    authenticate?: (req: IncomingMessage) => Promise<AuthUser | null> | AuthUser | null;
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
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) domain.fail('INVALID_JSON', 400);
        return parsed;
    } catch (error: any) {
        if (error instanceof domain.CodeNaviError) throw error;
        domain.fail('INVALID_JSON', 400);
    }
}

function buildOidcRedirectUri(publicBaseUrl: string | undefined, providerKey: string, req: any): string {
    const suffix = `/codenavi/api/v1/auth/oidc/${providerKey}/callback`;
    if (typeof publicBaseUrl === 'string' && /^https?:\/\/[a-zA-Z0-9.:-]+/.test(publicBaseUrl)) {
        return `${publicBaseUrl.replace(/\/+$/, '')}${suffix}`;
    }
    return `http://${req.headers.host}${suffix}`;
}

function positiveInt(value: unknown, name: string): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 1) domain.fail(`INVALID_${name}`, 400);
    return n;
}

export class SlidingRateLimiter {
    private buckets = new Map<string, Array<{ at: number; expiresAt: number }>>();
    private checks = 0;
    private readonly now: () => number;

    constructor(now: () => number = Date.now) {
        this.now = now;
    }

    get bucketCount() {
        return this.buckets.size;
    }

    private sweep(now: number) {
        for (const [bucket, entries] of this.buckets) {
            const live = entries.filter((entry) => entry.expiresAt > now);
            if (live.length) this.buckets.set(bucket, live);
            else this.buckets.delete(bucket);
        }
    }

    async check(key: string, windowSeconds: number, limit: number): Promise<void> {
        const now = this.now();
        const windowMs = windowSeconds * 1000;
        const cutoff = now - windowMs;
        const entries = (this.buckets.get(key) || []).filter((entry) => entry.expiresAt > now && entry.at > cutoff);
        if (entries.length >= limit) domain.fail('RATE_LIMITED', 429);
        entries.push({ at: now, expiresAt: now + windowMs });
        this.buckets.set(key, entries);
        this.checks += 1;
        if (this.checks % 1000 === 0) this.sweep(now);
    }
}

/**
 * Mongo-backed sliding-window rate limiter preserving exact per-key sliding semantics
 * across processes. Each key is a single document whose entries array holds [ts, nonce]
 * pairs; a pipeline update atomically filters expired entries and appends the new entry
 * only when the live count is below the limit, so concurrent writers in separate
 * processes cannot over-admit. Admission is decided by nonce membership in the stored
 * array, which is collision-free even for same-millisecond concurrent checks.
 */
export class MongoSlidingRateLimiter {
    private readonly collection: any;
    private readonly now: () => number;

    constructor(collection: any, now: () => number = Date.now) {
        this.collection = collection;
        this.now = now;
    }

    async check(key: string, windowSeconds: number, limit: number): Promise<void> {
        const now = this.now();
        const windowMs = windowSeconds * 1000;
        const cutoff = now - windowMs;
        const nonce = randomBytes(8).toString('hex');
        const pipeline = [
            {
                $set: {
                    entries: {
                        $let: {
                            vars: {
                                live: {
                                    $filter: {
                                        input: { $ifNull: ['$entries', []] },
                                        as: 'entry',
                                        cond: { $gt: [{ $arrayElemAt: ['$$entry', 0] }, cutoff] },
                                    },
                                },
                            },
                            in: {
                                $cond: [
                                    { $lt: [{ $size: '$$live' }, limit] },
                                    { $concatArrays: ['$$live', [[now, nonce]]] },
                                    '$$live',
                                ],
                            },
                        },
                    },
                    expiresAt: new Date(now + windowMs),
                },
            },
        ];
        let updated: any;
        try {
            updated = await this.collection.findOneAndUpdate(
                { _id: key },
                pipeline,
                { upsert: true, returnDocument: 'after' },
            );
        } catch (error: any) {
            // Concurrent first-use upsert in another process can lose the insert race
            // with a duplicate-key error; retry once — the winner's document now exists
            // and the retry is a plain atomic update on it.
            if (error?.code !== 11000) throw error;
            updated = await this.collection.findOneAndUpdate(
                { _id: key },
                pipeline,
                { upsert: false, returnDocument: 'after' },
            );
        }
        const entries = updated?.entries || [];
        const admitted = entries.some((entry: any) => Array.isArray(entry) && entry[1] === nonce);
        if (!admitted) domain.fail('RATE_LIMITED', 429);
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
        maxPendingPerUser: options.maxPendingPerUser ?? 10,
    });

    const devResetOutbox: Array<{ username: string, token: string }> = [];
    const resetDelivery = options.passwordResetDelivery
        || (devLocal ? async (_d: string, username: string, _e: string | null, token: string) => { devResetOutbox.push({ username, token }); if (devResetOutbox.length > 50) devResetOutbox.shift(); } : null);
    const oidc = new OidcService(store, options.oidcProviders || {}, options.sessionSecret || '');
    const oidcRedirectUri = (providerKey: string, req: any) => buildOidcRedirectUri(options.publicBaseUrl, providerKey, req);
    const auth = new AuthService(store, options.sessionSecret, resetDelivery);
    const devEmailOutbox: Array<{ username: string, email: string, token: string }> = [];
    auth.setEmailDelivery(options.emailVerificationDelivery
        || (devLocal ? async (_d: string, username: string, email: string, token: string) => { devEmailOutbox.push({ username, email, token }); if (devEmailOutbox.length > 50) devEmailOutbox.shift(); } : null));
    const rateLimiter = store.kind === 'mongo'
        ? new MongoSlidingRateLimiter(store.collection('codenavi.ratelimits'))
        : new SlidingRateLimiter();
    if (store.kind === 'mongo') {
        // Best-effort TTL index so idle rate-limit keys are reaped; correctness never
        // depends on TTL timing because window filtering happens inside the pipeline.
        store.collection('codenavi.ratelimits')
            .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
            .catch(() => {});
    }
    const cleanups: Array<() => Promise<void> | void> = [];

    function sessionCookie(sid: string, maxAge?: number) {
        const secure = options.secureCookies ? '; Secure' : '';
        const expiry = maxAge === undefined ? '; Max-Age=604800' : `; Max-Age=${maxAge}`;
        return `codenavi_sid=${sid}; HttpOnly; SameSite=Lax; Path=/${secure}${expiry}`;
    }

    async function getOrCreateSession(req: IncomingMessage): Promise<{ session: SessionState; isNew: boolean }> {
        const cookies = parseCookies(req.headers.cookie);
        const sid = cookies.codenavi_sid;
        if (sid) {
            const existing = await auth.resolveSession(domainId, sid, devLocal);
            if (existing) {
                const state: SessionState = { sid: existing.sid, domainId, csrfToken: existing.csrfToken, user: existing.user };
                return { session: state, isNew: false };
            }
        }
        await rateLimiter.check(`session-create:${req.socket.remoteAddress || 'unknown'}`, 60, 30);
        const user = devLocal ? buildUser(1, 'Dev Engineer', 'admin') : buildUser(0, 'Guest', 'guest');
        const created = await auth.createSession(domainId, user, { devUser: devLocal && user.id !== 0 });
        const state: SessionState = { sid: created.sid, domainId, csrfToken: created.csrfToken, user };
        return { session: state, isNew: true };
    }

    async function resolveSession(req: IncomingMessage): Promise<{ session: SessionState; setCookieHeader?: string }> {
        const { session, isNew } = await getOrCreateSession(req);
        if (options.authenticate) {
            const authenticated = await options.authenticate(req);
            if (authenticated) session.user = authenticated;
        }
        if (session.user.id) await service.touchUser(session.domainId, session.user);
        const setCookieHeader = isNew ? sessionCookie(session.sid) : undefined;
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

    function sendError(res: ServerResponse, error: any, extraHeaders: Record<string, string> = {}) {
        const known = error instanceof domain.CodeNaviError || error instanceof ContractError;
        const status = known
            ? error.status || 400
            : Number.isSafeInteger(error?.status) && error.status >= 400 && error.status < 500
              ? error.status
              : [400, 401, 403, 404, 409, 413, 415, 422, 429].includes(Number(error?.code))
                ? Number(error.code)
                : 500;
        const code = known
            ? error.code
            : status === 500
              ? 'INTERNAL_ERROR'
              : typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
                ? error.code
                : 'ACCESS_DENIED';
        sendJson(res, status, { error: { code } }, extraHeaders);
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

    async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL) {
        const { session, setCookieHeader } = await resolveSession(req);
        const baseHeaders: Record<string, string> = setCookieHeader ? { 'Set-Cookie': setCookieHeader } : {};
        const method = (req.method || 'GET').toUpperCase();
        const path = url.pathname.slice('/codenavi/api/v1'.length) || '/';

        try {
            requirePerm(session.user.permissions.view);
            if (method === 'POST') {
                if (!['/dev/role', '/auth/register', '/auth/login', '/auth/password/forgot', '/auth/password/reset', '/auth/email/verify'].includes(path)) {
                    requireSignedIn(session.user);
                }
                domain.assertSameOrigin(
                    { headers: req.headers, host: req.headers.host },
                    session.csrfToken,
                    req.headers['x-codenavi-csrf'],
                );
            }

            if (method === 'GET' && path === '/auth/oidc/providers') {
                res.writeHead(200, { ...baseHeaders, 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({
                    providers: oidc.providerKeys().map((key) => ({
                        key,
                        displayName: oidc.provider(key).displayName || key,
                    })),
                }));
            }

            let match: RegExpExecArray | null;
            if (method === 'GET' && (match = /^\/auth\/oidc\/([a-z0-9-]+)\/start$/.exec(path))) {
                await rateLimiter.check(`oidc-start:${req.socket.remoteAddress || 'unknown'}`, 60, 20);
                const redirectUri = oidcRedirectUri(match[1], req);
                const target = await oidc.startAuth(domainId, match[1], redirectUri, session.sid);
                res.writeHead(302, { ...baseHeaders, Location: target });
                return res.end();
            }

            if (method === 'GET' && (match = /^\/auth\/oidc\/([a-z0-9-]+)\/callback$/.exec(path))) {
                await rateLimiter.check(`oidc-callback:${req.socket.remoteAddress || 'unknown'}`, 60, 20);
                const redirectUri = oidcRedirectUri(match[1], req);
                try {
                    const { identity, profile } = await oidc.validateCallback(
                        domainId,
                        match[1],
                        { code: url.searchParams.get('code'), state: url.searchParams.get('state') },
                        redirectUri,
                        session.sid,
                    );
                    const user = await auth.resolveExternalIdentity(domainId, identity, profile);
                    await auth.revokeSession(domainId, session.sid);
                    const created = await auth.createSession(domainId, user);
                    res.writeHead(302, {
                        ...baseHeaders,
                        Location: `${'/codenavi'}/account`,
                        'Set-Cookie': sessionCookie(created.sid),
                    });
                    return res.end();
                } catch (error: any) {
                    const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'OIDC_FAILED';
                    res.writeHead(302, { ...baseHeaders, Location: `${'/codenavi'}/account?authError=${code}` });
                    return res.end();
                }
            }

            if (method === 'GET' && path === '/session') {
                return sendJson(
                    res,
                    200,
                    {
                        domainId: session.domainId,
                        csrfToken: session.csrfToken,
                        user: session.user.id ? { id: session.user.id, name: session.user.name } : null,
                        permissions: {
                            author: session.user.permissions.author,
                            publish: session.user.permissions.publish,
                            rejudge: session.user.permissions.rejudge,
                        },
                        ...(devLocal ? { role: session.user.role, devLocal: true } : {}),
                    },
                    baseHeaders,
                );
            }

            if (method === 'POST' && path === '/auth/register') {
                if (session.user.id !== 0 && !devLocal) domain.fail('ALREADY_AUTHENTICATED', 409);
                const body = await readJsonBody(req, 16 * 1024);
                const registerKeys = Object.keys(body || {});
                if (!body || !registerKeys.includes('username') || !registerKeys.includes('password') || registerKeys.some((k) => !['username', 'password', 'displayName', 'email'].includes(k))) domain.fail('INVALID_BODY', 400);
                await rateLimiter.check(`auth-register:${req.socket.remoteAddress || 'unknown'}`, 60, 5);
                const user = await auth.register(domainId, body);
                await auth.revokeSession(domainId, session.sid);
                const created = await auth.createSession(domainId, user);
                session.sid = created.sid;
                session.user = user;
                session.csrfToken = created.csrfToken;
                return sendJson(res, 201, { ok: true, user: { id: user.id, name: user.name }, csrfToken: created.csrfToken }, { ...baseHeaders, 'Set-Cookie': sessionCookie(created.sid) });
            }

            if (method === 'POST' && path === '/auth/login') {
                const body = await readJsonBody(req, 16 * 1024);
                if (!body || Object.keys(body).sort().join(',') !== 'password,username') domain.fail('INVALID_BODY', 400);
                await rateLimiter.check(`auth-login:${req.socket.remoteAddress || 'unknown'}:${String(body.username || '').toLowerCase()}`, 60, 10);
                const user = await auth.authenticate(domainId, body);
                await auth.revokeSession(domainId, session.sid);
                const created = await auth.createSession(domainId, user);
                session.sid = created.sid;
                session.user = user;
                session.csrfToken = created.csrfToken;
                return sendJson(res, 200, { ok: true, user: { id: user.id, name: user.name }, csrfToken: created.csrfToken }, { ...baseHeaders, 'Set-Cookie': sessionCookie(created.sid) });
            }

            if (method === 'POST' && path === '/auth/password/forgot') {
                const body = await readJsonBody(req, 4 * 1024);
                if (!body || Object.keys(body).sort().join(',') !== 'username') domain.fail('INVALID_BODY', 400);
                await rateLimiter.check(`auth-forgot:${req.socket.remoteAddress || 'unknown'}`, 60, 5);
                await auth.requestPasswordReset(domainId, body);
                return sendJson(res, 200, { ok: true }, baseHeaders);
            }

            if (method === 'POST' && path === '/auth/password/reset') {
                const body = await readJsonBody(req, 4 * 1024);
                if (!body || Object.keys(body).sort().join(',') !== 'password,token') domain.fail('INVALID_BODY', 400);
                await rateLimiter.check(`auth-reset:${req.socket.remoteAddress || 'unknown'}`, 60, 10);
                await auth.resetPassword(domainId, body.token, body.password);
                return sendJson(res, 200, { ok: true }, baseHeaders);
            }

            if (method === 'GET' && path === '/auth/email/status') {
                requireSignedIn(session.user);
                const status = await auth.getEmailStatus(domainId, session.user.id);
                return sendJson(res, 200, status, baseHeaders);
            }

            if (method === 'POST' && path === '/auth/email/update') {
                requireSignedIn(session.user);
                const body = await readJsonBody(req, 4 * 1024);
                if (!body || Object.keys(body).sort().join(',') !== 'email') domain.fail('INVALID_BODY', 400);
                await rateLimiter.check(`auth-email-update:${session.user.id}`, 60, 10);
                await auth.updateEmail(domainId, session.user.id, body);
                return sendJson(res, 200, { ok: true }, baseHeaders);
            }

            if (method === 'POST' && path === '/auth/email/verify/request') {
                requireSignedIn(session.user);
                const body = await readJsonBody(req, 1024);
                if (Object.keys(body || {}).length) domain.fail('INVALID_BODY', 400);
                await rateLimiter.check(`auth-email-req:${session.user.id}`, 60, 5);
                const result = await auth.requestEmailVerification(domainId, session.user.id);
                return sendJson(res, 200, { ok: true, deliverable: result.deliverable }, baseHeaders);
            }

            if (method === 'POST' && path === '/auth/email/verify') {
                const body = await readJsonBody(req, 4 * 1024);
                if (!body || Object.keys(body).sort().join(',') !== 'token') domain.fail('INVALID_BODY', 400);
                await rateLimiter.check(`auth-email-verify:${req.socket.remoteAddress || 'unknown'}`, 60, 10);
                await auth.verifyEmail(domainId, body.token);
                return sendJson(res, 200, { ok: true }, baseHeaders);
            }

            if (method === 'GET' && path === '/dev/outbox') {
                if (!devLocal) domain.fail('NOT_FOUND', 404);
                return sendJson(res, 200, { passwordResets: [...devResetOutbox], emailVerifications: [...devEmailOutbox] }, baseHeaders);
            }

            if (method === 'POST' && path === '/auth/logout') {
                await auth.revokeSession(domainId, session.sid);
                return sendJson(res, 200, { ok: true }, { ...baseHeaders, 'Set-Cookie': sessionCookie('', 0) });
            }

            if (method === 'POST' && path === '/auth/password/change') {
                requireSignedIn(session.user);
                const body = await readJsonBody(req, 16 * 1024);
                if (!body || Object.keys(body).sort().join(',') !== 'currentPassword,newPassword') domain.fail('INVALID_BODY', 400);
                await rateLimiter.check(`auth-password:${session.user.id}`, 60, 10);
                await auth.changePassword(domainId, session.user.id, body.currentPassword, body.newPassword);
                return sendJson(res, 200, { ok: true }, { ...baseHeaders, 'Set-Cookie': sessionCookie('', 0) });
            }

            if (method === 'POST' && path === '/dev/role') {
                if (!devLocal) domain.fail('ROUTE_NOT_FOUND', 404);
                const body = await readJsonBody(req, 16 * 1024);
                const role = body.role as RoleName;
                if (!['guest', 'learner', 'author', 'admin'].includes(role)) {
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
                    admin: 'Dev Engineer',
                };
                const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 64) : defaultNames[role];
                session.user = buildUser(uid, name, role);
                await auth.updateSessionUser(domainId, session.sid, session.user, true);
                return sendJson(
                    res,
                    200,
                    {
                        domainId: session.domainId,
                        csrfToken: session.csrfToken,
                        user: session.user.id ? { id: session.user.id, name: session.user.name } : null,
                        permissions: {
                            author: session.user.permissions.author,
                            publish: session.user.permissions.publish,
                            rejudge: session.user.permissions.rejudge,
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
                    { contractVersion: 1, capabilities: await service.listSharedCapabilities() },
                    baseHeaders,
                );
            }

            if (method === 'GET' && path === '/leaderboard') {
                const limit = Math.max(1, Math.min(100, Math.floor(Number(url.searchParams.get('limit'))) || 50));
                const result = await service.leaderboard(session.domainId, limit);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'GET' && path === '/contests') {
                const result = await service.listContests(session.domainId, session.user);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'POST' && path === '/contests') {
                requirePerm(session.user.permissions.publish && session.user.permissions.readProblemData);
                await rateLimiter.check(`contest-create:${session.user.id}`, 60, 5);
                const body = await readJsonBody(req, 64 * 1024);
                const result = await service.createContest(session.domainId, session.user.id, body);
                return sendJson(res, 201, result, baseHeaders);
            }

            if (method === 'GET' && (match = /^\/contests\/([^/]+)$/.exec(path))) {
                const result = await service.contestDetail(session.domainId, match[1], session.user);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'POST' && (match = /^\/contests\/([^/]+)\/register$/.exec(path))) {
                await rateLimiter.check(`contest-register:${session.user.id}`, 60, 20);
                const body = await readJsonBody(req, 16 * 1024);
                if (Object.keys(body).length) domain.fail('UNEXPECTED_FIELD', 400);
                const result = await service.registerContest(session.domainId, match[1], session.user);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'GET' && (match = /^\/contests\/([^/]+)\/scoreboard$/.exec(path))) {
                const contest = await service.contestById(session.domainId, match[1]);
                const includeFrozenOut = url.searchParams.get('full') === 'true';
                if (includeFrozenOut) {
                    requirePerm(session.user.permissions.rejudge || contest.createdBy === session.user.id);
                }
                const result = await service.contestScoreboard(
                    session.domainId,
                    match[1],
                    includeFrozenOut,
                );
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'GET' && (match = /^\/contests\/([^/]+)\/clarifications$/.exec(path))) {
                const result = await service.listClarifications(session.domainId, match[1], session.user);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'POST' && (match = /^\/contests\/([^/]+)\/clarifications$/.exec(path))) {
                await rateLimiter.check(`contest-clarify:${session.user.id}`, 60, 10);
                const body = await readJsonBody(req, 16 * 1024);
                const result = await service.createClarification(session.domainId, match[1], session.user, body);
                return sendJson(res, 201, result, baseHeaders);
            }

            if (method === 'POST' && (match = /^\/contests\/([^/]+)\/clarifications\/([^/]+)\/answer$/.exec(path))) {
                await rateLimiter.check(`contest-answer:${session.user.id}`, 60, 20);
                const body = await readJsonBody(req, 16 * 1024);
                const result = await service.answerClarification(session.domainId, match[1], match[2], session.user, body);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'POST' && (match = /^\/contests\/([^/]+)\/archive$/.exec(path))) {
                requirePerm(session.user.permissions.publish || session.user.permissions.rejudge);
                const body = await readJsonBody(req, 16 * 1024);
                if (Object.keys(body).length) domain.fail('UNEXPECTED_FIELD', 400);
                const result = await service.archiveContest(
                    session.domainId,
                    match[1],
                    session.user.id,
                    session.user.permissions.rejudge,
                );
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'GET' && path === '/problems') {
                const queryObj = Object.fromEntries(url.searchParams.entries());
                const result = await service.catalog(session.domainId, session.user, queryObj);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'GET' && (match = /^\/problems\/([^/]+)$/.exec(path))) {
                const problemId = positiveInt(match[1], 'PROBLEM_ID');
                const pdoc = await authorizeProblem(problemId, session.user);
                const revision = await service.activeRevision(session.domainId, problemId);
                if (!revision) domain.fail('PROBLEM_NOT_PUBLISHED', 404);
                const [bookmarked, progress, bestStars] = await Promise.all([
                    service.getBookmark(session.domainId, problemId, session.user.id),
                    service.progress(session.domainId, session.user.id, problemId),
                    revision.manifest.mode === 'system_design'
                        ? service.bestStars(session.domainId, session.user.id, problemId)
                        : Promise.resolve(0),
                ]);
                return sendJson(
                    res,
                    200,
                    domain.publicProblem(revision, pdoc, { progress, bookmarked, bestStars }),
                    baseHeaders,
                );
            }

            if (method === 'POST' && (match = /^\/problems\/([^/]+)\/bookmark$/.exec(path))) {
                const problemId = positiveInt(match[1], 'PROBLEM_ID');
                await authorizeProblem(problemId, session.user);
                const body = await readJsonBody(req, 16 * 1024);
                if (typeof body.bookmarked !== 'boolean' || Object.keys(body).length !== 1) {
                    domain.fail('INVALID_BOOKMARK', 400);
                }
                await service.setBookmark(session.domainId, problemId, session.user.id, body.bookmarked);
                return sendJson(res, 200, { problemId, bookmarked: body.bookmarked }, baseHeaders);
            }

            if (method === 'GET' && path === '/submissions') {
                requireSignedIn(session.user);
                const pidParam = url.searchParams.get('problemId');
                const pageParam = url.searchParams.get('page');
                const result = await service.history(
                    session.domainId,
                    session.user.id,
                    pidParam ? positiveInt(pidParam, 'PROBLEM_ID') : undefined,
                    pageParam ? positiveInt(pageParam, 'PAGE') : 1,
                );
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'POST' && (path === '/submissions' || path === '/runs')) {
                requirePerm(session.user.permissions.submit);
                await rateLimiter.check(`submit:${session.user.id}`, 60, 20);
                const body = await readJsonBody(req, 512 * 1024);
                await authorizeProblem(positiveInt(body.problemId, 'PROBLEM_ID'), session.user);
                const purpose = path === '/runs' ? 'run' : 'submit';
                const result = await service.submit(session.domainId, session.user.id, purpose, body);
                return sendJson(res, 202, result, baseHeaders);
            }

            if (method === 'GET' && (match = /^\/submissions\/([^/]+)$/.exec(path))) {
                requireSignedIn(session.user);
                const record = await service.getRecord(
                    session.domainId,
                    match[1],
                    session.user.id,
                    session.user.permissions.readRecordCode,
                );
                await authorizeProblem(record.pid, session.user);
                return sendJson(res, 200, domain.publicRecord(record, true), baseHeaders);
            }

            if (method === 'POST' && (match = /^\/submissions\/([^/]+)\/cancel$/.exec(path))) {
                await rateLimiter.check(`cancel:${session.user.id}`, 60, 30);
                const rid = match[1];
                const staff = session.user.permissions.rejudge;
                const record = await service.getRecord(session.domainId, rid, session.user.id, staff);
                await authorizeProblem(record.pid, session.user);
                const result = await service.cancel(session.domainId, rid, session.user.id, staff);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'POST' && (match = /^\/admin\/submissions\/([^/]+)\/rejudge$/.exec(path))) {
                requirePerm(session.user.permissions.rejudge);
                await rateLimiter.check(`rejudge:${session.user.id}`, 60, 10);
                const body = await readJsonBody(req, 16 * 1024);
                if (Object.keys(body).some((k) => k !== 'revisionId')) domain.fail('UNEXPECTED_FIELD', 400);
                const rid = match[1];
                const record = await service.getRecord(session.domainId, rid, session.user.id, true);
                await authorizeProblem(record.pid, session.user);
                const result = await service.rejudge(session.domainId, rid, session.user.id, body.revisionId);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'POST' && (match = /^\/admin\/users\/(\d+)\/status$/.exec(path))) {
                requirePerm(session.user.permissions.rejudge);
                await rateLimiter.check(`admin-user-status:${session.user.id}`, 60, 30);
                const body = await readJsonBody(req, 4 * 1024);
                if (Object.keys(body).some((k) => k !== 'status' && k !== 'reason')) domain.fail('UNEXPECTED_FIELD', 400);
                if ('reason' in body && (typeof body.reason !== 'string' || !body.reason.length || body.reason.length > 200 || Array.from(body.reason).some((ch: string) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127))) domain.fail('INVALID_BODY', 400);
                const target = Number(match[1]);
                const requested = Array.from(String(body.status)).filter((ch: string) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127).join('').slice(0, 50);
                let result: any;
                try {
                    result = await auth.setUserStatus(session.domainId, target, body.status, session.user.id);
                } catch (error: any) {
                    const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
                    await service.log(session.domainId, session.user.id, 'admin.user.status.denied', `${target}:${requested}:${code}`);
                    throw error;
                }
                const reason = typeof body.reason === 'string' && body.reason ? `:${body.reason}` : '';
                await service.log(session.domainId, session.user.id, 'admin.user.status', `${target}:${requested}${reason}`);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'GET' && path === '/admin/operations') {
                requirePerm(session.user.permissions.rejudge);
                const [queue, activeValidations] = await Promise.all([
                    service.history(session.domainId, session.user.id, undefined, 1),
                    service.activeValidationCount(session.domainId),
                ]);
                const capabilities = await service.listSharedCapabilities();
                return sendJson(
                    res,
                    200,
                    {
                        capabilities,
                        ownRecentSubmissions: queue,
                        activeValidations,
                        limitations: [
                            ...(!capabilities.some((c) => c.customRunAvailable) ? ['CUSTOM_INPUT_NOT_CERTIFIED'] : []),
                        ],
                    },
                    baseHeaders,
                );
            }

            // Authoring routes
            if (method === 'POST' && path === '/authoring/problems') {
                requirePerm(session.user.permissions.author && session.user.permissions.readProblemData);
                await rateLimiter.check(`author:${session.user.id}`, 60, 10);
                const body = await readJsonBody(req, 5 * 1024 * 1024);
                if (Object.keys(body).some((k) => k !== 'manifest')) domain.fail('UNEXPECTED_FIELD', 400);
                const manifest = domain.validateManifest(body.manifest);
                const pid = await service.createProblemDoc(session.domainId, session.user.id, manifest, {
                    hidden: true,
                });
                const result = await service.createDraft(session.domainId, pid, session.user.id, manifest);
                return sendJson(res, 201, { problemId: pid, ...result }, baseHeaders);
            }

            if (method === 'GET' && (match = /^\/authoring\/problems\/([^/]+)\/revisions$/.exec(path))) {
                const pdoc = await authorizeAuthorProblem(match[1], session.user);
                const queryObj = Object.fromEntries(url.searchParams.entries());
                const result = await service.listRevisions(session.domainId, pdoc.docId, queryObj);
                return sendJson(res, 200, result, baseHeaders);
            }

            if (method === 'POST' && (match = /^\/authoring\/problems\/([^/]+)\/revisions$/.exec(path))) {
                const pdoc = await authorizePrivateProblem(match[1], session.user);
                await rateLimiter.check(`author:${session.user.id}`, 60, 10);
                const body = await readJsonBody(req, 5 * 1024 * 1024);
                if (Object.keys(body).some((k) => k !== 'manifest')) domain.fail('UNEXPECTED_FIELD', 400);
                const result = await service.createDraft(
                    session.domainId,
                    pdoc.docId,
                    session.user.id,
                    body.manifest,
                );
                return sendJson(res, 201, result, baseHeaders);
            }

            if (method === 'POST' && (match = /^\/authoring\/problems\/([^/]+)\/import$/.exec(path))) {
                const pdoc = await authorizePrivateProblem(match[1], session.user);
                await rateLimiter.check(`author:${session.user.id}`, 60, 10);
                const body = await readJsonBody(req, 12 * 1024 * 1024);
                let manifest: any;
                if (Object.keys(body).length === 1 && body.manifest) {
                    manifest = body.manifest;
                } else if (Object.keys(body).length === 1 && typeof body.archiveBase64 === 'string') {
                    if (
                        body.archiveBase64.length > Math.ceil((MAX_ARCHIVE * 4) / 3) + 4 ||
                        !/^[A-Za-z0-9+/]*={0,2}$/.test(body.archiveBase64)
                    ) {
                        domain.fail('INVALID_ARCHIVE_SIZE', 413);
                    }
                    manifest = readManifestZip(Buffer.from(body.archiveBase64, 'base64'));
                } else {
                    domain.fail('INVALID_IMPORT', 400);
                }
                const result = await service.createDraft(session.domainId, pdoc.docId, session.user.id, manifest);
                return sendJson(res, 201, result, baseHeaders);
            }

            if (
                method === 'GET' &&
                (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)$/.exec(path))
            ) {
                const pdoc = await authorizePrivateProblem(match[1], session.user);
                const revision = await service.revision(session.domainId, pdoc.docId, match[2]);
                if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
                await service.log(session.domainId, session.user.id, 'revision.private-read', revision._id);
                return sendJson(
                    res,
                    200,
                    {
                        revisionId: revision._id,
                        status: revision.status,
                        digest: revision.digest,
                        manifest: revision.manifest,
                    },
                    baseHeaders,
                );
            }

            if (
                method === 'GET' &&
                (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/preview$/.exec(path))
            ) {
                const pdoc = await authorizeAuthorProblem(match[1], session.user);
                const revision = await service.revision(session.domainId, pdoc.docId, match[2]);
                if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
                return sendJson(res, 200, domain.publicProblem(revision, pdoc), baseHeaders);
            }

            if (
                method === 'POST' &&
                (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/validate$/.exec(path))
            ) {
                const pdoc = await authorizePrivateProblem(match[1], session.user);
                await rateLimiter.check(`author:${session.user.id}`, 60, 10);
                const result = await service.validateDraft(
                    session.domainId,
                    pdoc.docId,
                    match[2],
                    session.user.id,
                );
                return sendJson(res, 200, result, baseHeaders);
            }

            if (
                method === 'POST' &&
                (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/publish$/.exec(path))
            ) {
                const pdoc = await authorizePrivateProblem(match[1], session.user);
                requirePerm(session.user.permissions.publish);
                await rateLimiter.check(`author:${session.user.id}`, 60, 10);
                const result = await service.publish(
                    session.domainId,
                    pdoc.docId,
                    match[2],
                    session.user.id,
                );
                return sendJson(res, 200, result, baseHeaders);
            }

            if (
                method === 'POST' &&
                (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/archive$/.exec(path))
            ) {
                const pdoc = await authorizeAuthorProblem(match[1], session.user);
                requirePerm(session.user.permissions.publish);
                const result = await service.archive(
                    session.domainId,
                    pdoc.docId,
                    match[2],
                    session.user.id,
                );
                return sendJson(res, 200, result, baseHeaders);
            }

            if (
                method === 'GET' &&
                (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/export$/.exec(path))
            ) {
                const pdoc = await authorizeAuthorProblem(match[1], session.user);
                const revision = await service.revision(session.domainId, pdoc.docId, match[2]);
                if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
                const full = url.searchParams.get('full') === 'true';
                if (full) {
                    requirePerm(session.user.permissions.readProblemData);
                    await service.log(session.domainId, session.user.id, 'revision.full-export', revision._id);
                }
                return sendJson(
                    res,
                    200,
                    full ? { manifest: revision.manifest } : domain.publicProblem(revision, pdoc),
                    {
                        ...baseHeaders,
                        'Content-Disposition': `attachment; filename="codenavi-${pdoc.docId}-${full ? 'judge' : 'public'}.json"`,
                    },
                );
            }

            domain.fail('ROUTE_NOT_FOUND', 404);
        } catch (error) {
            return sendError(res, error, baseHeaders);
        }
    }

    function staticSecurityHeaders() {
        return {
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'no-referrer',
            'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
            'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        };
    }

    async function serveStaticFile(res: ServerResponse, filePath: string, cacheControl: string) {
        try {
            const content = await readFile(filePath);
            const ext = extname(filePath).toLowerCase();
            res.writeHead(200, {
                'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
                'Cache-Control': cacheControl,
                ...staticSecurityHeaders(),
            });
            res.end(content);
        } catch {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
        }
    }

    const server: Server = createServer(async (req, res) => {
        try {
            for (const [name, value] of Object.entries(staticSecurityHeaders())) res.setHeader(name, value);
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
                await handleApi(req, res, url);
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
                pathname === '/codenavi/account' ||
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
        await Promise.all([service.initialize(), auth.initialize(), oidc.init()]);
        if (options.bootstrapAdminPassword) {
            await auth.ensureBootstrapAdmin(domainId, options.bootstrapAdminPassword);
        }
        cleanups.push(await registerSysDesignExecutor(service));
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
        start,
        close,
    };
}
