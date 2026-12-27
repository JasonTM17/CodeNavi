import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

const API = '/codenavi/api/v1';
const ROOT = join(import.meta.dirname, '..', '..');

/**
 * Deny-side contract checks for session cookies, session rotation, CSRF and
 * password reset. Every case here fails closed: an accepted request must never
 * be explained by an error, and a rejection must carry the specific guard code
 * that proves which check refused it.
 */

/** Codes produced by the CSRF/same-origin/JSON guard; anything else proves the guard passed. */
const CSRF_CODES = new Set(['CSRF', 'ORIGIN_MISMATCH', 'ORIGIN_REQUIRED', 'JSON_REQUIRED']);

interface RawInit {
    cookie?: string;
    csrf?: string | null;
    originHeader?: string | null;
    contentType?: string | null;
    body?: unknown;
    headers?: Record<string, string>;
}

async function request(origin: string, method: string, path: string, init: RawInit = {}) {
    const headers: Record<string, string> = { ...init.headers };
    if (init.cookie) headers.Cookie = init.cookie;
    let payload: string | undefined;
    if (method !== 'GET') {
        const contentType = init.contentType === undefined ? 'application/json' : init.contentType;
        if (contentType !== null) headers['Content-Type'] = contentType;
        const originHeader = init.originHeader === undefined ? origin : init.originHeader;
        if (originHeader !== null) headers.Origin = originHeader;
        if (init.csrf) headers['X-CodeNavi-CSRF'] = init.csrf;
        payload = JSON.stringify(init.body ?? {});
    }
    const res = await fetch(`${origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
    const headersWithSetCookie = res.headers as Headers & { getSetCookie?: () => string[] };
    const setCookies =
        typeof headersWithSetCookie.getSetCookie === 'function'
            ? headersWithSetCookie.getSetCookie()
            : [res.headers.get('set-cookie')].filter((value): value is string => Boolean(value));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, headers: res.headers, json, text, setCookie: setCookies[0] ?? null };
}

function parseCookie(header: string) {
    const [pair, ...parts] = header.split(';').map((part) => part.trim());
    const separator = pair.indexOf('=');
    const attributes = new Map<string, string>();
    for (const part of parts) {
        const index = part.indexOf('=');
        if (index === -1) attributes.set(part.toLowerCase(), '');
        else attributes.set(part.slice(0, index).toLowerCase(), part.slice(index + 1));
    }
    return { name: pair.slice(0, separator), value: pair.slice(separator + 1), attributes };
}

function sidOf(cookie: string) {
    const separator = cookie.indexOf('=');
    return cookie.slice(separator + 1);
}

class ClientSession {
    cookie = '';
    csrfToken = '';
    lastSetCookie: string | null = null;
    readonly origin: string;
    constructor(origin: string) {
        this.origin = origin;
    }

    async send(method: string, path: string, init: Omit<RawInit, 'cookie' | 'csrf'> = {}) {
        const response = await request(this.origin, method, path, {
            ...init,
            cookie: init.cookie ?? this.cookie,
            csrf: init.csrf === undefined ? this.csrfToken : init.csrf,
        });
        if (response.setCookie) {
            this.cookie = response.setCookie.split(';')[0];
            this.lastSetCookie = response.setCookie;
        }
        return response;
    }

    /** Loads `GET /session` and adopts its CSRF token (needed after any session rotation). */
    async refresh() {
        const response = await this.send('GET', `${API}/session`);
        assert.equal(response.status, 200);
        assert.ok(typeof response.json?.csrfToken === 'string' && response.json.csrfToken.length >= 32);
        this.csrfToken = response.json.csrfToken;
        return response;
    }
}

function assertSessionFlags(header: string, label: string, options: { secure: boolean }) {
    const { name, value, attributes } = parseCookie(header);
    assert.equal(name, 'codenavi_sid', `${label}: cookie name`);
    assert.equal(attributes.has('httponly'), true, `${label}: HttpOnly must always be set (${header})`);
    assert.equal(attributes.get('samesite')?.toLowerCase(), 'lax', `${label}: SameSite=Lax (${header})`);
    assert.equal(attributes.get('path'), '/', `${label}: Path=/ (${header})`);
    assert.equal(attributes.has('domain'), false, `${label}: host-only cookie, no Domain attribute (${header})`);
    if (options.secure || value === '') {
        assert.equal(attributes.has('secure'), true, `${label}: Secure must be set whenever secureCookies is configured (${header})`);
    } else {
        assert.equal(attributes.has('secure'), false, `${label}: Secure follows the secureCookies option, not the request protocol (${header})`);
    }
    return { name, value, attributes };
}

interface MutatingRoute {
    path: string;
    owner: string;
    file: string;
}

/**
 * Every source that can own API routes: one `controller/` directory per bounded
 * context, the edge controllers under `transport/controllers`, and the router
 * that mounts the pipeline. Reading the list from disk (instead of a fixed
 * array) is the point: a new POST route in a new controller is swept without
 * editing this test.
 */
function routeSourceDirectories(): string[] {
    const contextsRoot = join(ROOT, 'apps', 'api', 'src', 'contexts');
    const contextControllers = readdirSync(contextsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(contextsRoot, entry.name, 'controller')))
        .map((entry) => join(contextsRoot, entry.name, 'controller'));
    return [
        ...contextControllers,
        join(ROOT, 'apps', 'api', 'src', 'transport', 'controllers'),
        join(ROOT, 'apps', 'api', 'src', 'transport', 'router'),
    ];
}

function controllerFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return controllerFiles(full);
        return entry.name.endsWith('.ts') ? [full] : [];
    });
}

/** Turns a route regex literal into a concrete sample path: groups become `999999`. */
function samplePath(regexSource: string): string {
    const path = regexSource
        .replace(/^\^/, '')
        .replace(/\$$/, '')
        .replace(/\\\//g, '/')
        .replace(/\([^()]*\)/g, '999999')
        .replace(/\\\./g, '.');
    if (!path.startsWith('/')) throw new Error(`Cannot derive a sample path from /${regexSource}/`);
    return path;
}

function ownerOf(file: string): string {
    const match = /contexts\/([^/]+)\/controller\//.exec(file.replaceAll('\\', '/'));
    return match ? match[1] : 'transport';
}

/**
 * Extracts the routes whose branch tests `method === 'POST'`, resolving
 * `path === '…'` literals and `<CONST>.exec(path)` regex tables declared in the
 * same file. An unrecognised POST branch or a missing regex constant throws
 * instead of silently shrinking the sweep.
 */
function parseControllerSource(relativeFile: string, source: string) {
    assert.equal(
        (source.match(/method === '(?:PUT|PATCH|DELETE)'/g) ?? []).length,
        0,
        `${relativeFile}: no non-POST mutating route`,
    );
    // A `method !== 'GET'` line is only safe when it bails out before touching
    // state (`return false` / `fail`). Anything else is an uninspectable catch-all
    // mutating branch and must stop the discovery instead of slipping past CSRF.
    for (const line of source.split(/\r?\n/)) {
        if (!line.includes("method !== 'GET'")) continue;
        if (!line.includes('return false') && !line.includes('fail(')) {
            throw new Error(`${relativeFile}: uninspectable non-GET branch: ${line.trim()}`);
        }
    }
    const regexTables = new Map<string, string>();
    for (const line of source.split(/\r?\n/)) {
        const declaration = /^\s*const\s+(\w+)\s*=\s*\/(.+)\/;\s*$/.exec(line);
        if (declaration) regexTables.set(declaration[1], declaration[2]);
    }
    const routes: string[] = [];
    let postBranches = 0;
    for (const line of source.split(/\r?\n/)) {
        if (!line.includes("method === 'POST'")) continue;
        postBranches += 1;
        const literals = [...line.matchAll(/(?:ctx\.)?path === '([^']+)'/g)].map((match) => match[1]);
        const viaRegex = [...line.matchAll(/(\w+)\.exec\((?:ctx\.)?path\)/g)].map((match) => match[1]);
        const paths = [...literals];
        for (const name of viaRegex) {
            const table = regexTables.get(name);
            if (!table) throw new Error(`${relativeFile}: POST branch uses ${name}.exec(path) but no regex constant was found`);
            paths.push(samplePath(table));
        }
        if (!paths.length) throw new Error(`${relativeFile}: unrecognised POST branch: ${line.trim()}`);
        routes.push(...paths);
    }
    return { routes, postBranches };
}

/**
 * Reads every controller source on disk and builds the mutating-route inventory
 * from it. A controller that cannot be read fails loudly.
 */
function discoverMutatingRoutes() {
    const files = routeSourceDirectories().flatMap(controllerFiles);
    const routes: MutatingRoute[] = [];
    const owners = new Set<string>();
    let postBranches = 0;
    for (const file of files) {
        let source: string;
        try {
            source = readFileSync(file, 'utf8');
        } catch (error) {
            throw new Error(`Unreadable controller ${file}: ${(error as Error).message}`);
        }
        const relativeFile = file.replace(ROOT, '').replaceAll('\\', '/').replace(/^\//, '');
        const parsed = parseControllerSource(relativeFile, source);
        postBranches += parsed.postBranches;
        if (parsed.routes.length) owners.add(ownerOf(file));
        for (const path of parsed.routes) routes.push({ path, owner: ownerOf(file), file: relativeFile });
    }
    return { routes, owners, postBranches, files };
}

const INVENTORY = discoverMutatingRoutes();

test('the mutating route inventory is discovered from every controller on disk and covers the known surface', () => {
    assert.ok(INVENTORY.files.length > 0, 'controller discovery found no files');
    assert.ok(INVENTORY.routes.length > 0, 'controller discovery found no POST route');
    // Discovery must not silently shrink: 29 routes today. Updating this floor is
    // deliberate work, never an accident of a controller rename or a path change.
    assert.ok(
        INVENTORY.routes.length >= 29,
        `route discovery shrank to ${INVENTORY.routes.length}; if routes were removed on purpose, lower this floor`,
    );
    // Minimum coverage, not an exhaustive list: a new context may add routes but
    // must not replace one of the six families that already mutate state.
    for (const owner of ['identity', 'submission', 'game', 'contest', 'catalog', 'authoring']) {
        assert.equal(INVENTORY.owners.has(owner), true, `${owner} context contributes at least one POST route`);
    }
    const seen = new Set<string>();
    for (const route of INVENTORY.routes) {
        assert.equal(route.path.startsWith('/'), true, `${route.file}: sample path starts with / (${route.path})`);
        assert.equal(/[()\\]/.test(route.path), false, `${route.file}: sample path ${route.path} keeps no regex syntax`);
        assert.equal(seen.has(route.path), false, `duplicate mutating route ${route.path} (${route.file})`);
        seen.add(route.path);
    }
    assert.ok(INVENTORY.postBranches > 0, 'every controller POST branch was parsed');
    assert.ok(
        INVENTORY.routes.length >= INVENTORY.postBranches,
        'each POST branch produced at least one route (28 branches → 29 routes today)',
    );
});

test('a POST route added to a previously unlisted controller is discovered and swept (self-test of the parser)', () => {
    // The shape a new `contexts/judging/controller` route would take, including the
    // `ctx.` receiver style and a regex route table declared in the same file.
    const newController = [
        "const REVIEW = /^\\/judging\\/queues\\/([^/]+)\\/review$/;",
        'export const handleJudgingApi: ApiRouteHandler = async (ctx) => {',
        "    if (ctx.method === 'POST' && ctx.path === '/judging/queues') {",
        "    if (ctx.method === 'POST' && (match = REVIEW.exec(ctx.path))) {",
    ].join('\n');
    const parsed = parseControllerSource('contexts/judging/controller/judging-controller.ts', newController);
    assert.equal(parsed.postBranches, 2, 'both synthetic POST branches are found');
    assert.deepEqual(parsed.routes, ['/judging/queues', '/judging/queues/999999/review'], 'literal and regex routes are resolved');
    // A branch this parser cannot resolve must fail loudly, never be dropped.
    assert.throws(
        () => parseControllerSource('contexts/judging/controller/judging-controller.ts', "if (ctx.method === 'POST' && ctx.path === MUTABLE_PATH) {"),
        /unrecognised POST branch/,
        'an unparseable POST branch fails discovery instead of being skipped',
    );
});


test('cookie flags are fixed at issue time: HttpOnly/SameSite=Lax/Path=/ always, Secure only from the secureCookies option', async () => {
    const plain = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false });
    const plainInfo = await plain.start();
    const jar = new ClientSession(plainInfo.origin);
    try {
        const guest = await jar.refresh();
        assert.ok(jar.lastSetCookie, 'the first session response must issue the session cookie');
        const guestCookie = assertSessionFlags(jar.lastSetCookie as string, 'guest bootstrap', { secure: false });
        assert.match(guestCookie.value, /^[a-f0-9]{64}$/, 'session id is 32 random bytes, hex encoded');
        assert.equal(guestCookie.attributes.get('max-age'), '604800', 'guest session survives one week');
        assert.equal(guest.headers.get('strict-transport-security'), null, 'no HSTS when secureCookies is off');
        // The session payload carries the CSRF token, so it must stay same-origin-only and uncached.
        assert.equal(guest.headers.get('access-control-allow-origin'), null, 'no CORS read of the CSRF token');
        assert.equal(guest.headers.get('access-control-allow-credentials'), null, 'no credentialed cross-origin read');
        assert.equal(guest.headers.get('cache-control'), 'no-store', 'the CSRF token must never be cached');

        const registered = await jar.send('POST', `${API}/auth/register`, {
            body: { username: 'cookie-flags', displayName: 'Cookie Flags', password: 'cookie flags password long enough' },
            headers: { 'X-Forwarded-Proto': 'https' },
        });
        assert.equal(registered.status, 201);
        jar.csrfToken = registered.json.csrfToken;
        assertSessionFlags(jar.lastSetCookie as string, 'rotated after register', { secure: false });
        // FINDING (informational): the guard never reads X-Forwarded-Proto, so an HTTPS
        // claim on a plain-HTTP deployment cannot add Secure. Deployment must set the flag.
        assert.equal(registered.headers.get('strict-transport-security'), null, 'Forwarded protocol does not enable HSTS');

        const loggedIn = await jar.send('POST', `${API}/auth/login`, {
            body: { username: 'cookie-flags', password: 'cookie flags password long enough' },
            headers: { 'X-Forwarded-Proto': 'https' },
        });
        assert.equal(loggedIn.status, 200);
        jar.csrfToken = loggedIn.json.csrfToken;
        const loginCookie = assertSessionFlags(jar.lastSetCookie as string, 'login with forwarded https', { secure: false });
        assert.equal(String(jar.lastSetCookie).includes('Secure'), false, 'login cookie gains no Secure attribute from the forwarded header');
        assert.notEqual(loginCookie.value, guestCookie.value, 'login rotates the session id');
    } finally {
        await plain.close();
    }

    const hardened = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false, secureCookies: true });
    const hardenedInfo = await hardened.start();
    const secureJar = new ClientSession(hardenedInfo.origin);
    try {
        const response = await secureJar.refresh();
        assert.ok(secureJar.lastSetCookie, 'hardened app issues a session cookie');
        assertSessionFlags(secureJar.lastSetCookie as string, 'secureCookies enabled', { secure: true });
        assert.equal(
            response.headers.get('strict-transport-security'),
            'max-age=31536000; includeSubDomains',
            'Secure and HSTS come from the same secureCookies switch',
        );
        // The cookie is Secure even though this test speaks plain http://: the flag is
        // configuration-driven, so a downgrade claim cannot strip it either.
        const downgrade = await request(hardenedInfo.origin, 'GET', `${API}/session`, {
            headers: { 'X-Forwarded-Proto': 'http' },
        });
        assert.ok(downgrade.setCookie, 'downgrade attempt still receives a cookie');
        assertSessionFlags(downgrade.setCookie as string, 'forwarded http downgrade claim', { secure: true });
    } finally {
        await hardened.close();
    }
});

test('login/register rotate the session id and logout invalidates the cookie on mutating routes', async () => {
    const store = new MemoryStore();
    const app = createApp({ store, devLocal: false, port: 0, worker: false, seedProblems: false });
    const info = await app.start();
    const origin = info.origin;
    const jar = new ClientSession(origin);
    const password = 'rotation password with enough length';
    try {
        await jar.refresh();
        const guestCookie = jar.cookie;
        const guestCsrf = jar.csrfToken;

        const registered = await jar.send('POST', `${API}/auth/register`, {
            body: { username: 'rotate-me', displayName: 'Rotate Me', password },
        });
        assert.equal(registered.status, 201);
        const authenticatedCookie = jar.cookie;
        const authenticatedCsrf = registered.json.csrfToken;
        jar.csrfToken = authenticatedCsrf;
        assert.notEqual(authenticatedCookie, guestCookie, 'registration rotates the session id');
        assert.notEqual(authenticatedCsrf, guestCsrf, 'rotation regenerates the CSRF token');

        // The pre-login identifier is not an authenticated session id any more.
        const replayGuest = await request(origin, 'GET', `${API}/session`, { cookie: guestCookie });
        assert.equal(replayGuest.status, 200);
        assert.equal(replayGuest.json.user, null, 'pre-registration session id resolves to a guest');

        const guestMutation = await request(origin, 'POST', `${API}/auth/email/update`, {
            cookie: guestCookie,
            csrf: guestCsrf,
            body: { email: 'stale-guest@example.com' },
        });
        assert.equal(guestMutation.status, 401, 'stale pre-registration cookie is refused on a mutating route');
        assert.equal(guestMutation.json.error.code, 'AUTHENTICATION_REQUIRED');
        const untouched = await store.collection('codenavi.auth.users').findOne({ username: 'rotate-me' });
        assert.ok(untouched);
        assert.equal(untouched.email, undefined, 'the refused request wrote nothing');

        // A fresh guest logging in must also get a new identifier.
        const plainGuest = new ClientSession(origin);
        await plainGuest.refresh();
        const preLoginCookie = plainGuest.cookie;
        const preLoginCsrf = plainGuest.csrfToken;
        const login = await plainGuest.send('POST', `${API}/auth/login`, { body: { username: 'rotate-me', password } });
        assert.equal(login.status, 200);
        const postLoginCookie = plainGuest.cookie;
        plainGuest.csrfToken = login.json.csrfToken;
        assert.notEqual(postLoginCookie, preLoginCookie, 'login rotates the session id');
        assert.equal((await request(origin, 'GET', `${API}/session`, { cookie: preLoginCookie })).json.user, null);
        const preLoginMutation = await request(origin, 'POST', `${API}/auth/email/update`, {
            cookie: preLoginCookie,
            csrf: preLoginCsrf,
            body: { email: 'pre-login@example.com' },
        });
        assert.equal(preLoginMutation.status, 401, 'pre-login session id cannot be replayed as authenticated');
        assert.equal(preLoginMutation.json.error.code, 'AUTHENTICATION_REQUIRED');
        // Rotation is per-session: a second tab of the same account must not clobber the first.
        const firstTab = await request(origin, 'GET', `${API}/session`, { cookie: authenticatedCookie });
        assert.equal(firstTab.json.user?.name, 'Rotate Me', 'the first session of the same account survives a second login');

        // Logout clears the cookie and kills the server-side session.
        const logout = await jar.send('POST', `${API}/auth/logout`, { body: {} });
        assert.equal(logout.status, 200);
        const cleared = parseCookie(jar.lastSetCookie as string);
        assert.equal(cleared.name, 'codenavi_sid');
        assert.equal(cleared.value, '', 'logout blanks the cookie value');
        assert.equal(cleared.attributes.get('max-age'), '0', 'logout expires the cookie immediately');
        assert.equal(cleared.attributes.has('httponly'), true, 'the clearing cookie keeps HttpOnly');
        assert.equal(cleared.attributes.get('samesite')?.toLowerCase(), 'lax', 'the clearing cookie keeps SameSite=Lax');

        const staleSession = await request(origin, 'GET', `${API}/session`, { cookie: authenticatedCookie });
        assert.equal(staleSession.status, 200);
        assert.equal(staleSession.json.user, null, 'revoked session id no longer resolves the user');
        const staleMutation = await request(origin, 'POST', `${API}/auth/email/update`, {
            cookie: authenticatedCookie,
            csrf: authenticatedCsrf,
            body: { email: 'after-logout@example.com' },
        });
        assert.equal(staleMutation.status, 401, 'post-logout cookie is rejected on a mutating route');
        assert.equal(staleMutation.json.error.code, 'AUTHENTICATION_REQUIRED');
        const stillUntouched = await store.collection('codenavi.auth.users').findOne({ username: 'rotate-me' });
        assert.equal(stillUntouched.email, undefined, 'the post-logout replay wrote nothing');
    } finally {
        await app.close();
    }
});

test('every mutating route rejects a missing token, a foreign origin and a non-JSON body', async () => {
    const store = new MemoryStore();
    const app = createApp({ store, devLocal: false, port: 0, worker: false, seedProblems: false });
    const info = await app.start();
    const origin = info.origin;
    const jar = new ClientSession(origin);
    try {
        await jar.refresh();
        // Public auth routes are inside the post-auth allowlist but must still be CSRF-guarded.
        const guestLoginWithoutToken = await request(origin, 'POST', `${API}/auth/login`, {
            body: { username: 'nobody', password: 'guest login attempt long enough' },
        });
        assert.equal(guestLoginWithoutToken.status, 403);
        assert.equal(guestLoginWithoutToken.json.error.code, 'CSRF', 'guest login still requires the CSRF token');

        const registered = await jar.send('POST', `${API}/auth/register`, {
            body: { username: 'csrf-sweep', displayName: 'CSRF Sweep', password: 'csrf sweep password long enough' },
        });
        assert.equal(registered.status, 201);
        jar.csrfToken = registered.json.csrfToken;
        const authenticatedCookie = jar.cookie;
        const authenticatedCsrf = jar.csrfToken;

        // The guard runs before the routes, so a cross-site fetch is refused outright.
        const crossSite = await request(origin, 'POST', `${API}/problems/999999/bookmark`, {
            cookie: authenticatedCookie,
            csrf: authenticatedCsrf,
            headers: { 'Sec-Fetch-Site': 'cross-site' },
            body: {},
        });
        assert.equal(crossSite.status, 403);
        assert.equal(crossSite.json.error.code, 'ORIGIN_MISMATCH', 'Sec-Fetch-Site: cross-site is refused');

        // Control: a GET route through the same router is not CSRF-gated.
        const safeRead = await request(origin, 'GET', `${API}/session`, { cookie: authenticatedCookie });
        assert.equal(safeRead.status, 200, 'GET is not CSRF-guarded');
        const safeCatalogRead = await request(origin, 'GET', `${API}/problems/999999`, { cookie: authenticatedCookie });
        assert.equal(safeCatalogRead.status, 404, 'the GET reaches the catalog route, which reports the missing problem');
        assert.equal(CSRF_CODES.has(String(safeCatalogRead.json?.error?.code)), false, 'the GET control is never refused by the CSRF guard');

        // Unsafe methods outside POST are covered by the same guard, so a future
        // PUT/PATCH/DELETE route cannot bypass it. No such route exists today.
        const tokenlessPut = await request(origin, 'PUT', `${API}/auth/email/update`, {
            cookie: authenticatedCookie,
            originHeader: origin,
            body: {},
        });
        assert.equal(tokenlessPut.status, 403, 'a token-less PUT is refused by the CSRF guard');
        assert.equal(tokenlessPut.json.error.code, 'CSRF');

        const tokenlessDelete = await request(origin, 'DELETE', `${API}/session`, {
            cookie: authenticatedCookie,
            originHeader: origin,
            body: {},
        });
        assert.equal(tokenlessDelete.status, 403, 'a token-less DELETE is refused by the CSRF guard');
        assert.equal(tokenlessDelete.json.error.code, 'CSRF');

        // With a valid token the guard lets the request through; routing (not the
        // guard) is what reports the route as absent.
        const tokenedPut = await request(origin, 'PUT', `${API}/auth/email/update`, {
            cookie: authenticatedCookie,
            originHeader: origin,
            csrf: authenticatedCsrf,
            body: {},
        });
        assert.equal(tokenedPut.status, 404, 'a tokened PUT reaches the router, which has no such route');
        assert.equal(tokenedPut.json.error.code, 'ROUTE_NOT_FOUND');

        let logoutSetCookie: string | null = null;
        // Sweep every discovered route. Session-revoking routes must run last, so
        // `/auth/logout` is moved to the end; a future route with that property needs
        // the same treatment here.
        const sweptRoutes = [...INVENTORY.routes].sort((left, right) => left.path.localeCompare(right.path));
        const logoutPosition = sweptRoutes.findIndex((route) => route.path === '/auth/logout');
        if (logoutPosition !== -1) sweptRoutes.push(...sweptRoutes.splice(logoutPosition, 1));
        let sweepAttempts = 0;
        for (const route of sweptRoutes) {
            const label = `${route.owner} ${route.path}`;
            const missing = await request(origin, 'POST', `${API}${route.path}`, {
                cookie: authenticatedCookie,
                originHeader: origin,
                body: {},
            });
            assert.equal(missing.status, 403, `${label}: missing CSRF token must fail closed`);
            assert.equal(missing.json.error.code, 'CSRF', `${label}: missing token is reported as CSRF`);

            const foreign = await request(origin, 'POST', `${API}${route.path}`, {
                cookie: authenticatedCookie,
                csrf: authenticatedCsrf,
                originHeader: 'http://evil.example',
                body: {},
            });
            assert.equal(foreign.status, 403, `${label}: foreign origin must fail closed`);
            assert.equal(foreign.json.error.code, 'ORIGIN_MISMATCH', `${label}: foreign origin is reported as ORIGIN_MISMATCH`);

            const notJson = await request(origin, 'POST', `${API}${route.path}`, {
                cookie: authenticatedCookie,
                csrf: authenticatedCsrf,
                contentType: 'text/plain',
                body: {},
            });
            assert.equal(notJson.status, 415, `${label}: non-JSON POST must fail closed`);
            assert.equal(notJson.json.error.code, 'JSON_REQUIRED', `${label}: non-JSON is reported as JSON_REQUIRED`);

            // Same-origin with a valid token: the guard must hand over to the route,
            // whatever that route then answers (validation, permissions, 404 ...).
            const valid = await request(origin, 'POST', `${API}${route.path}`, {
                cookie: authenticatedCookie,
                csrf: authenticatedCsrf,
                originHeader: origin,
                body: {},
            });
            const validCode = valid.json?.error?.code;
            assert.equal(CSRF_CODES.has(String(validCode)), false, `${label}: valid token must pass the guard, saw ${valid.status}/${validCode}`);
            sweepAttempts += 4;
            if (route.path === '/auth/logout') {
                assert.equal(valid.status, 200, 'the swept session can still log out');
                logoutSetCookie = valid.setCookie;
            }
        }
        // Requirement 1: the discovered inventory and the executed sweep must agree.
        assert.equal(
            sweepAttempts,
            INVENTORY.routes.length * 4,
            `sweep ran ${sweepAttempts} scenarios for ${INVENTORY.routes.length} discovered routes (4 each)`,
        );

        // The loop ends with logout: the caller's cookie must now be dead everywhere.
        assert.ok(logoutSetCookie, 'logout must return a clearing Set-Cookie header');
        const cleared = parseCookie(logoutSetCookie as string);
        assert.equal(cleared.value, '', 'logout blanks the cookie value');
        assert.equal(cleared.attributes.get('max-age'), '0', 'logout expires the cookie immediately');
        const deadMutation = await request(origin, 'POST', `${API}/auth/email/update`, {
            cookie: authenticatedCookie,
            csrf: authenticatedCsrf,
            body: { email: 'sweep-after-logout@example.com' },
        });
        assert.equal(deadMutation.status, 401, 'the swept session cannot mutate after logout');
        assert.equal(deadMutation.json.error.code, 'AUTHENTICATION_REQUIRED');
        const sweepDoc = await store.collection('codenavi.auth.users').findOne({ username: 'csrf-sweep' });
        assert.equal(sweepDoc.email, undefined, 'no mutating route wrote anything during the sweep');
    } finally {
        await app.close();
    }
});

test('password reset is enumeration-safe, token-confidential, single-use, re-issue invalidated and expiry-checked', async () => {
    const store = new MemoryStore();
    const delivered: Array<{ username: string; token: string }> = [];
    const app = createApp({
        store,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        passwordResetDelivery: async (_domainId: string, username: string, _email: string | null, token: string) => {
            delivered.push({ username, token });
        },
    });
    const info = await app.start();
    const origin = info.origin;
    const jar = new ClientSession(origin);
    const originalPassword = 'original reset password long enough';
    try {
        await jar.refresh();
        const registered = await jar.send('POST', `${API}/auth/register`, {
            body: { username: 'reset-contract', displayName: 'Reset Contract', password: originalPassword },
        });
        assert.equal(registered.status, 201);
        jar.csrfToken = registered.json.csrfToken;

        const unknown = await jar.send('POST', `${API}/auth/password/forgot`, { body: { username: 'no-such-account' } });
        const known = await jar.send('POST', `${API}/auth/password/forgot`, { body: { username: 'reset-contract' } });
        assert.equal(unknown.status, 200);
        assert.equal(known.status, 200);
        assert.equal(unknown.text, known.text, 'unknown and existing accounts get a byte-identical body');
        assert.equal(unknown.headers.get('content-type'), known.headers.get('content-type'));
        assert.equal(delivered.length, 1, 'only the real account produces a delivery');
        assert.equal(delivered[0].username, 'reset-contract');
        const token = delivered[0].token;
        assert.match(token, /^[a-f0-9]{64}$/, 'reset token is 32 random bytes, hex encoded');
        assert.equal(known.text.includes(token), false, 'the API response never echoes the reset token');

        // A valid reset consumes the token exactly once and revokes the live session.
        const newPassword = 'replacement reset password long enough';
        const preResetCookie = jar.cookie;
        const preResetCsrf = jar.csrfToken;
        const reset = await jar.send('POST', `${API}/auth/password/reset`, { body: { token, password: newPassword } });
        assert.equal(reset.status, 200);
        const revokedRead = await request(origin, 'GET', `${API}/session`, { cookie: preResetCookie });
        assert.equal(revokedRead.json.user, null, 'a successful reset revokes the caller session');
        const revokedMutation = await request(origin, 'POST', `${API}/auth/email/update`, {
            cookie: preResetCookie,
            csrf: preResetCsrf,
            body: { email: 'after-reset@example.com' },
        });
        assert.equal(revokedMutation.status, 401, 'the pre-reset cookie cannot mutate afterwards');
        assert.equal(revokedMutation.json.error.code, 'AUTHENTICATION_REQUIRED');
        await jar.refresh();
        const replay = await jar.send('POST', `${API}/auth/password/reset`, { body: { token, password: newPassword } });
        assert.equal(replay.status, 400, 'a consumed token cannot be replayed');
        assert.equal(replay.json.error.code, 'INVALID_RESET_TOKEN');

        // Re-issue: only the newest outstanding token is live.
        await jar.send('POST', `${API}/auth/password/forgot`, { body: { username: 'reset-contract' } });
        const superseded = delivered[1].token;
        await jar.send('POST', `${API}/auth/password/forgot`, { body: { username: 'reset-contract' } });
        const newest = delivered[2].token;
        const stale = await jar.send('POST', `${API}/auth/password/reset`, { body: { token: superseded, password: 'stale token password long enough' } });
        assert.equal(stale.status, 400, 'a superseded token is rejected');
        assert.equal(stale.json.error.code, 'INVALID_RESET_TOKEN');

        // Expiry: the store row is backdated, then the live token must stop working.
        const rows = store.collection('codenavi.auth.resets');
        const row = await rows.findOne({});
        assert.ok(row, 'the reset row exists for the account');
        await rows.updateOne({ _id: row._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
        const expired = await jar.send('POST', `${API}/auth/password/reset`, { body: { token: newest, password: 'expired token password long enough' } });
        assert.equal(expired.status, 400, 'an expired token is rejected');
        assert.equal(expired.json.error.code, 'INVALID_RESET_TOKEN');

        // Nothing above changed the password except the one successful reset.
        const relogin = new ClientSession(origin);
        await relogin.refresh();
        const login = await relogin.send('POST', `${API}/auth/login`, {
            body: { username: 'reset-contract', password: newPassword },
        });
        assert.equal(login.status, 200, 'the successful reset password still works');
        const oldLoginJar = new ClientSession(origin);
        await oldLoginJar.refresh();
        const oldLogin = await oldLoginJar.send('POST', `${API}/auth/login`, {
            body: { username: 'reset-contract', password: originalPassword },
        });
        assert.equal(oldLogin.status, 401, 'the pre-reset password is dead');
    } finally {
        await app.close();
    }
});

test('a Bearer header never overrides cookie identity and CSRF tokens are not portable across sessions', async () => {
    const store = new MemoryStore();
    const app = createApp({ store, devLocal: false, port: 0, worker: false, seedProblems: false });
    const info = await app.start();
    const origin = info.origin;
    const alice = new ClientSession(origin);
    const bob = new ClientSession(origin);
    const alicePassword = 'alice session password long enough';
    const bobPassword = 'bob session password long enough';
    try {
        await alice.refresh();
        const aliceRegistered = await alice.send('POST', `${API}/auth/register`, {
            body: { username: 'session-alice', displayName: 'Session Alice', password: alicePassword },
        });
        assert.equal(aliceRegistered.status, 201);
        alice.csrfToken = aliceRegistered.json.csrfToken;

        await bob.refresh();
        const bobRegistered = await bob.send('POST', `${API}/auth/register`, {
            body: { username: 'session-bob', displayName: 'Session Bob', password: bobPassword },
        });
        assert.equal(bobRegistered.status, 201);
        bob.csrfToken = bobRegistered.json.csrfToken;
        assert.notEqual(aliceRegistered.json.user.id, bobRegistered.json.user.id, 'the two accounts are distinct');
        const aliceId = aliceRegistered.json.user.id;
        const bobId = bobRegistered.json.user.id;
        const bobSid = sidOf(bob.cookie);

        // Cookie identity wins; a foreign Bearer token grants nothing.
        const mixed = await request(origin, 'GET', `${API}/session`, {
            cookie: alice.cookie,
            headers: { Authorization: `Bearer ${bobSid}` },
        });
        assert.equal(mixed.status, 200);
        assert.equal(mixed.json.user.id, aliceId, 'cookie identity is preserved, no escalation to Bob');
        assert.notEqual(mixed.json.user.id, bobId);

        const bearerOnly = await request(origin, 'GET', `${API}/session`, {
            headers: { Authorization: `Bearer ${bobSid}` },
        });
        assert.equal(bearerOnly.status, 200);
        assert.equal(bearerOnly.json.user, null, 'a Bearer token alone is not an API authentication channel');
        assert.ok(bearerOnly.setCookie, 'the Bearer-only request is treated as a fresh guest');

        // Mixed credentials on a mutating route still act as the cookie owner only.
        const mixedMutation = await request(origin, 'POST', `${API}/auth/email/update`, {
            cookie: alice.cookie,
            csrf: alice.csrfToken,
            headers: { Authorization: `Bearer ${bobSid}` },
            body: { email: 'alice@example.com' },
        });
        assert.equal(mixedMutation.status, 200, 'Alice can still act with her own cookie and token');
        assert.equal(mixedMutation.json.error, undefined);
        const aliceDoc = await store.collection('codenavi.auth.users').findOne({ username: 'session-alice' });
        const bobDoc = await store.collection('codenavi.auth.users').findOne({ username: 'session-bob' });
        assert.equal(aliceDoc.email, 'alice@example.com', 'the write landed on the cookie owner');
        assert.equal(bobDoc.email, undefined, 'the Bearer owner was not touched');

        // A CSRF token from another session is worthless, on private and public POSTs alike.
        const crossedPrivate = await request(origin, 'POST', `${API}/auth/email/update`, {
            cookie: bob.cookie,
            csrf: alice.csrfToken,
            body: { email: 'crossed@example.com' },
        });
        assert.equal(crossedPrivate.status, 403, 'a foreign CSRF token is refused on a signed-in route');
        assert.equal(crossedPrivate.json.error.code, 'CSRF');
        const crossedPublic = await request(origin, 'POST', `${API}/auth/login`, {
            cookie: alice.cookie,
            csrf: bob.csrfToken,
            body: { username: 'session-bob', password: bobPassword },
        });
        assert.equal(crossedPublic.status, 403, 'a foreign CSRF token is refused on a public route too');
        assert.equal(crossedPublic.json.error.code, 'CSRF');
        assert.equal(bobDoc.email, undefined, 'the crossed private request wrote nothing');
    } finally {
        await app.close();
    }
});

test('server-side session expiry is enforced independently of the cookie Max-Age', async () => {
    const store = new MemoryStore();
    const app = createApp({ store, devLocal: false, port: 0, worker: false, seedProblems: false });
    const info = await app.start();
    const origin = info.origin;
    const jar = new ClientSession(origin);
    try {
        await jar.refresh();
        const registered = await jar.send('POST', `${API}/auth/register`, {
            body: { username: 'expiry-contract', displayName: 'Expiry Contract', password: 'expiry contract password long enough' },
        });
        assert.equal(registered.status, 201);
        jar.csrfToken = registered.json.csrfToken;
        // The browser still believes the cookie is fresh for a week ...
        assert.equal(parseCookie(jar.lastSetCookie as string).attributes.get('max-age'), '604800');
        // ... but the server row is the authority; the CSRF token identifies exactly one row.
        const sessions = store.collection('codenavi.auth.sessions');
        const row = await sessions.findOne({ csrfToken: jar.csrfToken });
        assert.ok(row, 'the presented CSRF token belongs to one session row');
        assert.equal(row.uid, registered.json.user.id, 'the row belongs to the registered account');
        await sessions.updateOne({ _id: row._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

        const expiredRead = await request(origin, 'GET', `${API}/session`, { cookie: jar.cookie });
        assert.equal(expiredRead.status, 200);
        assert.equal(expiredRead.json.user, null, 'an expired server-side session resolves as a guest');
        const expiredMutation = await request(origin, 'POST', `${API}/auth/email/update`, {
            cookie: jar.cookie,
            csrf: jar.csrfToken,
            body: { email: 'expired-session@example.com' },
        });
        assert.equal(expiredMutation.status, 401, 'an expired server-side session cannot mutate');
        assert.equal(expiredMutation.json.error.code, 'AUTHENTICATION_REQUIRED');
        const account = await store.collection('codenavi.auth.users').findOne({ username: 'expiry-contract' });
        assert.equal(account.email, undefined, 'the expired-session request wrote nothing');
    } finally {
        await app.close();
    }
});

test('logout stays reachable once the sid was revoked, so a stale client is not stuck at 401', async () => {
    const app = createApp({ devLocal: false, port: 0, worker: false, seedProblems: false });
    const info = await app.start();
    try {
        const jar = new ClientSession(info.origin);
        await jar.refresh();
        const registered = await jar.send('POST', `${API}/auth/register`, {
            body: { username: 'stale-logout', displayName: 'Stale Logout', password: 'stale logout password' },
        });
        assert.equal(registered.status, 201);
        jar.csrfToken = registered.json.csrfToken;
        const staleCookie = jar.cookie;

        const firstLogout = await jar.send('POST', `${API}/auth/logout`, { body: {} });
        assert.equal(firstLogout.status, 200, 'the live session logs out');

        // The client still holds the revoked sid. Re-resolving it mints a guest
        // session; logout must be callable from that guest state.
        const guest = await request(info.origin, 'GET', `${API}/session`, { cookie: staleCookie });
        assert.equal(guest.json.user, null, 'a revoked sid resolves as a guest');
        const guestCookie = guest.setCookie ? guest.setCookie.split(';')[0] : staleCookie;
        const second = await request(info.origin, 'POST', `${API}/auth/logout`, {
            cookie: guestCookie,
            csrf: guest.json.csrfToken,
            body: {},
        });
        assert.equal(second.status, 200, 'a guest can clear its own cookie without AUTHENTICATION_REQUIRED');
        assert.ok(second.setCookie, 'logout still expires the cookie');
    } finally {
        await app.close();
    }
});
