/**
 * Deterministic generator for the Phase 22 API evolution snapshot and TC-22
 * compatibility fixtures.
 *
 * Sources of truth (all live imports, no hand-typed route list):
 * - buildOpenApiDocument() from apps/api/src/transport/openapi.ts
 * - API_ROUTE_CATALOG from apps/api/src/transport/routes/index.ts
 * - PUBLIC_POST_PATHS from apps/api/src/transport/middleware/auth-guard.ts
 * - discoverRouteInventory() from tests/api/route-inventory.ts (scans mounted
 *   controller/router/edge source branches)
 *
 * CLI: node tests/contracts/generate-compat-snapshot.mjs
 *      (rewrites the JSON files in packages/contracts/fixtures/compat/)
 * Library: buildCompatArtifacts() is pure and used by
 * tests/contracts/api-evolution-tc22.test.mjs to drift-check snapshots without
 * touching disk.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildOpenApiDocument } from '../../apps/api/src/transport/openapi.ts';
import { API_ROUTE_CATALOG } from '../../apps/api/src/transport/routes/index.ts';
import { PUBLIC_POST_PATHS } from '../../apps/api/src/transport/middleware/auth-guard.ts';
import {
    discoverRouteInventory,
    normalizePathTemplate,
    routeKey,
} from '../api/route-inventory.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '../..');
export const FIXTURE_DIR = join(REPO_ROOT, 'packages/contracts/fixtures/compat');

const API_BASE = '/codenavi/api/v1';
const DOC_METHODS = ['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace'];

export const DEV_ROUTE_KEYS = [
    'GET /codenavi/api/v1/dev/outbox',
    'POST /codenavi/api/v1/dev/role',
];

export const DEV_ROUTE_PATHS = [
    '/codenavi/api/v1/dev/outbox',
    '/codenavi/api/v1/dev/role',
];

export const TARGET_MODULES = [
    'identity',
    'catalog',
    'authoring',
    'submission',
    'judging',
    'game',
    'contest',
    'leaderboard',
    'audit',
    'platform',
    'learning',
    'support',
];

const TAG_TO_MODULE = {
    Identity: 'identity',
    Catalog: 'catalog',
    Submissions: 'submission',
    Judging: 'judging',
    Authoring: 'authoring',
    Contests: 'contest',
    Leaderboard: 'leaderboard',
    Game: 'game',
    Audit: 'audit',
    System: 'platform',
};

/** Recursively sort object keys so serialized JSON is byte-for-byte deterministic. */
export function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = sortKeysDeep(value[key]);
        return out;
    }
    return value;
}

export function serializeDeterministic(value) {
    return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}

function listTestFiles(dir, acc = []) {
    if (!existsSync(dir)) return acc;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) listTestFiles(full, acc);
        else if (/\.test\.(?:ts|mjs|cjs)$/.test(entry.name)) acc.push(full);
    }
    return acc;
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Literal prefix of a path template up to its first parameter, without API base. */
function probeSuffix(path) {
    const stripped = path.startsWith(API_BASE) ? path.slice(API_BASE.length) : path;
    const cut = stripped.search(/[:{]/);
    const prefix = (cut === -1 ? stripped : stripped.slice(0, cut)).replace(/\/+$/, '');
    return prefix || '/';
}

function routeEvidenceRegExp(routePath) {
    const suffix = probeSuffix(routePath);
    // Match full URLs (.../codenavi/api/v1/...), ${API_BASE_PATH}/... templates and bare literals.
    const tail = routePath.startsWith(API_BASE) ? `(?:/codenavi/api/v1)?${escapeRegExp(suffix)}` : escapeRegExp(routePath);
    return new RegExp(`${tail}(?=[/?\\s'"\`)\\],}]|$)`);
}

const EXCLUDED_SELF_TEST_FILES = new Set([
    'tests/contracts/api-evolution-tc22.test.mjs',
    'tests/contracts/generate-compat-snapshot.mjs',
    'tests/contracts/compat-decoders.mjs',
]);

function buildTestIndex(inventory) {
    const files = listTestFiles(join(REPO_ROOT, 'tests'))
        .map((full) => ({
            rel: relative(REPO_ROOT, full).split('\\').join('/'),
            text: readFileSync(full, 'utf8'),
        }))
        // Never let this suite's own file names pollute the independent test references it snapshots.
        .filter((file) => !EXCLUDED_SELF_TEST_FILES.has(file.rel));
    const cache = new Map();
    return (routePath) => {
        const suffix = probeSuffix(routePath);
        if (!cache.has(suffix)) {
            const re = routeEvidenceRegExp(routePath);
            const matches = files
                .filter((file) => re.test(file.text))
                .map((file) => file.rel)
                .sort();
            // openapi-contract.test.ts live-probes every documented operation by construction.
            const universal = 'tests/api/openapi-contract.test.ts';
            const merged = [universal, ...matches.filter((m) => m !== universal)].slice(0, 5);
            cache.set(suffix, merged);
        }
        return cache.get(suffix);
    };
}

function extractRequirePermArgs(blockText) {
    const args = [];
    for (const match of blockText.matchAll(/ctx\.requirePerm\(([^;]+)\)/g)) {
        args.push(match[1].replace(/\s+/g, ' ').trim());
    }
    return args;
}

function extractPermissionKeys(requirePermArgs) {
    const keys = new Set();
    for (const arg of requirePermArgs) {
        for (const match of arg.matchAll(/permissions\.(\w+)/g)) keys.add(match[1]);
    }
    return [...keys].sort();
}

function findRateLimit(blockText) {
    const match = /rateLimiter\.check\(\s*`([^`]+)`\s*,\s*(\d+)\s*,\s*(\d+)/.exec(blockText);
    if (!match) return null;
    return {
        bucketPrefix: match[1].split(':')[0],
        windowSeconds: Number(match[2]),
        limit: Number(match[3]),
    };
}

function buildNullAbsentNote(path, method) {
    const key = `${method} ${path}`;
    if (path === `${API_BASE}/session` || path === `${API_BASE}/auth/session`) {
        return 'user luôn có mặt (required, nullable): object {id, name} khi đăng nhập, null khi guest; thiếu key user là lỗi hợp đồng. role và devLocal chỉ thêm ở sessionPayloadDto(session, true) (dev-local role switch), vắng ở response session thường.';
    }
    if (method === 'get' && path === `${API_BASE}/authoring/problems/{pid}/revisions`) {
        return 'nextCursor luôn có mặt, null khi hasMore=false (không bao giờ vắng); query cursor vắng = trang đầu (before=null), còn cursor=null hoặc chuỗi rỗng bị từ chối INVALID_REVISION_CURSOR. publishedAt/archivedAt trong item vắng (absent) khi undefined thay vì gửi null.';
    }
    if (key === `get ${API_BASE}/catalog/problems/{problemId}` || key === `get ${API_BASE}/problems/{pid}`) {
        return 'bestStars, designPattern, sqlSchema, patternFamily, systemDesign, world là các trường nullable có giá trị null tường minh khi không áp dụng/chưa có; key bestStars vẫn phải tồn tại (vắng key là lỗi schema, không đồng nghĩa null).';
    }
    return 'Mặc định v1: absent chỉ dành cho trường optional; null chỉ hợp lệ ở trường khai báo nullable; serializer apiJson/canonicalJson từ chối giá trị undefined (INVALID_JSON) nên server phải omit hoặc đặt null tường minh.';
}

function buildPagination(path, method, summary, queryParams) {
    const queryNames = queryParams.map((p) => p.name);
    if (method === 'get' && /\/authoring\/problems\/\{[^}]+\}\/revisions$/.test(path)) {
        return {
            style: 'keyset-cursor',
            requestParams: ['cursor', 'pageSize'],
            responseFields: ['items', 'pageSize', 'hasMore', 'nextCursor'],
            note: 'parseRevisionPage (primitives.cjs) nhận cursor base64url + pageSize (1..100, mặc định 20); query parameters trong OpenAPI path hiện chưa khai báo cursor/pageSize (ghi nhận drift tài liệu, controller vẫn nhận qua revisionQueryDto).',
        };
    }
    if (method === 'get' && queryNames.includes('page')) {
        const requestParams = queryNames.filter((n) => n === 'page' || n === 'pageSize');
        return {
            style: 'page-number',
            requestParams,
            responseFields: ['items', 'page', 'pageSize', 'total'],
            note: requestParams.includes('pageSize')
                ? '1-based page + pageSize; response {items, page, pageSize, total} (đo live /problems).'
                : '1-based page với pageSize cố định phía server (HISTORY_PAGE_SIZE); response {items, page, pageSize, total} (submission-context.ts history).',
        };
    }
    if (method === 'get' && queryNames.includes('limit')) {
        return {
            style: 'limit-only',
            requestParams: ['limit'],
            responseFields: null,
            note: 'Giới hạn số dòng trả về tối đa (limit cap), không có offset/page hay cursor continuation.',
        };
    }
    return {
        style: 'none',
        requestParams: [],
        responseFields: null,
        note: summary.includes('Redirect') || summary.includes('OIDC') ? 'Redirect flow, không phân trang.' : 'Tài nguyên đơn hoặc danh sách không phân trang qua query chuẩn.',
    };
}

/** Match a DiscoveredRoute to an OpenAPI operation (exact method key, else edge `*`). */
export function findMountedRoute(inventoryByKey, methodUpper, openApiPath) {
    return (
        inventoryByKey.get(routeKey(methodUpper, openApiPath)) ||
        inventoryByKey.get(`* ${normalizePathTemplate(openApiPath)}`) ||
        null
    );
}

/** Compute documented OpenAPI operations from a document's `paths`. */
export function documentedOperationsFromPaths(paths) {
    const ops = [];
    for (const path of Object.keys(paths || {}).sort()) {
        const item = paths[path];
        for (const method of DOC_METHODS) {
            if (!item?.[method]) continue;
            ops.push({ method: method.toUpperCase(), path, normalized: normalizePathTemplate(path) });
        }
    }
    return ops;
}

/**
 * Two-way parity oracle (same rules as tests/api/openapi-contract.test.ts, kept
 * pure here so importing it never boots a server). Returns human-readable
 * mismatch strings; empty array means exact parity.
 */
export function computeContractMismatches(routes, documented) {
    const byKey = new Map(routes.map((r) => [r.key, r]));
    const docKeys = new Set(documented.map((d) => `${d.method} ${d.normalized}`));
    const docPaths = new Set(documented.map((d) => d.normalized));
    const mismatches = [];
    for (const op of documented) {
        if (!byKey.has(`${op.method} ${op.normalized}`) && !byKey.has(`* ${op.normalized}`)) {
            mismatches.push(`${op.method} ${op.path} is documented but no controller mounts it`);
        }
    }
    for (const route of routes) {
        if (route.nonContract) continue;
        const isDoc = docKeys.has(route.key) || (route.method === '*' && docPaths.has(route.normalized));
        if (!isDoc) {
            mismatches.push(`${route.method} ${route.path} (${route.source}:${route.line}) is mounted but not in OpenAPI`);
        }
    }
    return mismatches.sort();
}

export function buildRouteSnapshotData() {
    const doc = buildOpenApiDocument();
    const inventory = discoverRouteInventory();
    const inventoryByKey = new Map(inventory.map((r) => [r.key, r]));
    const findTests = buildTestIndex(inventory);

    // Catalog canonical endpoints (60 entries across 10 groups) and their 12 legacyAlias paths.
    const catalogEntries = [];
    for (const group of API_ROUTE_CATALOG) {
        for (const endpoint of group.endpoints) {
            catalogEntries.push({ ...endpoint, groupDomain: group.domain });
        }
    }
    const catalogByMethodNorm = new Map(
        catalogEntries.map((e) => [routeKey(e.method, e.path), { ...e }]),
    );
    const aliasNormToCatalog = new Map();
    for (const e of catalogEntries) {
        if (!e.legacyAlias) continue;
        const aliasNorm = normalizePathTemplate(e.legacyAlias);
        const prev = aliasNormToCatalog.get(aliasNorm);
        if (prev && prev !== e.path) {
            throw new Error(`Conflicting legacyAlias mapping for ${aliasNorm}: ${prev} vs ${e.path}`);
        }
        aliasNormToCatalog.set(aliasNorm, e.path);
    }

    const openApiPaths = Object.keys(doc.paths).sort();
    const canonOpenApiPathByNorm = new Map();
    for (const p of openApiPaths) {
        // Canonical path is one of the catalog canonical paths.
        for (const e of catalogEntries) {
            if (normalizePathTemplate(e.path) === normalizePathTemplate(p) && doc.paths[p][e.method.toLowerCase()]) {
                const norm = normalizePathTemplate(p);
                if (!canonOpenApiPathByNorm.has(norm)) canonOpenApiPathByNorm.set(norm, p);
            }
        }
    }

    const sourceCache = new Map();
    const readSource = (rel) => {
        if (!sourceCache.has(rel)) {
            sourceCache.set(rel, readFileSync(join(REPO_ROOT, rel), 'utf8'));
        }
        return sourceCache.get(rel);
    };
    const linesByFile = new Map();
    for (const route of inventory) {
        if (!linesByFile.has(route.source)) linesByFile.set(route.source, new Set());
        linesByFile.get(route.source).add(route.line);
    }

    const operations = [];
    for (const path of openApiPaths) {
        for (const method of DOC_METHODS) {
            const op = doc.paths[path][method];
            if (!op) continue;
            const methodUpper = method.toUpperCase();
            const mounted = findMountedRoute(inventoryByKey, methodUpper, path);
            if (!mounted) {
                throw new Error(`Snapshot generator: OpenAPI operation ${methodUpper} ${path} has no mounted route`);
            }
            const sourceText = readSource(mounted.source);
            const fileLines = sourceText.split(/\r?\n/);
            const routeLines = [...linesByFile.get(mounted.source)].sort((a, b) => a - b);
            const nextLine = routeLines.find((line) => line > mounted.line) ?? fileLines.length + 1;
            const blockText = fileLines.slice(mounted.line - 1, nextLine - 1).join('\n');

            const requirePermArgs = extractRequirePermArgs(blockText);
            const permissionKeys = extractPermissionKeys(requirePermArgs);
            const securitySchemes = [...new Set((op.security || []).flatMap((s) => Object.keys(s)))].sort();
            const apiRelPath = path.startsWith(API_BASE) ? path.slice(API_BASE.length) : null;
            const isProtectedPost = methodUpper !== 'GET' && methodUpper !== 'HEAD' && methodUpper !== 'OPTIONS' && apiRelPath !== null && !PUBLIC_POST_PATHS.has(apiRelPath);
            const authorizeHelper = /ctx\.authorize(?:Author|Private)Problem\(/.test(blockText);
            const requiresSignIn =
                /ctx\.requireSignedIn\(\)/.test(blockText) ||
                authorizeHelper ||
                isProtectedPost ||
                (methodUpper === 'GET' && securitySchemes.includes('cookieAuth'));

            let publicStatus = 'public';
            if (mounted.devLocalOnly) publicStatus = 'dev-only';
            else if (securitySchemes.includes('metricsBearer')) publicStatus = 'staff';
            else if (path.startsWith(`${API_BASE}/admin/`)) publicStatus = 'staff';
            else if (requirePermArgs.some((a) => /permissions\.(publish|author)\b/.test(a))) publicStatus = 'staff';
            else if (requiresSignIn) publicStatus = 'authenticated';

            let domainPermission;
            if (mounted.devLocalOnly) domainPermission = 'devLocal flag: 404 ROUTE_NOT_FOUND khi ctx.devLocal=false';
            else if (securitySchemes.includes('metricsBearer')) domainPermission = 'metricsBearer (CODENAVI_METRICS_TOKEN)';
            else {
                const parts = [];
                if (requiresSignIn) parts.push('signed-in session (AUTHENTICATION_REQUIRED nếu guest)');
                if (permissionKeys.length) parts.push(`permissions: ${permissionKeys.join(', ')}`);
                if (authorizeHelper && !permissionKeys.length) parts.push('object-scope authorizeAuthor/PrivateProblem (owner+author hoặc staff rejudge)');
                domainPermission = parts.length ? parts.join(' + ') : 'public (guest session được phép; chỉ qua view-permission middleware)';
            }

            const allParameters = Array.isArray(op.parameters) ? op.parameters : [];
            const paramSummary = (p) => {
                const summary = {
                    name: p.name,
                    required: p.required === true,
                    type: p.schema?.type ?? null,
                };
                if (p.schema?.enum) summary.enum = [...p.schema.enum];
                if (p.schema?.minimum !== undefined) summary.minimum = p.schema.minimum;
                if (p.schema?.maximum !== undefined) summary.maximum = p.schema.maximum;
                return summary;
            };
            const queryParams = allParameters.filter((p) => p.in === 'query').map(paramSummary);
            const pathParams = allParameters.filter((p) => p.in === 'path').map(paramSummary);

            const responseCodes = Object.keys(op.responses || {}).filter((c) => /^[1-5]\d\d$/.test(c));
            let successStatusCodes = responseCodes.filter((c) => c.startsWith('2')).map(Number).sort((a, b) => a - b);
            if (!successStatusCodes.length) {
                successStatusCodes = responseCodes.filter((c) => c.startsWith('3')).map(Number).sort((a, b) => a - b);
            }
            const errorStatusCodes = responseCodes.filter((c) => Number(c) >= 400).map(Number).sort((a, b) => a - b);

            const stableErrorSet = new Set();
            for (const match of blockText.matchAll(/\bfail\('([A-Z0-9_]+)'\s*(?:,\s*(\d+))?\)/g)) {
                const status = match[2] ? Number(match[2]) : 400;
                if (status >= 400) stableErrorSet.add(match[1]);
            }
            const hasBodyRead = /readJsonBody\(/.test(blockText);
            // httpErrorHandlerMiddleware (outer edge) and api-router catch both emit INTERNAL_ERROR 500.
            stableErrorSet.add('INTERNAL_ERROR');
            if (mounted.devLocalOnly) stableErrorSet.add('ROUTE_NOT_FOUND');
            if (requiresSignIn) stableErrorSet.add('AUTHENTICATION_REQUIRED');
            if (requirePermArgs.length || path.startsWith(`${API_BASE}/admin/`)) stableErrorSet.add('PERMISSION_DENIED');
            if (methodUpper !== 'GET' && apiRelPath !== null) {
                stableErrorSet.add('CSRF');
                stableErrorSet.add('ORIGIN_REQUIRED');
                stableErrorSet.add('ORIGIN_MISMATCH');
            }
            if (hasBodyRead) {
                stableErrorSet.add('INVALID_JSON');
                stableErrorSet.add('JSON_REQUIRED');
                stableErrorSet.add('PAYLOAD_TOO_LARGE');
            }
            const rateLimit = findRateLimit(blockText);
            if (rateLimit) stableErrorSet.add('RATE_LIMITED');

            const enforcedStatuses = new Set();
            for (const code of stableErrorSet) {
                if (code === 'AUTHENTICATION_REQUIRED') enforcedStatuses.add(401);
                if (['PERMISSION_DENIED', 'CSRF', 'ORIGIN_REQUIRED', 'ORIGIN_MISMATCH'].includes(code)) enforcedStatuses.add(403);
                if (code === 'PAYLOAD_TOO_LARGE') enforcedStatuses.add(413);
                if (code === 'JSON_REQUIRED') enforcedStatuses.add(415);
                if (code === 'RATE_LIMITED') enforcedStatuses.add(429);
            }
            const enforcedUndocumentedErrorStatusCodes = [...enforcedStatuses]
                .filter((status) => !errorStatusCodes.includes(status))
                .sort((a, b) => a - b);

            const norm = normalizePathTemplate(path);
            const catalogMatch = catalogByMethodNorm.get(routeKey(methodUpper, path)) ||
                catalogByMethodNorm.get(`${methodUpper} ${norm}`);
            const isLegacyAliasOp = aliasNormToCatalog.has(norm);
            const canonicalOpenApiPath = isLegacyAliasOp
                ? canonOpenApiPathByNorm.get(normalizePathTemplate(aliasNormToCatalog.get(norm)))
                : (path.startsWith(API_BASE) || path.startsWith('/system/') || path.startsWith('/healthz') || path.startsWith('/readyz') || path.startsWith('/metrics'))
                    ? (canonOpenApiPathByNorm.get(norm) ?? null)
                    : null;
            // Canonical catalog entry declaring legacyAlias pointing to the old path:
            let legacyAliasPath = null;
            if (!isLegacyAliasOp && catalogMatch?.legacyAlias) {
                const aliasNorm = normalizePathTemplate(catalogMatch.legacyAlias);
                legacyAliasPath = openApiPaths.find((p) => normalizePathTemplate(p) === aliasNorm) ?? null;
            }

            const handlerMatch = /export\s+(?:const|async\s+function|function)\s+(\w+)/.exec(sourceText);
            const handlerName = handlerMatch ? handlerMatch[1] : 'unknownHandler';
            const handlerLabel = mounted.source.endsWith('api-router.ts')
                ? `${handlerName} (openApiMiddleware: ${path.slice(API_BASE.length)})`
                : `${handlerName} (${mounted.source})`;

            const tag = Array.isArray(op.tags) && op.tags.length ? op.tags[0] : 'System';
            const targetModule = TAG_TO_MODULE[tag] || 'platform';
            if (!TARGET_MODULES.includes(targetModule)) {
                throw new Error(`Unexpected target module ${targetModule}`);
            }

            operations.push({
                method: methodUpper,
                path,
                normalizedPath: norm,
                routeKey: routeKey(methodUpper, path),
                routeRole: isLegacyAliasOp ? 'legacy-alias' : 'canonical',
                legacyAlias: isLegacyAliasOp,
                canonicalPath: isLegacyAliasOp ? canonicalOpenApiPath : path,
                legacyAliasPath: isLegacyAliasOp ? null : legacyAliasPath,
                catalogDomain: catalogMatch?.groupDomain ?? (targetModule === 'platform' ? 'system' : targetModule),
                targetModule,
                handler: handlerLabel,
                handlerModule: mounted.source,
                sourceLine: mounted.line,
                surface: mounted.surface,
                publicStatus,
                domainPermission,
                permissionKeys,
                securitySchemes,
                queryParams,
                pathParams,
                requestBodyRef: (() => {
                    const content = op.requestBody?.content?.['application/json']?.schema;
                    if (!content) return null;
                    if (content.$ref) return content.$ref.split('/').pop();
                    return content.type || 'inline';
                })(),
                successStatusCodes,
                errorStatusCodes,
                enforcedUndocumentedErrorStatusCodes,
                stableErrorCodes: [...stableErrorSet].sort(),
                nullAbsentNotes: buildNullAbsentNote(path, method),
                pagination: buildPagination(path, method, op.summary || '', queryParams),
                cache: {
                    cacheControl: 'no-store',
                    etag: false,
                    note: 'sendJson ghi Cache-Control: no-store và không sinh ETag (đo live trên prod port:0); metrics text/plain cũng no-store.',
                },
                rateLimit,
                devOnly: mounted.devLocalOnly === true,
                presentInStaticOpenApi: true,
                excludedFromProdClientSchema: mounted.devLocalOnly === true,
                devLocalOnly: mounted.devLocalOnly === true,
                existingTests: findTests(path),
            });
        }
    }

    operations.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)));

    const apiBranches = inventory.filter((r) => r.surface === 'api').length;
    const edgeRoutes = inventory.filter((r) => r.surface === 'edge').length;
    const canonicalOps = operations.filter((o) => !o.legacyAlias);
    const aliasOps = operations.filter((o) => o.legacyAlias);
    const canonicalPathSet = new Set(canonicalOps.map((o) => o.normalizedPath));
    const aliasPathSet = new Set(aliasOps.map((o) => o.normalizedPath));
    const prodOps = operations.filter((o) => !o.excludedFromProdClientSchema);
    const prodPathSet = new Set(prodOps.map((o) => o.path));

    return {
        schemaVersion: 1,
        meta: {
            description: 'Danh mục hợp đồng Phase 22 sinh từ OpenAPI builder, API_ROUTE_CATALOG và route-inventory trực tiếp; không chứa timestamp để tái lập byte-identical.',
            sources: [
                'apps/api/src/transport/openapi.ts (buildOpenApiDocument)',
                'apps/api/src/transport/routes/index.ts (API_ROUTE_CATALOG)',
                'apps/api/src/transport/middleware/auth-guard.ts (PUBLIC_POST_PATHS)',
                'tests/api/route-inventory.ts (discoverRouteInventory)',
            ],
            counts: {
                openApiPaths: openApiPaths.length,
                openApiOperations: operations.length,
                canonicalOperations: canonicalOps.length,
                legacyAliasOperations: aliasOps.length,
                distinctCanonicalPaths: canonicalPathSet.size,
                distinctAliasPaths: aliasPathSet.size,
                catalogCanonicalEntries: catalogEntries.length,
                catalogGroupsWithLegacyAlias: new Set(catalogEntries.filter((e) => e.legacyAlias).map((e) => e.groupDomain)).size,
                catalogGroupCount: API_ROUTE_CATALOG.length,
                apiBranches,
                edgeRoutes,
                totalDiscoveredRoutes: inventory.length,
                nonContractEdgeRoutes: inventory.filter((r) => r.nonContract).map((r) => r.key).sort(),
                nonDevOpenApiPaths: prodPathSet.size,
                nonDevOpenApiOperations: prodOps.length,
            },
            devRouteKeys: [...DEV_ROUTE_KEYS],
            devRoutePaths: [...DEV_ROUTE_PATHS],
            devRouteHandlingNote:
                'Hai dev routes được route-inventory đánh dấu devLocalOnly=true và tại runtime prod trả 404 ROUTE_NOT_FOUND. Tuy nhiên buildOpenApiDocument() hiện là hàm tĩnh không nhận devLocal nên vẫn đưa 2 path này vào /openapi.json (summary ghi "(404 outside devLocal)" và có response 404). Trường excludedFromProdClientSchema=true và tệp openapi-v1-prod-snapshot.json thể hiện hình chiếu schema cho client production (đã lọc 2 path dev).',
            targetModules: [...TARGET_MODULES],
        },
        nonContractEdgeRoutes: inventory
            .filter((r) => r.nonContract)
            .map((r) => ({ method: r.method, path: r.path, key: r.key, reason: r.nonContract, source: r.source, line: r.line })),
        operations,
    };
}

export function buildProdOpenApiSnapshotData() {
    const doc = buildOpenApiDocument();
    const paths = {};
    for (const path of Object.keys(doc.paths).sort()) {
        if (DEV_ROUTE_PATHS.includes(path)) continue;
        paths[path] = doc.paths[path];
    }
    const openapiDocument = {
        openapi: doc.openapi,
        info: doc.info,
        servers: doc.servers,
        tags: doc.tags,
        components: doc.components,
        paths,
    };
    const operations = documentedOperationsFromPaths(paths);
    return {
        schemaVersion: 1,
        snapshotKind: 'codenavi-v1-production-client-openapi-projection',
        excludedDevPaths: [...DEV_ROUTE_PATHS],
        nonDevPathCount: Object.keys(paths).length,
        nonDevOperationCount: operations.length,
        openapiDocument,
    };
}

/**
 * Compare a saved route-snapshot object against a freshly built snapshot.
 * Returns list of human-readable mismatch strings (empty = identical).
 */
export function diffRouteSnapshots(saved, live) {
    const diffs = [];
    const savedOps = new Map((saved.operations || []).map((o) => [`${o.method} ${o.path}`, o]));
    const liveOps = new Map((live.operations || []).map((o) => [`${o.method} ${o.path}`, o]));
    for (const key of liveOps.keys()) {
        if (!savedOps.has(key)) diffs.push(`Missing operation in snapshot: ${key}`);
    }
    for (const key of savedOps.keys()) {
        if (!liveOps.has(key)) diffs.push(`Snapshot lists operation no longer in live OpenAPI: ${key}`);
    }
    for (const [key, liveOp] of liveOps) {
        const savedOp = savedOps.get(key);
        if (!savedOp) continue;
        const a = serializeDeterministic(savedOp);
        const b = serializeDeterministic(liveOp);
        if (a !== b) {
            if (savedOp.canonicalPath !== liveOp.canonicalPath) {
                diffs.push(`Alias/canonical mapping drift on ${key}: snapshot ${savedOp.canonicalPath} != live ${liveOp.canonicalPath}`);
            } else {
                diffs.push(`Operation metadata drift on ${key}`);
            }
        }
    }
    if (serializeDeterministic(saved.meta?.counts) !== serializeDeterministic(live.meta?.counts)) {
        diffs.push('Route/OpenAPI counts metadata drift between snapshot and live measurement');
    }
    return diffs.sort();
}

export function buildTc22FixturesData() {
    const baseProblem = {
        problemId: 1,
        title: 'Tổng kiện hàng tại các kho',
        mode: 'stdin_stdout',
        difficulty: 'medium',
        revisionId: '7b4f9c2e-1a3d-4e5f-8b6c-0d1e2f3a4b5c',
        bestStars: null,
        bookmarked: false,
    };

    const cases = [
        {
            caseId: 'tc22-1-optional-field-added',
            caseType: 'optional-field-added',
            descriptionVi: 'Server thêm trường tùy chọn mới (estimatedMinutes, optional-only-additive trong v1); client giả cả hai thế hệ bỏ qua trường lạ không nhận diện và giải mã bình thường.',
            request: { method: 'GET', path: '/codenavi/api/v1/catalog/problems/1' },
            wireBody: { ...baseProblem, estimatedMinutes: 15 },
            expected: {
                'web-legacy': {
                    outcome: 'accept',
                    errorCode: null,
                    resolvedCanonicalPath: '/codenavi/api/v1/catalog/problems/1',
                    data: { ...baseProblem },
                },
                'client-next': {
                    outcome: 'accept',
                    errorCode: null,
                    resolvedCanonicalPath: '/codenavi/api/v1/catalog/problems/1',
                    data: { ...baseProblem },
                },
            },
        },
        {
            caseId: 'tc22-2-required-field-missing',
            caseType: 'required-field-missing',
            descriptionVi: 'Server bỏ sót trường bắt buộc title (hoặc đổi tên trường); cả hai client phải từ chối trước khi chấp nhận schema bằng mã lỗi ổn định MISSING_REQUIRED_FIELD kèm tên field.',
            request: { method: 'GET', path: '/codenavi/api/v1/catalog/problems/1' },
            wireBody: (() => {
                const copy = { ...baseProblem };
                delete copy.title;
                return copy;
            })(),
            expected: {
                'web-legacy': {
                    outcome: 'reject',
                    errorCode: 'MISSING_REQUIRED_FIELD',
                    field: 'title',
                },
                'client-next': {
                    outcome: 'reject',
                    errorCode: 'MISSING_REQUIRED_FIELD',
                    field: 'title',
                },
            },
        },
        {
            caseId: 'tc22-3-unknown-enum',
            caseType: 'unknown-enum',
            descriptionVi: 'Server gửi enum mode mới chưa có trong EXECUTION_MODES của client; theo chính sách thống nhất cho enum trạng thái/hiển thị, cả hai client fallback an toàn sang mode="unknown", giữ giá trị thô ở modeRaw và đánh dấu enumDegraded=true (không crash parser, không gán bừa sang giá trị cũ).',
            request: { method: 'GET', path: '/codenavi/api/v1/catalog/problems/1' },
            wireBody: { ...baseProblem, mode: 'distributed_batch' },
            expected: {
                'web-legacy': {
                    outcome: 'accept',
                    errorCode: null,
                    resolvedCanonicalPath: '/codenavi/api/v1/catalog/problems/1',
                    data: {
                        ...baseProblem,
                        mode: 'unknown',
                        modeRaw: 'distributed_batch',
                        enumDegraded: true,
                    },
                },
                'client-next': {
                    outcome: 'accept',
                    errorCode: null,
                    resolvedCanonicalPath: '/codenavi/api/v1/catalog/problems/1',
                    data: {
                        ...baseProblem,
                        mode: 'unknown',
                        modeRaw: 'distributed_batch',
                        enumDegraded: true,
                    },
                },
            },
        },
        {
            caseId: 'tc22-4-legacy-alias',
            caseType: 'legacy-alias',
            descriptionVi: 'Client gọi legacy alias cũ GET /codenavi/api/v1/problems/{pid} (param pid) thay vì canonical /catalog/problems/{problemId}; cả hai client giả ánh xạ alias qua route-alias table, bind param theo vị trí, gọi đích canonical và giải mã cùng hình dạng response canonical.',
            request: {
                method: 'GET',
                path: '/codenavi/api/v1/problems/1',
                aliasTemplate: '/codenavi/api/v1/problems/{pid}',
                canonicalTemplate: '/codenavi/api/v1/catalog/problems/{problemId}',
            },
            wireBody: { ...baseProblem },
            expected: {
                'web-legacy': {
                    outcome: 'accept',
                    errorCode: null,
                    resolvedCanonicalPath: '/codenavi/api/v1/catalog/problems/1',
                    data: { ...baseProblem },
                },
                'client-next': {
                    outcome: 'accept',
                    errorCode: null,
                    resolvedCanonicalPath: '/codenavi/api/v1/catalog/problems/1',
                    data: { ...baseProblem },
                },
            },
        },
    ];

    // Canonical alias table derived from the live route catalog (all 12 aliases).
    const aliasTable = [];
    for (const group of API_ROUTE_CATALOG) {
        for (const endpoint of group.endpoints) {
            if (!endpoint.legacyAlias) continue;
            // Convert :param catalog notation into {param} templates.
            const toTemplate = (p) => p.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
            aliasTable.push({
                method: endpoint.method,
                aliasTemplate: toTemplate(endpoint.legacyAlias),
                canonicalTemplate: toTemplate(endpoint.path),
            });
        }
    }
    aliasTable.sort((a, b) => a.aliasTemplate.localeCompare(b.aliasTemplate));

    return {
        schemaVersion: 1,
        contractResource: 'ProblemSummary (lát cắt Problem DTO v1 tại /catalog/problems/{problemId}, field names khớp publicProblem payload live)',
        enumDomains: {
            mode: ['stdin_stdout', 'function', 'class_sequence', 'sql_query', 'system_design', 'design_pattern'],
        },
        clientProfiles: [
            {
                id: 'web-legacy',
                label: 'Web hiện hành (thế hệ cũ trong TC-22)',
                approvedPolicy: 'Cùng một chính sách hợp đồng v1 thống nhất với client-next để kết quả 4/4 case không phân nhánh mơ hồ.',
            },
            {
                id: 'client-next',
                label: 'Android / client-next (thế hệ mới forward-compatible)',
                approvedPolicy: 'Cùng một chính sách hợp đồng v1 thống nhất với web-legacy; thêm hardening kiểu Kotlin (kiểm kiểu chặt, không ép kiểu ngầm).',
            },
        ],
        aliasTable,
        cases,
    };
}

export function buildWireCodecFixturesData() {
    return {
        schemaVersion: 1,
        int64: {
            encodingRule: 'HTTP v1 JSON truyền int64 dạng decimal string: ^-?(?:0|[1-9][0-9]*)$ , cấm "-0" và leading zero, nằm trong [-9223372036854775808, 9223372036854775807]. Từ chối mọi JSON number trần (kể cả nhỏ) bằng INT64_STRING_REQUIRED để tránh float64 mất chính xác. Codec tagged của judge dùng { "$int64": "<decimal>" } (packages/judge-algorithm/src/codec.ts).',
            range: { min: '-9223372036854775808', max: '9223372036854775807' },
            cases: [
                { id: 'above-safe-integer-positive', wire: '9007199254740993', expect: { outcome: 'accept', bigintDecimal: '9007199254740993' } },
                { id: 'above-safe-integer-negative', wire: '-9007199254740993', expect: { outcome: 'accept', bigintDecimal: '-9007199254740993' } },
                { id: 'int64-max', wire: '9223372036854775807', expect: { outcome: 'accept', bigintDecimal: '9223372036854775807' } },
                { id: 'int64-min', wire: '-9223372036854775808', expect: { outcome: 'accept', bigintDecimal: '-9223372036854775808' } },
                { id: 'zero-canonical', wire: '0', expect: { outcome: 'accept', bigintDecimal: '0' } },
                { id: 'negative-zero-string-forbidden', wire: '-0', expect: { outcome: 'reject', errorCode: 'INVALID_INT64_ENCODING' } },
                { id: 'leading-zero-forbidden', wire: '01', expect: { outcome: 'reject', errorCode: 'INVALID_INT64_ENCODING' } },
                { id: 'plus-sign-forbidden', wire: '+42', expect: { outcome: 'reject', errorCode: 'INVALID_INT64_ENCODING' } },
                { id: 'bare-json-number-rejected-even-safe', wire: 42, expect: { outcome: 'reject', errorCode: 'INT64_STRING_REQUIRED' } },
                { id: 'bare-json-number-unsafe-loses-precision', rawJsonLiteral: '{"value":9007199254740993}', fieldName: 'value', expect: { outcome: 'reject', errorCode: 'INT64_STRING_REQUIRED' } },
                { id: 'int64-overflow-max-plus-one', wire: '9223372036854775808', expect: { outcome: 'reject', errorCode: 'INT64_OUT_OF_RANGE' } },
                { id: 'int64-underflow-min-minus-one', wire: '-9223372036854775809', expect: { outcome: 'reject', errorCode: 'INT64_OUT_OF_RANGE' } },
            ],
        },
        nullVsAbsent: {
            policySummary:
                'Phân biệt bằng Object.hasOwn(obj, key) / hasOwnProperty, không dùng obj.key !== undefined. Trường required-nullable (bestStars): bắt buộc có key, null có nghĩa "chưa có sao/không áp dụng", thiếu key là MISSING_REQUIRED_FIELD. Trường optional-non-nullable (reviewNote): vắng key = không cung cấp (output cũng vắng key, không thêm undefined), còn null khi có key là sai kiểu INVALID_FIELD_TYPE.',
            cases: [
                {
                    id: 'required-nullable-explicit-null',
                    mutation: { removeKeys: [], set: { bestStars: null } },
                    expectByClient: {
                        'web-legacy': { outcome: 'accept', hasBestStars: true, bestStars: null, hasReviewNote: false },
                        'client-next': { outcome: 'accept', hasBestStars: true, bestStars: null, hasReviewNote: false },
                    },
                },
                {
                    id: 'required-nullable-absent-key',
                    mutation: { removeKeys: ['bestStars'], set: {} },
                    expectByClient: {
                        'web-legacy': { outcome: 'reject', errorCode: 'MISSING_REQUIRED_FIELD', field: 'bestStars' },
                        'client-next': { outcome: 'reject', errorCode: 'MISSING_REQUIRED_FIELD', field: 'bestStars' },
                    },
                },
                {
                    id: 'optional-nonnullable-absent-key',
                    mutation: { removeKeys: ['reviewNote'], set: {} },
                    expectByClient: {
                        'web-legacy': { outcome: 'accept', hasBestStars: true, hasReviewNote: false },
                        'client-next': { outcome: 'accept', hasBestStars: true, hasReviewNote: false },
                    },
                },
                {
                    id: 'optional-nonnullable-explicit-null',
                    mutation: { removeKeys: [], set: { reviewNote: null } },
                    expectByClient: {
                        'web-legacy': { outcome: 'reject', errorCode: 'INVALID_FIELD_TYPE', field: 'reviewNote' },
                        'client-next': { outcome: 'reject', errorCode: 'INVALID_FIELD_TYPE', field: 'reviewNote' },
                    },
                },
                {
                    id: 'optional-nonnullable-string-present',
                    mutation: { removeKeys: [], set: { reviewNote: 'Đã xem lại đề' } },
                    expectByClient: {
                        'web-legacy': { outcome: 'accept', hasBestStars: true, hasReviewNote: true, reviewNote: 'Đã xem lại đề' },
                        'client-next': { outcome: 'accept', hasBestStars: true, hasReviewNote: true, reviewNote: 'Đã xem lại đề' },
                    },
                },
            ],
        },
        securityEnumFailClosed: {
            field: 'runtimeId',
            knownValues: ['cpp', 'python', 'java', 'javascript', 'postgresql', 'mysql', 'sysdesign_sim'],
            unknownValue: 'rust-unapproved',
            errorCode: 'UNKNOWN_ENUM_VALUE',
            note: 'Enum ảnh hưởng thực thi/bảo mật (ví dụ runtimeId chọn sandbox/compiler) KHÔNG được fallback sang runtime khác; phải reject với UNKNOWN_ENUM_VALUE (fail-closed).',
        },
        errorEnvelope: {
            wireRules:
                'Envelope lỗi HTTP thật hôm nay: { "error": { "code": "<UPPER_SNAKE>", "requestId": "<token>" } }, header X-Request-Id khớp error.requestId (tests/api/openapi-contract.test.ts kiểm trực tiếp). Trường retryable CHƯA do server gửi hôm nay (OpenAPI ErrorEnvelope chỉ có code + requestId); chính sách v1 quy định retryable là phân loại xác định phía client theo (httpStatus, error.code) và method/idempotencyKey, hoặc server có thể bổ sung additive error.retryable sau mà client vẫn xử lý được khi vắng.',
            requestIdPattern: '^[A-Za-z0-9._-]{8,64}$',
            codePattern: '^[A-Z0-9_]{1,64}$',
            retryableStatusesCodes: {
                '429': ['RATE_LIMITED', 'QUEUE_OVERLOADED', 'USER_QUEUE_QUOTA_EXCEEDED'],
                '503': ['STORE_NOT_READY', 'QUEUE_OVERLOADED', 'CAPABILITIES_EMPTY'],
            },
            samples: [
                { httpStatus: 429, body: { error: { code: 'RATE_LIMITED', requestId: '1f5b370b6e755ccf' } }, method: 'GET', expect: { ok: true, code: 'RATE_LIMITED', retryable: true } },
                { httpStatus: 429, body: { error: { code: 'RATE_LIMITED', requestId: '1f5b370b6e755ccf' } }, method: 'POST', idempotencyKey: 'idem-00000001', expect: { ok: true, code: 'RATE_LIMITED', retryable: true } },
                { httpStatus: 429, body: { error: { code: 'USER_QUEUE_QUOTA_EXCEEDED', requestId: '1f5b370b6e755ccf' } }, method: 'POST', expect: { ok: true, code: 'USER_QUEUE_QUOTA_EXCEEDED', retryable: false } },
                { httpStatus: 503, body: { error: { code: 'STORE_NOT_READY', requestId: 'trace-00000001' } }, method: 'GET', expect: { ok: true, code: 'STORE_NOT_READY', retryable: true } },
                { httpStatus: 401, body: { error: { code: 'AUTHENTICATION_REQUIRED', requestId: 'trace-00000002' } }, method: 'GET', expect: { ok: true, code: 'AUTHENTICATION_REQUIRED', retryable: false } },
                { httpStatus: 500, body: { error: { code: 'INTERNAL_ERROR', requestId: 'trace-00000003' } }, method: 'POST', expect: { ok: true, code: 'INTERNAL_ERROR', retryable: false } },
                { httpStatus: 400, body: { error: { code: 'bad-code', requestId: 'trace-00000004' } }, method: 'GET', expect: { ok: false, errorCode: 'INVALID_ERROR_ENVELOPE' } },
                { httpStatus: 400, body: { error: { code: 'INVALID_JSON', requestId: 'short' } }, method: 'GET', expect: { ok: false, errorCode: 'INVALID_ERROR_ENVELOPE' } },
            ],
        },
    };
}

export function buildCompatArtifacts() {
    return {
        routeSnapshot: buildRouteSnapshotData(),
        prodOpenApiSnapshot: buildProdOpenApiSnapshotData(),
        tc22Cases: buildTc22FixturesData(),
        wireCodecs: buildWireCodecFixturesData(),
    };
}

export const FIXTURE_FILES = {
    routeSnapshot: 'route-snapshot.json',
    prodOpenApiSnapshot: 'openapi-v1-prod-snapshot.json',
    tc22Cases: 'tc22-cases.json',
    wireCodecs: 'wire-codecs.json',
};

export function writeCompatFixtures() {
    mkdirSync(FIXTURE_DIR, { recursive: true });
    const artifacts = buildCompatArtifacts();
    for (const [key, fileName] of Object.entries(FIXTURE_FILES)) {
        writeFileSync(join(FIXTURE_DIR, fileName), serializeDeterministic(artifacts[key]), 'utf8');
    }
    return artifacts;
}

const invokedDirectly = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
    const artifacts = writeCompatFixtures();
    console.log(`Wrote ${Object.keys(FIXTURE_FILES).length} compat fixture files to ${FIXTURE_DIR}`);
    console.log(JSON.stringify(artifacts.routeSnapshot.meta.counts, null, 2));
}
