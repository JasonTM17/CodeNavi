#!/usr/bin/env node
// Mechanical enforcement of the modular-monolith boundaries in
// docs/adr/0009-modular-monolith-service-boundaries.md. Every rule below is a
// precondition for lifting one directory into its own deployable service, so a
// violation is not style: it is a future extraction that silently becomes a
// rewrite. Run standalone with `node infra/scripts/gates/boundaries.mjs`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
const IGNORED_DIRS = new Set(['node_modules', '.venv', '__pycache__', '.cache', 'dist', 'build', '.git', 'coverage']);
const SOURCE_EXT = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const SPECIFIER = /(?:^|[\s;])(?:import|export)\b[\s\S]{0,400}?from\s*['"]([^'"]+)['"]|(?:^|[\s;])import\s*['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)|import\(\s*['"]([^'"]+)['"]\s*\)/g;

// `@codenavi/<name>` is the workspace alias for `packages/<name>`.
const WORKSPACE_ALIAS = /^@codenavi\/([^/]+)/;

function walk(dir) {
    let entries;
    try {
        entries = readdirSync(dir, { withFileTypes: true });
    } catch {
        return [];
    }
    return entries.flatMap((entry) => {
        const full = dir + sep + entry.name;
        if (entry.isDirectory()) return IGNORED_DIRS.has(entry.name) ? [] : walk(full);
        return SOURCE_EXT.test(entry.name) ? [full] : [];
    });
}

function toPosix(p) {
    return p.split(sep).join('/');
}

function normalizeRepoPath(abs, rootDir = root) {
    return toPosix(relative(rootDir, abs)).replace(/^\.\//, '');
}

// Strip the extension TypeScript/bundlers would resolve to a module.
function stripExt(p) {
    return p.replace(/\.(ts|tsx|mts|cts|js|mjs|cjs|json)$/, '');
}

function resolveSpecifier(fromFile, spec, rootDir = root) {
    const alias = WORKSPACE_ALIAS.exec(spec);
    if (alias) return `packages/${alias[1]}/index`;
    if (!spec.startsWith('.')) return null;
    return stripExt(normalizeRepoPath(resolve(dirname(fromFile), spec), rootDir));
}

function specifiers(source) {
    const out = [];
    for (const match of source.matchAll(SPECIFIER)) {
        const spec = match[1] ?? match[2] ?? match[3] ?? match[4];
        if (spec && !spec.startsWith('node:')) out.push({ spec, index: (match.index ?? 0) + match[0].lastIndexOf(spec) });
    }
    return out;
}

const SRC = 'apps/api/src';

// A layer is a directory family whose members share one dependency contract.
// `scope: 'api'` marks the frozen legacy monolith (apps/api/src); every such
// rule is only evaluated while that source tree exists, so Phase 6 can delete
// apps/api/ without rewriting this gate. Web/packages/workers/content rules are
// scope 'workspace' and stay mandatory in both modes.
const LAYERS = [
    { name: 'domain', scope: 'api', test: (p) => p.startsWith(`${SRC}/domain/`) },
    { name: 'packages', scope: 'workspace', test: (p) => p.startsWith('packages/') },
    { name: 'platform', scope: 'api', test: (p) => p.startsWith(`${SRC}/platform/`) },
    { name: 'executors', scope: 'api', test: (p) => p.startsWith(`${SRC}/executors/`) },
    { name: 'transport', scope: 'api', test: (p) => p.startsWith(`${SRC}/transport/`) },
    { name: 'bootstrap', scope: 'api', test: (p) => p.startsWith(`${SRC}/bootstrap/`) },
    { name: 'application', scope: 'api', test: (p) => p.startsWith(`${SRC}/application/`) },
    { name: 'contexts', scope: 'api', test: (p) => p.startsWith(`${SRC}/contexts/`) },
    { name: 'api-edge', scope: 'api', test: (p) => p === `${SRC}/app.ts` || p === `${SRC}/main.ts` || p === `${SRC}/worker.ts` },
    { name: 'web', scope: 'workspace', test: (p) => p.startsWith('apps/web/') },
    { name: 'workers', scope: 'workspace', test: (p) => p.startsWith('workers/') },
];

/** True only while the frozen Node monolith still exists on disk (Phase 6 removes it). */
export function apiSourcePresent(rootDir = root) {
    return existsSync(resolve(rootDir, SRC));
}

function layerOf(p) {
    return LAYERS.find((layer) => layer.test(p))?.name ?? null;
}

function contextOf(p) {
    const match = new RegExp(`^${SRC}/contexts/([^/]+)/`).exec(p);
    return match ? match[1] : null;
}

function contextLayerOf(p) {
    const match = /^apps\/api\/src\/contexts\/([^/]+)\/([^/]+)(?:\/|$)/.exec(p);
    return match ? { context: match[1], layer: match[2] } : null;
}

function webFeatureOf(p) {
    const match = /^apps\/web\/src\/features\/([^/]+)\//.exec(p);
    return match ? match[1] : null;
}

const EXECUTOR_ROOT = 'apps/api/src/executors/';

function executorTrackOf(p) {
    const facade = /^apps\/api\/src\/executors\/([^/]+)-executor(?:\.[a-z]+)?$/.exec(p);
    if (facade) return facade[1];
    const track = /^apps\/api\/src\/executors\/([^/]+)\//.exec(p);
    return track ? track[1] : null;
}

// Each rule names the extraction it protects, so a failure explains itself.
// Deliberately absent: transport/ may type the composition root. It is the HTTP
// edge of this one deployable process, same tier as app.ts, and the facade is the
// seam a lifted service replaces. The rule that does matter — contexts never see
// the facade, and transport never names a concrete context — is enforced below.
const RULES = [
    {
        id: 'domain-pure',
        describe: 'domain/ holds pure rules: no I/O and no collaborator from another API layer',
        check: (from, to) => layerOf(from) === 'domain' && to.startsWith(SRC) && !to.startsWith(`${SRC}/domain/`),
    },
    {
        id: 'platform-leaf',
        describe: 'platform/ is the shared kernel: it may not depend on a context or on composition',
        check: (from, to) => layerOf(from) === 'platform' && ['contexts', 'application', 'transport', 'executors', 'bootstrap'].includes(layerOf(to)),
    },
    {
        id: 'context-no-siblings',
        describe: 'contexts must not import each other — cross-context calls go through the composition root',
        check: (from, to) => {
            const own = contextOf(from);
            const other = contextOf(to);
            return own !== null && other !== null && own !== other;
        },
    },
    {
        id: 'context-no-composition',
        describe: 'contexts may not import the composition root (application/, bootstrap/)',
        check: (from, to) => contextOf(from) !== null && ['application', 'bootstrap'].includes(layerOf(to)),
    },
    {
        id: 'context-dto-pure',
        describe: 'context dto/ maps requests/responses and may not import service/, repository/, controller/ or the context HTTP facade',
        check: (from, to) => {
            const own = contextLayerOf(from);
            const target = contextLayerOf(to);
            return own?.layer === 'dto' && target?.context === own.context && ['service', 'repository', 'controller', 'http'].includes(target.layer);
        },
    },
    {
        id: 'context-controller-no-persistence',
        describe: 'context controllers call services: they may not import repository/ layers or the platform store',
        check: (from, to) => {
            const own = contextLayerOf(from);
            if (own?.layer !== 'controller') return false;
            const target = contextLayerOf(to);
            const sameRepository = target?.context === own.context && target?.layer === 'repository';
            return sameRepository || to === `${SRC}/platform/store` || to.startsWith(`${SRC}/platform/store/`);
        },
    },
    {
        id: 'context-service-no-edge',
        describe: 'context services hold use cases and may not import controller/ or the context HTTP facade',
        check: (from, to) => {
            const own = contextLayerOf(from);
            const target = contextLayerOf(to);
            return own?.layer === 'service' && target?.context === own.context && ['controller', 'http'].includes(target.layer);
        },
    },
    {
        id: 'context-repository-no-use-case',
        describe: 'context repositories persist state and may not import service/, controller/ or the context HTTP facade',
        check: (from, to) => {
            const own = contextLayerOf(from);
            const target = contextLayerOf(to);
            return own?.layer === 'repository' && target?.context === own.context && ['service', 'controller', 'http'].includes(target.layer);
        },
    },
    {
        id: 'transport-via-http',
        describe: 'only contexts/<name>/http.ts or controller/ may import the transport contract',
        check: (from, to) => contextOf(from) !== null && layerOf(to) === 'transport' && !(/\/http\.[a-z]+$/.test(from) || /\/controller\//.test(from)),
    },
    {
        id: 'executor-no-facade',
        describe: 'executors register through a port: no import of application/, contexts/ or bootstrap/',
        check: (from, to) => layerOf(from) === 'executors' && ['application', 'contexts', 'bootstrap'].includes(layerOf(to)),
    },
    {
        id: 'executor-track-isolated',
        describe:
            'executor tracks are isolated adapters: a track imports no other track\'s files or compatibility facade, only platform/ shared code',
        check: (from, to) => {
            const fromTrack = executorTrackOf(from);
            if (!fromTrack) return false;
            // Anything else under executors/ must resolve to the same track or facade;
            // root files without a track (including shared helpers) are off-limits too.
            if (!to.startsWith(EXECUTOR_ROOT)) return false;
            const toTrack = executorTrackOf(to);
            return toTrack !== fromTrack;
        },
    },
    {
        id: 'transport-no-context',
        describe: 'transport/ defines the per-request contract without naming a concrete context',
        check: (from, to) => layerOf(from) === 'transport' && ['contexts', 'bootstrap'].includes(layerOf(to)),
    },
    // The judging tier is the first service actually lifted out of this monolith, so its edge
    // file is held to a stricter contract than app.ts: an HTTP import there is the seam leaking.
    {
        id: 'worker-headless',
        describe: 'apps/api/src/worker.ts composes without HTTP: no transport, no context, no web edge',
        check: (from, to) => from === `${SRC}/worker.ts` && (layerOf(to) === 'transport' || to === `${SRC}/app.ts` || to === `${SRC}/main.ts` || contextOf(to) !== null),
    },
    {
        id: 'bootstrap-no-transport',
        describe: 'bootstrap/ wiring is shared with the headless judging tier, so it may not import transport/',
        check: (from, to) => layerOf(from) === 'bootstrap' && layerOf(to) === 'transport',
    },
    {
        id: 'packages-no-apps',
        describe: 'shared libraries never depend on a deployable unit',
        check: (from, to) => (layerOf(from) === 'packages' || from.startsWith('packages/')) && (to.startsWith('apps/') || to.startsWith('workers/')),
    },
    {
        id: 'workers-leaf',
        describe: 'workers are isolated execution boundaries, not API consumers',
        check: (from, to) => layerOf(from) === 'workers' && to.startsWith('apps/'),
    },
    {
        id: 'web-http-only',
        describe: 'apps/web talks to the API over HTTP, never by importing server source',
        check: (from, to) => layerOf(from) === 'web' && to.startsWith(SRC),
    },
    // The browser app is split into the same bounded contexts as the API, so the
    // same rules apply: a feature is a future micro-frontend, not a peer of its
    // neighbours, and core/ + components/ are its shared kernel.
    {
        id: 'web-feature-no-siblings',
        describe: 'apps/web features must not import each other — mirror of the API context rule',
        check: (from, to) => {
            const own = webFeatureOf(from);
            const other = webFeatureOf(to);
            return own !== null && other !== null && own !== other;
        },
    },
    {
        id: 'web-shared-leaf',
        describe: 'apps/web core/ and components/ are shared UI: they may not reach into a feature',
        check: (from, to) => /^apps\/web\/src\/(core|components)\//.test(from) && webFeatureOf(to) !== null,
    },
    {
        id: 'web-domain-leaf',
        describe: 'apps/web domain/ holds pure client rules: no DOM, no feature, no fetch',
        check: (from, to) =>
            /^apps\/web\/src\/domain\//.test(from) && (webFeatureOf(to) !== null || /^apps\/web\/src\/components\//.test(to)),
    },
    {
        id: 'content-no-runtime-import',
        describe: 'content/ is data: applications, packages and workers read it as files, never by importing authoring modules',
        check: (from, to) =>
            (from.startsWith('apps/') || from.startsWith('packages/') || from.startsWith('workers/')) && to.startsWith('content/'),
    },
];

// Every entry is a boundary that is knowingly not enforced yet, with the reason
// and what would remove it. An exception that no longer matches a real edge is
// reported as stale, so this list can only shrink. The practice Pattern renderer
// now lives in shared components, so the inventory is intentionally empty.
const EXCEPTIONS = [];

/**
 * Rules that only mean something while the frozen apps/api/src monolith exists.
 * Phase 6 deletes it, so the gate drops exactly these checks and keeps the
 * workspace rules (web, packages, workers, content) mandatory in both modes.
 */
const API_RULE_IDS = new Set([
    'domain-pure',
    'platform-leaf',
    'context-no-siblings',
    'context-no-composition',
    'context-dto-pure',
    'context-controller-no-persistence',
    'context-service-no-edge',
    'context-repository-no-use-case',
    'transport-via-http',
    'executor-no-facade',
    'executor-track-isolated',
    'transport-no-context',
    'worker-headless',
    'bootstrap-no-transport',
    'web-http-only',
]);

/** Rules the gate enforces for the current tree state. */
export function activeRules(apiPresent) {
    return apiPresent ? RULES : RULES.filter((rule) => !API_RULE_IDS.has(rule.id));
}

function exceptionFor(from, to, ruleId) {
    return EXCEPTIONS.find((ex) => ex.from === from && ex.rule === ruleId && (to === ex.to || to.startsWith(`${ex.to}/`)));
}

// The entrypoints a deployable tier actually starts from. Everything under apps/api/src is expected to
// be reachable from one of them; a module only tests can reach is extraction debt, because lifting its
// directory would carry a phantom owner of collections and contracts no running process ever touches.
const ENTRYPOINTS = ['app.ts', 'main.ts', 'worker.ts'].map((f) => `${SRC}/${f}`);

// Known debt, named. Each entry states why the module is still in the tree and what removes it, and the
// gate fails in three directions: a new unreachable module, an entry that stops being unreachable, and an
// entry that skips either field. The list is empty on purpose. The four pre-standalone contest modules
// (contest-service, project, routes, types) that used to be here are gone: their projection and route
// properties were ported onto the wired path in tests/api/contest-projection.test.ts, and the duplicate
// `codenavi.contest_registrations` collection they opened has no writer left in the tree.
const ORPHANS = [];

/** Rules an edge (both repo-relative, extension-stripped) breaks, in declaration order. */
export function violationsFor(from, to) {
    return RULES.filter((rule) => rule.check(from, to)).map((rule) => rule.id);
}

/**
 * Import-graph invariant: a cycle makes extraction/ownership reasoning unreliable because neither
 * module can be lifted without the other. Reports each distinct cycle once, deterministically.
 */
export function cycleFindings(importsFrom) {
    const visited = new Set();
    const active = new Set();
    const stack = [];
    const reported = new Set();
    const failures = [];
    const visit = (node) => {
        if (active.has(node)) {
            const start = stack.indexOf(node);
            const cycle = [...stack.slice(start), node];
            const key = [...cycle].sort().join('|');
            if (!reported.has(key)) {
                reported.add(key);
                failures.push(`${cycle.join(' -> ')} [import-cycle] import cycles are forbidden; extract the shared seam or invert the dependency`);
            }
            return;
        }
        if (visited.has(node)) return;
        visited.add(node);
        active.add(node);
        stack.push(node);
        for (const next of [...(importsFrom.get(node) ?? [])].sort()) visit(next);
        stack.pop();
        active.delete(node);
    };
    for (const node of [...importsFrom.keys()].sort()) visit(node);
    return { failures, cycles: reported.size };
}

export { RULES, EXCEPTIONS, ORPHANS, ENTRYPOINTS, DATA_OWNERSHIP, INVENTORY_DOC, RULE_DOC };

/**
 * One collection, one owning context. This is the datastore half of extraction: the day a context becomes
 * a service it needs its own database, and that move is only mechanical if every collection it opens is
 * already exclusive to it. `lineage` marks the names inherited from the native Hydro record/task/problem
 * shapes, kept as a compatibility lineage rather than renamed.
 *
 * platform/store.ts (a facade over platform/store/*.ts) also names collections: those are the store's
 * own query internals (the catalog aggregation, the memory-store mirror of Mongo semantics), not a
 * context opening a datastore, so they are out of scope here on purpose.
 */
const DATA_OWNERSHIP = [
    { collection: 'problems', owner: 'catalog', lineage: true },
    { collection: 'bookmarks', owner: 'catalog', lineage: true },
    { collection: 'codenavi.revisions', owner: 'authoring' },
    { collection: 'codenavi.publications', owner: 'authoring' },
    { collection: 'codenavi.audit', owner: 'audit' },
    { collection: 'codenavi.auth.users', owner: 'identity' },
    { collection: 'codenavi.auth.sessions', owner: 'identity' },
    { collection: 'codenavi.auth.counters', owner: 'identity' },
    { collection: 'codenavi.auth.resets', owner: 'identity' },
    { collection: 'codenavi.auth.emailtokens', owner: 'identity' },
    { collection: 'codenavi.auth.externals', owner: 'identity' },
    { collection: 'codenavi.auth.oidcstates', owner: 'identity' },
    { collection: 'codenavi.game.runs', owner: 'game' },
    { collection: 'codenavi.game.hintunlocks', owner: 'game' },
    { collection: 'codenavi.contests', owner: 'contest' },
    { collection: 'codenavi.contest.registrations', owner: 'contest' },
    { collection: 'codenavi.contest.clarifications', owner: 'contest' },
    { collection: 'tasks', owner: 'judging', lineage: true },
    { collection: 'codenavi.executor.capabilities', owner: 'judging' },
    { collection: 'records', owner: 'submission', lineage: true },
    { collection: 'record.histories', owner: 'submission', lineage: true },
    { collection: 'codenavi.operations', owner: 'submission' },
    { collection: 'codenavi.admission.locks', owner: 'submission' },
    { collection: 'codenavi.user.profiles', owner: 'leaderboard' },
];

const COLLECTION_LITERAL = /\.collection\(\s*['"]([^'"]+)['"]/g;

/**
 * Findings for the collection-ownership inventory: an undeclared collection, a collection a second context
 * starts opening, and a declared owner that no longer opens it are all failures. Pure over the collected
 * map, so the gate can be proven to fire without sharing a datastore between two contexts for real.
 */
export function dataOwnershipFindings({ opens, inventory = DATA_OWNERSHIP }) {
    const declared = new Map(inventory.map((e) => [e.collection, e.owner]));
    const failures = [];
    for (const [collection, owners] of [...opens.entries()].sort()) {
        const owner = declared.get(collection);
        if (owner === undefined) {
            failures.push(
                `contexts/${[...owners].join(', ')} opens ${collection} [undeclared-collection] the datastore footprint of a ` +
                    'context is its future service boundary — add it to DATA_OWNERSHIP with the owning context',
            );
            continue;
        }
        if (!owners.has(owner)) {
            failures.push(
                `${collection} [foreign-collection] owned by ${owner} but opened only by ${[...owners].join(', ')}; ` +
                    'move the declaration or, better, the writes behind a port call',
            );
        } else if (owners.size > 1) {
            const others = [...owners].filter((o) => o !== owner).join(', ');
            failures.push(
                `${collection} [shared-collection] ${owner} shares this datastore with ${others}; a second writer is the ` +
                    'extraction blocker this gate exists to catch — read through a port instead',
            );
        }
    }
    for (const entry of inventory) {
        if (!opens.has(entry.collection)) {
            failures.push(`${entry.collection} [stale-ownership] declared as owned by ${entry.owner} but no context opens it any more`);
        }
    }
    return { failures, collections: inventory.length };
}

const INVENTORY_DOC = 'docs/audit/database-inventory.md';
const INVENTORY_HEADING = '## Authoritative collections';
const INVENTORY_ROW = /^\|\s*`([^`]+)`\s*\|\s*`?([a-z]+)`?\s*\|/;

/**
 * The published datastore map must be the same map the gate enforces. Two lists describing one set of
 * collections is exactly how the contest directory grew a second registrations table next to the live one,
 * so every row of `docs/audit/database-inventory.md` is compared against DATA_OWNERSHIP by name and owner.
 * Pure over the markdown, so both directions of the rule are provable without editing a doc from a test.
 */
export function ownershipDocFindings({ markdown, inventory = DATA_OWNERSHIP, docPath = INVENTORY_DOC }) {
    const at = markdown.indexOf(INVENTORY_HEADING);
    if (at === -1) {
        return {
            failures: [
                `${docPath} [missing-inventory] no "${INVENTORY_HEADING}" table to compare against DATA_OWNERSHIP; ` +
                    'the extraction migration lists are published there, not only in code',
            ],
            documented: 0,
        };
    }
    const rest = markdown.slice(at + INVENTORY_HEADING.length);
    const section = rest.slice(0, rest.search(/^## /m) === -1 ? rest.length : rest.search(/^## /m));
    const documented = new Map();
    const failures = [];
    for (const line of section.split('\n')) {
        const match = INVENTORY_ROW.exec(line);
        if (!match) continue;
        if (documented.has(match[1])) {
            failures.push(`${match[1]} [duplicate-doc-row] listed twice in ${docPath}; the table is a manifest, not prose`);
            continue;
        }
        documented.set(match[1], match[2]);
    }
    for (const entry of inventory) {
        const owner = documented.get(entry.collection);
        if (owner === undefined) {
            failures.push(
                `${entry.collection} [missing-doc-row] DATA_OWNERSHIP assigns it to ${entry.owner} but ${docPath} never publishes that owner`,
            );
        } else if (owner !== entry.owner) {
            failures.push(
                `${entry.collection} [doc-owner-mismatch] ${docPath} says ${owner}, DATA_OWNERSHIP says ${entry.owner}; ` +
                    'the doc is what an extractor copies its migration list from, so one of them is wrong',
            );
        }
    }
    for (const collection of documented.keys()) {
        if (!inventory.some((entry) => entry.collection === collection)) {
            failures.push(
                `${collection} [doc-undeclared-collection] ${docPath} publishes an owner for a collection no context is declared to open — ` +
                    'delete the row or add the DATA_OWNERSHIP entry',
            );
        }
    }
    return { failures, documented: documented.size };
}

const RULE_DOC = 'docs/adr/0009-modular-monolith-service-boundaries.md';
const RULE_DOC_HEADING = '### 5. Boundaries are enforced by a gate';
const RULE_DOC_ROW = /^\|\s*`([a-z][a-z-]+)`\s*\|/;

/**
 * Same argument as the inventory table, one level up: section 5 of ADR 0009 is the published contract list,
 * and a rule that exists in code but not in the ADR is invisible to whoever is about to extract a context.
 * Writing these two bindings found real drift — the table had 13 rows while the gate carried 15 rules.
 */
export function ruleDocFindings({ markdown, rules = RULES, docPath = RULE_DOC }) {
    const ids = rules.map((rule) => rule.id);
    const at = markdown.indexOf(RULE_DOC_HEADING);
    if (at === -1) {
        return {
            failures: [
                `${docPath} [missing-rule-section] no "${RULE_DOC_HEADING}" table to compare against RULES; ` +
                    'the ADR is the contract, the script is only the enforcement',
            ],
            documented: 0,
        };
    }
    const rest = markdown.slice(at + RULE_DOC_HEADING.length);
    const cut = rest.search(/^#{2,3} /m);
    const section = cut === -1 ? rest : rest.slice(0, cut);
    const documented = new Set();
    const failures = [];
    for (const line of section.split('\n')) {
        const match = RULE_DOC_ROW.exec(line);
        if (!match) continue;
        if (documented.has(match[1])) {
            failures.push(`${match[1]} [duplicate-rule-row] ${docPath} lists the rule twice`);
            continue;
        }
        documented.add(match[1]);
    }
    for (const id of ids) {
        if (!documented.has(id)) {
            failures.push(
                `${id} [missing-rule-row] the gate enforces it but ${docPath} never publishes its contract or the extraction it protects`,
            );
        }
    }
    for (const id of documented) {
        if (!ids.includes(id)) {
            failures.push(`${id} [doc-undeclared-rule] ${docPath} documents a rule the gate no longer enforces`);
        }
    }
    return { failures, documented: documented.size };
}

/**
 * Which API modules a production entrypoint can actually reach, and the findings for the ones it cannot.
 * Kept free of filesystem access so all three directions of the rule are testable: a new orphan must fire,
 * an inventory entry that no longer matches the tree must fire too, and an entry that does not justify
 * itself must fire, so the inventory can never become a quiet place to park dead code.
 */
export function reachabilityFindings({ importsFrom, moduleIds, inventory = ORPHANS, entrypoints = ENTRYPOINTS }) {
    const seedIds = entrypoints.map(stripExt);
    const reachable = new Set();
    const pending = [...seedIds];
    while (pending.length) {
        const id = pending.pop();
        if (reachable.has(id)) continue;
        reachable.add(id);
        for (const target of importsFrom.get(id) ?? []) pending.push(target, `${target}/index`);
    }
    const apiModules = [...moduleIds.keys()].filter(
        (id) => id.startsWith(`${SRC}/`) && !id.endsWith('.d') && !seedIds.includes(id),
    );
    const inventoryIds = new Set(inventory.map((o) => o.module));
    const found = apiModules.filter((id) => !reachable.has(id)).sort();
    const failures = [];
    for (const id of found) {
        if (inventoryIds.has(id)) continue;
        failures.push(
            `${moduleIds.get(id)} [unreachable-module] no production entrypoint (${entrypoints
                .map((e) => e.split('/').pop())
                .join(', ')}) reaches it; a directory move would carry dead code and a phantom datastore ` +
                'owner — wire it, delete it, or list it in ORPHANS',
        );
    }
    for (const orphan of inventory) {
        if (!String(orphan.reason || '').trim() || !String(orphan.removeWhen || '').trim()) {
            failures.push(
                `${orphan.module || '[unnamed module]'} [unjustified-orphan] a tracked orphan must state why it is still in ` +
                'the tree and what removes it; an inventory entry without both is how dead code gets parked instead of deleted',
            );
        }
        if (!moduleIds.has(orphan.module)) {
            failures.push(`${orphan.module} [stale-orphan] the tracked orphan no longer exists in the tree; delete the inventory entry`);
        } else if (reachable.has(orphan.module)) {
            failures.push(
                `${moduleIds.get(orphan.module)} [stale-orphan] a production entrypoint now reaches a module listed as unreachable; ` +
                    `delete the inventory entry (${orphan.removeWhen})`,
            );
        }
    }
    return { failures, found, modules: apiModules.length + seedIds.length, tracked: found.length };
}

/**
 * The sentence the reachability half prints on success, kept in one place so the summary and any
 * document that quotes it cannot drift into describing a different measurement.
 */
export function reachabilitySentence({ modules, tracked }) {
    return (
        `Reachability gate passed: ${modules} API modules, every one reachable from a production entrypoint ` +
        `except ${tracked} tracked orphan(s).`
    );
}

export function apiFreezeFindings({ modules, rootDir = root }) {
    if (!apiSourcePresent(rootDir)) {
        // Phase 6 sunset: the frozen monolith is gone, so there is nothing left
        // to freeze or cap; the workspace rules above remain the contract.
        return { failures: [], skipped: true };
    }
    const failures = [];
    const marker = resolve(rootDir, 'apps/api/DEPRECATED_LEGACY.md');
    if (!existsSync(marker)) {
        failures.push('apps/api/DEPRECATED_LEGACY.md [api-freeze] freeze marker document is missing');
    }
    const maxFrozenModules = 153;
    if (modules > maxFrozenModules) {
        failures.push(
            `apps/api/src [api-freeze] contains ${modules} modules (frozen ceiling ${maxFrozenModules}); ` +
                'new backend features must be implemented in apps/server/',
        );
    }
    const pkgPath = resolve(rootDir, 'package.json');
    if (existsSync(pkgPath)) {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
        for (const scriptName of ['dev', 'start', 'start:http', 'start:worker']) {
            const cmd = String(pkg?.scripts?.[scriptName] ?? '');
            if (/apps\/api\b/.test(cmd)) {
                failures.push(
                    `package.json scripts.${scriptName} [api-freeze] still points at frozen apps/api/ (${cmd}); ` +
                        'retarget to apps/server',
                );
            }
        }
    }
    return { failures };
}

// Revise path R1 (v2 Phase 6 Step 6.5): `apps/api` is not deleted, it is sealed.
// The frozen Node monolith stays on disk as a read-only behavioural reference
// oracle while 766 real references and the missing port APIs in `packages/*`
// make physical deletion unsafe. The production backend is `apps/server`.
export const SEALED_MARKER = 'apps/api/SEALED.md';

const SEAL_MARKER_FIELDS = [
    { id: 'status', pattern: /status:\s*sealed/i, says: '"status: sealed"' },
    { id: 'deployed', pattern: /deployed:\s*false/i, says: '"deployed: false"' },
    { id: 'exit', pattern: /delete-after:\s*owner decision/i, says: '"delete-after: owner decision"' },
];

/** Oracle consumers that may execute the sealed tree, outside the runtime zones. */
export const SEAL_ALLOWLIST = [
    { id: 'oracle-api-tests', test: (p) => p.startsWith('tests/api/') },
    { id: 'release-audits', test: (p) => p.startsWith('infra/release/') },
    { id: 'infra-tests', test: (p) => p.startsWith('tests/infra/') },
];

/** Runtime zones that may not depend on the sealed tree at all. */
export const SEAL_FORBIDDEN = [
    { id: 'spring-backend', test: (p) => p.startsWith('apps/server/') },
    { id: 'web-client', test: (p) => p.startsWith('apps/web/') },
    { id: 'packages-runtime', test: (p) => p.startsWith('packages/') && !isPackageTestPath(p) },
    { id: 'workers', test: (p) => p.startsWith('workers/') },
    { id: 'containers', test: (p) => p.startsWith('infra/docker/') },
    { id: 'content-bank', test: (p) => p.startsWith('content/') },
];

const SEAL_ROOTS = ['apps/server', 'apps/web', 'packages', 'workers', 'infra/docker', 'content'];

/** `packages/<name>/…test…` is still a test, so the non-test clause does not ban it. */
function isPackageTestPath(p) {
    const file = p.split('/').pop() ?? '';
    return /(?:^|\/)(?:tests?|__tests__)\//.test(p) || /\.(?:test|spec)\./.test(file);
}

/** Remove comments, keeping line breaks so a violation can still name its line. */
function stripComments(source) {
    let out = '';
    let i = 0;
    let quote = null;
    let inBlock = false;
    while (i < source.length) {
        const ch = source[i];
        const next = source[i + 1];
        if (inBlock) {
            if (ch === '*' && next === '/') {
                inBlock = false;
                i += 2;
                continue;
            }
            if (ch === '\n') out += '\n';
            i += 1;
            continue;
        }
        if (quote) {
            out += ch;
            if (ch === '\\') {
                out += next ?? '';
                i += 2;
                continue;
            }
            if (ch === quote) quote = null;
            i += 1;
            continue;
        }
        if (ch === '/' && next === '/') {
            while (i < source.length && source[i] !== '\n') i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            inBlock = true;
            i += 2;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') quote = ch;
        out += ch;
        i += 1;
    }
    return out;
}

/** Resolve a specifier to a repo-relative path, or null when it cannot name apps/api. */
export function sealTarget(fromPath, spec) {
    if (spec === '@codenavi/api') return 'apps/api/src/app';
    if (spec.startsWith('@codenavi/api/')) return `apps/api/${spec.slice('@codenavi/api/'.length)}`;
    if (!spec.startsWith('.')) return null;
    const stack = [];
    for (const part of [...fromPath.split('/').slice(0, -1), ...spec.split('/')]) {
        if (part === '' || part === '.') continue;
        if (part === '..') {
            if (!stack.length) return null;
            stack.pop();
            continue;
        }
        stack.push(part);
    }
    return stack.join('/');
}

/**
 * Pure half of the seal: every import edge that starts in a runtime zone and
 * lands inside `apps/api/` is a violation. Oracle allowlisted files are named in
 * the message so a future reader sees why the edge is legal instead of learning
 * that the rule has a silent hole.
 */
export function legacySealFindings({ files, allowlist = SEAL_ALLOWLIST, forbidden = SEAL_FORBIDDEN }) {
    const failures = [];
    const checked = [];
    for (const { path, source } of files) {
        const zone = forbidden.find((entry) => entry.test(path));
        if (!zone) continue;
        checked.push(path);
        const oracle = allowlist.find((entry) => entry.test(path));
        const stripped = stripComments(source);
        for (const { spec, index } of specifiers(stripped)) {
            const target = sealTarget(path, spec);
            if (!target || !(target === 'apps/api' || target.startsWith('apps/api/'))) continue;
            const line = stripped.slice(0, index).split('\n').length;
            failures.push(
                `${path}:${line} -> ${spec} [legacy-api-sealed] ${zone.id} imports the sealed Node reference oracle at ` +
                    `${target}; apps/api is read-only, is not deployed, and only oracle consumers (${allowlist
                        .map((entry) => entry.id)
                        .join(', ')}) may execute it — implement the behaviour in apps/server or read it through a ` +
                    'documented audit script',
            );
            if (oracle) {
                // Unreachable by construction: an oracle path is never a runtime zone.
                failures.push(`${path} [legacy-api-sealed] oracle allowlist (${oracle.id}) overlaps a runtime zone; fix the allowlist`);
            }
        }
    }
    return { failures, checked: checked.length };
}

/**
 * Filesystem half: scan the runtime zones only (the oracle consumers are
 * deliberately not scanned as forbidden) and require the marker document to
 * state its own status. Skips entirely once `apps/api/src` is gone, so the
 * future deletion PR does not need to rewrite this gate.
 */
export function legacySealScan({ rootDir = root, allowlist = SEAL_ALLOWLIST, forbidden = SEAL_FORBIDDEN } = {}) {
    if (!apiSourcePresent(rootDir)) return { failures: [], checked: 0, skipped: true };
    const files = [];
    for (const dir of SEAL_ROOTS) {
        for (const file of walk(resolve(rootDir, dir))) {
            files.push({
                path: toPosix(relative(rootDir, file)).replace(/^\.\//, ''),
                source: readFileSync(file, 'utf8'),
            });
        }
    }
    const { failures, checked } = legacySealFindings({ files, allowlist, forbidden });
    const markerPath = resolve(rootDir, SEALED_MARKER);
    if (!existsSync(markerPath)) {
        failures.push(
            `${SEALED_MARKER} [legacy-api-sealed] the seal marker is missing; the reference oracle must publish its ` +
                'status, that it is not deployed, and how it may leave the tree',
        );
        return { failures, checked, markerFields: 0 };
    }
    const text = readFileSync(markerPath, 'utf8');
    let markerFields = 0;
    for (const field of SEAL_MARKER_FIELDS) {
        if (field.pattern.test(text)) {
            markerFields += 1;
            continue;
        }
        failures.push(`${SEALED_MARKER} [legacy-api-sealed] missing ${field.says}; the seal must state it or it is only a comment`);
    }
    return { failures, checked, markerFields };
}

export function checkBoundaries({ rootDir = root } = {}) {
    const failures = [];
    const used = new Set();
    const importsFrom = new Map();
    const moduleIds = new Map();
    const opens = new Map();
    const apiPresent = apiSourcePresent(rootDir);
    const rules = activeRules(apiPresent);
    const trackedOrphans = new Set(ORPHANS.map((o) => o.module));
    const skipped = [];
    let edges = 0;
    let files = 0;

    for (const file of [
        ...walk(resolve(rootDir, 'apps')),
        ...walk(resolve(rootDir, 'packages')),
        ...walk(resolve(rootDir, 'workers')),
    ]) {
        const from = toPosix(relative(rootDir, file)).replace(/^\.\//, '');
        const source = readFileSync(file, 'utf8');
        files++;
        const fromId = stripExt(from);
        moduleIds.set(fromId, from);
        const outgoing = importsFrom.get(fromId) ?? [];
        importsFrom.set(fromId, outgoing);
        for (const { spec, index } of specifiers(source)) {
            const to = resolveSpecifier(file, spec, rootDir);
            if (!to) continue;
            edges++;
            outgoing.push(to);
            for (const rule of rules) {
                if (!rule.check(from, to)) continue;
                const exemption = exceptionFor(from, to, rule.id);
                if (exemption) {
                    used.add(exemption);
                    continue;
                }
                const line = source.slice(0, index).split('\n').length;
                failures.push(`${from}:${line} -> ${spec} [${rule.id}] ${rule.describe}`);
            }
        }
        const context = contextOf(from);
        if (context && !trackedOrphans.has(fromId)) {
            for (const match of source.matchAll(COLLECTION_LITERAL)) {
                const owners = opens.get(match[1]) ?? new Set();
                owners.add(context);
                opens.set(match[1], owners);
            }
        }
    }

    if (apiPresent) {
        for (const exemption of EXCEPTIONS) {
            if (!used.has(exemption)) {
                failures.push(`${exemption.from} -> ${exemption.to} [stale-exception] the ${exemption.rule} edge this waived no longer exists; delete the exemption`);
            }
        }
    }

    const cycles = cycleFindings(importsFrom);
    failures.push(...cycles.failures);
    const reach = apiPresent
        ? reachabilityFindings({ importsFrom, moduleIds })
        : { failures: [], found: [], modules: 0, tracked: 0 };
    if (!apiPresent) skipped.push('reachability');
    failures.push(...reach.failures);
    const ownership = apiPresent ? dataOwnershipFindings({ opens }) : { failures: [], collections: DATA_OWNERSHIP.length };
    if (!apiPresent) skipped.push('data-ownership');
    failures.push(...ownership.failures);
    const inventoryPath = resolve(rootDir, INVENTORY_DOC);
    const inventoryDoc = existsSync(inventoryPath)
        ? ownershipDocFindings({ markdown: readFileSync(inventoryPath, 'utf8') })
        : { failures: [], documented: 0 };
    if (!existsSync(inventoryPath)) skipped.push('inventory-doc');
    failures.push(...inventoryDoc.failures);
    const ruleDocPath = resolve(rootDir, RULE_DOC);
    const ruleDoc = existsSync(ruleDocPath)
        ? ruleDocFindings({ markdown: readFileSync(ruleDocPath, 'utf8') })
        : { failures: [], documented: 0 };
    if (!existsSync(ruleDocPath)) skipped.push('rule-doc');
    failures.push(...ruleDoc.failures);
    const apiFreeze = apiFreezeFindings({ modules: reach.modules, rootDir });
    if (apiFreeze.skipped) skipped.push('api-freeze');
    failures.push(...apiFreeze.failures);
    const seal = legacySealScan({ rootDir });
    if (seal.skipped) skipped.push('legacy-seal');
    failures.push(...seal.failures);

    return {
        failures,
        edges,
        files,
        exempted: used.size,
        cycles: cycles.cycles,
        modules: reach.modules,
        tracked: reach.tracked,
        collections: opens.size,
        owned: ownership.collections,
        docRows: inventoryDoc.documented,
        ruleRows: ruleDoc.documented,
        sealChecked: seal.checked,
        sealMarkerFields: seal.markerFields ?? 0,
        sealViolations: seal.failures.length,
        apiSource: apiPresent,
        activeRules: rules.length,
        skipped,
    };
}

if (resolve(process.argv[1] ?? '') === resolve(import.meta.filename)) {
    const { failures, edges, files, exempted, cycles, modules, tracked, collections, owned, docRows, ruleRows, sealChecked, sealViolations, apiSource, activeRules: activeRuleCount, skipped } =
        checkBoundaries();
    if (failures.length) {
        console.error(`Boundary gate FAILED: ${failures.length} violation(s).\n${failures.join('\n')}`);
        process.exit(1);
    }
    const waiver = exempted ? `, ${exempted} documented exemption(s)` : '';
    console.log(`Boundary gate passed: ${edges} internal import edges across ${files} source files honour ADR 0009${waiver}.`);
    if (!apiSource) {
        console.log(
            `API-source sunset mode: apps/api/src is absent, so ${activeRuleCount}/${RULES.length} rules ran ` +
                `(skipped: ${skipped.join(', ')}); web, packages, workers and content boundaries stay mandatory.`,
        );
    }
    console.log(`Import-cycle gate passed: ${cycles} dependency cycles across ${files} source modules.`);
    console.log(reachabilitySentence({ modules, tracked }));
    console.log(
        `Data-ownership gate passed: ${collections} collections opened by a context, each by exactly one owner ` +
            `(${owned} declared in DATA_OWNERSHIP).`,
    );
    console.log(
        `Inventory-doc gate passed: ${docRows} rows in ${INVENTORY_DOC} name the same owner as DATA_OWNERSHIP, ` +
            `so the published migration list cannot drift from the enforced one.`,
    );
    console.log(
        `Rule-doc gate passed: ${ruleRows} rule rows in ${RULE_DOC} match the ${RULES.length} enforced rules one for one.`,
    );
    console.log(
        apiSource
            ? `Legacy-API seal gate passed: ${sealChecked} source files in the runtime zones import none of apps/api ` +
                  `(${sealViolations} violation(s)); ${SEALED_MARKER} declares status: sealed, deployed: false and ` +
                  'delete-after: owner decision.'
            : 'Legacy-API seal gate skipped: apps/api/src is absent, so there is no reference oracle left to seal.',
    );
}
