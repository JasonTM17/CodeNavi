/**
 * Real-import graph extractor and boundary rule evaluator (Phase 21 / TC-21).
 *
 * Uses the TypeScript compiler AST — never regex over source text — so imports,
 * re-exports, dynamic `import('...')`, CommonJS `require('...')`, `createRequire`
 * local bindings (e.g. `domain/bridge.ts` -> `requireHere('./validation.cjs')`),
 * and type-position `import('./x')` references are all seen as syntax nodes.
 *
 * Gate rules (`RULES` from `infra/scripts/gates/boundaries.mjs`) are evaluated
 * directly through their own `check(from, to)` predicates with the exact same
 * coordinate convention as the gate: `from` is the repo-relative source file
 * WITH extension and `to` is the extension-stripped target module id. That
 * guarantees this helper never contradicts the existing ADR 0009 gate.
 * Supplemental TC-21 rules close edges the path-only gate deliberately leaves
 * to npm packages (e.g. `import { MongoClient } from 'mongodb'` in a controller).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import * as gateModule from '../../infra/scripts/gates/boundaries.mjs';

export const REPO_ROOT = resolve(import.meta.dirname, '../..');
export const API_SRC = 'apps/api/src';

const IGNORED_DIRS = new Set(['node_modules', '.venv', '__pycache__', '.cache', 'dist', 'build', '.git', 'coverage']);
const SOURCE_EXT = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const WORKSPACE_ALIAS = /^@codenavi\/([^/]+)(?:\/(.+))?$/;

const RESOLVE_EXTENSIONS = [
    '.ts',
    '.tsx',
    '.mts',
    '.cts',
    '.d.ts',
    '.d.cts',
    '.d.mts',
    '.js',
    '.mjs',
    '.cjs',
    '.json',
] as const;

/** Packages that directly drive or wrap a database. */
export const DB_DRIVER_PACKAGES = new Set([
    'mongodb',
    'mongoose',
    'bson',
    'pg',
    'pg-native',
    'postgres',
    'mysql',
    'mysql2',
    'sqlite3',
    'better-sqlite3',
    'node:sqlite',
    'knex',
    'sequelize',
    'typeorm',
    'drizzle-orm',
    'prisma',
    '@prisma/client',
]);

export const MONGO_DRIVER_PACKAGES = new Set(['mongodb', 'mongoose', 'bson']);

/** External HTTP/transport frameworks or Node socket/http modules. */
export const TRANSPORT_PACKAGES = new Set([
    'express',
    'fastify',
    'koa',
    'hono',
    '@hono/node-server',
    '@nestjs/common',
    '@nestjs/core',
    'node:http',
    'node:https',
    'node:http2',
    'node:net',
    'http',
    'https',
    'net',
]);

export type ImportKind = 'import' | 'export-from' | 'dynamic-import' | 'require' | 'import-type';

export interface RawImport {
    specifier: string;
    kind: ImportKind;
    /** 1-based source line. */
    line: number;
    isTypeOnly: boolean;
    viaCreateRequire?: boolean;
}

export interface ImportEdge extends RawImport {
    /** Repo-relative (or rootDir-relative) POSIX path of importing file, with extension. */
    from: string;
    targetKind: 'internal' | 'external';
    /** Resolved file path on disk when found (with extension); otherwise extension-stripped path for internal, null for external. */
    targetFile: string | null;
    /** True when an internal target resolved to an existing file on disk. */
    resolvedOnDisk: boolean;
    /** Extension-stripped target module id matching boundaries.mjs `to` (null for external). */
    boundaryTo: string | null;
    /** External npm package or `node:*` builtin specifier (null for internal). */
    externalPackage: string | null;
}

export interface ImportGraph {
    /** Absolute root against which relative paths are computed (repo root, or temp fixture root). */
    rootDir: string;
    /** Sorted rootDir-relative POSIX paths of scanned source files. */
    files: string[];
    edges: ImportEdge[];
    /** File-level internal adjacency restricted to scanned files. */
    adjacency: Map<string, Set<string>>;
}

export interface RuleViolation {
    ruleId: string;
    origin: 'gate' | 'tc-21-supplement';
    from: string;
    /** Module id (`boundaryTo`) for internal edges, or `external:<package>` for external edges. */
    to: string;
    targetFile: string | null;
    specifier: string;
    line: number;
    kind: ImportKind;
    describe: string;
    message: string;
}

export interface RuleCatalogEntry {
    id: string;
    origin: 'gate' | 'tc-21-supplement';
    kind: 'forbid-edge' | 'allowance';
    describe: string;
}

interface GateRuleShape {
    id: string;
    describe: string;
    check(from: string, to: string): boolean;
}

interface GateExceptionShape {
    from: string;
    to: string;
    rule: string;
}

const gateExports = gateModule as unknown as { RULES: GateRuleShape[]; EXCEPTIONS?: GateExceptionShape[] };
const gateRules = gateExports.RULES;
const gateExceptions = gateExports.EXCEPTIONS ?? [];

/**
 * Metadata for every rule this module can emit, plus the positive bridge allowance.
 * Gate rule descriptions are read straight from `boundaries.mjs` so they never drift.
 */
export const ARCH_RULE_CATALOG: readonly RuleCatalogEntry[] = [
    ...gateRules.map((r) => ({ id: r.id, origin: 'gate' as const, kind: 'forbid-edge' as const, describe: r.describe })),
    {
        id: 'controller-no-db-driver',
        origin: 'tc-21-supplement',
        kind: 'forbid-edge',
        describe:
            'context controllers (contexts/<name>/controller/) must not import DB driver packages (mongodb, pg, mysql2, ...) or the platform store; ' +
            'closes the gap where boundaries.mjs context-controller-no-persistence only matches repository/ and platform/store paths',
    },
    {
        id: 'controller-no-repository-import',
        origin: 'tc-21-supplement',
        kind: 'forbid-edge',
        describe:
            'controllers must not import ANY context repository/ directory (same-context or cross-context); ' +
            'supplements context-controller-no-persistence (same-context only) and context-no-siblings',
    },
    {
        id: 'domain-no-transport',
        origin: 'tc-21-supplement',
        kind: 'forbid-edge',
        describe:
            'domain/ modules must not import transport/ or HTTP/transport frameworks (express, fastify, node:http, node:https, node:net); ' +
            'catches bare HTTP packages that domain-pure (which only checks targets under apps/api/src) does not inspect',
    },
    {
        id: 'domain-no-mongo-driver',
        origin: 'tc-21-supplement',
        kind: 'forbid-edge',
        describe:
            'domain/ modules must not import mongodb/mongoose/bson driver packages; ' +
            'catches bare npm driver specifiers that domain-pure (which only checks targets under apps/api/src) does not inspect',
    },
    {
        id: 'domain-pure-bridge-ok',
        origin: 'tc-21-supplement',
        kind: 'allowance',
        describe:
            'positive allowance: domain/bridge.ts is the single createRequire bridge and may load the 5 sibling .cjs domain modules; ' +
            'verify with checkDomainBridgePurity(graph) — legal bridge edges never produce a violation',
    },
];

export function toPosix(p: string): string {
    return p.split(sep).join('/');
}

/** Same extension stripper as `boundaries.mjs`. */
export function stripExt(p: string): string {
    return p.replace(/\.(?:ts|tsx|mts|cts|js|mjs|cjs|json)$/, '');
}

export function relativePosix(fromDir: string, absPath: string): string {
    return toPosix(relative(fromDir, absPath)).replace(/^\.\//, '');
}

/** Layer names identical to `LAYERS` in `infra/scripts/gates/boundaries.mjs`. */
export function layerOf(p: string): string | null {
    if (p.startsWith(`${API_SRC}/domain/`)) return 'domain';
    if (p.startsWith('packages/')) return 'packages';
    if (p.startsWith(`${API_SRC}/platform/`)) return 'platform';
    if (p.startsWith(`${API_SRC}/executors/`)) return 'executors';
    if (p.startsWith(`${API_SRC}/transport/`)) return 'transport';
    if (p.startsWith(`${API_SRC}/bootstrap/`)) return 'bootstrap';
    if (p.startsWith(`${API_SRC}/application/`)) return 'application';
    if (p.startsWith(`${API_SRC}/contexts/`)) return 'contexts';
    if (p === `${API_SRC}/app.ts` || p === `${API_SRC}/main.ts` || p === `${API_SRC}/worker.ts`) return 'api-edge';
    if (p.startsWith('apps/web/')) return 'web';
    if (p.startsWith('workers/')) return 'workers';
    return null;
}

export function contextOf(p: string): string | null {
    const match = new RegExp(`^${API_SRC}/contexts/([^/]+)/`).exec(p);
    return match ? match[1] : null;
}

export function contextLayerOf(p: string): { context: string; layer: string } | null {
    const match = new RegExp(`^${API_SRC}/contexts/([^/]+)/([^/]+)(?:/|$)`).exec(p);
    return match ? { context: match[1], layer: match[2] } : null;
}

/**
 * Context controllers (`contexts/<name>/controller/`), matching the exact scope of
 * gate rule `context-controller-no-persistence`. System health/edge controllers in
 * `transport/controllers/` are composition-level probes (e.g. `/readyz` inspecting
 * the store directly) and are intentionally outside this rule's scope.
 */
function isControllerFile(from: string): boolean {
    return contextLayerOf(from)?.layer === 'controller';
}

/** Root npm package of an external specifier (`mongodb/lib/x` -> `mongodb`, `@scope/x/y` -> `@scope/x`). */
export function externalPackageOf(spec: string): string {
    if (spec.startsWith('node:')) return spec;
    const parts = spec.split('/');
    return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** Collect TS/JS/MJS/CJS source files under absolute directory paths (or single files). */
export function collectSourceFiles(paths: readonly string[]): string[] {
    const out: string[] = [];
    const walk = (entryPath: string) => {
        if (!existsSync(entryPath)) return;
        const st = statSync(entryPath);
        if (st.isFile()) {
            if (SOURCE_EXT.test(entryPath)) out.push(entryPath);
            return;
        }
        for (const entry of readdirSync(entryPath, { withFileTypes: true })) {
            const full = join(entryPath, entry.name);
            if (entry.isDirectory()) {
                if (!IGNORED_DIRS.has(entry.name)) walk(full);
            } else if (entry.isFile() && SOURCE_EXT.test(entry.name)) {
                out.push(full);
            }
        }
    };
    for (const p of paths) walk(p);
    return [...new Set(out.map((f) => resolve(f)))].sort();
}

function isStringLiteralLike(node: ts.Node | undefined): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
    return !!node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node));
}

/**
 * Extract module specifiers from a TypeScript/JavaScript source text via AST.
 * Covers static imports, re-exports, dynamic import literals, `require` and
 * `createRequire`-bound identifiers, and `import('...')` type references.
 */
export function extractSpecifiers(source: string, fileName = 'module.ts'): RawImport[] {
    const isJs = /\.(?:mjs|cjs|js|jsx)$/.test(fileName);
    const scriptKind = isJs ? ts.ScriptKind.JS : fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, scriptKind);
    const requireNames = new Set<string>(['require']);
    const out: RawImport[] = [];

    const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
    const push = (spec: string, kind: ImportKind, pos: number, isTypeOnly: boolean, viaCreateRequire = false) => {
        out.push({ specifier: spec, kind, line: lineOf(pos), isTypeOnly, ...(viaCreateRequire ? { viaCreateRequire: true } : {}) });
    };

    // Pass 1: local bindings from `const req = createRequire(...)`.
    const collectRequireBindings = (node: ts.Node) => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            let init: ts.Expression = node.initializer;
            if (ts.isParenthesizedExpression(init)) init = init.expression;
            if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'createRequire') {
                requireNames.add(node.name.text);
            }
        }
        ts.forEachChild(node, collectRequireBindings);
    };
    collectRequireBindings(sf);

    // Pass 2: syntax-node import forms.
    const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && isStringLiteralLike(node.moduleSpecifier)) {
            push(node.moduleSpecifier.text, 'import', node.getStart(sf), Boolean(node.importClause?.isTypeOnly));
            return;
        }
        if (ts.isExportDeclaration(node) && node.moduleSpecifier && isStringLiteralLike(node.moduleSpecifier)) {
            push(node.moduleSpecifier.text, 'export-from', node.getStart(sf), Boolean(node.isTypeOnly));
            return;
        }
        if (ts.isImportTypeNode(node)) {
            if (ts.isLiteralTypeNode(node.argument) && isStringLiteralLike(node.argument.literal)) {
                push(node.argument.literal.text, 'import-type', node.getStart(sf), true);
            }
            return;
        }
        if (ts.isCallExpression(node)) {
            if (node.expression.kind === ts.SyntaxKind.ImportKeyword && isStringLiteralLike(node.arguments[0])) {
                push(node.arguments[0].text, 'dynamic-import', node.getStart(sf), false);
            } else if (ts.isIdentifier(node.expression) && requireNames.has(node.expression.text) && isStringLiteralLike(node.arguments[0])) {
                push(node.arguments[0].text, 'require', node.getStart(sf), false, node.expression.text !== 'require');
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
}

function resolveOnDisk(rootDir: string, fromAbs: string, spec: string): string | null {
    const base = spec.startsWith('@codenavi/')
        ? resolve(rootDir, 'packages', WORKSPACE_ALIAS.exec(spec)![1], WORKSPACE_ALIAS.exec(spec)![2] ?? 'index')
        : resolve(dirname(fromAbs), spec);

    const candidates: string[] = [];
    if (/\.(?:js|mjs|cjs)$/.test(base)) {
        candidates.push(base.replace(/\.js$/, '.ts').replace(/\.mjs$/, '.mts').replace(/\.cjs$/, '.cts'));
    }
    candidates.push(base);
    for (const ext of RESOLVE_EXTENSIONS) candidates.push(base + ext);
    for (const ext of RESOLVE_EXTENSIONS) candidates.push(join(base, `index${ext}`));

    for (const candidate of candidates) {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
            return relativePosix(rootDir, candidate);
        }
    }
    return null;
}

/** Build an import graph for a directory/file set. `rootDir` defaults to repo root. */
export function buildImportGraph(options: {
    paths: readonly string[];
    rootDir?: string;
    include?: (rootRelativeFile: string) => boolean;
}): ImportGraph {
    const rootDir = resolve(options.rootDir ?? REPO_ROOT);
    const files = collectSourceFiles(options.paths)
        .map((abs) => relativePosix(rootDir, abs))
        .filter((rel) => (options.include ? options.include(rel) : true))
        .sort();
    const fileSet = new Set(files);
    const edges: ImportEdge[] = [];
    const adjacency = new Map<string, Set<string>>(files.map((f) => [f, new Set<string>()]));

    for (const from of files) {
        const absFrom = resolve(rootDir, from);
        const source = readFileSync(absFrom, 'utf8');
        for (const item of extractSpecifiers(source, from)) {
            const spec = item.specifier;
            if (spec.startsWith('.') || WORKSPACE_ALIAS.test(spec)) {
                // boundaries.mjs computes stripExt(normalizeRepoPath(resolve(dirname(fromFile), spec))) verbatim.
                const exactBoundaryTo = WORKSPACE_ALIAS.test(spec)
                    ? `packages/${WORKSPACE_ALIAS.exec(spec)![1]}/index`
                    : stripExt(relativePosix(rootDir, resolve(dirname(absFrom), spec)));
                const resolvedFile = resolveOnDisk(rootDir, absFrom, spec);
                const targetFile = resolvedFile ?? exactBoundaryTo;
                edges.push({
                    ...item,
                    from,
                    targetKind: 'internal',
                    targetFile,
                    resolvedOnDisk: resolvedFile !== null,
                    boundaryTo: exactBoundaryTo,
                    externalPackage: null,
                });
                if (resolvedFile && fileSet.has(resolvedFile)) {
                    adjacency.get(from)!.add(resolvedFile);
                }
            } else {
                edges.push({
                    ...item,
                    from,
                    targetKind: 'external',
                    targetFile: null,
                    resolvedOnDisk: false,
                    boundaryTo: null,
                    externalPackage: externalPackageOf(spec),
                });
            }
        }
    }

    return { rootDir, files, edges, adjacency };
}

/** Module-id adjacency (`stripExt` keys and targets) matching `boundaries.mjs` `importsFrom`. */
export function moduleIdAdjacency(graph: ImportGraph): Map<string, Set<string>> {
    const map = new Map<string, Set<string>>(graph.files.map((f) => [stripExt(f), new Set<string>()]));
    for (const e of graph.edges) {
        if (e.targetKind !== 'internal' || !e.boundaryTo) continue;
        const fromId = stripExt(e.from);
        if (!map.has(fromId)) map.set(fromId, new Set());
        map.get(fromId)!.add(e.boundaryTo);
    }
    return map;
}

/**
 * Tarjan's strongly connected components algorithm (iterative to avoid stack limits).
 * Returns only non-trivial SCCs: size > 1, plus self-loops (a node importing itself).
 * Each SCC is sorted, and the outer list is sorted lexicographically.
 */
export function findStronglyConnectedComponents(input: ImportGraph | Map<string, Iterable<string>>): string[][] {
    const adj = new Map<string, string[]>();
    if (input instanceof Map) {
        for (const [node, targets] of input) adj.set(node, [...new Set(targets)].sort());
    } else {
        for (const file of input.files) adj.set(file, [...(input.adjacency.get(file) ?? [])].sort());
        for (const targets of adj.values()) {
            for (const t of targets) if (!adj.has(t)) adj.set(t, []);
        }
    }
    const nodes = [...adj.keys()].sort();

    let nextIndex = 0;
    const indexOf = new Map<string, number>();
    const lowlink = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const result: string[][] = [];

    const strongConnect = (start: string) => {
        // Explicit call frames: [node, childCursor] to stay iterative and deterministic.
        const frames: Array<{ node: string; children: string[]; pos: number }> = [];
        const enter = (v: string) => {
            indexOf.set(v, nextIndex);
            lowlink.set(v, nextIndex);
            nextIndex++;
            stack.push(v);
            onStack.add(v);
            frames.push({ node: v, children: adj.get(v) ?? [], pos: 0 });
        };
        enter(start);
        while (frames.length) {
            const frame = frames[frames.length - 1];
            if (frame.pos < frame.children.length) {
                const w = frame.children[frame.pos++];
                if (!indexOf.has(w)) {
                    enter(w);
                } else if (onStack.has(w)) {
                    lowlink.set(frame.node, Math.min(lowlink.get(frame.node)!, indexOf.get(w)!));
                }
            } else {
                frames.pop();
                const parent = frames[frames.length - 1];
                if (parent) lowlink.set(parent.node, Math.min(lowlink.get(parent.node)!, lowlink.get(frame.node)!));
                if (lowlink.get(frame.node) === indexOf.get(frame.node)) {
                    const scc: string[] = [];
                    let w: string;
                    do {
                        w = stack.pop()!;
                        onStack.delete(w);
                        scc.push(w);
                    } while (w !== frame.node);
                    scc.sort();
                    if (scc.length > 1 || (adj.get(scc[0]) ?? []).includes(scc[0])) {
                        result.push(scc);
                    }
                }
            }
        }
    };

    for (const node of nodes) if (!indexOf.has(node)) strongConnect(node);
    result.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return result;
}

export interface EvaluateOptions {
    rules?: readonly GateRuleShape[];
    exceptions?: readonly GateExceptionShape[];
    /** Include supplemental TC-21 rules (default true). */
    supplemental?: boolean;
}

function exceptionMatches(ex: GateExceptionShape, from: string, to: string, ruleId: string): boolean {
    return ex.from === from && ex.rule === ruleId && (to === ex.to || to.startsWith(`${ex.to}/`));
}

function supplementFor(edge: ImportEdge): Array<{ id: string; describe: string }> {
    if (edge.targetKind === 'external') {
        const pkg = edge.externalPackage ?? '';
        const hits: Array<{ id: string; describe: string }> = [];
        if (isControllerFile(edge.from) && DB_DRIVER_PACKAGES.has(pkg)) {
            hits.push({ id: 'controller-no-db-driver', describe: catalogDescribe('controller-no-db-driver') });
        }
        if (edge.from.startsWith(`${API_SRC}/domain/`)) {
            if (MONGO_DRIVER_PACKAGES.has(pkg)) {
                hits.push({ id: 'domain-no-mongo-driver', describe: catalogDescribe('domain-no-mongo-driver') });
            }
            if (TRANSPORT_PACKAGES.has(pkg)) {
                hits.push({ id: 'domain-no-transport', describe: catalogDescribe('domain-no-transport') });
            }
        }
        return hits;
    }
    const to = edge.boundaryTo ?? '';
    const hits: Array<{ id: string; describe: string }> = [];
    if (isControllerFile(edge.from)) {
        const isRepo = new RegExp(`^${API_SRC}/contexts/[^/]+/repository(?:/|$)`).test(to);
        const isStore = to === `${API_SRC}/platform/store` || to.startsWith(`${API_SRC}/platform/store/`);
        if (isStore) hits.push({ id: 'controller-no-db-driver', describe: catalogDescribe('controller-no-db-driver') });
        if (isRepo) hits.push({ id: 'controller-no-repository-import', describe: catalogDescribe('controller-no-repository-import') });
    }
    if (edge.from.startsWith(`${API_SRC}/domain/`) && layerOf(to) === 'transport') {
        hits.push({ id: 'domain-no-transport', describe: catalogDescribe('domain-no-transport') });
    }
    return hits;
}

function catalogDescribe(id: string): string {
    return ARCH_RULE_CATALOG.find((r) => r.id === id)?.describe ?? id;
}

/**
 * Evaluate gate rules (via their real `check` predicates and `EXCEPTIONS`) plus
 * supplemental TC-21 rules. Legal `domain/bridge.ts` bridge edges produce zero
 * violations (`domain-pure-bridge-ok` allowance).
 */
export function evaluateArchitectureRules(graph: ImportGraph, options: EvaluateOptions = {}): RuleViolation[] {
    const rules = options.rules ?? gateRules;
    const exceptions = options.exceptions ?? gateExceptions;
    const includeSupplemental = options.supplemental ?? true;
    const seen = new Set<string>();
    const out: RuleViolation[] = [];

    const add = (edge: ImportEdge, ruleId: string, origin: 'gate' | 'tc-21-supplement', describe: string) => {
        const to = edge.targetKind === 'external' ? `external:${edge.externalPackage}` : (edge.boundaryTo ?? edge.targetFile ?? '');
        const key = `${ruleId}|${edge.from}|${edge.line}|${edge.specifier}|${to}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({
            ruleId,
            origin,
            from: edge.from,
            to,
            targetFile: edge.targetFile,
            specifier: edge.specifier,
            line: edge.line,
            kind: edge.kind,
            describe,
            message: `${edge.from}:${edge.line} -> ${edge.specifier} [${ruleId}] ${describe}`,
        });
    };

    for (const edge of graph.edges) {
        if (edge.targetKind === 'internal' && edge.boundaryTo !== null) {
            const to = edge.boundaryTo;
            for (const rule of rules) {
                if (!rule.check(edge.from, to)) continue;
                if (exceptions.some((ex) => exceptionMatches(ex, edge.from, to, rule.id))) continue;
                add(edge, rule.id, 'gate', rule.describe);
            }
        }
        if (includeSupplemental) {
            for (const hit of supplementFor(edge)) add(edge, hit.id, 'tc-21-supplement', hit.describe);
        }
    }

    out.sort((a, b) => (a.from !== b.from ? (a.from < b.from ? -1 : 1) : a.line !== b.line ? a.line - b.line : a.ruleId < b.ruleId ? -1 : 1));
    return out;
}

/**
 * Verify `domain-pure-bridge-ok`: the only domain file using `createRequire` is
 * `apps/api/src/domain/bridge.ts`, and every bridge `require` target stays inside
 * `apps/api/src/domain/` and resolves on disk.
 */
export function checkDomainBridgePurity(graph: ImportGraph): {
    ok: boolean;
    bridgeRequireEdges: ImportEdge[];
    problems: string[];
} {
    const problems: string[] = [];
    const bridgeFile = `${API_SRC}/domain/bridge.ts`;
    const bridgeRequireEdges = graph.edges.filter((e) => e.from === bridgeFile && e.kind === 'require');
    for (const e of graph.edges) {
        if (!e.from.startsWith(`${API_SRC}/domain/`)) continue;
        if (e.viaCreateRequire && e.from !== bridgeFile) {
            problems.push(`${e.from}:${e.line} uses createRequire outside domain/bridge.ts`);
        }
        if (e.from === bridgeFile && e.kind === 'require') {
            if (!e.boundaryTo || !e.boundaryTo.startsWith(`${API_SRC}/domain/`) || !e.resolvedOnDisk) {
                problems.push(`${e.from}:${e.line} bridge target ${e.specifier} does not resolve inside ${API_SRC}/domain/`);
            }
        }
    }
    return { ok: problems.length === 0, bridgeRequireEdges, problems };
}

/** Find all `createRequire(...)` call sites (file + line) from source text. */
export function findCreateRequireCalls(source: string, fileName: string): Array<{ file: string; line: number }> {
    const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
    const out: Array<{ file: string; line: number }> = [];
    const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'createRequire') {
            out.push({ file: toPosix(fileName), line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
}
