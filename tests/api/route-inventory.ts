/**
 * Route inventory discovery for the API parity test.
 *
 * The OpenAPI document is hand-written while the HTTP surface is mounted from
 * controller source, so the only durable source of truth is what the
 * controllers actually claim. This helper reads every controller file from
 * disk, resolves the route branches it declares (`path === '...'` literals and
 * `<CONST>.exec(path)` regex tables declared in the same file), and throws
 * loudly on anything it cannot resolve instead of silently skipping it.
 *
 * Discovery covers three surfaces, each walked recursively so a controller
 * that moves into a sub-directory is still found:
 * - `apps/api/src/contexts/<context>/controller/**` (API base path relative)
 * - `apps/api/src/transport/router/api-router.ts` (middleware-served API route)
 * - `apps/api/src/transport/controllers/**` (absolute edge routes)
 *
 * Every method comparison is scanned, and a branch whose path expression is
 * not a literal/regex-table shape (`startsWith`, `match`, inline `.test(path)`)
 * fails with file:line instead of being silently skipped.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { API_BASE_PATH } from '../../apps/api/src/transport/types.ts';

export const REPO_ROOT = resolve(import.meta.dirname, '../..');

export interface DiscoveryOptions {
    /** Directory holding the same relative layout as the repo; defaults to the repo root. */
    root?: string;
}

export type RouteSurface = 'api' | 'edge';

export interface DiscoveredRoute {
    /** Upper-case HTTP method claimed by the branch. */
    method: string;
    /** Absolute path template with `{param}` placeholders for dynamic segments. */
    path: string;
    /** Path template reduced to `:param` per dynamic segment, for comparison. */
    normalized: string;
    /** Stable comparison key: `${method} ${normalized}`. */
    key: string;
    surface: RouteSurface;
    /** Repo-relative source file the branch was read from. */
    source: string;
    /** 1-based line of the branch inside that file. */
    line: number;
    /** True when the branch is unmounted outside `devLocal` (documented 404). */
    devLocalOnly: boolean;
    /** Reason a mounted route is deliberately outside the OpenAPI contract. */
    nonContract?: string;
}

/**
 * Mounted files that intentionally declare no route table. Anything else in a
 * `controller/` directory that yields zero branches fails discovery, so a new
 * controller cannot be added without showing up in the parity test.
 */
const NON_ROUTE_FILES: Record<string, string> = {
    'apps/api/src/contexts/identity/controller/cookie.ts': 'session cookie formatter; no route table',
    'apps/api/src/contexts/identity/controller/identity-controller.ts': 'thin dispatcher composing auth, oidc, and admin-user sub-controllers',
    'apps/api/src/transport/controllers/static-controller.ts': 'static asset/SPA fallback; prefix and regex serving, not an API operation',
};

/**
 * Mounted routes that are not API operations. The root redirect is browser
 * convenience: it has no OpenAPI operation on purpose, and the test asserts
 * that behaviour live instead of pretending it is a contract endpoint.
 */
const NON_CONTRACT_ROUTES: Record<string, string> = {
    // Edge controllers are method-agnostic, so the key carries the wildcard sentinel.
    '* /': 'root redirect to /codenavi; deliberately absent from the API contract',
};

const METHOD_CLAIM = /(?:\bctx\.|\bstate\.)?\bmethod\s*(===|!==)\s*'([A-Z]+)'/g;
const PATH_LITERAL_CLAIM = /(?:\bctx\.)?\bpath\s*(===|!==)\s*'([^']*)'/g;
const PATHNAME_LITERAL_CLAIM = /(?:\bctx\.)?\bpathname\s*(===|!==)\s*'([^']*)'/g;
const REGEX_TABLE_CLAIM = /\b([A-Z][A-Z0-9_]*)\.exec\(\s*path\s*\)/g;

/**
 * Any method comparison is a route decision, even when it is not written as
 * `if (method === 'GET' && path === '...')`. Such a line is scanned and must
 * resolve; it is never silently skipped.
 */
const METHOD_EXPRESSION = /(?:\bctx\.|\bstate\.)?\bmethod\s*(?:===|!==)\s*'[A-Z]+'/;
/**
 * Route-ish path expressions. The supported shapes are literals and regex
 * tables; the rest (`startsWith`, `match`, inline `.test(path)`, ...) are
 * recognised here only so discovery can refuse them loudly.
 */
const PATH_EXPRESSION =
    /(?:\bctx\.)?\bpath\s*(?:===|!==|\.\s*(?:startsWith|endsWith|match|includes|indexOf|search|test|split|slice)\s*\()|(?:\bctx\.)?\bpathname\s*(?:===|!==|\.\s*(?:startsWith|endsWith|match|includes)\s*\()|\.exec\(\s*path\s*\)|\.test\(\s*path\s*\)/;
const UNSUPPORTED_PATH_EXPRESSION = /(?:\bctx\.)?\bpath\s*\.\s*([A-Za-z]+)\s*\(|\.test\(\s*path\s*\)/;

/** `const NAME = /^...$/flags;` — regex tables must live on one line. */
const REGEX_TABLE_DECL = /^\s*const\s+([A-Z][A-Z0-9_]*)\s*=\s*\/(.*)\/([dgimsuy]*)\s*;/;
/** A dynamic segment must be one whole capture group, never mixed literal text. */
const WHOLE_CAPTURE_SEGMENT = /^\((?:\?:)?[^()]+\)(?:\+|\*|\?)?$/;

interface BranchClaim {
    method: string;
    positive: boolean;
    paths: Array<{ kind: 'literal' | 'regex' | 'pathname'; value: string }>;
}

/** Normalize a path template so `{pid}`, `:pid`, and `{param}` compare equal. */
export function normalizePathTemplate(path: string): string {
    const segments = path.split('/');
    const normalized = segments.map((segment) => {
        if (!segment) return '';
        if (segment.startsWith(':')) return ':param';
        if (segment.startsWith('{') && segment.endsWith('}')) return ':param';
        return segment;
    });
    return normalized.join('/');
}

export function routeKey(method: string, path: string): string {
    return `${method.toUpperCase()} ${normalizePathTemplate(path)}`;
}

function repoRelative(file: string, root: string): string {
    return relative(root, file).split('\\').join('/');
}

/**
 * Every controller directory is walked recursively, so a controller that
 * moves into a sub-directory is still discovered instead of silently
 * disappearing from the inventory.
 */
function listTsFiles(dir: string): string[] {
    const entries = readdirSync(dir, { withFileTypes: true });
    return entries.flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return listTsFiles(full);
        if (!entry.isFile()) return [];
        if (!entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) return [];
        return [full];
    });
}

function collectControllerFiles(root: string): Array<{ file: string; surface: RouteSurface }> {
    const contextsDir = resolve(root, 'apps/api/src/contexts');
    if (!existsSync(contextsDir)) throw new Error(`Route inventory: missing contexts directory ${contextsDir}`);
    const files: Array<{ file: string; surface: RouteSurface }> = [];
    for (const entry of readdirSync(contextsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const controllerDir = join(contextsDir, entry.name, 'controller');
        if (!existsSync(controllerDir)) continue;
        for (const file of listTsFiles(controllerDir)) {
            files.push({ file, surface: 'api' });
        }
    }
    const transportDir = resolve(root, 'apps/api/src/transport/controllers');
    if (!existsSync(transportDir)) throw new Error(`Route inventory: missing edge controllers directory ${transportDir}`);
    for (const file of listTsFiles(transportDir)) {
        files.push({ file, surface: 'edge' });
    }
    // The OpenAPI document itself is served by router middleware, not by a
    // context controller, so it has to be read from its own declaration site.
    const routerFile = resolve(root, 'apps/api/src/transport/router/api-router.ts');
    if (!existsSync(routerFile)) throw new Error(`Route inventory: missing API router ${routerFile}`);
    files.push({ file: routerFile, surface: 'api' });
    return files;
}

function unescapeStaticSegment(segment: string, where: string): string {
    const literal = segment.replace(/\\(.)/g, '$1');
    if (/[.^$*+?()[\]{}|\\]/.test(literal)) {
        throw new Error(`Route inventory: unresolvable literal path segment '${segment}' at ${where}`);
    }
    return literal;
}

/**
 * Split a regex path body on separation slashes only. A raw slash inside a
 * character class (`[^/]`) or a capture group is regex syntax, not a path
 * separator, so a plain `split('/')` would mis-read every dynamic segment.
 */
function splitPathSegments(body: string, where: string): string[] {
    const segments: string[] = [];
    let current = '';
    let depth = 0;
    let inClass = false;
    let escaped = false;
    for (const char of body) {
        if (escaped) {
            current += char;
            escaped = false;
            continue;
        }
        if (char === '\\') {
            current += char;
            escaped = true;
            continue;
        }
        if (inClass) {
            current += char;
            if (char === ']') inClass = false;
            continue;
        }
        if (char === '[') {
            inClass = true;
            current += char;
            continue;
        }
        if (char === '(') {
            depth += 1;
            current += char;
            continue;
        }
        if (char === ')') {
            depth -= 1;
            current += char;
            continue;
        }
        if (char === '/' && depth === 0) {
            segments.push(current);
            current = '';
            continue;
        }
        current += char;
    }
    if (escaped || inClass || depth !== 0) {
        throw new Error(`Route inventory: unbalanced regex table path at ${where}`);
    }
    segments.push(current);
    return segments;
}

function segmentIsDynamic(segment: string, where: string): boolean {
    if (!segment.includes('(')) return false;
    if (!WHOLE_CAPTURE_SEGMENT.test(segment)) {
        throw new Error(
            `Route inventory: dynamic path segment '${segment}' is not a single whole capture group at ${where}`,
        );
    }
    return true;
}

/** Convert an anchored regex table source into an absolute `{param}` template. */
function regexTableToTemplate(source: string, where: string): string {
    if (!source.startsWith('^') || !source.endsWith('$')) {
        throw new Error(`Route inventory: regex table must be anchored with ^ and $ at ${where}`);
    }
    const body = source.slice(1, -1).replace(/\\\//g, '/');
    const segments = splitPathSegments(body, where);
    if (segments[0] !== '') {
        throw new Error(`Route inventory: regex table must start with a path separator at ${where}`);
    }
    for (let index = 1; index < segments.length; index += 1) {
        const segment = segments[index];
        segments[index] = segmentIsDynamic(segment, where) ? '{param}' : unescapeStaticSegment(segment, where);
    }
    return segments.join('/');
}

/** Read `const NAME = /.../;` tables declared in the same file as the branches. */
function collectRegexTables(lines: string[], where: string): Map<string, string> {
    const tables = new Map<string, string>();
    for (let index = 0; index < lines.length; index += 1) {
        const match = REGEX_TABLE_DECL.exec(lines[index]);
        if (match) tables.set(match[1], match[2]);
    }
    if (!tables.size) {
        for (const line of lines) {
            if (/=\s*\/\^\\\//.test(line) && !REGEX_TABLE_DECL.test(line)) {
                throw new Error(
                    `Route inventory: a regex table at ${where} is not a single-line const declaration; ` +
                        'convert it to `const NAME = /^...$/;` so discovery can resolve it',
                );
            }
        }
    }
    return tables;
}

function collectClaims(
    line: string,
    where: string,
): { methods: Array<{ value: string; positive: boolean }>; paths: Array<{ kind: 'literal' | 'regex' | 'pathname'; value: string; positive: boolean }> } {
    const methods: Array<{ value: string; positive: boolean }> = [];
    const paths: Array<{ kind: 'literal' | 'regex' | 'pathname'; value: string; positive: boolean }> = [];

    METHOD_CLAIM.lastIndex = 0;
    for (let match = METHOD_CLAIM.exec(line); match; match = METHOD_CLAIM.exec(line)) {
        methods.push({ value: match[2], positive: match[1] === '===' });
    }
    PATH_LITERAL_CLAIM.lastIndex = 0;
    for (let match = PATH_LITERAL_CLAIM.exec(line); match; match = PATH_LITERAL_CLAIM.exec(line)) {
        paths.push({ kind: 'literal', value: match[2], positive: match[1] === '===' });
    }
    PATHNAME_LITERAL_CLAIM.lastIndex = 0;
    for (let match = PATHNAME_LITERAL_CLAIM.exec(line); match; match = PATHNAME_LITERAL_CLAIM.exec(line)) {
        paths.push({ kind: 'pathname', value: match[2], positive: match[1] === '===' });
    }
    REGEX_TABLE_CLAIM.lastIndex = 0;
    for (let match = REGEX_TABLE_CLAIM.exec(line); match; match = REGEX_TABLE_CLAIM.exec(line)) {
        paths.push({ kind: 'regex', value: match[1], positive: true });
    }

    if (!methods.length && !paths.length) return { methods, paths };
    if (methods.length > 1) {
        throw new Error(
            `Route inventory: branch at ${where} claims more than one HTTP method (${line.trim()})`,
        );
    }
    if (!paths.length) {
        const unsupported = UNSUPPORTED_PATH_EXPRESSION.exec(line);
        throw new Error(
            `Route inventory: branch at ${where} ` +
                (unsupported
                    ? `uses an unsupported path expression '${unsupported[0]}'\n`
                    : 'claims a method but no path\n') +
                "  supported forms are: path/pathname === '...' (or !==) and a <CONST>.exec(path) regex table declared in the same file\n" +
                `  ${line.trim()}`,
        );
    }
    return { methods, paths };
}

function assertClaimShape(claims: ReturnType<typeof collectClaims>, where: string, line: string) {
    const method = claims.methods[0];
    const literals = claims.paths.filter((claim) => claim.kind !== 'regex');
    const regexes = claims.paths.filter((claim) => claim.kind === 'regex');
    if (method.positive) {
        const negated = claims.paths.filter((claim) => !claim.positive);
        if (negated.length) {
            throw new Error(
                `Route inventory: branch at ${where} mixes a positive method with a negated path (${line.trim()})`,
            );
        }
        return;
    }
    // Negated method (`if (ctx.method !== 'GET' || ctx.path !== '/x') return false;`)
    // is only resolvable when every path claim is the matching negative literal.
    if (regexes.length) {
        throw new Error(
            `Route inventory: inverted guard at ${where} matches a regex table; split it into a positive branch (${line.trim()})`,
        );
    }
    const positive = literals.filter((claim) => claim.positive);
    if (positive.length) {
        throw new Error(
            `Route inventory: inverted guard at ${where} mixes a negated method with a positive path (${line.trim()})`,
        );
    }
}

/**
 * A branch body is dev-local gated when it rejects the request with
 * `ROUTE_NOT_FOUND` while `ctx.devLocal` is false. The document declares that
 * 404 explicitly, so the live probe runs on a dev-local instance instead.
 */
function blockFailsClosedWithoutDevLocal(lines: string[], branchIndex: number): boolean {
    const branchIndent = lines[branchIndex].length - lines[branchIndex].trimStart().length;
    for (let index = branchIndex + 1; index < lines.length; index += 1) {
        const line = lines[index];
        const trimmed = line.trim();
        const indent = line.length - line.trimStart().length;
        if (trimmed.startsWith('return') && indent <= branchIndent) return false;
        if (trimmed.startsWith('if (') && indent <= branchIndent) return false;
        if (/!ctx\.devLocal/.test(trimmed) && /ROUTE_NOT_FOUND/.test(trimmed)) {
            const window = lines.slice(index, Math.min(lines.length, index + 4)).join('\n');
            if (/ROUTE_NOT_FOUND/.test(window)) return true;
        }
    }
    return false;
}

/**
 * Lines that decide routing. A method comparison counts wherever it appears
 * (a ternary route decision must resolve or fail). A path-only expression only
 * counts inside `if (`; elsewhere it is ordinary code such as
 * `const purpose = path === '/runs' ? 'run' : 'submit'`.
 */
function routeLineIndices(lines: string[]): number[] {
    const indices: number[] = [];
    for (let index = 0; index < lines.length; index += 1) {
        const trimmed = lines[index].trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
        const hasMethod = METHOD_EXPRESSION.test(trimmed);
        const hasPath = PATH_EXPRESSION.test(trimmed);
        if (hasMethod || (trimmed.startsWith('if (') && hasPath)) indices.push(index);
    }
    return indices;
}

function parseControllerFile(file: string, surface: RouteSurface, root: string): DiscoveredRoute[] {
    const relativePath = repoRelative(file, root);
    const text = readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);
    const tables = collectRegexTables(lines, relativePath);
    const routes: DiscoveredRoute[] = [];

    for (const index of routeLineIndices(lines)) {
        const where = `${relativePath}:${index + 1}`;
        const line = lines[index];
        const claims = collectClaims(line, where);
        let method: string;
        if (claims.methods.length) {
            assertClaimShape(claims, where, line);
            method = claims.methods[0].value;
        } else {
            // Edge controllers receive every method; a `pathname === '...'`
            // branch serves GET and POST alike. The inventory records that as
            // the explicit `*` sentinel instead of guessing GET, and the
            // parity test refuses `*` on the API surface where a method is
            // always declared.
            if (surface !== 'edge') {
                throw new Error(
                    `Route inventory: API branch at ${where} declares no HTTP method and cannot be resolved (${line.trim()})`,
                );
            }
            const negated = claims.paths.filter((claim) => !claim.positive);
            if (negated.length) {
                throw new Error(
                    `Route inventory: edge branch at ${where} negates its path and cannot be resolved (${line.trim()})`,
                );
            }
            method = '*';
        }
        const devLocalOnly = blockFailsClosedWithoutDevLocal(lines, index);
        for (const claim of claims.paths) {
            let template: string;
            if (claim.kind === 'regex') {
                const source = tables.get(claim.value);
                if (!source) {
                    throw new Error(
                        `Route inventory: branch at ${where} uses regex table ${claim.value}, ` +
                            'which is not declared in the same file',
                    );
                }
                template = regexTableToTemplate(source, `${where} (${claim.value})`);
            } else {
                template = claim.value;
                if (!template.startsWith('/')) {
                    throw new Error(`Route inventory: path literal '${template}' at ${where} must start with '/'`);
                }
            }
            const absolutePath = surface === 'edge' ? template : `${API_BASE_PATH}${template === '/' ? '' : template}`;
            const key = routeKey(method, absolutePath);
            routes.push({
                method,
                path: absolutePath,
                normalized: normalizePathTemplate(absolutePath),
                key,
                surface,
                source: relativePath,
                line: index + 1,
                devLocalOnly,
                ...(NON_CONTRACT_ROUTES[key] ? { nonContract: NON_CONTRACT_ROUTES[key] } : {}),
            });
        }
    }
    return routes;
}

/**
 * Discover every mounted route branch across API contexts, the router, and
 * edge controllers. `root` exists so a synthetic controller tree can prove
 * the discovery rules without touching the real source.
 */
export function discoverRouteInventory(options: DiscoveryOptions = {}): DiscoveredRoute[] {
    const root = options.root ? resolve(options.root) : REPO_ROOT;
    const files = collectControllerFiles(root);
    const inventory: DiscoveredRoute[] = [];
    for (const { file, surface } of files) {
        const relativePath = repoRelative(file, root);
        const routes = parseControllerFile(file, surface, root);
        if (!routes.length) {
            if (NON_ROUTE_FILES[relativePath]) continue;
            throw new Error(
                `Route inventory: ${relativePath} declares no resolvable route branch and is not an ` +
                    'acknowledged non-route file. Add the branch pattern to the discovery helper or list ' +
                    'the file in NON_ROUTE_FILES with a reason.',
            );
        }
        inventory.push(...routes);
    }
    const seen = new Map<string, DiscoveredRoute>();
    for (const route of inventory) {
        const previous = seen.get(route.key);
        if (previous) {
            throw new Error(
                `Route inventory: duplicate route ${route.key} claimed twice: ` +
                    `${previous.source}:${previous.line} and ${route.source}:${route.line}`,
            );
        }
        seen.set(route.key, route);
    }
    return inventory;
}

/** Substitute every template parameter for a harmless numeric sentinel. */
export function toProbePath(path: string): string {
    return path.replace(/\{[^}]+\}/g, '999999');
}
