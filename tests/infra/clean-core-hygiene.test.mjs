/**
 * Clean-core hygiene regression tests (Milestones 1–4 invariants):
 * - Zero raw #000 / #000000 hex literals in apps/web/src/styles/ outside tokens/primitives.css;
 * - Zero direct localStorage references in apps/web/src/**\/*.mjs outside draft-store.mjs & draft-storage.mjs;
 * - Single exported symbol ownership for deepFreeze, THEMES, edgePathD, and reasonLabel / judgeReasonLabel;
 * - Every .go file under workers/go-runner/internal/schedaudit/ starts with //go:build audit;
 * - Single Docker Compose SSOT (infra/docker/compose.yaml exists, legacy postgres-ha compose removed);
 * - Web .mjs modularization (<= 600 LOC) and split game CSS modules (<= 650 LOC).
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

function walk(dir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else out.push(full);
    }
    return out.sort();
}

function toRel(absPath) {
    return relative(ROOT, absPath).replaceAll('\\', '/');
}

function readLf(relPath) {
    return readFileSync(join(ROOT, relPath), 'utf8').replace(/\r\n/g, '\n');
}

function countLoc(relPath) {
    return readLf(relPath).split('\n').length;
}

/**
 * Strips JS line/block comments and string/template literal contents so static
 * identifier scans ignore prose comments and UI messages while keeping code tokens.
 */
function stripJsCommentsAndStrings(source) {
    let out = '';
    let i = 0;
    const n = source.length;
    while (i < n) {
        const ch = source[i];
        const next = source[i + 1];
        if (ch === '/' && next === '/') {
            i += 2;
            while (i < n && source[i] !== '\n') i += 1;
            continue;
        }
        if (ch === '/' && next === '*') {
            i += 2;
            while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
                if (source[i] === '\n') out += '\n';
                i += 1;
            }
            i += 2;
            continue;
        }
        if (ch === '\'' || ch === '"' || ch === '`') {
            const quote = ch;
            out += quote;
            i += 1;
            while (i < n) {
                const c = source[i];
                if (c === '\\') {
                    i += 2;
                    continue;
                }
                if (c === '\n') out += '\n';
                if (quote === '`' && c === '$' && source[i + 1] === '{') {
                    out += ' ${ ';
                    i += 2;
                    let depth = 1;
                    while (i < n && depth > 0) {
                        const inner = source[i];
                        if (inner === '\'' || inner === '"' || inner === '`') {
                            // Keep scanning inside nested template expression cleanly via fallback char pass.
                            out += ' ';
                        } else if (inner === '{') {
                            depth += 1;
                            out += inner;
                        } else if (inner === '}') {
                            depth -= 1;
                            out += inner;
                        } else {
                            out += inner;
                        }
                        i += 1;
                    }
                    continue;
                }
                if (c === quote) {
                    out += quote;
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        out += ch;
        i += 1;
    }
    return out;
}

function collectExportedSymbols(strippedSource) {
    const exported = new Set();
    const definedAndExported = new Set();

    for (const m of strippedSource.matchAll(/\bexport\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
        exported.add(m[1]);
        definedAndExported.add(m[1]);
    }
    for (const m of strippedSource.matchAll(/\bexport\s*\{([^}]*)\}(?:\s*from\s*['"][^'"]*['"])?/g)) {
        for (const rawItem of m[1].split(',')) {
            const item = rawItem.trim();
            if (!item) continue;
            const asMatch = item.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/);
            exported.add(asMatch ? asMatch[2] : item);
        }
    }
    return { exported, definedAndExported };
}

test('CSS token hygiene: zero raw #000 / #000000 hex literals outside tokens/primitives.css', () => {
    const stylesRoot = join(ROOT, 'apps/web/src/styles');
    const cssFiles = walk(stylesRoot).filter((file) => file.endsWith('.css'));
    assert.ok(cssFiles.length > 0, 'expected CSS files under apps/web/src/styles');

    const primitivesRel = 'apps/web/src/styles/design-system/tokens/primitives.css';
    assert.match(readLf(primitivesRel), /--mask-opaque:\s*#000\b/, 'primitives.css must define --mask-opaque: #000');

    const hexZeroRe = /#(?:000000|000)(?![0-9a-fA-F])/g;
    const offenders = [];
    for (const file of cssFiles) {
        const rel = toRel(file);
        if (rel === primitivesRel) continue;
        const text = readLf(rel);
        const matches = text.match(hexZeroRe);
        if (matches) offenders.push(`${rel} (${matches.join(', ')})`);
    }
    assert.deepEqual(offenders, [], `Raw #000/#000000 found outside primitives.css: ${offenders.join('; ')}`);
});

test('frontend storage hygiene: zero direct localStorage references outside draft-store.mjs, draft-storage.mjs, and theme-boot.js', () => {
    const webSrcRoot = join(ROOT, 'apps/web/src');
    const scriptFiles = walk(webSrcRoot).filter((file) => /\.(mjs|js)$/.test(file));
    const allowedMjs = new Set([
        'apps/web/src/core/state/draft-store.mjs',
        'apps/web/src/core/state/draft-storage.mjs',
    ]);
    const allowedJs = new Set(['apps/web/src/theme-boot.js']);

    const offendingMjs = [];
    const offendingJs = [];

    for (const file of scriptFiles) {
        const rel = toRel(file);
        const raw = readLf(rel);
        const stripped = stripJsCommentsAndStrings(raw);
        const hasIdentifier = /\blocalStorage\b/.test(stripped);
        const hasStringLookup = /(?:globalThis|window|self)\s*\[\s*['"]localStorage['"]\s*\]|['"]localStorage['"]\s+in\s+(?:globalThis|window|self)/.test(raw);
        if (!hasIdentifier && !hasStringLookup) continue;

        if (rel.endsWith('.mjs')) {
            if (!allowedMjs.has(rel)) offendingMjs.push(rel);
        } else if (!allowedJs.has(rel)) {
            offendingJs.push(rel);
        }
    }

    assert.deepEqual(offendingMjs, [], `Direct localStorage usage outside draft-store/draft-storage: ${offendingMjs.join(', ')}`);
    assert.deepEqual(offendingJs, [], `Unexpected .js file using localStorage outside theme-boot.js: ${offendingJs.join(', ')}`);
    assert.match(readLf('apps/web/src/core/state/draft-storage.mjs'), /\blocalStorage\b/, 'draft-storage.mjs must own the guarded localStorage port');
});

test('single exported symbol ownership for deepFreeze, THEMES, edgePathD, and reasonLabel / judgeReasonLabel', () => {
    const webSrcRoot = join(ROOT, 'apps/web/src');
    const mjsFiles = walk(webSrcRoot).filter((file) => file.endsWith('.mjs'));

    const owners = {
        deepFreeze: { exportedBy: [], definedAndExportedBy: [] },
        THEMES: { exportedBy: [], definedAndExportedBy: [] },
        edgePathD: { exportedBy: [], definedAndExportedBy: [] },
        reasonLabel: { exportedBy: [], definedAndExportedBy: [] },
        judgeReasonLabel: { exportedBy: [], definedAndExportedBy: [] },
    };

    for (const file of mjsFiles) {
        const rel = toRel(file);
        const stripped = stripJsCommentsAndStrings(readLf(rel));
        const { exported, definedAndExported } = collectExportedSymbols(stripped);
        for (const sym of Object.keys(owners)) {
            if (exported.has(sym)) owners[sym].exportedBy.push(rel);
            if (definedAndExported.has(sym)) owners[sym].definedAndExportedBy.push(rel);
        }
    }

    assert.deepEqual(owners.deepFreeze.definedAndExportedBy, ['apps/web/src/domain/primitives.mjs']);
    assert.deepEqual(owners.deepFreeze.exportedBy.sort(), [
        'apps/web/src/domain/primitives.mjs',
        'apps/web/src/domain/sysdesign/graph-document.mjs',
    ]);

    assert.deepEqual(owners.THEMES.definedAndExportedBy, ['apps/web/src/core/state/state.mjs']);
    assert.deepEqual(owners.THEMES.exportedBy.sort(), [
        'apps/web/src/core/state/state.mjs',
        'apps/web/src/core/ui/theme.mjs',
        'apps/web/src/domain/editor-settings.mjs',
    ]);

    assert.deepEqual(owners.edgePathD.definedAndExportedBy, ['apps/web/src/components/system-design/canvas-geometry.mjs']);
    assert.deepEqual(owners.edgePathD.exportedBy, ['apps/web/src/components/system-design/canvas-geometry.mjs']);

    assert.deepEqual(owners.reasonLabel.definedAndExportedBy, ['apps/web/src/domain/sysdesign/diagnoses.mjs']);
    assert.deepEqual(owners.reasonLabel.exportedBy, ['apps/web/src/domain/sysdesign/diagnoses.mjs']);

    assert.deepEqual(owners.judgeReasonLabel.definedAndExportedBy, ['apps/web/src/features/workspace/result-labels.mjs']);
    assert.deepEqual(owners.judgeReasonLabel.exportedBy, ['apps/web/src/features/workspace/result-labels.mjs']);
});

test('Go schedaudit build-tag isolation: every .go file under schedaudit/ starts with //go:build audit', () => {
    const schedauditDir = join(ROOT, 'workers/go-runner/internal/schedaudit');
    const goFiles = walk(schedauditDir).filter((file) => file.endsWith('.go')).map(toRel);
    assert.ok(goFiles.length > 0, 'expected Go files under workers/go-runner/internal/schedaudit');
    assert.ok(goFiles.includes('workers/go-runner/internal/schedaudit/workerbin/main.go'), 'expected workerbin/main.go under schedaudit');

    for (const rel of goFiles) {
        const firstLine = readLf(rel).split('\n')[0];
        assert.equal(firstLine, '//go:build audit', `${rel} must start with "//go:build audit"`);
    }
});

test('single Docker Compose SSOT: infra/docker/compose.yaml exists and legacy postgres-ha compose is deleted', () => {
    assert.equal(existsSync(join(ROOT, 'infra/docker/compose.yaml')), true, 'infra/docker/compose.yaml must exist');
    assert.equal(
        existsSync(join(ROOT, 'apps/server/docker/docker-compose.postgres-ha.yml')),
        false,
        'legacy apps/server/docker/docker-compose.postgres-ha.yml must not exist',
    );
});

test('web .mjs universal LOC ceiling (<= 600) and CSS split ratchet', () => {
    // P3 / OVL2-06: the ceiling is universal for the Web source tree. CSS files still awaiting
    // the browser-verified phase-3 dedupe stay on a shrinking ratchet: their recorded ceiling
    // holds, and the entry must be removed once the file reaches <= 600 LOC.
    const webSrcRoot = join(ROOT, 'apps/web/src');
    const mjsFiles = walk(webSrcRoot).filter((file) => file.endsWith('.mjs'));
    assert.ok(mjsFiles.length >= 100, `expected the Web source tree, saw ${mjsFiles.length} .mjs files`);
    const overBudgetMjs = mjsFiles
        .map((file) => ({ rel: toRel(file), loc: countLoc(toRel(file)) }))
        .filter((entry) => entry.loc > 600)
        .map((entry) => `${entry.rel} (${entry.loc} LOC > 600)`);
    assert.deepEqual(overBudgetMjs, [], `Web .mjs modules over 600 LOC: ${overBudgetMjs.join('; ')}`);

    const cssCeilings = new Map([
        ['apps/web/src/styles/design-system/components/catalog-workspace.css', 940],
        ['apps/web/src/styles/design-system/components/shell-auth.css', 768],
        ['apps/web/src/styles/design-system/features/studios.css', 649],
        ['apps/web/src/styles/design-system/features/game.css', 648],
        ['apps/web/src/styles/design-system/features/game-level.css', 640],
    ]);
    const cssFiles = walk(join(webSrcRoot, 'styles')).filter((file) => file.endsWith('.css'));
    assert.ok(cssFiles.length > 0, 'expected CSS modules under apps/web/src/styles');
    const cssProblems = [];
    for (const file of cssFiles) {
        const rel = toRel(file);
        const loc = countLoc(rel);
        const ceiling = cssCeilings.get(rel);
        if (ceiling === undefined) {
            if (loc > 600) cssProblems.push(`${rel} (${loc} LOC > 600)`);
            continue;
        }
        if (loc > ceiling) cssProblems.push(`${rel} (${loc} LOC > recorded ceiling ${ceiling})`);
        else if (loc <= 600) cssProblems.push(`${rel} (${loc} LOC <= 600 — remove from the ratchet)`);
    }
    assert.deepEqual(cssProblems, [], `CSS LOC ratchet violations: ${cssProblems.join('; ')}`);
});
