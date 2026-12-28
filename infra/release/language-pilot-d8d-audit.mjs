#!/usr/bin/env node
/**
 * Phase 03 D8.D (D8.3) audit (language-pilot wave, session tc03d8d-phase03):
 *  - runs the three D8.3 architecture/import/boundary suites on the clean tree
 *    and records pass/fail/skip counts (no durations);
 *  - runs the ADR 0009 boundary gate and records its parsed summary;
 *  - statically compares API_ROUTE_CATALOG route declarations, OpenAPI path
 *    modules, registered route inventory and route-snapshot.json operations;
 *  - checks the nine-context HTTP facade shape against ADR 0009 and ADR 0012
 *    and records exact documentation/comment drift;
 *  - scans the clean import graph and direct/indirect data access with a pure
 *    exported scanner, plus in-memory negative controls proving that forbidden
 *    edges, import cycles and indirect collection access are rejected with a
 *    named reason.
 *
 * Scope honesty: clean-HEAD offline static + Node reference tests only. Never
 * reads .git or plans/. No Spring live server, no external sandbox, no CI run,
 * no human study, no production Mongo, no Docker, no port 8888, no network.
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, dirname, join, relative, sep, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
    RULES,
    EXCEPTIONS,
    ORPHANS,
    DATA_OWNERSHIP,
    violationsFor,
    cycleFindings,
    checkBoundaries,
} from '../scripts/gates/boundaries.mjs';

export const EVIDENCE_REL = 'infra/release/language-pilot-d8d-evidence-v1.json';
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const D8_3_TEST_FILES = [
    'tests/api/architecture-layers.test.ts',
    'tests/infra/service-boundaries.test.mjs',
    'tests/infra/folder-layout.test.mjs',
];
const SOURCE_EXT = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const DECLARATION_FILE = /\.d\.(?:ts|cts|mts)$/;
const IGNORED_DIRS = new Set([
    'node_modules',
    '.venv',
    '__pycache__',
    '.cache',
    'dist',
    'build',
    '.git',
    'coverage',
    'plans',
]);
const WORKSPACE_ALIAS = /^@codenavi\/([^/]+)/;
const SPECIFIER_RE =
    /(?:^|[\s;])(?:import|export)\b[\s\S]{0,400}?from\s*['"]([^'"]+)['"]|(?:^|[\s;])import\s*['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const QUERY_RE = /\.(findOne|findOneAndUpdate|updateOne|insertOne|deleteOne|deleteMany|countDocuments)\s*\(/g;
const COLLECTION_RE = /\.collection\s*\(\s*(?:['"]([^'"]+)['"]|([A-Z][A-Z0-9_]*))?/g;
const RATE_LIMIT_FILE = 'apps/api/src/platform/http/rate-limit.ts';
const SEEDER_FILE = 'apps/api/src/bootstrap/content/problem-seeder.ts';
const SERVICE_FILE = 'apps/api/src/application/codenavi-service.ts';

function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = sortKeysDeep(value[key]);
        return out;
    }
    return value;
}

export function serializeCanonical(value) {
    return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
}

function toPosix(p) {
    return p.split(sep).join('/').split('\\').join('/');
}

function normalizeLf(text) {
    return String(text).replace(/\r\n/g, '\n');
}

function readText(rootDir, rel) {
    return normalizeLf(readFileSync(join(rootDir, rel), 'utf8'));
}

function walkRelFiles(rootDir, relDir, predicate) {
    const out = [];
    const base = join(rootDir, relDir);
    const walk = (absDir) => {
        if (!existsSync(absDir)) return;
        const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
            a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
        );
        for (const entry of entries) {
            if (IGNORED_DIRS.has(entry.name)) continue;
            const full = join(absDir, entry.name);
            if (entry.isDirectory()) walk(full);
            else {
                const rel = toPosix(relative(rootDir, full));
                if (!predicate || predicate(rel)) out.push(rel);
            }
        }
    };
    walk(base);
    return out.sort();
}

function stripCommentsPreserveLines(source) {
    const chars = source.split('');
    let state = 'normal';
    for (let i = 0; i < chars.length; i += 1) {
        const ch = chars[i];
        const next = i + 1 < chars.length ? chars[i + 1] : '';
        if (state === 'normal') {
            if (ch === '/' && next === '/') {
                chars[i] = ' ';
                chars[i + 1] = ' ';
                state = 'line';
                i += 1;
            } else if (ch === '/' && next === '*') {
                chars[i] = ' ';
                chars[i + 1] = ' ';
                state = 'block';
                i += 1;
            } else if (ch === "'") state = 'single';
            else if (ch === '"') state = 'double';
            else if (ch === '`') state = 'template';
        } else if (state === 'line') {
            if (ch === '\n') state = 'normal';
            else chars[i] = ' ';
        } else if (state === 'block') {
            if (ch === '*' && next === '/') {
                chars[i] = ' ';
                chars[i + 1] = ' ';
                state = 'normal';
                i += 1;
            } else if (ch !== '\n') chars[i] = ' ';
        } else {
            // String literal: keep content, honour escapes and closing quote.
            if (ch === '\\') {
                i += 1;
                continue;
            }
            if (state === 'single' && ch === "'") state = 'normal';
            else if (state === 'double' && ch === '"') state = 'normal';
            else if (state === 'template' && ch === '`') state = 'normal';
        }
    }
    return chars.join('');
}

function stripExt(p) {
    return p.replace(/\.(?:ts|tsx|mts|cts|js|mjs|cjs|json)$/, '');
}

function resolveSpecifier(fromRel, spec) {
    const alias = WORKSPACE_ALIAS.exec(spec);
    if (alias) return `packages/${alias[1]}/index`;
    if (!spec.startsWith('.')) return null;
    const fromAbs = posix.resolve('/', fromRel);
    const targetAbs = posix.resolve(posix.dirname(fromAbs), spec);
    return stripExt(posix.relative('/', targetAbs));
}

function extractSpecifiers(source) {
    const out = [];
    for (const match of source.matchAll(SPECIFIER_RE)) {
        const spec = match[1] ?? match[2] ?? match[3] ?? match[4];
        if (spec && !spec.startsWith('node:')) {
            out.push({ spec, line: source.slice(0, (match.index ?? 0) + match[0].lastIndexOf(spec)).split('\n').length });
        }
    }
    return out;
}

function byFileLine(a, b) {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.line !== b.line) return a.line - b.line;
    const ar = String(a.reason ?? a.rules?.join(',') ?? a.property ?? a.to ?? '');
    const br = String(b.reason ?? b.rules?.join(',') ?? b.property ?? b.to ?? '');
    return ar < br ? -1 : ar > br ? 1 : 0;
}

/**
 * Pure scanner over an in-memory map of repo-relative source paths to source
 * text. Applies the real ADR 0009 boundary rules and cycle detector plus
 * data-access constraints, so synthetic samples can be tested without writing
 * to the repository.
 */
export function scanSourceGraph(sources, options = {}) {
    const input = sources instanceof Map ? Object.fromEntries(sources) : sources;
    const entries = Object.keys(input)
        .map((key) => [toPosix(key), String(input[key])])
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const ownership = new Map(DATA_OWNERSHIP.map((entry) => [entry.collection, entry.owner]));
    const constants = new Map();
    for (const [, text] of entries) {
        const cleaned = stripCommentsPreserveLines(text);
        for (const match of cleaned.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*['"]([^'"]+)['"]/g)) {
            constants.set(match[1], match[2]);
        }
    }

    const importsFrom = new Map();
    const forbiddenImportEdges = [];
    let internalImportEdges = 0;
    for (const [rel, text] of entries) {
        const fromId = stripExt(rel);
        if (!importsFrom.has(fromId)) importsFrom.set(fromId, []);
        for (const { spec, line } of extractSpecifiers(text)) {
            const to = resolveSpecifier(rel, spec);
            if (!to) continue;
            internalImportEdges += 1;
            importsFrom.get(fromId).push(to);
            if (!importsFrom.has(to)) importsFrom.set(to, []);
            const rules = violationsFor(rel, to);
            if (rules.length) forbiddenImportEdges.push({ from: rel, to, spec, line, rules });
        }
    }
    forbiddenImportEdges.sort(byFileLine);
    const cycleResult = cycleFindings(importsFrom);

    const dataSources = entries.filter(
        ([rel]) =>
            rel.startsWith('apps/api/src/') && SOURCE_EXT.test(rel) && !DECLARATION_FILE.test(rel),
    );
    const exposedProperties = [];
    for (const [rel, text] of entries) {
        if (rel !== SERVICE_FILE) continue;
        const cleaned = stripCommentsPreserveLines(text);
        for (const match of cleaned.matchAll(/public\s+([A-Za-z0-9_]+)\s*:\s*CollectionLike<any>\s*;/g)) {
            exposedProperties.push(match[1]);
        }
    }
    const exposedSorted = [...new Set(exposedProperties)].sort();
    const exposedSet = new Set(exposedSorted);

    const collectionSites = [];
    const collectionViolations = [];
    const querySites = [];
    const queryViolations = [];
    const serviceAccessSites = [];
    const serviceAccessViolations = [];
    let ctxServiceCallsTotal = 0;
    const ctxServiceCollectionCalls = [];
    const collectionRe = new RegExp(COLLECTION_RE.source, 'g');
    const queryRe = new RegExp(QUERY_RE.source, 'g');

    for (const [rel, text] of dataSources) {
        const cleaned = stripCommentsPreserveLines(text);
        const lines = cleaned.split('\n');
        const repoMatch = rel.match(/^apps\/api\/src\/contexts\/([a-z]+)\/repository\//);
        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index];
            const lineNumber = index + 1;
            for (const match of line.matchAll(collectionRe)) {
                const literal = match[1];
                const constant = match[2];
                const collection = literal || (constant ? constants.get(constant) ?? null : null);
                let zone;
                if (repoMatch) zone = 'context-repository';
                else if (rel.startsWith('apps/api/src/platform/store/')) zone = 'platform-store';
                else if (rel === 'apps/api/src/app.ts') zone = 'app-infrastructure';
                else zone = 'outside-allowed-zone';
                collectionSites.push({ file: rel, line: lineNumber, collection, zone });
                if (repoMatch) {
                    const owner = collection ? ownership.get(collection) : undefined;
                    if (collection && owner === undefined) {
                        collectionViolations.push({
                            file: rel,
                            line: lineNumber,
                            collection,
                            reason: 'undeclared-collection-open',
                        });
                    } else if (collection && owner !== repoMatch[1]) {
                        collectionViolations.push({
                            file: rel,
                            line: lineNumber,
                            collection,
                            reason: 'foreign-collection-open',
                            expectedOwner: owner,
                            actualContext: repoMatch[1],
                        });
                    }
                } else if (zone === 'outside-allowed-zone') {
                    collectionViolations.push({
                        file: rel,
                        line: lineNumber,
                        collection,
                        reason: 'collection-open-outside-allowed-zone',
                    });
                }
            }
            for (const match of line.matchAll(queryRe)) {
                const method = match[1];
                let zone;
                if (repoMatch) zone = 'context-repository';
                else if (rel.startsWith('apps/api/src/platform/store/')) zone = 'platform-store';
                else if (rel === RATE_LIMIT_FILE) zone = 'rate-limit-infrastructure';
                else zone = 'outside-allowed-zone';
                querySites.push({ file: rel, line: lineNumber, method, zone });
                if (zone === 'outside-allowed-zone') {
                    queryViolations.push({
                        file: rel,
                        line: lineNumber,
                        method,
                        reason: 'persistence-query-outside-allowed-zone',
                    });
                }
            }
            if (rel !== SERVICE_FILE) {
                for (const match of line.matchAll(/\bservice\.([A-Za-z0-9_]+)\b/g)) {
                    const property = match[1];
                    if (!exposedSet.has(property)) continue;
                    serviceAccessSites.push({ file: rel, line: lineNumber, property });
                    serviceAccessViolations.push({
                        file: rel,
                        line: lineNumber,
                        property,
                        reason: 'service-collection-handle-access',
                    });
                }
            }
            for (const match of line.matchAll(/\bctx\.service\.([A-Za-z0-9_]+)\b/g)) {
                const property = match[1];
                ctxServiceCallsTotal += 1;
                if (exposedSet.has(property)) {
                    ctxServiceCollectionCalls.push({ file: rel, line: lineNumber, property });
                }
            }
        }
    }
    collectionViolations.sort(byFileLine);
    queryViolations.sort(byFileLine);
    serviceAccessViolations.sort(byFileLine);
    const allowedCollectionFiles = [...new Set(collectionSites.filter((s) => s.zone !== 'outside-allowed-zone').map((s) => s.file))].sort();
    const allowedQueryFiles = [...new Set(querySites.filter((s) => s.zone !== 'outside-allowed-zone').map((s) => s.file))].sort();
    const countZone = (sites, zone) => sites.filter((s) => s.zone === zone).length;

    return {
        filesScanned: entries.length,
        internalImportEdges,
        forbiddenImportEdges,
        importCycles: cycleResult.cycles,
        cycleFailures: [...cycleResult.failures].sort(),
        dataAccess: {
            apiSourceFilesScanned: dataSources.length,
            collectionOpens: {
                total: collectionSites.length,
                contextRepository: countZone(collectionSites, 'context-repository'),
                platformStore: countZone(collectionSites, 'platform-store'),
                appInfrastructure: countZone(collectionSites, 'app-infrastructure'),
                outsideAllowedZone: countZone(collectionSites, 'outside-allowed-zone'),
                allowedFiles: allowedCollectionFiles,
                violations: collectionViolations,
            },
            persistenceQueries: {
                total: querySites.length,
                contextRepository: countZone(querySites, 'context-repository'),
                platformStore: countZone(querySites, 'platform-store'),
                rateLimitInfrastructure: countZone(querySites, 'rate-limit-infrastructure'),
                outsideAllowedZone: countZone(querySites, 'outside-allowed-zone'),
                allowedFiles: allowedQueryFiles,
                violations: queryViolations,
            },
            serviceCollectionHandles: {
                exposedCount: exposedSorted.length,
                exposedProperties: exposedSorted,
                accessSiteCount: serviceAccessSites.length,
                violations: serviceAccessViolations,
            },
            ctxServiceCalls: {
                total: ctxServiceCallsTotal,
                collectionPropertyCalls: ctxServiceCollectionCalls.length,
                collectionPropertySites: ctxServiceCollectionCalls.sort(byFileLine),
            },
        },
    };
}

function childEnv() {
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
    delete env.NODE_TEST_CONTEXT;
    const pathValue = env.Path ?? env.PATH ?? '';
    delete env.PATH;
    delete env.path;
    env.Path = pathValue;
    return env;
}

function parseNodeTestCounts(output) {
    const counts = {};
    const re = /^(?:#|\u2139)\s+(tests|suites|pass|fail|cancelled|skipped|todo)\s+(\d+)\s*$/gm;
    for (const match of output.matchAll(re)) counts[match[1]] = Number(match[2]);
    for (const key of ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
        if (!Number.isInteger(counts[key])) throw new Error(`node --test summary missing ${key}`);
    }
    return counts;
}

function runD83Tests(rootDir) {
    const res = spawnSync(process.execPath, ['--test', ...D8_3_TEST_FILES], {
        cwd: rootDir,
        env: childEnv(),
        encoding: 'utf8',
        timeout: 110000,
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
    });
    if (res.error) throw new Error(`D8.3 test spawn failed: ${res.error.message}`);
    const counts = parseNodeTestCounts(normalizeLf(res.stdout));
    return {
        command: `node --test ${D8_3_TEST_FILES.join(' ')}`,
        files: [...D8_3_TEST_FILES],
        exitCode: res.status,
        signal: res.signal ?? null,
        counts,
        allPassed:
            res.status === 0 &&
            counts.fail === 0 &&
            counts.cancelled === 0 &&
            counts.skipped === 0 &&
            counts.todo === 0,
    };
}

function buildBoundariesAudit(rootDir) {
    const res = spawnSync(process.execPath, ['infra/scripts/gates/boundaries.mjs'], {
        cwd: rootDir,
        env: childEnv(),
        encoding: 'utf8',
        timeout: 60000,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
    });
    if (res.error) throw new Error(`boundaries gate spawn failed: ${res.error.message}`);
    const output = normalizeLf(res.stdout);
    const lines = output.split('\n').map((line) => line.trimEnd()).filter(Boolean);
    const boundary = output.match(
        /Boundary gate passed: (\d+) internal import edges across (\d+) source files honour ADR 0009(?:, (\d+) documented exemption\(s\))?\./,
    );
    const cycle = output.match(/Import-cycle gate passed: (\d+) dependency cycles across (\d+) source modules\./);
    const reach = output.match(
        /Reachability gate passed: (\d+) API modules, every one reachable from a production entrypoint except (\d+) tracked orphan\(s\)\./,
    );
    const ownership = output.match(
        /Data-ownership gate passed: (\d+) collections opened by a context, each by exactly one owner \((\d+) declared in DATA_OWNERSHIP\)\./,
    );
    const inventory = output.match(/Inventory-doc gate passed: (\d+) rows in ([^ ]+) name the same owner as DATA_OWNERSHIP/);
    const ruleDoc = output.match(/Rule-doc gate passed: (\d+) rule rows in ([^ ]+) match the (\d+) enforced rules one for one\./);
    if (!boundary || !cycle || !reach || !ownership || !inventory || !ruleDoc) {
        throw new Error(`boundaries gate output could not be parsed (exit ${res.status})`);
    }
    const structured = checkBoundaries();
    const parsed = {
        internalImportEdges: Number(boundary[1]),
        sourceFiles: Number(boundary[2]),
        documentedExemptions: boundary[3] ? Number(boundary[3]) : 0,
        importCycles: Number(cycle[1]),
        sourceModules: Number(cycle[2]),
        apiModules: Number(reach[1]),
        trackedOrphans: Number(reach[2]),
        collectionsOpenedByContext: Number(ownership[1]),
        declaredCollections: Number(ownership[2]),
        inventoryDocRows: Number(inventory[1]),
        ruleDocRows: Number(ruleDoc[1]),
        enforcedRules: Number(ruleDoc[3]),
    };
    return {
        command: 'node infra/scripts/gates/boundaries.mjs',
        exitCode: res.status,
        outputLines: lines,
        ...parsed,
        passed:
            res.status === 0 &&
            parsed.importCycles === 0 &&
            parsed.trackedOrphans === 0 &&
            structured.failures.length === 0,
        rulesDeclaredInGate: RULES.length,
        exemptionsDeclared: EXCEPTIONS.length,
        orphansDeclared: ORPHANS.length,
        structuredCheck: {
            failures: structured.failures.length,
            edges: structured.edges,
            files: structured.files,
            cycles: structured.cycles,
            modules: structured.modules,
            tracked: structured.tracked,
            collections: structured.collections,
            owned: structured.owned,
            docRows: structured.docRows,
            ruleRows: structured.ruleRows,
            exempted: structured.exempted,
        },
        consistency: {
            ruleRowsMatchGateRules: parsed.ruleDocRows === parsed.enforcedRules && parsed.enforcedRules === RULES.length,
            collectionsMatchDeclaredOwnership:
                parsed.collectionsOpenedByContext === parsed.declaredCollections &&
                parsed.declaredCollections === DATA_OWNERSHIP.length,
            inventoryRowsMatchDeclaredOwnership: parsed.inventoryDocRows === DATA_OWNERSHIP.length,
            gateEdgesMatchStructured: parsed.internalImportEdges === structured.edges,
            gateFilesMatchStructured: parsed.sourceFiles === structured.files,
            gateCyclesMatchStructured: parsed.importCycles === structured.cycles,
        },
    };
}

function normalizeRoutePath(pathname) {
    return String(pathname)
        .split('/')
        .map((segment) => (segment.startsWith(':') || (segment.startsWith('{') && segment.endsWith('}')) ? ':param' : segment))
        .join('/');
}

function parseRouteCatalogStatic(rootDir) {
    const routeDir = 'apps/api/src/transport/routes';
    const files = readdirSync(join(rootDir, routeDir))
        .filter((name) => name.endsWith('.routes.ts'))
        .sort();
    const entries = [];
    const groups = [];
    let routeFileDataAccessSites = 0;
    let routeFilesOnlyTypeImports = true;
    for (const name of files) {
        const rel = `${routeDir}/${name}`;
        const text = readText(rootDir, rel);
        const domainMatch = text.match(/domain:\s*'([^']+)'/);
        if (!domainMatch) throw new Error(`route catalog group missing domain in ${rel}`);
        groups.push(domainMatch[1]);
        let countInFile = 0;
        for (const match of text.matchAll(
            /\{\s*method:\s*'([A-Z]+)',\s*path:\s*'([^']+)'(?:,\s*legacyAlias:\s*'([^']+)')?,\s*summary:\s*'([^']+)'\s*\}/g,
        )) {
            entries.push({
                group: domainMatch[1],
                method: match[1],
                path: match[2],
                legacyAlias: match[3] ?? null,
                summary: match[4],
                file: rel,
            });
            countInFile += 1;
        }
        if (countInFile === 0) throw new Error(`route catalog endpoints not parsed in ${rel}`);
        const stripped = stripCommentsPreserveLines(text);
        const collectionTest = /\.collection\s*\(/;
        const queryTest = /\.(findOne|findOneAndUpdate|updateOne|insertOne|deleteOne|deleteMany|countDocuments)\s*\(/;
        for (const line of stripped.split('\n')) {
            if (collectionTest.test(line) || queryTest.test(line)) routeFileDataAccessSites += 1;
        }
        for (const line of text.split('\n')) {
            if (/^\s*import\s+/.test(line) && !/^\s*import\s+type\s+/.test(line)) routeFilesOnlyTypeImports = false;
        }
    }
    const aliasEntries = entries.filter((entry) => entry.legacyAlias);
    const byDomain = {};
    for (const entry of entries) byDomain[entry.group] = (byDomain[entry.group] ?? 0) + 1;
    return {
        routeFiles: files.length,
        groups: groups.length,
        groupNames: groups.sort(),
        canonicalEntries: entries.length,
        legacyAliasEntries: aliasEntries.length,
        groupsWithLegacyAlias: new Set(aliasEntries.map((entry) => entry.group)).size,
        distinctCanonicalPaths: new Set(entries.map((entry) => normalizeRoutePath(entry.path))).size,
        distinctAliasPaths: new Set(aliasEntries.map((entry) => normalizeRoutePath(entry.legacyAlias))).size,
        operationsByDomain: byDomain,
        routeFilesOnlyTypeImports,
        routeFileDataAccessSites,
        entries,
    };
}

function parseOpenApiStatic(rootDir) {
    const dirRel = 'apps/api/src/transport/openapi';
    const files = readdirSync(join(rootDir, dirRel))
        .filter((name) => name.endsWith('.ts'))
        .sort();
    const pathMap = new Map();
    const pathModuleFiles = [];
    for (const name of files) {
        const rel = `${dirRel}/${name}`;
        const lines = readText(rootDir, rel).split('\n');
        let currentPath = null;
        let fileHasPath = false;
        for (const line of lines) {
            const pathMatch = line.match(/^ {4}'(\/[^']*)':\s*\{\s*$/);
            if (pathMatch) {
                currentPath = pathMatch[1];
                fileHasPath = true;
                if (!pathMap.has(currentPath)) pathMap.set(currentPath, new Set());
                continue;
            }
            const opMatch = line.match(/^ {8}(get|post|put|patch|delete|head|options):\s*\{\s*$/);
            if (opMatch && currentPath) pathMap.get(currentPath).add(opMatch[1].toUpperCase());
            if (/^ {4}[A-Za-z0-9_$]+:\s*\{\s*$/.test(line) && !line.match(/^ {4}'/)) currentPath = null;
        }
        if (fileHasPath) pathModuleFiles.push(name);
    }
    const operations = [];
    const byMethod = {};
    for (const [pathname, methods] of pathMap.entries()) {
        for (const method of methods) {
            operations.push({ method, path: pathname, key: `${method} ${normalizeRoutePath(pathname)}` });
            byMethod[method] = (byMethod[method] ?? 0) + 1;
        }
    }
    operations.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return {
        scannedFiles: files.length,
        pathModuleFiles: pathModuleFiles.sort(),
        paths: pathMap.size,
        operations: operations.length,
        operationsByMethod: byMethod,
        operationKeys: operations.map((operation) => operation.key).sort(),
    };
}

async function buildRouteFacadeAudit(rootDir) {
    const snapshot = JSON.parse(readText(rootDir, 'packages/contracts/fixtures/compat/route-snapshot.json'));
    const catalog = parseRouteCatalogStatic(rootDir);
    const openApi = parseOpenApiStatic(rootDir);

    const canonicalByKey = new Map();
    const aliasByKey = new Map();
    for (const entry of catalog.entries) {
        const key = `${entry.method} ${normalizeRoutePath(entry.path)}`;
        if (canonicalByKey.has(key)) canonicalByKey.get(key).push(entry);
        else canonicalByKey.set(key, [entry]);
        if (entry.legacyAlias) {
            const aliasKey = `${entry.method} ${normalizeRoutePath(entry.legacyAlias)}`;
            if (aliasByKey.has(aliasKey)) aliasByKey.get(aliasKey).push(entry);
            else aliasByKey.set(aliasKey, [entry]);
        }
    }
    const catalogKeys = new Set([...canonicalByKey.keys(), ...aliasByKey.keys()]);
    const snapshotByKey = new Map();
    const snapshotDuplicates = [];
    const snapshotSelfErrors = [];
    for (const op of snapshot.operations) {
        if (snapshotByKey.has(op.routeKey)) snapshotDuplicates.push(op.routeKey);
        snapshotByKey.set(op.routeKey, op);
        if (op.routeKey !== `${op.method} ${normalizeRoutePath(op.path)}`) snapshotSelfErrors.push(`${op.routeKey}:routeKey`);
        if (op.normalizedPath !== normalizeRoutePath(op.path)) snapshotSelfErrors.push(`${op.routeKey}:normalizedPath`);
        if (op.normalizedPath !== normalizeRoutePath(op.normalizedPath)) snapshotSelfErrors.push(`${op.routeKey}:normalizedPathNotIdempotent`);
    }
    const missingInSnapshot = [...catalogKeys].filter((key) => !snapshotByKey.has(key)).sort();
    const extraInSnapshot = [...snapshotByKey.keys()].filter((key) => !catalogKeys.has(key)).sort();
    const roleMismatches = [];
    for (const op of snapshot.operations) {
        if (op.legacyAlias) {
            if (op.routeRole !== 'legacy-alias') roleMismatches.push(`${op.routeKey}:role-expected-legacy-alias`);
            const candidates = aliasByKey.get(op.routeKey) ?? [];
            const entry = candidates[0];
            if (!entry) roleMismatches.push(`${op.routeKey}:alias-not-in-catalog`);
            else {
                if (normalizeRoutePath(op.canonicalPath) !== normalizeRoutePath(entry.path)) {
                    roleMismatches.push(`${op.routeKey}:alias-canonical-target-mismatch`);
                }
                if (op.legacyAliasPath !== null) roleMismatches.push(`${op.routeKey}:alias-legacyAliasPath-not-null`);
            }
        } else {
            if (op.routeRole !== 'canonical') roleMismatches.push(`${op.routeKey}:role-expected-canonical`);
            const candidates = canonicalByKey.get(op.routeKey) ?? [];
            const entry = candidates[0];
            if (!entry) roleMismatches.push(`${op.routeKey}:canonical-not-in-catalog`);
            else {
                if (normalizeRoutePath(op.canonicalPath) !== normalizeRoutePath(entry.path)) {
                    roleMismatches.push(`${op.routeKey}:canonicalPath-mismatch`);
                }
                const expectedAlias = entry.legacyAlias ? normalizeRoutePath(entry.legacyAlias) : null;
                const actualAlias = op.legacyAliasPath === null ? null : normalizeRoutePath(op.legacyAliasPath);
                if (expectedAlias !== actualAlias) roleMismatches.push(`${op.routeKey}:legacyAliasPath-mismatch`);
                if (Boolean(entry.legacyAlias) !== Boolean(op.legacyAliasPath)) {
                    roleMismatches.push(`${op.routeKey}:legacyAliasFlag-mismatch`);
                }
            }
        }
    }
    roleMismatches.sort();

    const openApiKeys = new Set(openApi.operationKeys);
    const openApiMissingInSnapshot = [...openApiKeys].filter((key) => !snapshotByKey.has(key)).sort();
    const snapshotMissingInOpenApi = [...snapshotByKey.keys()].filter((key) => !openApiKeys.has(key)).sort();

    const roleCounts = {};
    const methodCounts = {};
    const domainCounts = {};
    const targetModuleCounts = {};
    for (const op of snapshot.operations) {
        roleCounts[op.routeRole] = (roleCounts[op.routeRole] ?? 0) + 1;
        methodCounts[op.method] = (methodCounts[op.method] ?? 0) + 1;
        domainCounts[op.catalogDomain] = (domainCounts[op.catalogDomain] ?? 0) + 1;
        targetModuleCounts[op.targetModule] = (targetModuleCounts[op.targetModule] ?? 0) + 1;
    }
    const devOps = snapshot.operations.filter((op) => op.devOnly || op.devLocalOnly);
    const devRouteKeys = devOps.map((op) => op.routeKey).sort();
    const metaDevRouteKeys = [...(snapshot.meta?.devRouteKeys ?? [])].sort();
    const nonDevOps = snapshot.operations.filter((op) => op.excludedFromProdClientSchema === false);
    const measuredCounts = {
        openApiPaths: openApi.paths,
        openApiOperations: openApi.operations,
        canonicalOperations: roleCounts.canonical ?? 0,
        legacyAliasOperations: roleCounts['legacy-alias'] ?? 0,
        distinctCanonicalPaths: new Set(snapshot.operations.filter((op) => op.routeRole === 'canonical').map((op) => op.normalizedPath)).size,
        distinctAliasPaths: new Set(snapshot.operations.filter((op) => op.routeRole === 'legacy-alias').map((op) => op.normalizedPath)).size,
        catalogCanonicalEntries: catalog.canonicalEntries,
        catalogGroupCount: catalog.groups,
        nonDevOpenApiOperations: nonDevOps.length,
        nonDevOpenApiPaths: new Set(nonDevOps.map((op) => op.normalizedPath)).size,
    };
    const metaCountMismatches = [];
    for (const key of Object.keys(measuredCounts)) {
        if (snapshot.meta?.counts?.[key] !== measuredCounts[key]) {
            metaCountMismatches.push(`${key}:${snapshot.meta?.counts?.[key]}!=${measuredCounts[key]}`);
        }
    }
    if (JSON.stringify(devRouteKeys) !== JSON.stringify(metaDevRouteKeys)) metaCountMismatches.push('devRouteKeys');
    const metaAliasGroupsClaim = snapshot.meta?.counts?.catalogGroupsWithLegacyAlias ?? null;
    const metaAliasGroupsAnomaly = metaAliasGroupsClaim !== catalog.groupsWithLegacyAlias;

    const handlerModules = [...new Set(snapshot.operations.map((op) => op.handlerModule))].sort();
    const handlerDetail = handlerModules.map((modulePath) => {
        const contextMatch = modulePath.match(/^apps\/api\/src\/contexts\/([a-z]+)\/controller\/[a-z0-9-]+\.ts$/);
        return {
            module: modulePath,
            exists: existsSync(join(rootDir, modulePath)),
            kind: contextMatch ? 'context-controller' : modulePath.startsWith('apps/api/src/transport/') ? 'transport' : 'other',
            context: contextMatch ? contextMatch[1] : null,
        };
    });
    const handlerByModule = new Map(handlerDetail.map((detail) => [detail.module, detail]));
    const domainMismatches = [];
    for (const op of snapshot.operations) {
        const detail = handlerByModule.get(op.handlerModule);
        if (!detail) domainMismatches.push(`${op.routeKey}:missing-handler-module`);
        else if (detail.kind === 'context-controller' && detail.context !== op.catalogDomain) {
            domainMismatches.push(`${op.routeKey}:handler-context-${detail.context}-catalog-${op.catalogDomain}`);
        } else if (detail.kind === 'transport' && op.catalogDomain !== 'system') {
            domainMismatches.push(`${op.routeKey}:transport-handler-non-system`);
        }
    }
    domainMismatches.sort();

    const { discoverRouteInventory } = await import(pathToFileURL(join(rootDir, 'tests/api/route-inventory.ts')).href);
    const inventory = discoverRouteInventory({ root: rootDir });
    const inventoryRows = inventory.map((row) => ({
        method: row.method,
        path: row.path,
        normalized: normalizeRoutePath(row.path),
        surface: row.surface,
        source: row.source,
        nonContract: row.nonContract ?? null,
    }));
    const matchedSnapshotKeys = new Set();
    const missingSnapshotOperations = [];
    for (const op of snapshot.operations) {
        const match = inventoryRows.find(
            (row) =>
                row.normalized === op.normalizedPath &&
                !row.nonContract &&
                (row.method === op.method || row.method === '*'),
        );
        if (match) matchedSnapshotKeys.add(op.routeKey);
        else missingSnapshotOperations.push(op.routeKey);
    }
    const unmatchedInventoryRoutes = [];
    for (const row of inventoryRows) {
        if (row.nonContract) continue;
        const op = snapshot.operations.find(
            (candidate) =>
                candidate.normalizedPath === row.normalized &&
                (row.method === '*' || candidate.method === row.method),
        );
        if (!op) unmatchedInventoryRoutes.push(`${row.method} ${row.normalized}`);
    }
    const nonContractKeys = inventoryRows.filter((row) => row.nonContract).map((row) => `${row.method} ${row.normalized}`).sort();
    const apiBranches = inventoryRows.filter((row) => row.surface === 'api').length;
    const edgeRoutes = inventoryRows.filter((row) => row.surface === 'edge').length;

    const comparisons = {
        snapshotVsCatalog: {
            missingInSnapshot,
            extraInSnapshot,
            roleMismatches,
        },
        snapshotVsOpenApi: {
            missingInSnapshot: openApiMissingInSnapshot,
            snapshotMissingInOpenApi,
        },
        snapshotSelfConsistencyErrors: snapshotSelfErrors.sort(),
        snapshotDuplicateRouteKeys: snapshotDuplicates.sort(),
        metaCountMismatches: metaCountMismatches.sort(),
        mismatchCount:
            missingInSnapshot.length +
            extraInSnapshot.length +
            roleMismatches.length +
            openApiMissingInSnapshot.length +
            snapshotMissingInOpenApi.length +
            snapshotSelfErrors.length +
            snapshotDuplicates.length +
            metaCountMismatches.length +
            domainMismatches.length +
            missingSnapshotOperations.length +
            unmatchedInventoryRoutes.length,
    };

    return {
        snapshot: {
            file: 'packages/contracts/fixtures/compat/route-snapshot.json',
            schemaVersion: snapshot.schemaVersion,
            operations: snapshot.operations.length,
            operationsByRole: roleCounts,
            operationsByMethod: methodCounts,
            operationsByCatalogDomain: domainCounts,
            operationsByTargetModule: targetModuleCounts,
            devOnlyOperations: devOps.length,
            devOnlyRouteKeys: devRouteKeys,
            nonContractEdgeRoutes: (snapshot.nonContractEdgeRoutes ?? []).length,
            handlerModuleCount: handlerModules.length,
            contextControllerHandlerModules: handlerDetail.filter((detail) => detail.kind === 'context-controller').length,
            transportHandlerModules: handlerDetail.filter((detail) => detail.kind === 'transport').length,
            allHandlerModulesExist: handlerDetail.every((detail) => detail.exists),
            metaCountsClaimed: snapshot.meta?.counts ?? null,
            metaCountsMeasured: measuredCounts,
            metaAliasGroupsClaim,
            metaAliasGroupsAnomaly,
            auditOperations: {
                count: (domainCounts.audit ?? 0),
                methods: snapshot.operations
                    .filter((op) => op.catalogDomain === 'audit')
                    .map((op) => op.method)
                    .sort(),
            },
        },
        routeCatalog: {
            routeFiles: catalog.routeFiles,
            groups: catalog.groups,
            groupNames: catalog.groupNames,
            canonicalEntries: catalog.canonicalEntries,
            legacyAliasEntries: catalog.legacyAliasEntries,
            groupsWithLegacyAlias: catalog.groupsWithLegacyAlias,
            distinctCanonicalPaths: catalog.distinctCanonicalPaths,
            distinctAliasPaths: catalog.distinctAliasPaths,
            operationsByDomain: catalog.operationsByDomain,
            routeFilesOnlyTypeImports: catalog.routeFilesOnlyTypeImports,
            routeFileDataAccessSites: catalog.routeFileDataAccessSites,
        },
        openApiStatic: {
            scannedFiles: openApi.scannedFiles,
            pathModuleFiles: openApi.pathModuleFiles,
            paths: openApi.paths,
            operations: openApi.operations,
            operationsByMethod: openApi.operationsByMethod,
        },
        handlerModules: handlerDetail,
        handlers: {
            allHandlerModulesExist: handlerDetail.every((detail) => detail.exists),
            domainMismatches,
        },
        inventory: {
            totalRoutes: inventoryRows.length,
            apiBranches,
            edgeRoutes,
            nonContractEdgeRoutes: nonContractKeys,
            methodWildcardEdgeRoutes: inventoryRows.filter((row) => row.method === '*' && !row.nonContract).length,
            matchedSnapshotOperations: matchedSnapshotKeys.size,
            missingSnapshotOperations: missingSnapshotOperations.sort(),
            unmatchedInventoryRoutes: unmatchedInventoryRoutes.sort(),
        },
        comparisons,
    };
}

function layerSubstantial(rootDir, relDir) {
    const files = walkRelFiles(rootDir, relDir, (rel) => SOURCE_EXT.test(rel) && !DECLARATION_FILE.test(rel));
    return files.some((rel) => readText(rootDir, rel).replace(/\s/g, '').length >= 80);
}

function buildFacadeAudit(rootDir) {
    const contextsRootRel = 'apps/api/src/contexts';
    const contextsDir = join(rootDir, contextsRootRel);
    const contextNames = readdirSync(contextsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    const contexts = [];
    for (const context of contextNames) {
        const contextRel = `${contextsRootRel}/${context}`;
        const entries = readdirSync(join(rootDir, contextRel), { withFileTypes: true });
        const rootFiles = entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
        const layers = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
        const httpRel = `${contextRel}/http.ts`;
        const httpText = readText(rootDir, httpRel);
        const codeLines = httpText
            .split('\n')
            .filter((line) => {
                const trimmed = line.trim();
                return trimmed && !trimmed.startsWith('/**') && !trimmed.startsWith('*') && !trimmed.startsWith('//');
            });
        const exportMatch = httpText.match(/export\s+\{\s*([A-Za-z0-9_]+)\s*\}\s+from\s+['"]\.\/controller\/([a-z0-9-]+\.ts)['"]/);
        const handler = exportMatch ? exportMatch[1] : null;
        const controllerRel = exportMatch ? `${contextRel}/controller/${exportMatch[2]}` : null;
        const targetExists = controllerRel ? existsSync(join(rootDir, controllerRel)) : false;
        const controllerExportsHandler =
            targetExists && handler ? new RegExp(`export\\s+const\\s+${handler}\\b`).test(readText(rootDir, controllerRel)) : false;
        const httpStripped = stripCommentsPreserveLines(httpText);
        const httpHasCollectionAccess = /\.collection\s*\(/.test(httpStripped);
        const httpHasPersistenceQuery = /\.(findOne|findOneAndUpdate|updateOne|insertOne|deleteOne|deleteMany|countDocuments)\s*\(/.test(httpStripped);
        const layerFacts = {};
        for (const layer of ['controller', 'dto', 'repository', 'service']) {
            layerFacts[layer] = {
                present: layers.includes(layer),
                substantial: layers.includes(layer) ? layerSubstantial(rootDir, `${contextRel}/${layer}`) : false,
            };
        }
        contexts.push({
            context,
            rootFiles,
            rootOnlyHttpTs: rootFiles.length === 1 && rootFiles[0] === 'http.ts',
            layers,
            layerFacts,
            httpCodeLineCount: codeLines.length,
            reexportsOwnController: Boolean(exportMatch),
            handler,
            controllerTarget: controllerRel,
            controllerTargetExists: targetExists,
            controllerExportsHandler,
            httpDeprecatedComment: httpText.includes('@deprecated'),
            httpHasCollectionAccess,
            httpHasPersistenceQuery,
        });
    }

    const appText = readText(rootDir, 'apps/api/src/app.ts');
    const imports = [];
    for (const match of appText.matchAll(/import\s+\{\s*([A-Za-z0-9_]+)\s*\}\s+from\s+['"]\.\/contexts\/([a-z]+)\/http\.ts['"]/g)) {
        imports.push({ handler: match[1], context: match[2] });
    }
    const importByContext = new Map(imports.map((entry) => [entry.context, entry.handler]));
    const handlerNameMismatches = [];
    for (const record of contexts) {
        const imported = importByContext.get(record.context);
        if (!imported) handlerNameMismatches.push(`${record.context}:not-imported`);
        else if (record.handler !== imported) handlerNameMismatches.push(`${record.context}:${imported}!=${record.handler}`);
    }
    const apiRoutesMatch = appText.match(/const\s+API_ROUTES\s*=\s*\[([\s\S]*?)\];/);
    const apiRoutesEntries = apiRoutesMatch
        ? apiRoutesMatch[1]
              .split(',')
              .map((entry) => entry.trim())
              .filter((entry) => /^handle[A-Za-z0-9_]+$/.test(entry))
        : [];
    const importedHandlers = imports.map((entry) => entry.handler).sort();
    const apiRoutesSorted = [...apiRoutesEntries].sort();
    const cookieImport = /import\s+\{\s*createSessionCookie\s*\}\s+from\s+['"]\.\/contexts\/identity\/controller\/cookie\.ts['"]/.test(appText);
    const cookieText = readText(rootDir, 'apps/api/src/contexts/identity/controller/cookie.ts');
    const cookieHelperIsHandler = /ApiRouteHandler|ctx\.(?:method|path)|handle[A-Za-z]+Api/.test(cookieText);
    const cookieInApiRoutes = /createSessionCookie|cookie/.test(apiRoutesMatch ? apiRoutesMatch[1] : '');

    const controllerFiles = [
        ...walkRelFiles(rootDir, 'apps/api/src/contexts', (rel) => /\/controller\/.*\.(?:ts|js|mjs|cjs)$/.test(rel)),
        ...walkRelFiles(rootDir, 'apps/api/src/transport/controllers', (rel) => SOURCE_EXT.test(rel)),
    ].sort();
    const controllerDataAccessSites = [];
    for (const rel of controllerFiles) {
        const cleaned = stripCommentsPreserveLines(readText(rootDir, rel));
        cleaned.split('\n').forEach((line, index) => {
            if (/\.collection\s*\(/.test(line) || /\.(findOne|findOneAndUpdate|updateOne|insertOne|deleteOne|deleteMany|countDocuments)\s*\(/.test(line)) {
                controllerDataAccessSites.push({ file: rel, line: index + 1 });
            }
        });
    }

    const allNineThinFacades =
        contexts.length === 9 &&
        contexts.every(
            (record) =>
                record.rootOnlyHttpTs &&
                record.httpCodeLineCount <= 2 &&
                record.reexportsOwnController &&
                record.controllerTargetExists &&
                record.controllerExportsHandler &&
                !record.httpHasCollectionAccess &&
                !record.httpHasPersistenceQuery,
        );
    const allNineHaveFourSubstantialLayers = contexts.every((record) =>
        ['controller', 'dto', 'repository', 'service'].every((layer) => record.layerFacts[layer].present && record.layerFacts[layer].substantial),
    );
    return {
        contextCount: contexts.length,
        contextNames,
        contexts,
        app: {
            contextHttpImports: imports.length,
            importedContexts: imports.map((entry) => entry.context).sort(),
            apiRoutesEntries: apiRoutesSorted,
            apiRoutesEntryCount: apiRoutesEntries.length,
            apiRoutesMatchImportedHandlers:
                importedHandlers.length === 9 &&
                apiRoutesSorted.length === 9 &&
                JSON.stringify(importedHandlers) === JSON.stringify(apiRoutesSorted),
            handlerNameMismatches: handlerNameMismatches.sort(),
            identityCookieHelperImportedSeparately: cookieImport,
            cookieHelperInApiRoutes: cookieInApiRoutes,
            cookieHelperIsHandler,
        },
        controllerDataAccessSites,
        controllerFileCount: controllerFiles.length,
        allNineThinFacades,
        allNineHaveFourSubstantialLayers,
        httpFacadeDeprecatedCommentCount: contexts.filter((record) => record.httpDeprecatedComment).length,
    };
}

function buildAdrSyncAudit(rootDir, facade, boundaries, routeFacade) {
    const adr0009 = readText(rootDir, 'docs/adr/0009-modular-monolith-service-boundaries.md');
    const adr0012 = readText(rootDir, 'docs/adr/0012-leetcode-inspired-infrastructure-and-folder-topology.md');
    const readme = readText(rootDir, 'README.md');
    const apiContracts = readText(rootDir, 'docs/api-contracts.md');
    const architectureCurrent = readText(rootDir, 'docs/architecture-current.md');

    const ruleHeading = '### 5. Boundaries are enforced by a gate';
    const at = adr0009.indexOf(ruleHeading);
    let ruleRows = [];
    if (at !== -1) {
        const rest = adr0009.slice(at + ruleHeading.length);
        const cut = rest.search(/^#{2,3} /m);
        const section = cut === -1 ? rest : rest.slice(0, cut);
        for (const line of section.split('\n')) {
            const row = line.match(/^\|\s*`([a-z][a-z-]+)`\s*\|/);
            if (row) ruleRows.push(row[1]);
        }
    }
    const ruleIds = RULES.map((rule) => rule.id).sort();
    const ruleTableMatchesGate =
        JSON.stringify([...ruleRows].sort()) === JSON.stringify(ruleIds) && new Set(ruleRows).size === ruleRows.length;

    const invHeading = '## Authoritative collections';
    const inventoryDoc = readText(rootDir, 'docs/audit/database-inventory.md');
    const invAt = inventoryDoc.indexOf(invHeading);
    const invRest = invAt === -1 ? '' : inventoryDoc.slice(invAt + invHeading.length);
    const invCut = invRest.search(/^## /m);
    const invSection = invCut === -1 ? invRest : invRest.slice(0, invCut);
    const docOwners = new Map();
    for (const match of invSection.matchAll(/^\|\s*`([^`]+)`\s*\|\s*`?([a-z]+)`?\s*\|/gm)) {
        docOwners.set(match[1], match[2]);
    }
    const ownershipMismatches = [];
    for (const entry of DATA_OWNERSHIP) {
        if (!docOwners.has(entry.collection)) ownershipMismatches.push(`${entry.collection}:missing-doc-row`);
        else if (docOwners.get(entry.collection) !== entry.owner) ownershipMismatches.push(`${entry.collection}:owner-mismatch`);
    }
    for (const collection of docOwners.keys()) {
        if (!DATA_OWNERSHIP.some((entry) => entry.collection === collection)) {
            ownershipMismatches.push(`${collection}:undeclared-doc-row`);
        }
    }
    const ownershipDocMatchesGate = ownershipMismatches.length === 0;

    const adrModuleMatch = adr0009.match(/Current gate snapshot:\s*(\d+)\s+API modules/);
    const adrModulesClaim = adrModuleMatch ? Number(adrModuleMatch[1]) : null;
    const adrModulesMatch = adrModulesClaim === boundaries.apiModules;
    const adrNineHandlersClaim = adr0009.includes('Nine HTTP route handlers are mounted');
    const adrAuditStatement = adr0009.includes('audit exposes read-only');
    const auditOps = routeFacade.snapshot.auditOperations;
    const auditControllerRel = 'apps/api/src/contexts/audit/controller/audit-controller.ts';
    const auditControllerPresent = existsSync(join(rootDir, auditControllerRel));
    const auditReadOnly = auditOps.count > 0 && auditOps.methods.every((method) => method === 'GET');
    const auditFacade = facade.contexts.find((record) => record.context === 'audit');
    const auditHttpFacadePresent = Boolean(auditFacade && auditFacade.rootOnlyHttpTs && auditFacade.reexportsOwnController);

    const adr0012NineContextShapeClaim =
        adr0012.includes('Each of the nine bounded contexts carries') && adr0012.includes('thin `http.ts` route facade');
    const adr0012ChoosesHttpRouteFacade = adr0012.includes('thin `http.ts` route facade');
    const nineContextShapeMatches = facade.contextCount === 9 && facade.allNineThinFacades && facade.allNineHaveFourSubstantialLayers;

    const apiContractsLines = apiContracts.split('\n');
    const staleLineIndex = apiContractsLines.findIndex(
        (line) => line.includes('non-HTTP context') && line.includes('controller'),
    );
    const staleAuditNoControllerClaim = staleLineIndex !== -1;
    const staleLegacyRootFacadeClaim =
        staleLineIndex !== -1 &&
        apiContractsLines[staleLineIndex].includes('`*-service.ts`') &&
        apiContractsLines[staleLineIndex].includes('`*-context.ts`');
    const legacyRootModuleCount = facade.contexts.reduce(
        (sum, record) => sum + record.rootFiles.filter((name) => name.endsWith('-service.ts') || name.endsWith('-context.ts')).length,
        0,
    );
    const apiContractsSynced = !staleAuditNoControllerClaim && !staleLegacyRootFacadeClaim;

    const readmeRuleMatch = readme.match(/(\d+)\s+quy tắc chiều import/);
    const readmeRuleClaim = readmeRuleMatch ? Number(readmeRuleMatch[1]) : null;
    const readmeRuleMatches = readmeRuleClaim === RULES.length;
    const readmeModulesMatch = readme.match(/(\d+)\s+API modules/);
    const readmeModulesClaim = readmeModulesMatch ? Number(readmeModulesMatch[1]) : null;
    const readmeModulesMatches = readmeModulesClaim === boundaries.apiModules;

    const archNormalized = architectureCurrent.replace(/\s+/g, ' ');
    const architectureCurrentAuditControllerSynced =
        archNormalized.includes('Audit has a read-only') && archNormalized.includes('controller');

    const mismatches = [];
    if (facade.httpFacadeDeprecatedCommentCount > 0) {
        mismatches.push(`http-facade-deprecated-comment-count-${facade.httpFacadeDeprecatedCommentCount}-conflicts-with-adr0012`);
    }
    if (staleAuditNoControllerClaim || staleLegacyRootFacadeClaim) {
        mismatches.push(`docs-api-contracts-line-${staleLineIndex + 1}-stale-audit-no-controller-and-legacy-root-facades`);
    }
    if (!readmeRuleMatches) mismatches.push(`readme-import-rule-count-${readmeRuleClaim}-vs-${RULES.length}`);
    if (!readmeModulesMatches) mismatches.push(`readme-api-modules-${readmeModulesClaim}-vs-${boundaries.apiModules}`);
    if (!adrModulesMatch) mismatches.push(`adr0009-snapshot-api-modules-${adrModulesClaim}-vs-${boundaries.apiModules}`);
    if (routeFacade.snapshot.metaAliasGroupsAnomaly) {
        mismatches.push(
            `route-snapshot-meta-catalogGroupsWithLegacyAlias-${routeFacade.snapshot.metaAliasGroupsClaim}-is-alias-entries-not-${routeFacade.routeCatalog.groupsWithLegacyAlias}-groups`,
        );
    }
    mismatches.sort();
    return {
        adr0009: {
            ruleTableRows: ruleRows.length,
            ruleTableMatchesGate,
            enforcedRuleIds: ruleIds,
            dataOwnershipDeclared: DATA_OWNERSHIP.length,
            inventoryDocRows: docOwners.size,
            ownershipDocMatchesGate,
            ownershipDocMismatches: ownershipMismatches.sort(),
            exemptionsDeclared: EXCEPTIONS.length,
            orphansDeclared: ORPHANS.length,
            nineHandlersMountedClaim: adrNineHandlersClaim,
            nineHandlersMountedMeasured: facade.app.apiRoutesEntryCount,
            nineHandlersMountedMatches: adrNineHandlersClaim && facade.app.apiRoutesEntryCount === 9,
            auditReadOnlyStatement: adrAuditStatement,
            auditOperations: auditOps.count,
            auditOperationsAllGet: auditReadOnly,
            auditControllerPresent,
            auditHttpFacadePresent,
            snapshotApiModulesClaim: adrModulesClaim,
            measuredApiModules: boundaries.apiModules,
            snapshotApiModulesMatches: adrModulesMatch,
        },
        adr0012: {
            nineContextShapeClaim: adr0012NineContextShapeClaim,
            choosesHttpTsRouteFacade: adr0012ChoosesHttpRouteFacade,
            measuredNineContextShapeMatches: nineContextShapeMatches,
            nineContextShapeMatches,
            httpFacadeDeprecatedCommentCount: facade.httpFacadeDeprecatedCommentCount,
            deprecatedCommentConflictsWithAdr0012: facade.httpFacadeDeprecatedCommentCount > 0 && adr0012ChoosesHttpRouteFacade,
        },
        docs: {
            apiContracts: {
                staleAuditNoControllerClaim,
                staleLegacyRootFacadeLine: staleLineIndex === -1 ? null : staleLineIndex + 1,
                staleLegacyRootFacadeClaim,
                auditControllerPresent,
                legacyRootModuleCount,
                synced: apiContractsSynced,
            },
            readme: {
                importRuleCountClaim: readmeRuleClaim,
                importRuleCountMeasured: RULES.length,
                importRuleCountMatches: readmeRuleMatches,
                apiModulesClaim: readmeModulesClaim,
                apiModulesMeasured: boundaries.apiModules,
                apiModulesMatches: readmeModulesMatches,
            },
            architectureCurrent: {
                auditControllerSynced: architectureCurrentAuditControllerSynced,
            },
        },
        mismatchCount: mismatches.length,
        mismatches,
        syncedWithAdr: mismatches.length === 0,
    };
}

function runNegativeControls() {
    const cases = [];
    const add = (name, kind, expectedReason, result, detected) => {
        cases.push({ name, kind, expectedReason, detected: Boolean(detected), observedReasons: result });
    };
    const edgeReason = (sources) => {
        const scan = scanSourceGraph(sources);
        return scan.forbiddenImportEdges.flatMap((edge) => edge.rules);
    };
    const has = (list, reason) => list.includes(reason);

    const controllerRepo = edgeReason({
        'apps/api/src/contexts/catalog/controller/catalog-controller.ts':
            "import { CatalogRepository } from '../repository/catalog-repository.ts';\nexport const x = CatalogRepository;\n",
    });
    add('controller-imports-repository', 'forbidden-edge', 'context-controller-no-persistence', controllerRepo, has(controllerRepo, 'context-controller-no-persistence'));

    const dtoService = edgeReason({
        'apps/api/src/contexts/catalog/dto/catalog-dto.ts':
            "import { CatalogService } from '../service/catalog-service.ts';\nexport const x = CatalogService;\n",
    });
    add('dto-imports-service', 'forbidden-edge', 'context-dto-pure', dtoService, has(dtoService, 'context-dto-pure'));

    const serviceController = edgeReason({
        'apps/api/src/contexts/catalog/service/catalog-service.ts':
            "import { handleCatalogApi } from '../controller/catalog-controller.ts';\nexport const x = handleCatalogApi;\n",
    });
    add('service-imports-controller', 'forbidden-edge', 'context-service-no-edge', serviceController, has(serviceController, 'context-service-no-edge'));

    const repositoryService = edgeReason({
        'apps/api/src/contexts/catalog/repository/catalog-repository.ts':
            "import { CatalogService } from '../service/catalog-service.ts';\nexport const x = CatalogService;\n",
    });
    add('repository-imports-service', 'forbidden-edge', 'context-repository-no-use-case', repositoryService, has(repositoryService, 'context-repository-no-use-case'));

    const crossContext = edgeReason({
        'apps/api/src/contexts/judging/service/judging-context.ts':
            "import { SubmissionContext } from '../../submission/service/submission-context.ts';\nexport const x = SubmissionContext;\n",
    });
    add('cross-context-import', 'forbidden-edge', 'context-no-siblings', crossContext, has(crossContext, 'context-no-siblings'));

    const serviceTransport = edgeReason({
        'apps/api/src/contexts/catalog/service/catalog-service.ts':
            "import type { ApiContext } from '../../../transport/api-context.ts';\nexport type X = ApiContext;\n",
    });
    add('service-imports-transport', 'forbidden-edge', 'transport-via-http', serviceTransport, has(serviceTransport, 'transport-via-http'));

    const bootstrapTransport = edgeReason({
        'apps/api/src/bootstrap/judge/judge-runtime.ts':
            "import type { ApiContext } from '../../transport/api-context.ts';\nexport type X = ApiContext;\n",
    });
    add('bootstrap-imports-transport', 'forbidden-edge', 'bootstrap-no-transport', bootstrapTransport, has(bootstrapTransport, 'bootstrap-no-transport'));

    const platformContext = edgeReason({
        'apps/api/src/platform/store/types.ts':
            "import { CatalogService } from '../../contexts/catalog/service/catalog-service.ts';\nexport const x = CatalogService;\n",
    });
    add('platform-imports-context', 'forbidden-edge', 'platform-leaf', platformContext, has(platformContext, 'platform-leaf'));

    const cycleScan = scanSourceGraph({
        'apps/api/src/contexts/catalog/service/cycle-a.ts': "import { b } from './cycle-b.ts';\nexport const a = b;\n",
        'apps/api/src/contexts/catalog/service/cycle-b.ts': "import { a } from './cycle-a.ts';\nexport const b = a;\n",
    });
    add(
        'service-import-cycle',
        'import-cycle',
        'import-cycle',
        cycleScan.cycleFailures,
        cycleScan.importCycles === 1 && cycleScan.cycleFailures.some((line) => line.includes('[import-cycle]')),
    );

    const directCollection = scanSourceGraph({
        'apps/api/src/contexts/catalog/service/catalog-service.ts':
            "export function leak(store: any) { return store.collection('records'); }\n",
    });
    const directReasons = directCollection.dataAccess.collectionOpens.violations.map((entry) => entry.reason);
    add(
        'service-opens-collection-directly',
        'data-access',
        'collection-open-outside-allowed-zone',
        directReasons,
        has(directReasons, 'collection-open-outside-allowed-zone'),
    );

    const foreignCollection = scanSourceGraph({
        'apps/api/src/contexts/catalog/repository/catalog-repository.ts':
            "export const leaked = store.collection('records');\n",
    });
    const foreignReasons = foreignCollection.dataAccess.collectionOpens.violations.map((entry) => entry.reason);
    const foreignDetail = foreignCollection.dataAccess.collectionOpens.violations[0] ?? null;
    add(
        'catalog-repository-opens-submission-collection',
        'data-access',
        'foreign-collection-open',
        foreignReasons,
        has(foreignReasons, 'foreign-collection-open') &&
            foreignDetail?.expectedOwner === 'submission' &&
            foreignDetail?.actualContext === 'catalog',
    );

    const seederAccess = scanSourceGraph({
        'apps/api/src/application/codenavi-service.ts':
            'export class CodeNaviService {\n    public revisions: CollectionLike<any>;\n    public publications: CollectionLike<any>;\n    public problems: CollectionLike<any>;\n}\n',
        'apps/api/src/bootstrap/content/problem-seeder.ts':
            'export async function seed(service: any) { await service.revisions.updateOne({}, {}); }\n',
    });
    const seederQueryReasons = seederAccess.dataAccess.persistenceQueries.violations.map((entry) => entry.reason);
    const seederHandleReasons = seederAccess.dataAccess.serviceCollectionHandles.violations.map((entry) => entry.reason);
    add(
        'seeder-updateOne-via-service-collection-handle',
        'data-access',
        'persistence-query-outside-allowed-zone',
        [...new Set([...seederQueryReasons, ...seederHandleReasons])].sort(),
        has(seederQueryReasons, 'persistence-query-outside-allowed-zone') &&
            has(seederHandleReasons, 'service-collection-handle-access'),
    );

    const controllerHandle = scanSourceGraph({
        'apps/api/src/application/codenavi-service.ts':
            'export class CodeNaviService {\n    public records: CollectionLike<any>;\n}\n',
        'apps/api/src/contexts/catalog/controller/catalog-controller.ts':
            'export async function handler(ctx: any) { return ctx.service.records.findOne({}); }\n',
    });
    const controllerReasons = [
        ...controllerHandle.dataAccess.persistenceQueries.violations.map((entry) => entry.reason),
        ...controllerHandle.dataAccess.serviceCollectionHandles.violations.map((entry) => entry.reason),
    ];
    add(
        'controller-uses-service-collection-handle',
        'data-access',
        'service-collection-handle-access',
        [...new Set(controllerReasons)].sort(),
        has(controllerReasons, 'service-collection-handle-access') &&
            has(controllerReasons, 'persistence-query-outside-allowed-zone'),
    );

    const legalScan = scanSourceGraph({
        'apps/api/src/contexts/catalog/http.ts':
            "export { handler } from './controller/catalog-controller.ts';\n",
        'apps/api/src/contexts/catalog/controller/catalog-controller.ts':
            "import type { ApiContext } from '../../../transport/api-context.ts';\nimport { helper } from '../dto/catalog-dto.ts';\nexport async function handler(ctx: ApiContext) { helper(); return ctx.service.catalogList(ctx.domainId); }\n",
        'apps/api/src/contexts/catalog/dto/catalog-dto.ts': 'export function helper() { return 1; }\n',
        'apps/api/src/contexts/catalog/service/catalog-service.ts':
            "import { CatalogRepository } from '../repository/catalog-repository.ts';\nexport class CatalogService { constructor(private repo: CatalogRepository) {} }\n",
        'apps/api/src/contexts/catalog/repository/catalog-repository.ts':
            "import type { CollectionLike } from '../../../platform/store/types.ts';\nexport class CatalogRepository { problems: CollectionLike<any>; constructor(private store: any) { this.problems = store.collection('problems'); } }\n",
        'apps/api/src/application/codenavi-service.ts':
            'export class CodeNaviService {\n    public problems: CollectionLike<any>;\n}\n',
    });
    const legalViolationCount =
        legalScan.forbiddenImportEdges.length +
        legalScan.importCycles +
        legalScan.dataAccess.collectionOpens.violations.length +
        legalScan.dataAccess.persistenceQueries.violations.length +
        legalScan.dataAccess.serviceCollectionHandles.violations.length;
    add(
        'legal-controller-service-repository-control',
        'legal-control',
        'none',
        [],
        legalViolationCount === 0 &&
            legalScan.dataAccess.collectionOpens.total === 1 &&
            legalScan.dataAccess.ctxServiceCalls.total === 1 &&
            legalScan.dataAccess.ctxServiceCalls.collectionPropertyCalls === 0,
    );

    return {
        totalCases: cases.length,
        negativeCases: cases.filter((entry) => entry.kind !== 'legal-control').length,
        legalControls: cases.filter((entry) => entry.kind === 'legal-control').length,
        allDetected: cases.every((entry) => entry.detected),
        cases,
    };
}

export async function runAudit(options = {}) {
    const rootDir = resolve(options.root ?? DEFAULT_ROOT);
    const boundaries = buildBoundariesAudit(rootDir);
    const d8_3Tests = runD83Tests(rootDir);
    const routeFacade = await buildRouteFacadeAudit(rootDir);
    const facade = buildFacadeAudit(rootDir);
    const adrSync = buildAdrSyncAudit(rootDir, facade, boundaries, routeFacade);
    const sources = {};
    for (const dir of ['apps', 'packages', 'workers']) {
        for (const rel of walkRelFiles(rootDir, dir, (file) => SOURCE_EXT.test(file))) {
            sources[rel] = readText(rootDir, rel);
        }
    }
    const scan = scanSourceGraph(sources);
    const negativeControls = runNegativeControls();
    const dataAccess = scan.dataAccess;
    const dataAccessViolationCount =
        dataAccess.collectionOpens.violations.length +
        dataAccess.persistenceQueries.violations.length +
        dataAccess.serviceCollectionHandles.violations.length;

    const criteria = {
        d8_3TestCommandPassed: d8_3Tests.allPassed,
        boundariesGateClean:
            boundaries.passed &&
            boundaries.importCycles === 0 &&
            boundaries.trackedOrphans === 0 &&
            boundaries.structuredCheck.failures === 0,
        nineContextsHaveRealStructure:
            facade.contextCount === 9 && facade.allNineThinFacades && facade.allNineHaveFourSubstantialLayers,
        noForbiddenImportEdges: scan.forbiddenImportEdges.length === 0 && boundaries.structuredCheck.failures === 0,
        noImportCycles: scan.importCycles === 0 && boundaries.importCycles === 0,
        noConflictingDataOwners:
            dataAccess.collectionOpens.violations.filter(
                (entry) => entry.reason === 'foreign-collection-open' || entry.reason === 'undeclared-collection-open',
            ).length === 0 &&
            adrSync.adr0009.ownershipDocMatchesGate &&
            boundaries.consistency.collectionsMatchDeclaredOwnership,
        syntheticViolationsDetectedWithCorrectReason: negativeControls.allDetected,
        routeFacadeMatchesSnapshotAndOpenApi:
            routeFacade.comparisons.mismatchCount === 0 &&
            routeFacade.handlers.allHandlerModulesExist &&
            routeFacade.handlers.domainMismatches.length === 0,
        facadeCommentsAndDocsSyncedWithAdr:
            facade.httpFacadeDeprecatedCommentCount === 0 &&
            !adrSync.adr0012.deprecatedCommentConflictsWithAdr0012 &&
            adrSync.docs.apiContracts.synced &&
            adrSync.docs.readme.importRuleCountMatches &&
            adrSync.docs.readme.apiModulesMatches &&
            adrSync.adr0009.snapshotApiModulesMatches &&
            !routeFacade.snapshot.metaAliasGroupsAnomaly,
        indirectDataAccessConstraintsHold:
            dataAccess.collectionOpens.outsideAllowedZone === 0 &&
            dataAccess.persistenceQueries.outsideAllowedZone === 0 &&
            dataAccess.serviceCollectionHandles.violations.length === 0 &&
            dataAccess.collectionOpens.violations.length === 0,
    };
    const allProven = Object.values(criteria).every(Boolean);
    const decision = allProven ? 'tick' : 'open';
    const openGaps = [];
    if (!criteria.facadeCommentsAndDocsSyncedWithAdr) {
        for (const mismatch of adrSync.mismatches) openGaps.push(`facade-adr-sync:${mismatch}`);
    }
    if (!criteria.indirectDataAccessConstraintsHold) {
        for (const entry of dataAccess.persistenceQueries.violations) {
            openGaps.push(`indirect-data-access:${entry.file}:${entry.line}:${entry.method}:${entry.reason}`);
        }
        for (const entry of dataAccess.serviceCollectionHandles.violations) {
            openGaps.push(`service-collection-handle:${entry.file}:${entry.line}:${entry.property}:${entry.reason}`);
        }
    }
    openGaps.sort();

    return {
        evidenceClass:
            'clean-HEAD offline local static scan + Node reference test suites for D8.D/D8.3; no Spring live, no external sandbox, no CI, no production Mongo, no Docker, no port 8888, no network',
        schemaVersion: 1,
        summary: {
            scope: {
                cleanExtractTreeOnly: true,
                gitMetadataRead: false,
                plansDirectoryRead: false,
                productionWorkingTreeUsed: false,
                runtimeUnderTest: 'Node reference API only (not Spring)',
                staticImportGraphRoots: ['apps', 'packages', 'workers'],
            },
            boundaries,
            d8_3Tests,
            routeFacade,
            facade,
            adrSync,
            importGraph: {
                filesScanned: scan.filesScanned,
                internalImportEdges: scan.internalImportEdges,
                forbiddenImportEdges: scan.forbiddenImportEdges,
                forbiddenImportEdgeCount: scan.forbiddenImportEdges.length,
                importCycles: scan.importCycles,
                cycleFailures: scan.cycleFailures,
                apiSourceFilesScanned: dataAccess.apiSourceFilesScanned,
                dataAccess,
                directCollectionAccessOutsideAllowedModules: dataAccess.collectionOpens.outsideAllowedZone,
                indirectDataAccessConstraintHolds: criteria.indirectDataAccessConstraintsHold,
                dataAccessViolationCount,
            },
            negativeControls,
            decision: {
                criteria,
                allProven,
                decision,
                openGaps,
            },
            notRunBoundaries: {
                springLive: 'NOT_RUN_SPRING_LIVE',
                springRuntimeTested: false,
                externalSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
                ciGithubActions: 'NOT_RUN_CI',
                humanStudy: 'NOT_RUN_HUMAN_STUDY',
                ownerSignOff: 'PENDING_HUMAN',
                nodeReferenceApiOnly: true,
                productionMongoUsed: false,
                dockerUsed: false,
                port8888Used: false,
                externalNetworkUsed: false,
                productionWorkingTreeTouched: false,
            },
        },
    };
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
    const rootDir = DEFAULT_ROOT;
    const evidence = await runAudit({ root: rootDir });
    const target = join(rootDir, EVIDENCE_REL);
    writeFileSync(target, serializeCanonical(evidence), 'utf8');
    const summary = evidence.summary;
    console.log(
        `D8.D audit written: tests ${summary.d8_3Tests.counts.pass}/${summary.d8_3Tests.counts.tests} pass; ` +
            `boundaries edges=${summary.boundaries.internalImportEdges} cycles=${summary.importGraph.importCycles}; ` +
            `route mismatches=${summary.routeFacade.comparisons.mismatchCount}; decision=${summary.decision.decision}`,
    );
}
