/**
 * Two-way route contract parity between the OpenAPI document and the mounted
 * HTTP surface, plus the error envelope contract every API response obeys.
 *
 * The inventory direction is source-derived (`tests/api/route-inventory.ts`
 * scans the controller files), so this test cannot drift back into a hand-kept
 * list: a route that exists but is undocumented fails, and a documented
 * operation that nothing mounts fails. The second direction probes the live
 * server for every documented operation, which catches a document advertising
 * a path the router no longer dispatches.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createApp } from '../../apps/api/src/app.ts';
import { API_BASE_PATH } from '../../apps/api/src/transport/types.ts';
import {
    discoverRouteInventory,
    normalizePathTemplate,
    routeKey,
    toProbePath,
    type DiscoveredRoute,
} from './route-inventory.ts';

/**
 * Verified surface size on 2026-12-28 (Phase 40 + Phase 41): 68 API branches
 * (66 context branches + the router-served OpenAPI document and live route
 * catalog), 7 edge routes, 70 documented paths / 74 documented operations.
 * These are pinned, not floors: dropping a route together with its
 * documentation would still pass a "minimum" check, so lowering any number here
 * must be a deliberate, reviewed contract change that updates this comment and
 * the report. The parity assertions above and below stay dynamic — the pins are
 * the loud tripwire.
 */
const EXPECTED_API_ROUTES = 68;
const EXPECTED_EDGE_ROUTES = 7;
const EXPECTED_DOCUMENTED_PATHS = 70;
const EXPECTED_DOCUMENTED_OPERATIONS = 74;

/** Configured only for the probe app: without it `/metrics` fails closed with 404. */
const METRICS_TOKEN = 'contract-metrics-token-0123456789';

const DOC_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace'] as const;

/**
 * Statuses a harmless contract probe may legitimately produce.
 *
 * 404 is accepted only through the separate check that rejects
 * `ROUTE_NOT_FOUND`: a route that legitimately 404s on an unknown id must
 * answer with its own domain code (PROBLEM_NOT_FOUND, OIDC_PROVIDER_UNKNOWN,
 * ...), which proves the handler ran. 500 is never accepted.
 */
const PROBE_ACCEPTED_STATUSES = new Set([
    200, 201, 204, 302, 303, 304, 400, 401, 403, 404, 405, 406, 409, 413, 415, 422, 429, 503,
]);

const REQUEST_ID_TOKEN = /^[A-Za-z0-9._-]{8,64}$/;
/** Error codes are translation keys, never prose. */
const TRANSLATABLE_CODE = /^[A-Z0-9_]{1,64}$/;
const STACK_MARKERS = ['stack', 'at Object', 'TypeError', 'contract-injected'];

interface DocumentedOperation {
    method: string;
    path: string;
    normalized: string;
}

interface ProbeResponse {
    status: number;
    headers: Headers;
    text: string;
    json: any;
}

/** Session-aware probe client: never binds a fixed port, always `port: 0`. */
class ContractClient {
    readonly origin: string;
    cookie = '';
    csrfToken = '';
    /** Bodies of every failed response, scanned for stack leaks at the end. */
    errorBodies: string[] = [];

    constructor(origin: string) {
        this.origin = origin;
    }

    async prime(): Promise<void> {
        const res = await this.send('GET', `${API_BASE_PATH}/session`);
        assert.equal(res.status, 200, `session prime failed at ${this.origin}: ${res.status} ${res.text}`);
        this.csrfToken = typeof res.json?.csrfToken === 'string' ? res.json.csrfToken : '';
        assert.ok(this.csrfToken.length >= 32, 'guest session must expose a CSRF token for mutation probes');
    }

    async send(
        method: string,
        path: string,
        options: { requestId?: string; omitCsrf?: boolean } = {},
    ): Promise<ProbeResponse> {
        const headers: Record<string, string> = {};
        if (this.cookie) headers.Cookie = this.cookie;
        let body: string | undefined;
        if (method === 'POST') {
            headers['Content-Type'] = 'application/json';
            headers.Origin = this.origin;
            if (this.csrfToken && !options.omitCsrf) headers['X-CodeNavi-CSRF'] = this.csrfToken;
            body = '{}';
        }
        if (options.requestId) headers['X-Request-Id'] = options.requestId;
        const res = await fetch(`${this.origin}${path}`, { method, headers, body, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try {
            json = JSON.parse(text);
        } catch {
            json = null;
        }
        if (res.status >= 400) this.errorBodies.push(text);
        return { status: res.status, headers: res.headers, text, json };
    }
}

function documentedOperations(doc: any): DocumentedOperation[] {
    const operations: DocumentedOperation[] = [];
    for (const [path, item] of Object.entries<any>(doc.paths)) {
        if (!path.startsWith('/')) throw new Error(`OpenAPI path ${path} is not absolute`);
        let operationsOnPath = 0;
        for (const method of DOC_METHODS) {
            if (!item?.[method]) continue;
            operationsOnPath += 1;
            operations.push({ method: method.toUpperCase(), path, normalized: normalizePathTemplate(path) });
        }
        if (!operationsOnPath) throw new Error(`OpenAPI path ${path} documents no operation`);
    }
    return operations;
}

function findMountedRoute(
    byKey: Map<string, DiscoveredRoute>,
    method: string,
    path: string,
): DiscoveredRoute | undefined {
    return byKey.get(routeKey(method, path)) ?? byKey.get(`* ${normalizePathTemplate(path)}`);
}

/** Error envelopes must be translatable, correlated, and free of internal detail. */
function envelopeFailures(res: ProbeResponse, label: string): string[] {
    const failures: string[] = [];
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.startsWith('application/json')) {
        failures.push(`${label}: error response content-type is '${contentType}', expected JSON`);
    }
    if (!res.json || typeof res.json !== 'object' || typeof res.json.error !== 'object' || res.json.error === null) {
        failures.push(`${label}: missing { error: { code, requestId } } envelope (${res.text.slice(0, 200)})`);
        return failures;
    }
    const error = res.json.error;
    if (typeof error.code !== 'string' || !TRANSLATABLE_CODE.test(error.code)) {
        failures.push(`${label}: error.code '${String(error.code)}' is not a translatable code`);
    }
    if (typeof error.requestId !== 'string' || !REQUEST_ID_TOKEN.test(error.requestId)) {
        failures.push(`${label}: error.requestId is missing or malformed ('${String(error.requestId)}')`);
    }
    const headerId = res.headers.get('x-request-id');
    if (!headerId) failures.push(`${label}: missing x-request-id response header`);
    else if (headerId !== error.requestId) {
        failures.push(`${label}: x-request-id header '${headerId}' does not match envelope requestId '${error.requestId}'`);
    }
    for (const marker of STACK_MARKERS) {
        if (res.text.includes(marker)) failures.push(`${label}: response body leaks internal detail '${marker}'`);
    }
    return failures;
}

let prod: ReturnType<typeof createApp>;
let dev: ReturnType<typeof createApp>;
let prodClient: ContractClient;
let devClient: ContractClient;
let document: any;
let inventory: DiscoveredRoute[];
let inventoryByKey: Map<string, DiscoveredRoute>;
let operations: DocumentedOperation[];

before(async () => {
    inventory = discoverRouteInventory();
    inventoryByKey = new Map(inventory.map((route) => [route.key, route]));

    // Production-shaped app: no dev-local affordances, no seeding, no worker.
    prod = createApp({
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        metricsToken: METRICS_TOKEN,
    });
    // Dev-local app: the documented `/dev/*` operations only mount here.
    dev = createApp({ devLocal: true, port: 0, worker: false, seedProblems: false, judgeRoster: false });

    const [prodInfo, devInfo] = await Promise.all([prod.start(), dev.start()]);
    prodClient = new ContractClient(prodInfo.origin);
    devClient = new ContractClient(devInfo.origin);
    await Promise.all([prodClient.prime(), devClient.prime()]);

    const res = await prodClient.send('GET', `${API_BASE_PATH}/openapi.json`);
    assert.equal(res.status, 200, `GET ${API_BASE_PATH}/openapi.json failed: ${res.status} ${res.text.slice(0, 200)}`);
    assert.equal(res.json.openapi, '3.1.0');
    document = res.json;
    operations = documentedOperations(document);
});

after(async () => {
    await Promise.all([prod?.close(), dev?.close()]);
});

test('route discovery covers every controller, router branch, and edge route without silent skips', () => {
    const apiRoutes = inventory.filter((route) => route.surface === 'api');
    const edgeRoutes = inventory.filter((route) => route.surface === 'edge');

    assert.equal(
        apiRoutes.length,
        EXPECTED_API_ROUTES,
        `discovered ${apiRoutes.length} API routes, contract pins ${EXPECTED_API_ROUTES}. ` +
            'A deliberate route change must update EXPECTED_API_ROUTES and the OpenAPI document together.',
    );
    assert.equal(
        edgeRoutes.length,
        EXPECTED_EDGE_ROUTES,
        `discovered ${edgeRoutes.length} edge routes, contract pins ${EXPECTED_EDGE_ROUTES}`,
    );
    assert.equal(inventory.length, apiRoutes.length + edgeRoutes.length);

    for (const route of inventory) {
        assert.ok(route.path.startsWith('/'), `route ${route.key} must be absolute`);
        assert.ok(!route.path.includes('('), `route ${route.path} still contains an unexpanded regex (${route.source}:${route.line})`);
        assert.ok(route.line >= 1 && route.source.endsWith('.ts'), `route ${route.key} lacks file:line evidence`);
        // Only edge controllers may omit a method; every API branch declares one.
        assert.ok(
            route.method === '*' ? route.surface === 'edge' : /^[A-Z]+$/.test(route.method),
            `route ${route.key} has an unresolvable method '${route.method}'`,
        );
    }

    const nonContract = inventory.filter((route) => route.nonContract);
    assert.deepEqual(nonContract.map((route) => route.key), ['* /'], 'non-contract routes must stay an explicit, reviewed list');

    assert.equal(
        Object.keys(document.paths).length,
        EXPECTED_DOCUMENTED_PATHS,
        `OpenAPI documents ${Object.keys(document.paths).length} paths, contract pins ${EXPECTED_DOCUMENTED_PATHS}`,
    );
    assert.equal(
        operations.length,
        EXPECTED_DOCUMENTED_OPERATIONS,
        `OpenAPI documents ${operations.length} operations, contract pins ${EXPECTED_DOCUMENTED_OPERATIONS}`,
    );
});


test('parser self-test: unsupported path expressions throw and controller sub-directories are discovered', () => {
    const root = mkdtempSync(join(tmpdir(), 'codenavi-route-inventory-'));
    const write = (relativePath: string, body: string) => {
        const full = join(root, relativePath);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, body);
    };
    const router = [
        'export function route(method: string, path: string) {',
        "    if (method === 'GET' && path === '/openapi.json') {",
        '        return true;',
        '    }',
        '    return false;',
        '}',
    ].join('\n');
    const edge = [
        'export function system(pathname: string) {',
        "    if (pathname === '/healthz') {",
        '        return true;',
        '    }',
        '    return false;',
        '}',
    ].join('\n');
    const nestedEdge = [
        'export function probe(method: string, path: string) {',
        "    if (method === 'GET' && path === '/probe/v2') {",
        '        return true;',
        '    }',
        '    return false;',
        '}',
    ].join('\n');
    const tableDemo = [
        'const DEMO = /^\\/demo\\/([^/]+)$/;',
        'export function demo(method: string, path: string) {',
        '    if (method === \'GET\' && (DEMO.exec(path))) {',
        '        return true;',
        '    }',
        '    return false;',
        '}',
    ].join('\n');

    try {
        write('apps/api/src/transport/router/api-router.ts', router);
        write('apps/api/src/transport/controllers/system-controller.ts', edge);
        write('apps/api/src/transport/controllers/probe/v2-controller.ts', nestedEdge);
        write('apps/api/src/contexts/demo/controller/demo-controller.ts', tableDemo);

        const discovered = discoverRouteInventory({ root });
        assert.equal(discovered.length, 4, JSON.stringify(discovered.map((route) => route.key)));
        const nested = discovered.find((route) => route.source === 'apps/api/src/transport/controllers/probe/v2-controller.ts');
        assert.ok(nested, 'a controller in a sub-directory must be discovered');
        assert.equal(nested.key, `GET /probe/v2`);
        const tableRoute = discovered.find((route) => route.source === 'apps/api/src/contexts/demo/controller/demo-controller.ts');
        assert.equal(tableRoute.key, `GET ${API_BASE_PATH}/demo/:param`);

        // (a) A branch whose path expression is not a supported literal or
        // regex table must fail with file:line, never be skipped.
        write(
            'apps/api/src/contexts/demo/controller/demo-controller.ts',
            [
                'export function demo(method: string, path: string) {',
                "    if (method === 'GET' && path.startsWith('/admin/v2/')) {",
                '        return true;',
                '    }',
                '    return false;',
                '}',
            ].join('\n'),
        );
        assert.throws(
            () => discoverRouteInventory({ root }),
            (error: any) =>
                error.message.includes("unsupported path expression 'path.startsWith('") &&
                error.message.includes('demo-controller.ts:2'),
            'a startsWith branch must throw with file:line evidence',
        );

        // A method comparison with no resolvable path is just as loud.
        write(
            'apps/api/src/contexts/demo/controller/demo-controller.ts',
            [
                'export function demo(method: string) {',
                "    if (method === 'POST') {",
                '        return true;',
                '    }',
                '    return false;',
                '}',
            ].join('\n'),
        );
        assert.throws(
            () => discoverRouteInventory({ root }),
            (error: any) =>
                error.message.includes('claims a method but no path') && error.message.includes('demo-controller.ts:2'),
            'a method-only branch must throw instead of being skipped',
        );

        // Restore the resolvable controller, then prove the zero-branch rule.
        write('apps/api/src/contexts/demo/controller/demo-controller.ts', tableDemo);

        // (b) A controller that contributes zero branches is a discovery
        // regression unless it is an acknowledged non-route file.
        write('apps/api/src/transport/controllers/helpers.ts', 'export const helper = 1;\n');
        assert.throws(
            () => discoverRouteInventory({ root }),
            (error: any) => error.message.includes('helpers.ts declares no resolvable route branch'),
            'a branch-less controller file must throw',
        );
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

/**
 * The parity oracle, in both directions. A concrete-method route must be
 * documented with that exact method; an edge route serves every method, so any
 * documented method on that path covers it.
 */
function contractMismatches(
    routes: DiscoveredRoute[],
    documented: DocumentedOperation[],
    mounted: Map<string, DiscoveredRoute>,
): string[] {
    const documentedKeys = new Set(documented.map((operation) => `${operation.method} ${operation.normalized}`));
    const documentedPaths = new Set(documented.map((operation) => operation.normalized));
    const mismatches: string[] = [];

    for (const operation of documented) {
        if (!mounted.has(`${operation.method} ${operation.normalized}`) && !mounted.has(`* ${operation.normalized}`)) {
            mismatches.push(`${operation.method} ${operation.path} is documented but no controller mounts it`);
        }
    }
    for (const route of routes) {
        if (route.nonContract) continue;
        const isDocumented = documentedKeys.has(route.key) ||
            (route.method === '*' && documentedPaths.has(route.normalized));
        if (!isDocumented) {
            mismatches.push(`${route.method} ${route.path} (${route.source}:${route.line}) is mounted but not in OpenAPI`);
        }
    }
    return mismatches;
}

test('every mounted route is documented and every documented operation is mounted', () => {
    const mismatches = contractMismatches(inventory, operations, inventoryByKey);
    assert.equal(mismatches.length, 0, ['Route contract mismatch:', ...mismatches].join('\n  '));
});

test('the parity oracle rejects both directions of drift', () => {
    // Negative control: a green suite must not be green because the comparison
    // is vacuous. Dropping one operation from a copy of the real document has to
    // surface exactly that operation.
    const prunedPaths = { ...document.paths };
    delete prunedPaths['/codenavi/api/v1/game/hints'];
    const prunedMismatches = contractMismatches(inventory, documentedOperations({ paths: prunedPaths }), inventoryByKey);
    assert.ok(
        prunedMismatches.some(
            (entry) =>
                entry.includes('POST /codenavi/api/v1/game/hints') && entry.includes('mounted but not in OpenAPI'),
        ),
        `pruned-document control did not flag POST /codenavi/api/v1/game/hints: ${JSON.stringify(prunedMismatches)}`,
    );

    // Docs -> server direction: removing the mounted branch from the inventory
    // must report the documented operation as unmounted.
    const withoutHints = inventory.filter((route) => route.key !== 'POST /codenavi/api/v1/game/hints');
    const unmountedMismatches = contractMismatches(
        withoutHints,
        operations,
        new Map(withoutHints.map((route) => [route.key, route])),
    );
    assert.ok(
        unmountedMismatches.some(
            (entry) => entry === 'POST /codenavi/api/v1/game/hints is documented but no controller mounts it',
        ),
        `missing-branch control did not flag POST /codenavi/api/v1/game/hints: ${JSON.stringify(unmountedMismatches)}`,
    );

    // Negative control for the mounted-but-undocumented direction: an extra
    // controller branch that the document does not describe must be rejected.
    const extraRoute: DiscoveredRoute = {
        method: 'POST',
        path: '/codenavi/api/v1/game/secrets',
        normalized: '/codenavi/api/v1/game/secrets',
        key: 'POST /codenavi/api/v1/game/secrets',
        surface: 'api',
        source: 'negative-control.ts',
        line: 1,
        devLocalOnly: false,
    };
    const extraMismatches = contractMismatches(
        [...inventory, extraRoute],
        operations,
        new Map([...inventoryByKey, [extraRoute.key, extraRoute]]),
    );
    assert.ok(
        extraMismatches.some((entry) => entry.includes('POST /codenavi/api/v1/game/secrets (negative-control.ts:1)')),
        `extra-route control did not flag the undocumented branch: ${JSON.stringify(extraMismatches)}`,
    );
});

test('every documented operation answers on the live server without ROUTE_NOT_FOUND', async () => {
    const failures: string[] = [];
    for (const [index, operation] of operations.entries()) {
        const mounted = findMountedRoute(inventoryByKey, operation.method, operation.path);
        const client = mounted?.devLocalOnly ? devClient : prodClient;
        const probePath = toProbePath(operation.path);
        const requestId = `contract-probe-${String(index + 1).padStart(3, '0')}`;
        const res = await client.send(operation.method, probePath, { requestId });
        const label = `${operation.method} ${operation.path} -> probe ${probePath}`;
        const source = mounted ? ` (mounted at ${mounted.source}:${mounted.line})` : ' (no mounted branch found)';
        const code = res.json?.error?.code;

        if (res.status === 404 && code === 'ROUTE_NOT_FOUND') {
            failures.push(`${label} returned ROUTE_NOT_FOUND${source}`);
            continue;
        }
        if (!PROBE_ACCEPTED_STATUSES.has(res.status)) {
            failures.push(`${label} returned unexpected status ${res.status} (${String(code)})${source}`);
            continue;
        }
        if (res.status >= 400) failures.push(...envelopeFailures(res, `${label} [${res.status} ${String(code)}]`));
    }
    assert.equal(failures.length, 0, ['Live route contract mismatch:', ...failures].join('\n  '));
});

test('error envelopes carry translatable codes, correlate requestId, and never leak internals', async () => {
    const unauth = await prodClient.send('GET', `${API_BASE_PATH}/auth/email/status`, {
        requestId: 'contract-trace-unauth-0001',
    });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.json?.error?.code, 'AUTHENTICATION_REQUIRED');
    assert.equal(unauth.headers.get('x-request-id'), 'contract-trace-unauth-0001');
    assert.equal(unauth.json?.error?.requestId, 'contract-trace-unauth-0001');
    assert.deepEqual(envelopeFailures(unauth, '401 unauthenticated'), []);

    const unknown = await prodClient.send('GET', `${API_BASE_PATH}/route-that-does-not-exist`, {
        requestId: 'contract-trace-notfound-01',
    });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json?.error?.code, 'ROUTE_NOT_FOUND');
    assert.equal(unknown.headers.get('x-request-id'), 'contract-trace-notfound-01');
    assert.deepEqual(envelopeFailures(unknown, '404 unknown route'), []);

    // Same-origin, JSON content type, but no CSRF header: the CSRF guard, not
    // the route, must reject it with a translatable code.
    const csrf = await prodClient.send('POST', `${API_BASE_PATH}/auth/login`, {
        requestId: 'contract-trace-csrf-0001',
        omitCsrf: true,
    });
    assert.equal(csrf.status, 403, `expected CSRF rejection, got ${csrf.status} ${csrf.text.slice(0, 120)}`);
    assert.equal(csrf.json?.error?.code, 'CSRF');
    assert.deepEqual(envelopeFailures(csrf, '403 CSRF'), []);

    const invalid = await prodClient.send('GET', `${API_BASE_PATH}/problems/not-a-number`, {
        requestId: 'contract-trace-invalid-01',
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json?.error?.code, 'INVALID_PROBLEM_ID');
    assert.deepEqual(envelopeFailures(invalid, '400 validation'), []);

    // A client-supplied correlation id is echoed verbatim; a generated one is a
    // bounded opaque token, so logs and envelopes can never be joined by chance.
    const generated = await prodClient.send('GET', `${API_BASE_PATH}/route-that-does-not-exist`);
    assert.equal(generated.status, 404);
    assert.match(generated.json?.error?.requestId, /^[0-9a-f]{16}$/);
    assert.equal(generated.headers.get('x-request-id'), generated.json.error.requestId);

    // Unhandled failures collapse to INTERNAL_ERROR with the request id and no
    // stack, type name, or raw message from the thrown value.
    const originalCatalog = prod.service.catalog;
    try {
        prod.service.catalog = async () => {
            throw new TypeError('contract-injected internal failure');
        };
        const internal = await prodClient.send('GET', `${API_BASE_PATH}/problems`, {
            requestId: 'contract-trace-internal-1',
        });
        assert.equal(internal.status, 500);
        assert.equal(internal.json?.error?.code, 'INTERNAL_ERROR');
        assert.equal(internal.json?.error?.requestId, 'contract-trace-internal-1');
        assert.deepEqual(envelopeFailures(internal, '500 internal error'), []);
    } finally {
        prod.service.catalog = originalCatalog;
    }

    const leaked = [...prodClient.errorBodies, ...devClient.errorBodies].filter((body) =>
        STACK_MARKERS.some((marker) => body.includes(marker)),
    );
    assert.deepEqual(leaked, [], 'error responses leaked stack markers');
});

test('root redirect stays outside the API contract and still serves the SPA entry', async () => {
    const root = await prodClient.send('GET', '/');
    assert.equal(root.status, 302);
    assert.equal(root.headers.get('location'), '/codenavi');
});
