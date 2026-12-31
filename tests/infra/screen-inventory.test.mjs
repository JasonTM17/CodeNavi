#!/usr/bin/env node
/**
 * Screen-inventory gate (plan 261230-2110, acceptance criterion 09.1).
 *
 * The router table in `apps/web/src/main.mjs` is the only source of truth for
 * screens, so the prose map in `docs/screen-inventory.md` cannot be trusted to
 * stay current. This test re-parses the real router and fails when:
 *   - a route pattern exists in the router but has no row in the route table;
 *   - a row claims a route the router no longer serves;
 *   - a row does not cite `apps/web/src/main.mjs`, or the cited route pattern
 *     literal is absent from it (an optional `main.mjs:<line>` pin must also
 *     equal the line the parser derives, and the inventory itself cites the
 *     router bare because concurrent sessions edit that hot file);
 *   - a route's lazy view module is missing or unnamed by the inventory;
 *   - any `apps/web|tests|.../file.mjs:line` evidence points at a missing file
 *     or a line past the end of that file;
 *   - a required overlay surface (tutor drawer, System Design studio, Pattern
 *     studio, contest modal, history detail, game hints, auth reset panel,
 *     global palette) lost its module or its evidence.
 *
 * The fixture self-test in the last case is the non-vacuity proof: a known
 * fixture route passes only while its row exists, and the same assertion fires
 * the moment the row is removed or replaced by a longer path that merely
 * shares a prefix.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const ROUTER = 'apps/web/src/main.mjs';
const INVENTORY = 'docs/screen-inventory.md';
const ROUTE_HEADING = '## Màn hình theo route';

/** Every `file:line` claim in the inventory, e.g. `apps/web/src/main.mjs:79`. */
const REFERENCE = /`((?:apps|packages|workers|content|infra|tests)\/[A-Za-z0-9_./-]+):([1-9][0-9]*)`/g;

/**
 * Overlay/pane surfaces that have no route of their own but are reachable
 * screens. Each must keep its module and a `module:line` citation, so a rename
 * or a deleted panel breaks the gate instead of silently emptying a doc row.
 */
const SURFACES = [
    ['tutor drawer', 'apps/web/src/components/tutor-drawer.mjs'],
    ['System Design studio', 'apps/web/src/components/system-design/workbench.mjs'],
    ['Design Pattern studio', 'apps/web/src/components/pattern-studio/blueprint.mjs'],
    ['problem drawer', 'apps/web/src/components/problem-drawer.mjs'],
    ['contest creation modal', 'apps/web/src/features/contests/contest-creation-modal.mjs'],
    ['history detail drawer', 'apps/web/src/features/history/history-detail-drawer.mjs'],
    ['game hint panel', 'apps/web/src/features/game/hint-panel.mjs'],
    ['auth reset panel', 'apps/web/src/features/auth/auth-forms.mjs'],
    ['global palette', 'apps/web/src/core/interactions/palette.mjs'],
];

function read(relativePath) {
    return readFileSync(resolve(ROOT, relativePath), 'utf8');
}

/** `/^\/problems\/(\d+)$/` -> `/problems/:id`; the `?`-optional root becomes `/`. */
export function routeFromPattern(pattern) {
    let body = pattern.trim();
    if (body.startsWith('^')) body = body.slice(1);
    if (body.endsWith('$')) body = body.slice(0, -1);
    body = body.replaceAll('\\/', '/');
    if (body === '/?') return '/';
    return body.replace(/\([^)]*\)/g, ':id');
}

/** Parse the router table only; unrelated regexes elsewhere in the file are ignored. */
export function parseRouteTable(source) {
    const start = source.indexOf('const routes = [');
    const end = start < 0 ? -1 : source.indexOf('\n];', start);
    if (start < 0 || end < 0) return [];
    const lines = source.split(/\r?\n/);
    return source
        .slice(start, end)
        .split(/\r?\n    \{/)
        .slice(1)
        .flatMap((chunk) => {
            const pattern = chunk.match(/pattern: \/(.*?)\/,\r?\n/);
            const specifier = chunk.match(/import\('(\.[^']+)'\)/);
            if (!pattern || !specifier) return [];
            const render = chunk.match(/mod\.(\w+)\(/);
            return [
                {
                    route: routeFromPattern(pattern[1]),
                    pattern: pattern[1],
                    // Derived at parse time so a doc may pin a line only when it equals the
                    // line the router actually keeps this pattern on.
                    line: lines.findIndex((text) => text.trim() === `pattern: /${pattern[1]}/,`) + 1,
                    modulePath: `apps/web/src/${specifier[1].replace(/^\.\//, '')}`,
                    render: render ? render[1] : null,
                    nav: chunk.match(/nav: '([^']+)'/)?.[1] ?? null,
                },
            ];
        });
}

/** Rows declared by the inventory's route table (header/separator rows skipped). */
export function parseInventoryRows(doc) {
    const start = doc.indexOf(ROUTE_HEADING);
    if (start < 0) return [];
    const rest = doc.slice(start + ROUTE_HEADING.length);
    const next = rest.indexOf('\n## ');
    const section = next < 0 ? rest : rest.slice(0, next);
    const rows = [];
    for (const line of section.split(/\r?\n/)) {
        if (!line.trimStart().startsWith('|')) continue;
        const routeCell = line.split('|')[2] ?? '';
        const token = routeCell.match(/`([^`]+)`/);
        if (token && token[1].startsWith('/')) rows.push({ route: token[1], row: line });
    }
    return rows;
}

/** Route tokens declared by the inventory's route table. */
export function parseInventoryRoutes(doc) {
    return parseInventoryRows(doc).map((entry) => entry.route);
}

/** Compare the router and the documented rows in both directions. */
export function auditRouteCoverage({ source, doc }) {
    const routes = parseRouteTable(source);
    const documented = parseInventoryRoutes(doc);
    const missing = routes.map((route) => route.route).filter((route) => !documented.includes(route));
    const unexpected = documented.filter((route) => !routes.some((entry) => entry.route === route));
    return { routes, documented, missing, unexpected };
}

/** Validate every `file:line` citation in the inventory against the working tree. */
export function auditReferences(doc, rootDir = ROOT) {
    const violations = [];
    const checked = new Set();
    for (const match of doc.matchAll(REFERENCE)) {
        const key = `${match[1]}:${match[2]}`;
        if (checked.has(key)) continue;
        checked.add(key);
        const absolute = resolve(rootDir, match[1]);
        if (!existsSync(absolute)) {
            violations.push(`${key}: file does not exist`);
            continue;
        }
        const total = readFileSync(absolute, 'utf8').split(/\r?\n/).length;
        if (Number(match[2]) > total) violations.push(`${key}: file has only ${total} lines`);
    }
    return violations;
}

/**
 * Route rows must cite the router itself, and the route's pattern literal must
 * still exist there. Absolute `main.mjs:<line>` pins are accepted only while the
 * line equals the one the parser derives for that pattern, so unrelated line
 * drift in a hot file can never age the map; the inventory therefore cites the
 * file bare.
 */
export function auditRouterEvidence({ source, doc }) {
    const routes = parseRouteTable(source);
    const rows = parseInventoryRows(doc);
    const lines = source.split(/\r?\n/);
    const violations = [];
    for (const route of routes) {
        const row = rows.find((entry) => entry.route === route.route);
        if (!row) {
            violations.push(`${route.route}: no inventory row`);
            continue;
        }
        if (!row.row.includes('`apps/web/src/main.mjs`') && !row.row.includes('`apps/web/src/main.mjs:')) {
            violations.push(`${route.route}: row has no apps/web/src/main.mjs citation`);
            continue;
        }
        const literal = `pattern: /${route.pattern}/,`;
        if (!lines.some((text) => text.trim() === literal)) {
            violations.push(`${route.route}: router does not contain \`${literal}\``);
        }
        for (const pin of row.row.matchAll(/`apps\/web\/src\/main\.mjs:([1-9][0-9]*)`/g)) {
            if (Number(pin[1]) !== route.line) {
                violations.push(`${route.route}: cites main.mjs:${pin[1]} but the pattern sits at line ${route.line}`);
            }
        }
    }
    return violations;
}

test('router table parses into real routes with lazy view modules', () => {
    const routes = parseRouteTable(read(ROUTER));
    assert.ok(routes.length >= 10, `expected at least 10 routes, parsed ${routes.length}`);
    for (const route of routes) {
        assert.ok(route.modulePath.endsWith('.mjs'), `${route.pattern} has no view module`);
        assert.ok(existsSync(resolve(ROOT, route.modulePath)), `${route.route}: ${route.modulePath} is missing`);
        assert.match(route.route, /^\/(?:[^()]*)$/, `${route.pattern} did not normalize to a route path`);
    }
    assert.ok(routes.some((route) => route.nav === 'game'), 'nav keys were not parsed (game missing)');
});

test('every router route appears in the inventory and no stale row survives', () => {
    const { routes, documented, missing, unexpected } = auditRouteCoverage({
        source: read(ROUTER),
        doc: read(INVENTORY),
    });
    assert.equal(documented.length, routes.length, 'inventory route rows disagree with the router count');
    assert.deepEqual(missing, [], `routes missing from ${INVENTORY}`);
    assert.deepEqual(unexpected, [], `rows in ${INVENTORY} name routes the router no longer serves`);
});

test('every route row cites its real view module with a resolving line', () => {
    const doc = read(INVENTORY);
    const violations = auditReferences(doc);
    assert.deepEqual(violations, [], `${INVENTORY} has dead file:line evidence`);
    assert.ok(violations.length === 0);
    for (const route of parseRouteTable(read(ROUTER))) {
        assert.ok(doc.includes(`${route.modulePath}:`), `${route.route} row does not cite ${route.modulePath}`);
        assert.ok(doc.includes(`\`${route.modulePath}:`), `${route.route} evidence is not a backticked file:line`);
    }
    const citations = [...doc.matchAll(REFERENCE)].length;
    assert.ok(citations >= 40, `only ${citations} file:line citations, expected at least 40`);
});

test('every route row cites the router by file, never by an absolute line', () => {
    const violations = auditRouterEvidence({ source: read(ROUTER), doc: read(INVENTORY) });
    assert.deepEqual(violations, [], `${INVENTORY} disagrees with the router table`);
    const doc = read(INVENTORY);
    const pins = [...doc.matchAll(/`apps\/web\/src\/main\.mjs:([1-9][0-9]*)`/g)].length;
    assert.equal(pins, 0, `${INVENTORY} pins ${pins} main.mjs line(s); the router is hot, cite the file instead`);
});

test('overlay surfaces keep their module and evidence', () => {
    const doc = read(INVENTORY);
    for (const [label, modulePath] of SURFACES) {
        assert.ok(existsSync(resolve(ROOT, modulePath)), `${label}: ${modulePath} is missing`);
        assert.ok(doc.includes(modulePath), `${label} (${modulePath}) has no inventory row`);
        assert.ok(doc.includes(`\`${modulePath}:`), `${label} row has no \`${modulePath}:line\` evidence`);
    }
});

test('self-test: fixture route passes only while its row exists', () => {
    const fixtureSource = [
        'const routes = [',
        '    {',
        '        pattern: /^\\/fixture\\/(\\d+)$/,',
        "        nav: 'practice',",
        "        title: 'Fixture',",
        '        load: (m, ctx) =>',
        "            import('./features/fixture/fixture-view.mjs').then((mod) =>",
        '                mod.renderFixtureView(ctx.root, Number(m[1]), ctx),',
        '            ),',
        '    },',
        '];',
    ].join('\n');
    const withRow = [
        '## Màn hình theo route',
        '',
        '| Màn hình | Route | Vào từ | Trạng thái rỗng | Ra tới | Dẫn chứng |',
        '| --- | --- | --- | --- | --- | --- |',
        '| Fixture | `/fixture/:id` | fixture nav | none | fixture exit | `apps/web/src/main.mjs`, `apps/web/src/features/fixture/fixture-view.mjs` |',
        '',
        '## Khác',
    ].join('\n');
    const withoutRow = withRow.replace('`/fixture/:id`', '`/fixture`');
    const longerPrefix = withRow.replace('`/fixture/:id`', '`/fixture/:id-extra`');
    const pinnedLine = withRow.replace('`apps/web/src/main.mjs`', '`apps/web/src/main.mjs:3`');
    const wrongPin = withRow.replace('`apps/web/src/main.mjs`', '`apps/web/src/main.mjs:1`');
    const noRouterCitation = withRow.replace('`apps/web/src/main.mjs`, ', '');

    const parsed = parseRouteTable(fixtureSource);
    assert.equal(parsed.length, 1, 'fixture parser is vacuous: it found no route');
    assert.equal(parsed[0].route, '/fixture/:id');
    assert.equal(parsed[0].line, 3, 'derived pattern line is wrong');
    assert.equal(parsed[0].modulePath, 'apps/web/src/features/fixture/fixture-view.mjs');

    const documented = parseInventoryRoutes(withRow);
    assert.deepEqual(documented, ['/fixture/:id'], 'inventory row parser is vacuous');

    assert.deepEqual(auditRouteCoverage({ source: fixtureSource, doc: withRow }).missing, []);
    assert.deepEqual(auditRouteCoverage({ source: fixtureSource, doc: withoutRow }).missing, ['/fixture/:id']);
    assert.deepEqual(auditRouteCoverage({ source: fixtureSource, doc: longerPrefix }).missing, ['/fixture/:id']);

    assert.deepEqual(auditRouterEvidence({ source: fixtureSource, doc: withRow }), []);
    assert.deepEqual(auditRouterEvidence({ source: fixtureSource, doc: pinnedLine }), []);
    assert.deepEqual(auditRouterEvidence({ source: fixtureSource, doc: wrongPin }), [
        '/fixture/:id: cites main.mjs:1 but the pattern sits at line 3',
    ]);
    assert.deepEqual(auditRouterEvidence({ source: fixtureSource, doc: noRouterCitation }), [
        '/fixture/:id: row has no apps/web/src/main.mjs citation',
    ]);
});
