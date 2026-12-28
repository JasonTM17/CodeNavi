/**
 * Phase 09 — Route catalog v1 parity and TC-09 contract compatibility tests.
 *
 * Plain ESM (.mjs) run with `node --test`. Sources of truth are live imports:
 * - discoverRouteInventory() (mounted controller/router/edge source branches)
 * - buildOpenApiDocument() (live OpenAPI builder)
 * - API_ROUTE_CATALOG (domain-grouped route catalog)
 * Independent client decoders come from ./compat-decoders.mjs (never server DTOs).
 *
 * Note: path strings in this test file are assembled from segment arrays so this
 * test file never pollutes the path-grep index of the Phase 22 snapshot generator.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';
import { buildOpenApiDocument } from '../../apps/api/src/transport/openapi.ts';
import { API_ROUTE_CATALOG } from '../../apps/api/src/transport/routes/index.ts';
import { API_BASE_PATH } from '../../apps/api/src/transport/types.ts';
import { discoverRouteInventory, normalizePathTemplate, routeKey } from '../api/route-inventory.ts';
import { serializeDeterministic, sortKeysDeep } from './generate-compat-snapshot.mjs';
import { CLIENT_IDS, decodeProblemForClient, runClientDecode } from './compat-decoders.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CATALOG_JSON_PATH = join(REPO_ROOT, 'packages/contracts/openapi/route-catalog-v1.json');
const CATALOG_MD_PATH = join(REPO_ROOT, 'docs/api-route-catalog-v1.md');
const TC22_FIXTURE_PATH = join(REPO_ROOT, 'packages/contracts/fixtures/compat/tc22-cases.json');

const DOC_METHODS = ['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace'];
const HTTP_METHODS_FOR_EDGE = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const ALLOWED_PUBLIC_STATUS = new Set(['public', 'authenticated', 'staff', 'dev-only']);
const ALLOWED_DISPOSITION = new Set(['keep', 'adapter', 'sunset-with-deadline', 'dev-excluded']);
const THIRTEEN_TARGET_MODULES = new Set([
    'identity', 'catalog', 'authoring', 'submission', 'judging', 'game',
    'contest', 'leaderboard', 'audit', 'learning', 'support', 'platform', 'app',
]);

/** Build an API path from segments without embedding a contiguous path literal. */
const api = (...segments) => `${API_BASE_PATH}/${segments.filter(Boolean).join('/')}`;
const apiSegments = (segments) => `${API_BASE_PATH}/${segments.filter(Boolean).join('/')}`;
const edgePath = (segments) => `/${segments.filter(Boolean).join('/')}`;

const DEV_INVENTORY_KEYS = [
    `GET ${normalizePathTemplate(api('dev', 'outbox'))}`,
    `POST ${normalizePathTemplate(api('dev', 'role'))}`,
].sort();

function readCatalog() {
    const raw = readFileSync(CATALOG_JSON_PATH, 'utf8').replace(/\r\n/g, '\n');
    return { raw, data: JSON.parse(raw) };
}

function matchInventoryToEntry(entry, route) {
    if (route.nonContract) return false;
    if (normalizePathTemplate(entry.path) !== route.normalized) return false;
    return entry.method === route.method || route.method === '*';
}

/**
 * Pure two-way parity oracle for a route-catalog document. Returns human-readable
 * issue strings; an empty array means exact parity with OpenAPI, mounted source
 * inventory and API_ROUTE_CATALOG.
 */
export function findCatalogParityIssues(catalogDoc, inventory, openApiDoc, apiRouteCatalog) {
    const issues = [];
    if (!catalogDoc || typeof catalogDoc !== 'object' || catalogDoc.version !== 1) {
        issues.push('INVALID_CATALOG_VERSION: catalog.version must be 1');
        return issues;
    }
    if (!Array.isArray(catalogDoc.routes) || !Array.isArray(catalogDoc.excludedNonContract)) {
        issues.push('INVALID_CATALOG_SHAPE: routes and excludedNonContract arrays are required');
        return issues;
    }

    const routes = catalogDoc.routes;
    const seenKeys = new Set();
    for (const entry of routes) {
        if (!entry || typeof entry.method !== 'string' || typeof entry.path !== 'string' || !entry.path.startsWith('/')) {
            issues.push('INVALID_ENTRY_METHOD_OR_PATH');
            continue;
        }
        const computedKey = routeKey(entry.method, entry.path);
        const computedNorm = normalizePathTemplate(entry.path);
        if (seenKeys.has(computedKey)) issues.push(`DUPLICATE_ROUTE_KEY: ${computedKey}`);
        seenKeys.add(computedKey);
        if (entry.routeKey && entry.routeKey !== computedKey) issues.push(`ROUTE_KEY_MISMATCH: ${entry.routeKey} != ${computedKey}`);
        if (entry.normalizedPath && entry.normalizedPath !== computedNorm) issues.push(`NORMALIZED_PATH_MISMATCH: ${entry.routeKey}`);

        if (entry.legacyAlias) {
            if (normalizePathTemplate(entry.canonicalPath || '') === computedNorm) {
                issues.push(`ALIAS_SELF_TARGET: ${computedKey}`);
            }
            const targetOp = openApiDoc.paths?.[entry.canonicalPath]?.[entry.method.toLowerCase()];
            if (!targetOp) issues.push(`ALIAS_TARGET_NOT_IN_OPENAPI: ${computedKey} -> ${entry.canonicalPath}`);
            if (!routes.some((o) => !o.legacyAlias && o.method === entry.method && normalizePathTemplate(o.path) === normalizePathTemplate(entry.canonicalPath || ''))) {
                issues.push(`ALIAS_TARGET_ENTRY_MISSING: ${computedKey} -> ${entry.canonicalPath}`);
            }
        } else if (entry.canonicalPath !== entry.path) {
            issues.push(`CANONICAL_PATH_NOT_SELF: ${computedKey}`);
        }
        if (!THIRTEEN_TARGET_MODULES.has(entry.targetModule)) issues.push(`INVALID_TARGET_MODULE: ${computedKey} (${entry.targetModule})`);
        if (!ALLOWED_PUBLIC_STATUS.has(entry.publicStatus)) issues.push(`INVALID_PUBLIC_STATUS: ${computedKey} (${entry.publicStatus})`);
        if (!ALLOWED_DISPOSITION.has(entry.disposition)) issues.push(`INVALID_DISPOSITION: ${computedKey} (${entry.disposition})`);
    }

    // 1. OpenAPI operations <-> catalog entries: exact set equality, zero missing, zero phantom.
    const documented = [];
    for (const p of Object.keys(openApiDoc.paths || {}).sort()) {
        for (const m of DOC_METHODS) {
            if (openApiDoc.paths[p]?.[m]) {
                documented.push({ method: m.toUpperCase(), path: p, normKey: routeKey(m, p) });
            }
        }
    }
    const documentedNormSet = new Set(documented.map((d) => d.normKey));
    const catalogNormSet = new Set(routes.filter((r) => r && r.method && r.path).map((r) => routeKey(r.method, r.path)));
    for (const d of documented) {
        const matches = routes.filter((r) => r.method === d.method && normalizePathTemplate(r.path || '') === normalizePathTemplate(d.path));
        if (matches.length === 0) issues.push(`MISSING_OPENAPI_OPERATION: ${d.method} ${d.path}`);
        else if (matches.length > 1) issues.push(`MULTIPLE_ENTRIES_FOR_OPENAPI_OPERATION: ${d.method} ${d.path}`);
        for (const m of matches) {
            if (m.path !== d.path) issues.push(`OPENAPI_PATH_TEMPLATE_MISMATCH: catalog ${m.path} vs OpenAPI ${d.path}`);
        }
    }
    for (const entry of routes) {
        const nk = routeKey(entry.method || '', entry.path || '/');
        if (!documentedNormSet.has(nk)) issues.push(`PHANTOM_ROUTE_NOT_IN_OPENAPI: ${entry.method} ${entry.path}`);
    }

    // 2. Mounted route inventory <-> catalog entries and excludedNonContract.
    const nonContractInventory = inventory.filter((r) => r.nonContract);
    for (const r of inventory) {
        if (r.nonContract) {
            const exMatches = catalogDoc.excludedNonContract.filter(
                (ex) => normalizePathTemplate(ex.path) === r.normalized && (ex.method === r.method || ex.key === r.key),
            );
            if (!exMatches.length) issues.push(`MOUNTED_NONCONTRACT_NOT_LISTED_IN_EXCLUSIONS: ${r.key}`);
            else if (exMatches.some((ex) => typeof ex.reason !== 'string' || ex.reason.length === 0)) {
                issues.push(`EXCLUSION_MISSING_REASON: ${r.key}`);
            }
        } else if (!routes.some((entry) => matchInventoryToEntry(entry, r))) {
            issues.push(`UNMAPPED_MOUNTED_BRANCH: ${r.key} (${r.source}:${r.line})`);
        }
    }
    for (const ex of catalogDoc.excludedNonContract) {
        const matchingReal = nonContractInventory.filter((r) => normalizePathTemplate(r.path) === normalizePathTemplate(ex.path || '/'));
        if (!matchingReal.length) issues.push(`PHANTOM_EXCLUDED_NONCONTRACT: ${ex.method} ${ex.path}`);
    }
    if (catalogDoc.excludedNonContract.length !== nonContractInventory.length) {
        issues.push(`EXCLUDED_NONCONTRACT_COUNT_MISMATCH: catalog ${catalogDoc.excludedNonContract.length} vs inventory ${nonContractInventory.length}`);
    }
    for (const entry of routes) {
        const mountedMatches = inventory.filter((r) => matchInventoryToEntry(entry, r));
        if (!mountedMatches.length) issues.push(`CATALOG_ENTRY_NOT_MOUNTED: ${entry.method} ${entry.path}`);
    }

    // 3. API_ROUTE_CATALOG canonical endpoints and legacyAlias strings <-> catalog entries.
    const catalogEndpoints = (apiRouteCatalog || []).flatMap((g) => (g.endpoints || []).map((e) => ({ ...e, groupDomain: g.domain })));
    for (const e of catalogEndpoints) {
        const canonNorm = normalizePathTemplate(e.path);
        if (!routes.some((r) => !r.legacyAlias && r.method === e.method && normalizePathTemplate(r.path) === canonNorm)) {
            issues.push(`MISSING_API_ROUTE_CATALOG_CANONICAL: ${e.method} ${e.path}`);
        }
        if (e.legacyAlias) {
            const aliasNorm = normalizePathTemplate(e.legacyAlias);
            if (!routes.some((r) => r.legacyAlias && r.method === e.method
                && normalizePathTemplate(r.path) === aliasNorm
                && normalizePathTemplate(r.canonicalPath || '') === canonNorm)) {
                issues.push(`MISSING_OR_MISLINKED_LEGACY_ALIAS: ${e.method} ${e.legacyAlias} -> ${e.path}`);
            }
        }
    }
    for (const entry of routes) {
        if (entry.legacyAlias) {
            const found = catalogEndpoints.some(
                (e) => e.legacyAlias && e.method === entry.method
                    && normalizePathTemplate(e.legacyAlias) === normalizePathTemplate(entry.path)
                    && normalizePathTemplate(e.path) === normalizePathTemplate(entry.canonicalPath || ''),
            );
            if (!found) issues.push(`PHANTOM_ALIAS_VS_API_ROUTE_CATALOG: ${entry.method} ${entry.path}`);
        } else {
            const found = catalogEndpoints.some(
                (e) => e.method === entry.method && normalizePathTemplate(e.path) === normalizePathTemplate(entry.path),
            );
            if (!found) issues.push(`PHANTOM_CANONICAL_VS_API_ROUTE_CATALOG: ${entry.method} ${entry.path}`);
        }
    }
    const canonCount = routes.filter((r) => !r.legacyAlias).length;
    const aliasCount = routes.filter((r) => r.legacyAlias).length;
    const expectedCanonCount = catalogEndpoints.length;
    const expectedAliasCount = catalogEndpoints.filter((e) => e.legacyAlias).length;
    if (canonCount !== expectedCanonCount || aliasCount !== expectedAliasCount) {
        issues.push(`CATALOG_COUNT_MISMATCH: canonical ${canonCount}/${expectedCanonCount}, alias ${aliasCount}/${expectedAliasCount}`);
    }
    void catalogNormSet;
    return [...new Set(issues)].sort();
}

function findRoute(routes, method, segments, label) {
    const norm = normalizePathTemplate(apiSegments(segments));
    const found = routes.filter((r) => r.method === method && normalizePathTemplate(r.path) === norm);
    assert.equal(found.length, 1, `${label || `${method} ${norm}`} must have exactly one catalog entry`);
    return found[0];
}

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
            headers['X-Request-Id'] = `p09-probe-${String(seq).padStart(5, '0')}`;
            const res = await fetch(`${origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
            const setCookie = res.headers.get('set-cookie');
            if (setCookie) cookie = setCookie.split(';')[0];
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch { json = null; }
            return { status: res.status, headers: res.headers, text, json };
        },
        async prime() {
            const res = await this.send('GET', api('session'));
            assert.equal(res.status, 200);
            csrfToken = res.json.csrfToken;
            assert.ok(typeof csrfToken === 'string' && csrfToken.length >= 32);
            return res;
        },
        clearCsrf() { csrfToken = ''; },
    };
}

// ---------------------------------------------------------------------------
// 1. Schema / completeness / determinism of route-catalog-v1.json
// ---------------------------------------------------------------------------

test('Route catalog JSON has deterministic sorted keys, version 1, complete fields, real handlers and 13-module targets', () => {
    assert.ok(existsSync(CATALOG_JSON_PATH), 'route-catalog-v1.json exists');
    assert.ok(existsSync(CATALOG_MD_PATH), 'docs/api-route-catalog-v1.md exists');
    const { raw, data } = readCatalog();

    assert.equal(data.version, 1);
    assert.equal(serializeDeterministic(data), raw, 'JSON file must be byte-identical to deterministic sorted-key serialization');
    assert.equal(JSON.stringify(sortKeysDeep(data)), JSON.stringify(data), 'every object key is sorted');
    for (const forbiddenKey of ['generatedAt', 'timestamp', 'createdAt', 'updatedAt']) {
        assert.equal(Object.hasOwn(data, forbiddenKey), false, `no top-level ${forbiddenKey}`);
    }

    assert.deepEqual([...data.targetModules].sort(), [...THIRTEEN_TARGET_MODULES].sort(), '13 target Spring modules from Phase 21');
    assert.equal(data.routes.length, 74);
    assert.equal(data.excludedNonContract.length, 1);

    for (const entry of data.routes) {
        const label = `${entry.method} ${entry.path}`;
        assert.ok(typeof entry.path === 'string' && entry.path.startsWith('/'));
        if (entry.surface === 'api') assert.ok(entry.path.startsWith(`${API_BASE_PATH}/`), `${label} full mounted API path`);
        assert.equal(typeof entry.canonicalPath, 'string');
        assert.equal(typeof entry.legacyAlias, 'boolean');
        assert.ok(typeof entry.handler === 'string' && entry.handler.length > 0, `${label} handler`);
        assert.ok(ALLOWED_PUBLIC_STATUS.has(entry.publicStatus), `${label} publicStatus=${entry.publicStatus}`);
        assert.ok(Array.isArray(entry.permissions), `${label} permissions array`);
        assert.ok(Array.isArray(entry.queryParams));
        for (const q of entry.queryParams) {
            assert.equal(typeof q.name, 'string');
            assert.equal(typeof q.required, 'boolean');
            assert.equal(typeof q.inOpenApi, 'boolean');
            assert.equal(typeof q.consumedByParser, 'boolean');
        }
        assert.ok(entry.requestBody === null || (typeof entry.requestBody === 'object' && entry.requestBody.present === true));
        assert.ok([200, 201, 202, 204, 302].includes(entry.successStatus), `${label} real successStatus=${entry.successStatus}`);
        assert.ok(entry.successDto && typeof entry.successDto === 'object' && typeof entry.successDto.summary === 'string' && Array.isArray(entry.successDto.fields));
        assert.ok(Array.isArray(entry.errorCodes) && entry.errorCodes.length > 0, `${label} errorCodes non-empty`);
        for (const e of entry.errorCodes) {
            assert.ok(Number.isInteger(e.status) && e.status >= 400 && e.status < 600, `${label} error status`);
            assert.match(e.code, /^[A-Z0-9_]+$/);
        }
        // Cross-check every OpenAPI error status and Phase 22 enforced-undocumented status is represented.
        const statusesInCatalog = new Set(entry.errorCodes.map((e) => e.status));
        for (const st of [...entry.documentedErrorStatusCodes, ...entry.enforcedUndocumentedErrorStatusCodes]) {
            assert.ok(statusesInCatalog.has(st), `${label} errorCodes covers status ${st}`);
        }
        assert.ok(entry.cache === 'no-store' || entry.cache === 'private, no-cache');
        assert.ok(entry.pagination && typeof entry.pagination.style === 'string');
        assert.ok(entry.rateLimit === null || (typeof entry.rateLimit.bucketPrefix === 'string' && entry.rateLimit.limit > 0 && entry.rateLimit.windowSeconds > 0));
        assert.ok(Array.isArray(entry.existingTests) && entry.existingTests.length > 0, `${label} has existingTests`);
        assert.ok(THIRTEEN_TARGET_MODULES.has(entry.targetModule), `${label} targetModule in 13`);
        assert.ok(typeof entry.owner === 'string' && entry.owner.length > 0);
        assert.ok(ALLOWED_DISPOSITION.has(entry.disposition), `${label} disposition=${entry.disposition}`);

        // Handler must be a real function name declared in handlerSource on disk.
        assert.ok(existsSync(join(REPO_ROOT, entry.handlerSource)), `${label} handlerSource exists`);
        const sourceText = readFileSync(join(REPO_ROOT, entry.handlerSource), 'utf8');
        assert.ok(sourceText.includes(entry.handler), `${label} handler ${entry.handler} appears in ${entry.handlerSource}`);

        for (const testFile of entry.existingTests) {
            assert.ok(existsSync(join(REPO_ROOT, testFile)), `${label} existingTests path exists: ${testFile}`);
        }
    }

    // Counts summary block matches live computed values and cross-reconciles.
    const canonical = data.routes.filter((r) => !r.legacyAlias);
    const aliases = data.routes.filter((r) => r.legacyAlias);
    assert.equal(canonical.length, 62);
    assert.equal(aliases.length, 12);
    assert.equal(new Set(canonical.map((r) => normalizePathTemplate(r.path))).size, 58);
    assert.equal(new Set(aliases.map((r) => normalizePathTemplate(r.path))).size, 12);
    assert.equal(data.counts.routeEntries, data.routes.length);
    assert.equal(data.counts.canonicalOperations, 62);
    assert.equal(data.counts.legacyAliasOperations, 12);
    assert.equal(data.counts.distinctCanonicalPaths, 58);
    assert.equal(data.counts.distinctAliasPaths, 12);
    assert.equal(data.counts.openApiPaths, 70);
    assert.equal(data.counts.apiBranches, 68);
    assert.equal(data.counts.edgeBranches, 7);
    assert.equal(data.counts.excludedNonContractCount, 1);
    assert.equal(excludedNonContractPublicStatus(data), 'edge-noncontract');
});

function excludedNonContractPublicStatus(data) {
    return data.excludedNonContract[0]?.publicStatus;
}

test('Every existingTests path in route-catalog-v1.json exists on disk as a file', () => {
    const { data } = readCatalog();
    const uniqueTests = new Set();
    for (const entry of data.routes) {
        for (const testPath of entry.existingTests) {
            assert.ok(existsSync(join(REPO_ROOT, testPath)), `missing test file referenced by ${entry.routeKey}: ${testPath}`);
            uniqueTests.add(testPath);
        }
    }
    assert.ok(uniqueTests.size > 10, `catalog references a broad real test set (${uniqueTests.size} distinct files)`);
    for (const testPath of uniqueTests) {
        assert.ok(statSync(join(REPO_ROOT, testPath)).isFile(), `${testPath} is a regular file`);
    }
    for (const ex of data.excludedNonContract) {
        assert.ok(existsSync(join(REPO_ROOT, ex.handlerSource)));
    }
});

// ---------------------------------------------------------------------------
// 2. Live parity and mutation sensitivity
// ---------------------------------------------------------------------------

test('Live two-way parity with discoverRouteInventory, buildOpenApiDocument and API_ROUTE_CATALOG plus negative mutations', () => {
    const { data } = readCatalog();
    const inventory = discoverRouteInventory();
    const doc = buildOpenApiDocument();

    const baselineIssues = findCatalogParityIssues(data, inventory, doc, API_ROUTE_CATALOG);
    assert.deepEqual(baselineIssues, [], 'zero missing routes, zero phantom routes, zero missing/orphan aliases or unmapped branches');

    // Confirm counts from live sources directly.
    const docOps = [];
    for (const p of Object.keys(doc.paths)) {
        for (const m of HTTP_METHODS_FOR_EDGE) {
            if (doc.paths[p][m]) docOps.push({ method: m.toUpperCase(), path: p });
        }
    }
    assert.equal(Object.keys(doc.paths).length, 70);
    assert.equal(docOps.length, 74);
    assert.equal(inventory.filter((r) => r.surface === 'api').length, 68);
    assert.equal(inventory.filter((r) => r.surface === 'edge').length, 7);
    assert.equal(inventory.filter((r) => r.nonContract).length, 1);

    // Mutation 1: remove a required canonical route -> caught.
    const removedCanon = structuredClone(data);
    removedCanon.routes = removedCanon.routes.filter((r) => !(r.method === 'POST' && r.normalizedPath === normalizePathTemplate(api('submissions'))));
    assert.ok(findCatalogParityIssues(removedCanon, inventory, doc, API_ROUTE_CATALOG).length > 0, 'removing one canonical route is detected');

    // Mutation 2: remove a legacyAlias route -> caught.
    const removedAlias = structuredClone(data);
    const aliasBefore = removedAlias.routes.length;
    removedAlias.routes = removedAlias.routes.filter((r) => !r.legacyAlias);
    assert.equal(removedAlias.routes.length, aliasBefore - 12);
    assert.ok(findCatalogParityIssues(removedAlias, inventory, doc, API_ROUTE_CATALOG).length > 0, 'removing legacyAlias routes is detected');

    // Mutation 3: add a phantom route entry -> caught.
    const addedPhantom = structuredClone(data);
    const phantomEntry = structuredClone(addedPhantom.routes[0]);
    phantomEntry.method = 'GET';
    phantomEntry.path = edgePath(['codenavi', 'api', 'v1', 'phantom-phase09-check']);
    phantomEntry.normalizedPath = normalizePathTemplate(phantomEntry.path);
    phantomEntry.routeKey = routeKey('GET', phantomEntry.path);
    phantomEntry.canonicalPath = phantomEntry.path;
    phantomEntry.legacyAlias = false;
    addedPhantom.routes.push(phantomEntry);
    assert.ok(findCatalogParityIssues(addedPhantom, inventory, doc, API_ROUTE_CATALOG).length > 0, 'adding a phantom route is detected');

    // Mutation 4: break alias canonicalPath link -> caught.
    const brokenAliasLink = structuredClone(data);
    const anAlias = brokenAliasLink.routes.find((r) => r.legacyAlias);
    anAlias.canonicalPath = brokenAliasLink.routes.find((r) => !r.legacyAlias && r.path !== anAlias.canonicalPath).path;
    assert.ok(findCatalogParityIssues(brokenAliasLink, inventory, doc, API_ROUTE_CATALOG).length > 0, 'mislinked alias canonicalPath is detected');

    // Mutation 5: drop or forge excludedNonContract entries -> caught both ways.
    const dropExclusion = structuredClone(data);
    dropExclusion.excludedNonContract = [];
    assert.ok(findCatalogParityIssues(dropExclusion, inventory, doc, API_ROUTE_CATALOG).length > 0, 'omitting mounted * / exclusion is detected');
    const forgeExclusion = structuredClone(data);
    forgeExclusion.excludedNonContract.push({
        ...forgeExclusion.excludedNonContract[0],
        key: '* phantom-edge',
        method: '*',
        path: edgePath(['phantom-edge']),
        normalizedPath: edgePath(['phantom-edge']),
    });
    assert.ok(findCatalogParityIssues(forgeExclusion, inventory, doc, API_ROUTE_CATALOG).length > 0, 'forged excludedNonContract is detected');

    // Mutation 6: mutate the live inventory copy itself (branch removed / branch added) -> caught.
    const missingBranchInventory = inventory.filter((r) => !(r.surface === 'api' && r.line === inventory.find((x) => x.surface === 'api').line));
    assert.ok(findCatalogParityIssues(data, missingBranchInventory, doc, API_ROUTE_CATALOG).length > 0, 'removing a mounted branch from inventory is detected');
    const extraBranchInventory = [...inventory, { ...inventory[0], method: 'GET', path: edgePath(['extra-mounted']), normalized: edgePath(['extra-mounted']), key: `GET ${edgePath(['extra-mounted'])}`, nonContract: undefined }];
    assert.ok(findCatalogParityIssues(data, extraBranchInventory, doc, API_ROUTE_CATALOG).length > 0, 'newly mounted branch not in catalog is detected');

    // Verify API_ROUTE_CATALOG cross-links: 12 legacyAlias strings match the 12 legacyAlias entries.
    const catEntries = API_ROUTE_CATALOG.flatMap((g) => g.endpoints);
    assert.equal(catEntries.length, 62);
    const catalogAliases = catEntries.filter((e) => e.legacyAlias).map((e) => normalizePathTemplate(e.legacyAlias)).sort();
    const dataAliases = data.routes.filter((r) => r.legacyAlias).map((r) => normalizePathTemplate(r.path)).sort();
    assert.deepEqual(dataAliases, catalogAliases);
});

// ---------------------------------------------------------------------------
// 3. Dev routes flags, prod schema exclusion and live HTTP probes on port 0
// ---------------------------------------------------------------------------

test('Two dev routes are dev-only + dev-excluded, excluded from prod schema, and live prod/devLocal probes behave correctly', async (t) => {
    const { data } = readCatalog();
    const devEntries = data.routes.filter((r) => r.publicStatus === 'dev-only');
    assert.deepEqual(devEntries.map((r) => r.routeKey).sort(), [...DEV_INVENTORY_KEYS].sort());

    for (const entry of devEntries) {
        assert.equal(entry.publicStatus, 'dev-only');
        assert.equal(entry.disposition, 'dev-excluded');
        assert.equal(entry.devOnly, true);
        assert.equal(entry.devLocalOnly, true);
        assert.equal(entry.excludedFromProdSchema, true);
        assert.equal(entry.excludedFromProdClientSchema, true);
        assert.ok(entry.documentedErrorStatusCodes.includes(404));
        assert.ok(entry.errorCodes.some((e) => e.status === 404 && e.code === 'ROUTE_NOT_FOUND'));
    }

    // Production OpenAPI projection built from live catalog flags excludes both dev routes.
    const liveDoc = buildOpenApiDocument();
    const prodProjection = structuredClone(liveDoc);
    for (const entry of data.routes.filter((r) => r.excludedFromProdSchema)) {
        delete prodProjection.paths[entry.path];
    }
    const prodPaths = Object.keys(prodProjection.paths);
    const prodOpCount = Object.values(prodProjection.paths).reduce((sum, item) => sum + Object.keys(item).length, 0);
    assert.equal(prodPaths.length, 68);
    assert.equal(prodOpCount, 72);
    assert.equal(prodProjection.paths[api('dev', 'outbox')], undefined);
    assert.equal(prodProjection.paths[api('dev', 'role')], undefined);
    // Default buildOpenApiDocument() still includes them (known Phase 22 omission).
    assert.ok(liveDoc.paths[api('dev', 'outbox')] && liveDoc.paths[api('dev', 'role')]);

    const prodApp = createApp({
        devLocal: false,
        store: new MemoryStore(),
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: true,
        judgeRoster: false,
    });
    const devApp = createApp({
        devLocal: true,
        store: new MemoryStore(),
        port: 0,
        host: '127.0.0.1',
        worker: false,
        seedProblems: true,
        judgeRoster: false,
    });
    t.after(async () => { await prodApp.close(); });
    t.after(async () => { await devApp.close(); });

    const [prodInfo, devInfo] = await Promise.all([prodApp.start(), devApp.start()]);
    assert.ok(prodInfo.port > 0 && prodInfo.port !== 8888);
    assert.ok(devInfo.port > 0 && devInfo.port !== 8888);

    const prodClient = makeProbeClient(prodInfo.origin);
    const devClient = makeProbeClient(devInfo.origin);
    await Promise.all([prodClient.prime(), devClient.prime()]);

    const outboxPath = api('dev', 'outbox');
    const rolePath = api('dev', 'role');

    // Production fail-closed 404 even with valid session and CSRF.
    const prodOutbox = await prodClient.send('GET', outboxPath);
    assert.equal(prodOutbox.status, 404);
    assert.equal(prodOutbox.json.error.code, 'ROUTE_NOT_FOUND');
    const prodRole = await prodClient.send('POST', rolePath, { role: 'learner' });
    assert.equal(prodRole.status, 404);
    assert.equal(prodRole.json.error.code, 'ROUTE_NOT_FOUND');

    // CSRF guard runs before route matching on POST (proves real pipeline order).
    prodClient.clearCsrf();
    const prodRoleNoCsrf = await prodClient.send('POST', rolePath, { role: 'learner' });
    assert.equal(prodRoleNoCsrf.status, 403);
    await prodClient.prime();

    // Dev-local serves both with session cookie + CSRF on POST.
    const devOutbox = await devClient.send('GET', outboxPath);
    assert.equal(devOutbox.status, 200);
    const devRole = await devClient.send('POST', rolePath, { role: 'learner' });
    assert.equal(devRole.status, 200);
    assert.equal(devRole.json.role, 'learner');
    assert.equal(devRole.json.devLocal, true);
});

// ---------------------------------------------------------------------------
// 4. TC-09 core: rename required vs optional field through old decoders
// ---------------------------------------------------------------------------

test('TC-09 core: renaming required field rejects MISSING_REQUIRED_FIELD on both old decoders before schema acceptance; optional rename accepted', () => {
    const { data } = readCatalog();
    const fixture = JSON.parse(readFileSync(TC22_FIXTURE_PATH, 'utf8'));

    const detailEntry = findRoute(data.routes, 'GET', ['catalog', 'problems', '{problemId}'], 'canonical problem detail route');
    const listEntry = findRoute(data.routes, 'GET', ['catalog', 'problems'], 'canonical problems list route');
    assert.ok(detailEntry.successDto.fields.includes('title'));
    assert.ok(detailEntry.successDto.fields.includes('problemId'));
    assert.equal(listEntry.legacyAlias, false);

    const ctx = {
        method: 'GET',
        path: api('catalog', 'problems', '1'),
        aliasTable: fixture.aliasTable,
        expectedCanonicalTemplate: detailEntry.path,
    };

    // Pick a real fixture wireBody from tc22-cases.json that both decoders accept as-is.
    const sourceCase = fixture.cases.find((c) =>
        CLIENT_IDS.every((clientId) => runClientDecode(clientId, structuredClone(c.wireBody), ctx).outcome === 'accept'),
    );
    assert.ok(sourceCase, 'found a representative fixture wireBody accepted by both decoders');

    for (const clientId of CLIENT_IDS) {
        const baseline = runClientDecode(clientId, structuredClone(sourceCase.wireBody), ctx);
        assert.equal(baseline.outcome, 'accept');
        assert.equal(baseline.data.title, sourceCase.wireBody.title);
    }

    // (a) Rename REQUIRED plain non-enum string field `title` -> `titleRenamed` (value unchanged).
    const renamedRequired = structuredClone(sourceCase.wireBody);
    assert.equal(typeof renamedRequired.title, 'string');
    renamedRequired.titleRenamed = renamedRequired.title;
    delete renamedRequired.title;

    const tc09Results = {};
    for (const clientId of CLIENT_IDS) {
        const viaWrapper = runClientDecode(clientId, structuredClone(renamedRequired), ctx);
        assert.deepEqual(viaWrapper, { outcome: 'reject', errorCode: 'MISSING_REQUIRED_FIELD', field: 'title' });
        assert.throws(
            () => decodeProblemForClient(clientId, structuredClone(renamedRequired), ctx),
            (err) => {
                assert.equal(err.name, 'ClientDecodeError');
                assert.equal(err.code, 'MISSING_REQUIRED_FIELD');
                assert.equal(err.field, 'title');
                return true;
            },
        );
        tc09Results[clientId] = viaWrapper.errorCode;
    }

    // (b) Rename REQUIRED integer field `problemId` and required enum field `mode` — enum absence must NOT fall back to 'unknown'.
    for (const field of ['problemId', 'mode']) {
        const renamed = structuredClone(sourceCase.wireBody);
        renamed[`${field}Renamed`] = renamed[field];
        delete renamed[field];
        for (const clientId of CLIENT_IDS) {
            const out = runClientDecode(clientId, structuredClone(renamed), ctx);
            assert.equal(out.outcome, 'reject', `${clientId} must reject renamed ${field}`);
            assert.equal(out.errorCode, 'MISSING_REQUIRED_FIELD');
            assert.equal(out.field, field);
            assert.equal(Object.hasOwn(out, 'data'), false, 'decoder must reject BEFORE returning accepted data');
        }
    }

    // (c) Renaming OPTIONAL fields (`reviewNote` and/or `estimatedMinutes` if present) is accepted without treating them as required.
    const baseWithOptional = { ...structuredClone(sourceCase.wireBody), reviewNote: 'ghi chu danh gia tuy chon' };
    const renamedOptional = { ...baseWithOptional, reviewNoteLegacyName: baseWithOptional.reviewNote };
    delete renamedOptional.reviewNote;
    for (const clientId of CLIENT_IDS) {
        const out = runClientDecode(clientId, structuredClone(renamedOptional), ctx);
        assert.equal(out.outcome, 'accept', `${clientId} accepts missing optional reviewNote`);
        assert.equal(out.errorCode, null);
        assert.equal(Object.hasOwn(out.data, 'reviewNote'), false);
        assert.equal(Object.hasOwn(out.data, 'reviewNoteLegacyName'), false);
        assert.equal(out.data.title, baseWithOptional.title);
    }

    if (Object.hasOwn(sourceCase.wireBody, 'estimatedMinutes')) {
        const renamedEst = { ...structuredClone(sourceCase.wireBody), estimatedMinutesV2: sourceCase.wireBody.estimatedMinutes };
        delete renamedEst.estimatedMinutes;
        for (const clientId of CLIENT_IDS) {
            assert.equal(runClientDecode(clientId, renamedEst, ctx).outcome, 'accept');
        }
    }

    assert.deepEqual(tc09Results, { 'web-legacy': 'MISSING_REQUIRED_FIELD', 'client-next': 'MISSING_REQUIRED_FIELD' });
});

// ---------------------------------------------------------------------------
// 5. Five critical route groups in Phase 09 plan (lines 2397-2401)
// ---------------------------------------------------------------------------

test('Five critical Phase 09 route groups exist and preserve required behaviors (202, idempotencyKey, filters, serverNow, game fields)', () => {
    const { data } = readCatalog();
    const R = data.routes;

    // Group 1: auth session / login / logout (+ legacy session alias)
    const session = findRoute(R, 'GET', ['auth', 'session']);
    assert.equal(session.successStatus, 200);
    for (const f of ['csrfToken', 'user', 'domainId']) assert.ok(session.successDto.fields.includes(f));
    assert.ok(session.behaviorNotes.includes('X-CodeNavi-CSRF'));
    assert.ok(session.behaviorNotes.includes('Cookie') || session.behaviorNotes.toLowerCase().includes('cookie'));

    const login = findRoute(R, 'POST', ['auth', 'login']);
    assert.equal(login.successStatus, 200);
    assert.ok(login.requestBody.requiredFields.includes('username') && login.requestBody.requiredFields.includes('password'));
    assert.ok(login.behaviorNotes.includes('CSRF'));
    assert.ok(login.successDto.fields.includes('csrfToken'));

    const logout = findRoute(R, 'POST', ['auth', 'logout']);
    assert.equal(logout.successStatus, 200);
    assert.ok(logout.behaviorNotes.includes('CSRF'));
    const sessionAlias = findRoute(R, 'GET', ['session']);
    assert.equal(sessionAlias.legacyAlias, true);
    assert.equal(normalizePathTemplate(sessionAlias.canonicalPath), normalizePathTemplate(session.path));

    // Group 2: catalog list / detail / bookmark (+ 3 legacy aliases)
    const problems = findRoute(R, 'GET', ['catalog', 'problems']);
    assert.equal(problems.pagination.style, 'page-number');
    const problemQNames = problems.queryParams.filter((q) => q.consumedByParser).map((q) => q.name);
    for (const q of ['page', 'pageSize', 'q', 'mode', 'difficulty']) assert.ok(problemQNames.includes(q), `catalog query ${q}`);
    assert.equal(problems.legacyAlias, false);

    const problemDetail = findRoute(R, 'GET', ['catalog', 'problems', '{problemId}']);
    for (const f of ['problemId', 'title', 'revisionId', 'bestStars']) assert.ok(problemDetail.successDto.fields.includes(f));
    assert.ok(problemDetail.behaviorNotes.includes('activeRevision') || problemDetail.behaviorNotes.toLowerCase().includes('revision'));

    const bookmark = findRoute(R, 'POST', ['catalog', 'problems', '{problemId}', 'bookmark']);
    assert.equal(bookmark.successStatus, 200);
    assert.equal(bookmark.publicStatus, 'authenticated');
    assert.ok(bookmark.requestBody.requiredFields.includes('bookmarked'));

    for (const aliasSegs of [['problems'], ['problems', '{pid}'], ['problems', '{pid}', 'bookmark']]) {
        const method = aliasSegs.length === 3 ? 'POST' : 'GET';
        const alias = findRoute(R, method, aliasSegs);
        assert.equal(alias.legacyAlias, true);
        assert.equal(alias.disposition, 'sunset-with-deadline');
    }

    // Group 3: run / submit / read / cancel (+ /runs alias)
    const submitRun = findRoute(R, 'POST', ['submissions', 'runs']);
    const submitGraded = findRoute(R, 'POST', ['submissions']);
    for (const entry of [submitRun, submitGraded]) {
        assert.equal(entry.successStatus, 202, 'Run/Submit trả 202 khi nhận việc');
        assert.ok(entry.successStatusCodes.includes(202));
        assert.ok(entry.requestBody && Array.isArray(entry.requestBody.requiredFields));
        assert.ok(entry.requestBody.requiredFields.includes('idempotencyKey'), 'idempotencyKey trong body required');
        assert.ok(entry.behaviorNotes.includes('idempotencyKey'));
        assert.ok(entry.behaviorNotes.includes('202'));
        assert.ok(entry.behaviorNotes.includes('AC'));
        assert.ok(entry.rateLimit && entry.rateLimit.bucketPrefix === 'submit');
        assert.equal(entry.legacyAlias, false);
    }
    assert.ok(submitGraded.errorCodes.some((e) => e.status === 401 && e.code === 'AUTHENTICATION_REQUIRED'));
    assert.ok(submitGraded.enforcedUndocumentedErrorStatusCodes.includes(401));

    const readRecord = findRoute(R, 'GET', ['submissions', '{rid}']);
    assert.equal(readRecord.successStatus, 200);
    assert.equal(readRecord.publicStatus, 'authenticated');
    assert.ok(readRecord.behaviorNotes.includes('recordId'));

    const cancelRecord = findRoute(R, 'POST', ['submissions', '{rid}', 'cancel']);
    assert.equal(cancelRecord.successStatus, 200);
    assert.ok(cancelRecord.rateLimit);

    const runsAlias = findRoute(R, 'POST', ['runs']);
    assert.equal(runsAlias.legacyAlias, true);
    assert.equal(runsAlias.successStatus, 202);

    // Group 4: game map / profile / weekly / hints / runs
    for (const segs of [['game', 'map'], ['game', 'profile'], ['game', 'weekly']]) {
        assert.equal(findRoute(R, 'GET', segs).successStatus, 200);
    }
    const gameHints = findRoute(R, 'POST', ['game', 'hints']);
    assert.equal(gameHints.successStatus, 200);
    for (const f of ['levelId', 'tier']) assert.ok(gameHints.requestBody.requiredFields.includes(f));

    const gameRuns = findRoute(R, 'POST', ['game', 'runs']);
    assert.equal(gameRuns.successStatus, 202);
    assert.equal(gameRuns.disposition, 'adapter');
    for (const f of ['levelId', 'topology', 'revisionId', 'runtimeId', 'idempotencyKey']) {
        assert.ok(gameRuns.requestBody.requiredFields.includes(f), `game/runs required field ${f}`);
        assert.ok(gameRuns.behaviorNotes.includes(f), `game/runs behaviorNotes mentions ${f}`);
    }

    // Group 5: contest detail / scoreboard / practice leaderboard (+ /leaderboard alias)
    const contestDetail = findRoute(R, 'GET', ['contests', '{cid}']);
    assert.equal(contestDetail.successStatus, 200);
    assert.ok(contestDetail.successDto.fields.includes('serverNow'), 'publicContest exposes serverNow');

    const scoreboard = findRoute(R, 'GET', ['contests', '{cid}', 'scoreboard']);
    assert.equal(scoreboard.successStatus, 200);
    assert.ok(scoreboard.behaviorNotes.includes('serverNow'));
    assert.ok(scoreboard.behaviorNotes.includes('đóng băng'));
    assert.ok(scoreboard.behaviorNotes.includes('ACM'));
    assert.ok(scoreboard.behaviorNotes.includes('rank'));
    const fullQuery = scoreboard.queryParams.find((q) => q.name === 'full');
    assert.ok(fullQuery && fullQuery.consumedByParser && fullQuery.inOpenApi === false);

    const practiceBoard = findRoute(R, 'GET', ['leaderboard', 'practice']);
    assert.equal(practiceBoard.successStatus, 200);
    assert.ok(practiceBoard.queryParams.some((q) => q.name === 'limit'));
    const lbAlias = findRoute(R, 'GET', ['leaderboard']);
    assert.equal(lbAlias.legacyAlias, true);
    assert.equal(normalizePathTemplate(lbAlias.canonicalPath), normalizePathTemplate(practiceBoard.path));
});
