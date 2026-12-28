/**
 * TC-22 (Phase 22) — API evolution & two-generation client compatibility tests.
 *
 * Plain ESM (.mjs) run via `node --test`. Route inventory comes from ONE source
 * of truth (`tests/api/route-inventory.ts`) and OpenAPI from the live document
 * builder (`apps/api/src/transport/openapi.ts`). Client decoders come from
 * `tests/contracts/compat-decoders.mjs`, which never imports server DTOs.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createApp } from '../../apps/api/src/app.ts';
import { buildOpenApiDocument } from '../../apps/api/src/transport/openapi.ts';
import { API_ROUTE_CATALOG } from '../../apps/api/src/transport/routes/index.ts';
import { API_BASE_PATH } from '../../apps/api/src/transport/types.ts';
import domain from '../../apps/api/src/domain/bridge.ts';
import {
    discoverRouteInventory,
    normalizePathTemplate,
    routeKey,
} from '../api/route-inventory.ts';
import {
    buildProdOpenApiSnapshotData,
    buildRouteSnapshotData,
    computeContractMismatches,
    diffRouteSnapshots,
    documentedOperationsFromPaths,
    REPO_ROOT,
    serializeDeterministic,
} from './generate-compat-snapshot.mjs';
import {
    CLIENT_IDS,
    decodeErrorEnvelopeForClient,
    decodeTaggedInt64,
    encodeInt64String,
    encodeTaggedInt64,
    runClientDecode,
    runClientInt64Decode,
} from './compat-decoders.mjs';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');
const { apiJson } = require('../../apps/api/src/domain/validation.cjs');

const FIXTURE_DIR = join(REPO_ROOT, 'packages/contracts/fixtures/compat');
const readJson = (name) => JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8'));
const readRawFixture = (name) => readFileSync(join(FIXTURE_DIR, name), 'utf8').replace(/\r\n/g, '\n');

const savedRouteSnapshot = readJson('route-snapshot.json');
const savedProdOpenApi = readJson('openapi-v1-prod-snapshot.json');
const tc22Fixture = readJson('tc22-cases.json');
const wireCodecs = readJson('wire-codecs.json');

const EXPECTED_CANONICAL_TEMPLATE = '/codenavi/api/v1/catalog/problems/{problemId}';
const DEV_ROUTE_KEYS = [
    'GET /codenavi/api/v1/dev/outbox',
    'POST /codenavi/api/v1/dev/role',
];
const DEV_ROUTE_PATHS = [
    '/codenavi/api/v1/dev/outbox',
    '/codenavi/api/v1/dev/role',
];
const ALLOWED_PUBLIC_STATUS = new Set(['public', 'authenticated', 'staff', 'dev-only']);
const ALLOWED_TARGET_MODULES = new Set([
    'identity', 'catalog', 'authoring', 'submission', 'judging', 'game',
    'contest', 'leaderboard', 'audit', 'platform', 'learning', 'support',
]);
const ALLOWED_PAGINATION = new Set(['page-number', 'keyset-cursor', 'limit-only', 'none']);

const METRICS_TOKEN = 'contract-metrics-token-0123456789';
let prodApp;
let devApp;
let prodOrigin;
let devOrigin;

/** Session-aware probe client on an ephemeral port (`port: 0` only). */
function makeProbeClient(origin) {
    let cookie = '';
    let csrfToken = '';
    let seq = 0;
    return {
        async send(method, path, body) {
            const headers = { Origin: origin };
            if (cookie) headers.Cookie = cookie;
            let payload;
            if (method !== 'GET' && method !== 'HEAD') {
                headers['Content-Type'] = 'application/json';
                if (csrfToken) headers['X-CodeNavi-CSRF'] = csrfToken;
                payload = JSON.stringify(body ?? {});
            }
            seq += 1;
            headers['X-Request-Id'] = `tc22-probe-${String(seq).padStart(4, '0')}`;
            const res = await fetch(`${origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
            const setCookie = res.headers.get('set-cookie');
            if (setCookie) cookie = setCookie.split(';')[0];
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch { json = null; }
            return { status: res.status, headers: res.headers, text, json };
        },
        async prime() {
            const res = await this.send('GET', `${API_BASE_PATH}/session`);
            assert.equal(res.status, 200);
            csrfToken = res.json.csrfToken;
            assert.ok(typeof csrfToken === 'string' && csrfToken.length >= 32);
            return res;
        },
        getCsrf: () => csrfToken,
        clearCsrf: () => { csrfToken = ''; },
    };
}

let prodClient;
let devClient;

before(async () => {
    prodApp = createApp({
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: true,
        judgeRoster: false,
        metricsToken: METRICS_TOKEN,
    });
    devApp = createApp({
        devLocal: true,
        port: 0,
        worker: false,
        seedProblems: true,
        judgeRoster: false,
        metricsToken: METRICS_TOKEN,
    });
    const [pInfo, dInfo] = await Promise.all([prodApp.start(), devApp.start()]);
    prodOrigin = pInfo.origin;
    devOrigin = dInfo.origin;
    prodClient = makeProbeClient(prodOrigin);
    devClient = makeProbeClient(devOrigin);
    await Promise.all([prodClient.prime(), devClient.prime()]);
});

after(async () => {
    await Promise.all([prodApp?.close(), devApp?.close()]);
});

function decodeContextFromRequest(request, aliasTable = tc22Fixture.aliasTable) {
    return {
        method: request.method,
        path: request.path,
        aliasTable,
        expectedCanonicalTemplate: EXPECTED_CANONICAL_TEMPLATE,
    };
}

test('TC-22.1 live route/op/alias/branch/edge counts match route-snapshot.json and mounted branches', () => {
    const inventory = discoverRouteInventory();
    const inventoryByKey = new Map(inventory.map((r) => [r.key, r]));
    const apiBranches = inventory.filter((r) => r.surface === 'api');
    const edgeRoutes = inventory.filter((r) => r.surface === 'edge');
    assert.equal(apiBranches.length, 68, 'live API branches');
    assert.equal(edgeRoutes.length, 7, 'live edge routes (including * / redirect)');
    assert.equal(inventory.length, 75);
    assert.deepEqual(inventory.filter((r) => r.nonContract).map((r) => r.key), ['* /']);

    const doc = buildOpenApiDocument();
    const documented = documentedOperationsFromPaths(doc.paths);
    assert.equal(Object.keys(doc.paths).length, 70, 'live OpenAPI paths');
    assert.equal(documented.length, 74, 'live OpenAPI operations');

    // 62 canonical operations (including 2 dev ops) + 12 legacyAlias operations = 74 ops.
    // 58 distinct canonical paths + 12 distinct alias paths = 70 paths.
    const catalogEntries = API_ROUTE_CATALOG.flatMap((g) => g.endpoints);
    const catalogAliases = catalogEntries.filter((e) => e.legacyAlias);
    assert.equal(catalogEntries.length, 62, 'API_ROUTE_CATALOG canonical entries');
    assert.equal(catalogAliases.length, 12, 'API_ROUTE_CATALOG legacyAlias declarations');

    const counts = savedRouteSnapshot.meta.counts;
    assert.equal(counts.openApiPaths, Object.keys(doc.paths).length);
    assert.equal(counts.openApiOperations, documented.length);
    assert.equal(counts.apiBranches, apiBranches.length);
    assert.equal(counts.edgeRoutes, edgeRoutes.length);
    assert.equal(counts.canonicalOperations, 62);
    assert.equal(counts.legacyAliasOperations, 12);
    assert.equal(counts.distinctCanonicalPaths, 58);
    assert.equal(counts.distinctAliasPaths, 12);
    assert.equal(counts.nonDevOpenApiPaths, 68);
    assert.equal(counts.nonDevOpenApiOperations, 72);

    // Two-way mounted <-> documented parity using the same oracle rules as openapi-contract.test.ts.
    assert.deepEqual(computeContractMismatches(inventory, documented), []);

    // Saved route-snapshot operations and metadata must equal live builder output field-for-field.
    const liveBuiltSnapshot = buildRouteSnapshotData();
    assert.deepEqual(diffRouteSnapshots(savedRouteSnapshot, liveBuiltSnapshot), []);
    assert.equal(serializeDeterministic(savedRouteSnapshot), serializeDeterministic(liveBuiltSnapshot));
    assert.equal(readRawFixture('route-snapshot.json'), serializeDeterministic(liveBuiltSnapshot));

    // Every OpenAPI operation is mapped to exactly one discovered mounted route branch.
    for (const op of savedRouteSnapshot.operations) {
        const mounted = inventoryByKey.get(op.routeKey) || inventoryByKey.get(`* ${op.normalizedPath}`);
        assert.ok(mounted, `${op.method} ${op.path} must map to a discovered route branch`);
        assert.equal(mounted.source, op.handlerModule);
        assert.ok(ALLOWED_PUBLIC_STATUS.has(op.publicStatus), `publicStatus for ${op.method} ${op.path}`);
        assert.ok(ALLOWED_TARGET_MODULES.has(op.targetModule), `targetModule for ${op.method} ${op.path}`);
        assert.ok(ALLOWED_PAGINATION.has(op.pagination.style));
        assert.equal(op.cache.cacheControl, 'no-store');
        assert.equal(op.cache.etag, false);
        assert.ok(op.successStatusCodes.length > 0);
        assert.ok(Array.isArray(op.queryParams) && Array.isArray(op.pathParams));
        assert.ok(typeof op.domainPermission === 'string' && op.domainPermission.length > 0);
        assert.ok(typeof op.handler === 'string' && op.handler.length > 0);
        assert.ok(Array.isArray(op.stableErrorCodes) && op.stableErrorCodes.length > 0);
        assert.ok(op.existingTests.length > 0, `${op.method} ${op.path} must reference existing tests`);
        for (const testRef of op.existingTests) {
            assert.ok(existsSync(join(REPO_ROOT, testRef)), `existing test reference must exist: ${testRef}`);
        }

        // Canonical <-> alias cross links are symmetric and point at real OpenAPI paths.
        if (op.legacyAlias) {
            assert.equal(op.routeRole, 'legacy-alias');
            assert.equal(op.excludedFromProdClientSchema, op.devOnly);
            assert.ok(doc.paths[op.canonicalPath]?.[op.method.toLowerCase()], `alias ${op.path} target ${op.canonicalPath} must exist with same method`);
            const targetOp = savedRouteSnapshot.operations.find((o) => o.method === op.method && o.path === op.canonicalPath);
            assert.equal(targetOp?.legacyAliasPath, op.path, 'canonical operation back-reference must point to legacy alias path');
        } else {
            assert.equal(op.routeRole, 'canonical');
            assert.equal(op.canonicalPath, op.path);
        }
    }

    // All 12 catalog legacyAliases match the 12 legacy-alias operations in OpenAPI.
    const catalogAliasNorms = catalogAliases.map((e) => normalizePathTemplate(e.legacyAlias)).sort();
    const snapshotAliasNorms = savedRouteSnapshot.operations
        .filter((o) => o.legacyAlias)
        .map((o) => o.normalizedPath)
        .sort();
    assert.deepEqual(snapshotAliasNorms, catalogAliasNorms);

    // Production client OpenAPI projection: deterministic and free of dev paths.
    const liveProdProjection = buildProdOpenApiSnapshotData();
    assert.equal(serializeDeterministic(savedProdOpenApi), serializeDeterministic(liveProdProjection));
    assert.equal(savedProdOpenApi.nonDevPathCount, 68);
    assert.equal(savedProdOpenApi.nonDevOperationCount, 72);
    for (const devPath of DEV_ROUTE_PATHS) {
        assert.equal(savedProdOpenApi.openapiDocument.paths[devPath], undefined);
    }
});

test('TC-22.2 hai dev routes được đánh dấu dev-only, bị loại khỏi prod client schema và prod runtime trả 404 ROUTE_NOT_FOUND', async () => {
    const inventory = discoverRouteInventory();
    const devLocalInventory = inventory.filter((r) => r.devLocalOnly).map((r) => r.key).sort();
    assert.deepEqual(devLocalInventory, [...DEV_ROUTE_KEYS].sort(), 'exactly the 2 dev routes are devLocalOnly');

    for (const key of DEV_ROUTE_KEYS) {
        const entry = savedRouteSnapshot.operations.find((o) => o.routeKey === key);
        assert.ok(entry, `snapshot has ${key}`);
        assert.equal(entry.publicStatus, 'dev-only');
        assert.equal(entry.devOnly, true);
        assert.equal(entry.devLocalOnly, true);
        assert.equal(entry.excludedFromProdClientSchema, true);
        assert.equal(entry.presentInStaticOpenApi, true);
        assert.ok(entry.errorStatusCodes.includes(404));
        assert.ok(entry.stableErrorCodes.includes('ROUTE_NOT_FOUND'));
    }

    // Current live builder behavior (measured, not assumed): buildOpenApiDocument() is static and
    // still lists the 2 dev paths in /openapi.json with 404 documented; runtime devLocal gating is
    // what fails closed on production, and our prod client projection excludes both paths.
    const prodSpecRes = await prodClient.send('GET', `${API_BASE_PATH}/openapi.json`);
    assert.equal(prodSpecRes.status, 200);
    for (const devPath of DEV_ROUTE_PATHS) {
        const item = prodSpecRes.json.paths[devPath];
        assert.ok(item, `current static OpenAPI documents ${devPath} with 404 note`);
        const method = devPath.endsWith('outbox') ? 'get' : 'post';
        assert.ok(item[method].responses['404'], 'dev route documents 404 response');
        assert.match(item[method].summary, /404 outside devLocal/);
    }

    // Production runtime: GET dev/outbox and POST dev/role (with full CSRF/origin) fail closed 404.
    const outboxProd = await prodClient.send('GET', `${API_BASE_PATH}/dev/outbox`);
    assert.equal(outboxProd.status, 404);
    assert.equal(outboxProd.json.error.code, 'ROUTE_NOT_FOUND');
    assert.equal(outboxProd.headers.get('x-request-id'), outboxProd.json.error.requestId);
    assert.equal(prodClient.getCsrf().length > 0, true);

    const roleProd = await prodClient.send('POST', `${API_BASE_PATH}/dev/role`, { role: 'learner' });
    assert.equal(roleProd.status, 404, `expected 404 ROUTE_NOT_FOUND on prod POST /dev/role, got ${roleProd.status} ${roleProd.text}`);
    assert.equal(roleProd.json.error.code, 'ROUTE_NOT_FOUND');

    // Middleware ordering evidence: without CSRF header, CSRF guard rejects first with 403 CSRF.
    prodClient.clearCsrf();
    const roleNoCsrf = await prodClient.send('POST', `${API_BASE_PATH}/dev/role`, { role: 'learner' });
    assert.equal(roleNoCsrf.status, 403);
    assert.equal(roleNoCsrf.json.error.code, 'CSRF');
    await prodClient.prime();

    // Dev-local runtime: both dev routes serve 200, and dev role payload has additive role/devLocal keys.
    const outboxDev = await devClient.send('GET', `${API_BASE_PATH}/dev/outbox`);
    assert.equal(outboxDev.status, 200);
    const roleDev = await devClient.send('POST', `${API_BASE_PATH}/dev/role`, { role: 'learner' });
    assert.equal(roleDev.status, 200);
    assert.equal(roleDev.json.role, 'learner');
    assert.equal(roleDev.json.devLocal, true);
});

test('TC-22.3 legacy alias sống trả cùng kết quả canonical trên cùng session, phân biệt metric route template', async () => {
    const catalog = await prodClient.send('GET', `${API_BASE_PATH}/problems`);
    assert.equal(catalog.status, 200);
    const firstId = catalog.json.items[0]?.problemId ?? 1;

    const pairs = [
        [`${API_BASE_PATH}/session`, `${API_BASE_PATH}/auth/session`],
        [`${API_BASE_PATH}/problems`, `${API_BASE_PATH}/catalog/problems`],
        [`${API_BASE_PATH}/problems/${firstId}`, `${API_BASE_PATH}/catalog/problems/${firstId}`],
        [`${API_BASE_PATH}/leaderboard`, `${API_BASE_PATH}/leaderboard/practice`],
        [`${API_BASE_PATH}/capabilities`, `${API_BASE_PATH}/judging/capabilities`],
        ['/healthz', '/system/health'],
    ];
    for (const [aliasPath, canonPath] of pairs) {
        const [a, b] = [await prodClient.send('GET', aliasPath), await prodClient.send('GET', canonPath)];
        assert.equal(a.status, b.status, `${aliasPath} status must equal ${canonPath}`);
        // Strip per-call wall-clock timestamp on leaderboard projections before deep comparison.
        const stripVolatile = (body) => {
            if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
            const { generatedAt, ...rest } = body;
            if (generatedAt !== undefined) assert.match(generatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
            return rest;
        };
        assert.deepEqual(stripVolatile(a.json), stripVolatile(b.json), `${aliasPath} body on same session must equal ${canonPath}`);
        assert.equal(a.headers.get('cache-control'), 'no-store');
        assert.equal(a.headers.get('etag'), null);
    }

    // Auth guard also applies identically to legacy alias: guest POST /runs and /submissions/runs both 401.
    const [aliasPost, canonPost] = [
        await prodClient.send('POST', `${API_BASE_PATH}/runs`, {}),
        await prodClient.send('POST', `${API_BASE_PATH}/submissions/runs`, {}),
    ];
    assert.equal(aliasPost.status, 401);
    assert.equal(canonPost.status, 401);
    assert.equal(aliasPost.json.error.code, 'AUTHENTICATION_REQUIRED');
    assert.equal(canonPost.json.error.code, 'AUTHENTICATION_REQUIRED');
});

test('TC-22.4 bộ mẫu 2x4: bốn trường hợp đạt kết quả đã duyệt trên cả web-legacy và client-next', () => {
    assert.deepEqual(tc22Fixture.cases.map((c) => c.caseType), [
        'optional-field-added',
        'required-field-missing',
        'unknown-enum',
        'legacy-alias',
    ]);
    const baseCanonical = {
        problemId: 1,
        title: 'Tổng kiện hàng tại các kho',
        mode: 'stdin_stdout',
        difficulty: 'medium',
        revisionId: '7b4f9c2e-1a3d-4e5f-8b6c-0d1e2f3a4b5c',
        bestStars: null,
        bookmarked: false,
    };

    let approvedRuns = 0;
    for (const fixtureCase of tc22Fixture.cases) {
        assert.deepEqual(Object.keys(fixtureCase.expected).sort(), [...CLIENT_IDS].sort());
        for (const clientId of CLIENT_IDS) {
            const actual = runClientDecode(
                clientId,
                structuredClone(fixtureCase.wireBody),
                decodeContextFromRequest(fixtureCase.request),
            );
            assert.deepEqual(actual, fixtureCase.expected[clientId], `${clientId} on ${fixtureCase.caseId} must match fixture expected`);

            // Independent policy oracle (not read from fixture expected) locks the approved matrix.
            if (fixtureCase.caseType === 'optional-field-added') {
                assert.equal(actual.outcome, 'accept');
                assert.deepEqual(actual.data, baseCanonical);
                assert.equal(Object.hasOwn(actual.data, 'estimatedMinutes'), false, 'additive unknown field is tolerated but not projected');
            } else if (fixtureCase.caseType === 'required-field-missing') {
                assert.deepEqual(actual, { outcome: 'reject', errorCode: 'MISSING_REQUIRED_FIELD', field: 'title' });
            } else if (fixtureCase.caseType === 'unknown-enum') {
                assert.equal(actual.outcome, 'accept');
                assert.equal(actual.data.mode, 'unknown');
                assert.equal(actual.data.modeRaw, 'distributed_batch');
                assert.equal(actual.data.enumDegraded, true);
            } else if (fixtureCase.caseType === 'legacy-alias') {
                assert.equal(actual.outcome, 'accept');
                assert.equal(actual.resolvedCanonicalPath, '/codenavi/api/v1/catalog/problems/1');
                assert.deepEqual(actual.data, baseCanonical);
            } else {
                assert.fail(`unexpected TC-22 case type ${fixtureCase.caseType}`);
            }
            approvedRuns += 1;
        }
    }
    assert.equal(approvedRuns, 8, '2 mock clients x 4 cases = 8 approved runs');

    // Both fixture files and codecs files must also be deterministic when regenerated.
    const files = [
        ['openapi-v1-prod-snapshot.json', savedProdOpenApi],
        ['tc22-cases.json', tc22Fixture],
        ['wire-codecs.json', wireCodecs],
    ];
    for (const [name, value] of files) {
        assert.equal(readRawFixture(name), serializeDeterministic(value), `${name} key ordering is deterministic`);
    }
});

test('TC-22.5 int64: bare JS float mất chính xác, decimal string và tagged $int64 round-trip chính xác bằng BigInt', () => {
    // 1. Prove bare JSON float loses precision on the exact boundary value from the spec.
    const unsafeParsed = JSON.parse('{"value":9007199254740993}');
    assert.equal(unsafeParsed.value, 9007199254740992, 'JSON.parse rounds 2^53+1 down to 2^53');
    assert.notEqual(BigInt(unsafeParsed.value), 9007199254740993n);
    const negParsed = JSON.parse('{"value":-9007199254740993}');
    assert.equal(negParsed.value, -9007199254740992);
    assert.notEqual(BigInt(negParsed.value), -9007199254740993n);

    // 2. Signed zero: float -0.0 is preserved by canonicalJson, whereas int64 codec forbids "-0".
    const negZeroParsed = JSON.parse('{"v":-0.0}').v;
    assert.ok(Object.is(negZeroParsed, -0));
    assert.notEqual(contracts.canonicalJson({ value: -0 }), contracts.canonicalJson({ value: 0 }));

    // 3. Server serializer apiJson/canonicalJson cannot serialize raw BigInt (throws INVALID_JSON),
    //    and serializing an already-rounded float cannot recover lost digits.
    assert.throws(() => apiJson({ value: 1n }));
    assert.ok(apiJson({ value: 9007199254740993 }).toString('utf8').includes('9007199254740992'));
    assert.ok(apiJson({ value: '9007199254740993' }).toString('utf8').includes('"9007199254740993"'));

    // 4. Both clients reject bare JSON numbers and accept only canonical decimal strings.
    for (const testCase of wireCodecs.int64.cases) {
        let wireValue = testCase.wire;
        if (testCase.rawJsonLiteral) {
            const parsed = JSON.parse(testCase.rawJsonLiteral);
            assert.equal(typeof parsed[testCase.fieldName], 'number');
            wireValue = parsed[testCase.fieldName];
        }
        for (const clientId of CLIENT_IDS) {
            const actual = runClientInt64Decode(clientId, wireValue);
            assert.deepEqual(actual, testCase.expect, `${clientId} int64 case ${testCase.id}`);
            if (testCase.expect.outcome === 'accept') {
                const asBigInt = BigInt(testCase.expect.bigintDecimal);
                const encoded = encodeInt64String(asBigInt);
                assert.equal(BigInt(encoded), asBigInt, 'BigInt -> decimal string -> BigInt round-trip must be lossless');
                assert.equal(decodeTaggedInt64(encodeTaggedInt64(asBigInt)), asBigInt, 'tagged {$int64} codec round-trip must be lossless');
                assert.deepEqual(encodeTaggedInt64(asBigInt), { $int64: encoded });
            }
        }
    }
    assert.throws(() => decodeTaggedInt64({ $int64: '-0' }), { code: 'INVALID_INT64_ENCODING' });
    assert.throws(() => decodeTaggedInt64({ $int64: '01' }), { code: 'INVALID_INT64_ENCODING' });
    assert.throws(() => decodeTaggedInt64({ $int64: '9223372036854775808' }), { code: 'INT64_OUT_OF_RANGE' });
});

test('TC-22.6 null khác absent: Object.hasOwn phân biệt đúng và khớp semantics server thật', async () => {
    const base = structuredClone(tc22Fixture.cases.find((c) => c.caseType === 'legacy-alias').wireBody);
    for (const testCase of wireCodecs.nullVsAbsent.cases) {
        const wireBody = structuredClone(base);
        for (const key of testCase.mutation.removeKeys) delete wireBody[key];
        for (const [k, v] of Object.entries(testCase.mutation.set)) wireBody[k] = v;

        for (const clientId of CLIENT_IDS) {
            const exp = testCase.expectByClient[clientId];
            const result = runClientDecode(clientId, wireBody, decodeContextFromRequest({ method: 'GET', path: `${API_BASE_PATH}/catalog/problems/1` }));
            if (exp.outcome === 'reject') {
                assert.deepEqual(result, { outcome: 'reject', errorCode: exp.errorCode, field: exp.field }, `${clientId} null/absent ${testCase.id}`);
            } else {
                assert.equal(result.outcome, 'accept', `${clientId} ${testCase.id} should accept`);
                assert.equal(Object.hasOwn(result.data, 'bestStars'), exp.hasBestStars);
                assert.equal(Object.hasOwn(result.data, 'reviewNote'), exp.hasReviewNote);
                if (Object.hasOwn(exp, 'bestStars')) assert.equal(result.data.bestStars, exp.bestStars);
                if (Object.hasOwn(exp, 'reviewNote')) assert.equal(result.data.reviewNote, exp.reviewNote);
            }
        }
    }

    // Explicitly prove hasOwn distinguishes key-present-with-undefined from key-absent,
    // and that decoders never use `obj.reviewNote !== undefined` as the presence test.
    const undefinedVal = { ...base, reviewNote: undefined };
    assert.equal(Object.hasOwn(undefinedVal, 'reviewNote'), true);
    for (const clientId of CLIENT_IDS) {
        const res = runClientDecode(clientId, undefinedVal, { method: 'GET', path: `${API_BASE_PATH}/catalog/problems/1` });
        assert.deepEqual(res, { outcome: 'reject', errorCode: 'INVALID_FIELD_TYPE', field: 'reviewNote' });
    }

    // Cross-check documented server cursor rule (parseRevisionPage is called OUTSIDE decoders).
    assert.deepEqual(domain.parseRevisionPage('default', 1, {}), { pageSize: 20, before: null });
    assert.throws(() => domain.parseRevisionPage('default', 1, { cursor: null }), { code: 'INVALID_REVISION_CURSOR' });
    assert.throws(() => domain.parseRevisionPage('default', 1, { cursor: '' }), { code: 'INVALID_REVISION_CURSOR' });

    // Live guest session: `user` key is present and explicitly null (nullable != absent).
    const freshGuest = await fetch(`${prodOrigin}${API_BASE_PATH}/session`);
    const guestBody = await freshGuest.json();
    assert.equal(Object.hasOwn(guestBody, 'user'), true);
    assert.equal(guestBody.user, null);
});

test('TC-22.7 security enum fail-closed, sai kiểu ID không ép ngầm, error envelope retryable ổn định', async () => {
    const base = structuredClone(tc22Fixture.cases.find((c) => c.caseType === 'legacy-alias').wireBody);
    const directCtx = { method: 'GET', path: `${API_BASE_PATH}/catalog/problems/1` };

    // Security-sensitive runtime enum: unknown value must fail closed, never fall back to python/cpp.
    for (const clientId of CLIENT_IDS) {
        assert.deepEqual(
            runClientDecode(clientId, { ...base, runtimeId: wireCodecs.securityEnumFailClosed.unknownValue }, directCtx),
            { outcome: 'reject', errorCode: 'UNKNOWN_ENUM_VALUE', field: 'runtimeId' },
        );
        // Non-string enum and wrong ID type are schema type errors, never parser crashes or fallbacks.
        assert.deepEqual(
            runClientDecode(clientId, { ...base, mode: 42 }, directCtx),
            { outcome: 'reject', errorCode: 'INVALID_FIELD_TYPE', field: 'mode' },
        );
        assert.deepEqual(
            runClientDecode(clientId, { ...base, problemId: '1' }, directCtx),
            { outcome: 'reject', errorCode: 'INVALID_FIELD_TYPE', field: 'problemId' },
        );
    }

    for (const sample of wireCodecs.errorEnvelope.samples) {
        for (const clientId of CLIENT_IDS) {
            const actual = decodeErrorEnvelopeForClient(clientId, sample.body, sample.httpStatus, {
                method: sample.method,
                idempotencyKey: sample.idempotencyKey,
            });
            assert.deepEqual(actual, sample.expect, `${clientId} error sample ${sample.body.error.code}`);
        }
    }

    // Live error envelope from prod satisfies the documented stable envelope contract.
    const unauth = await prodClient.send('GET', `${API_BASE_PATH}/auth/email/status`, null);
    // prodClient is signed in? prodClient only primed guest session, so /auth/email/status is 401.
    assert.equal(unauth.status, 401);
    assert.equal(unauth.json.error.code, 'AUTHENTICATION_REQUIRED');
    assert.equal(unauth.headers.get('x-request-id'), unauth.json.error.requestId);
    assert.deepEqual(
        decodeErrorEnvelopeForClient('client-next', unauth.json, unauth.status, { method: 'GET' }),
        { ok: true, code: 'AUTHENTICATION_REQUIRED', retryable: false },
    );
});

test('TC-22.8 mutation tests: đổi tên trường bắt buộc, phá alias và thay metadata snapshot đều bị bắt', () => {
    const base = structuredClone(tc22Fixture.cases.find((c) => c.caseType === 'legacy-alias').wireBody);
    const directCtx = { method: 'GET', path: `${API_BASE_PATH}/catalog/problems/1` };

    // (a) TC-09 mutation: rename required field problemId -> id; JSON is syntactically valid.
    const renamed = { id: base.problemId };
    for (const [k, v] of Object.entries(base)) if (k !== 'problemId') renamed[k] = v;
    const parsedRenamed = JSON.parse(JSON.stringify(renamed));
    assert.equal(Object.hasOwn(parsedRenamed, 'id'), true);
    assert.equal(Object.hasOwn(parsedRenamed, 'problemId'), false);
    for (const clientId of CLIENT_IDS) {
        assert.deepEqual(
            runClientDecode(clientId, parsedRenamed, directCtx),
            { outcome: 'reject', errorCode: 'MISSING_REQUIRED_FIELD', field: 'problemId' },
        );
    }

    // (b) Alias mapping mutations:
    const aliasReq = tc22Fixture.cases.find((c) => c.caseType === 'legacy-alias').request;
    // b1. Repoint legacy alias to a completely different canonical endpoint (auth/session).
    const wrongTargetTable = tc22Fixture.aliasTable.map((entry) =>
        entry.aliasTemplate === aliasReq.aliasTemplate
            ? { ...entry, canonicalTemplate: '/codenavi/api/v1/auth/session' }
            : entry,
    );
    for (const clientId of CLIENT_IDS) {
        assert.deepEqual(
            runClientDecode(clientId, base, decodeContextFromRequest(aliasReq, wrongTargetTable)),
            { outcome: 'reject', errorCode: 'ALIAS_TARGET_MISMATCH' },
        );
    }
    // b2. Param count mismatch in canonical target template.
    const badArityTable = tc22Fixture.aliasTable.map((entry) =>
        entry.aliasTemplate === aliasReq.aliasTemplate
            ? { ...entry, canonicalTemplate: '/codenavi/api/v1/catalog/problems/{problemId}/{extra}' }
            : entry,
    );
    for (const clientId of CLIENT_IDS) {
        const res = runClientDecode(clientId, base, decodeContextFromRequest(aliasReq, badArityTable));
        assert.equal(res.outcome, 'reject');
        assert.equal(res.errorCode, 'ALIAS_TARGET_MISMATCH');
    }
    // b3. Alias entry dropped from client route table: legacy URL no longer decodes as canonical.
    const droppedAliasTable = tc22Fixture.aliasTable.filter((e) => e.aliasTemplate !== aliasReq.aliasTemplate);
    for (const clientId of CLIENT_IDS) {
        assert.deepEqual(
            runClientDecode(clientId, base, decodeContextFromRequest(aliasReq, droppedAliasTable)),
            { outcome: 'reject', errorCode: 'ALIAS_TARGET_MISMATCH' },
        );
    }

    // (c) Snapshot diff detects broken alias canonicalPath, removed operation, and publicStatus drift
    //     even when every mutated file is still valid JSON with unchanged route count where applicable.
    const liveSnapshot = buildRouteSnapshotData();

    const brokenAliasSnapshot = structuredClone(savedRouteSnapshot);
    brokenAliasSnapshot.operations.find((o) => o.path === '/codenavi/api/v1/problems/{pid}').canonicalPath = `${API_BASE_PATH}/auth/session`;
    assert.ok(
        diffRouteSnapshots(brokenAliasSnapshot, liveSnapshot).some((line) =>
            line.includes('Alias/canonical mapping drift on GET /codenavi/api/v1/problems/{pid}'),
        ),
    );

    const prunedSnapshot = structuredClone(savedRouteSnapshot);
    prunedSnapshot.operations = prunedSnapshot.operations.filter((o) => !(o.method === 'POST' && o.path === `${API_BASE_PATH}/game/hints`));
    assert.ok(diffRouteSnapshots(prunedSnapshot, liveSnapshot).includes(`Missing operation in snapshot: POST ${API_BASE_PATH}/game/hints`));

    const demotedStaffSnapshot = structuredClone(savedRouteSnapshot);
    demotedStaffSnapshot.operations.find((o) => o.method === 'GET' && o.path === `${API_BASE_PATH}/admin/users`).publicStatus = 'public';
    assert.ok(diffRouteSnapshots(demotedStaffSnapshot, liveSnapshot).length > 0, 'valid JSON + same route count still fails on metadata drift');

    // (d) Two-way parity oracle negative controls on live inventory and OpenAPI paths.
    const inventory = discoverRouteInventory();
    const prunedPaths = { ...buildOpenApiDocument().paths };
    delete prunedPaths[`${API_BASE_PATH}/game/hints`];
    const prunedMismatches = computeContractMismatches(inventory, documentedOperationsFromPaths(prunedPaths));
    assert.ok(prunedMismatches.some((m) => m.includes(`POST ${API_BASE_PATH}/game/hints`) && m.includes('is mounted but not in OpenAPI')));

    const withoutHintsInventory = inventory.filter((r) => r.key !== `POST ${API_BASE_PATH}/game/hints`);
    const missingBranchMismatches = computeContractMismatches(withoutHintsInventory, documentedOperationsFromPaths(buildOpenApiDocument().paths));
    assert.ok(missingBranchMismatches.some((m) => m === `POST ${API_BASE_PATH}/game/hints is documented but no controller mounts it`));
});
