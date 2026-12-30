#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { checkBoundaries } from './boundaries.mjs';

const root = resolve(import.meta.dirname, '../../..');
const IGNORED_DIRS = new Set(['node_modules', '.venv', '__pycache__', '.cache', 'dist', '.git']);

function walk(dir) {
    return readdirSync(dir, { withFileTypes: true })
        .filter((entry) => !IGNORED_DIRS.has(entry.name))
        .flatMap((entry) => {
            const full = join(dir, entry.name);
            return entry.isDirectory() ? walk(full) : full;
        });
}

const roots = [
    'packages',
    'apps/api',
    'apps/web',
    'infra',
    'content/problems',
    'content/game',
    'workers/sql',
    'tests',
].map((rel) => join(root, rel));

let jsCount = 0;
let tsCount = 0;
let jsonCount = 0;

for (const file of roots.flatMap(walk)) {
    const normalized = file.replaceAll('\\', '/');
    if (/(^|\/)\.[^/]+$/.test(normalized) && !/\/apps\/web\/public\/\.vercelignore$/.test(normalized)) {
        throw new Error(`Unexpected dotfile inside workspace source tree: ${file}`);
    }
    if (/\.(cjs|mjs|js)$/.test(file)) {
        const res = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
        if (res.status !== 0) process.exit(res.status || 1);
        jsCount++;
    } else if (/\.ts$/.test(file) && !file.endsWith('.d.ts')) {
        stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'strip', sourceUrl: file });
        tsCount++;
    } else if (file.endsWith('.json')) {
        JSON.parse(readFileSync(file, 'utf8'));
        jsonCount++;
    }
}

console.log(`Checked ${jsCount} JS files, ${tsCount} TS files, and ${jsonCount} JSON manifests.`);

// Import direction is the whole point of the ADR 0009 taxonomy, so it is a
// build gate rather than a review habit: a stray cross-context import is a
// future extraction that silently turns into a rewrite.
const boundaries = checkBoundaries();
if (boundaries.failures.length) {
    console.error(`Boundary gate FAILED: ${boundaries.failures.length} violation(s).`);
    for (const failure of boundaries.failures) console.error(`  ${failure}`);
    console.error('See docs/adr/0009-modular-monolith-service-boundaries.md for the rule each edge breaks.');
    process.exit(1);
}
const waiver = boundaries.exempted ? `, ${boundaries.exempted} documented exemption(s)` : '';
console.log(
    `Boundary gate passed: ${boundaries.edges} internal import edges across ${boundaries.files} source files honour ADR 0009${waiver}.`,
);
console.log(`Import-cycle gate passed: ${boundaries.cycles} dependency cycles across ${boundaries.files} source modules.`);
console.log(
    `Reachability gate passed: ${boundaries.modules} API modules, every one reachable from a production entrypoint ` +
        `except ${boundaries.tracked} tracked orphan(s).`,
);
console.log(
    `Data-ownership gate passed: ${boundaries.collections} collections opened by a context, each by exactly one owner ` +
        `(${boundaries.owned} declared in DATA_OWNERSHIP).`,
);
console.log(
    `Inventory-doc gate passed: ${boundaries.docRows} rows in docs/audit/database-inventory.md agree with DATA_OWNERSHIP ` +
        `owner for owner.`,
);
console.log(
    `Rule-doc gate passed: ${boundaries.ruleRows} rule rows in docs/adr/0009-modular-monolith-service-boundaries.md ` +
        `match the enforced rules one for one.`,
);

// Type safety is a floor, not a per-project preference: a tsconfig that omits `strict`
// silently re-opens the `undefined` leaks ADR 0014 closed, so the gate reads every
// project config instead of trusting review. apps/web is a plain .mjs app with no
// tsconfig and stays outside tsc until it grows one (see ADR 0014).
const tsconfigs = [join(root, 'tsconfig.json'), ...roots.flatMap(walk).filter((file) => file.endsWith('tsconfig.json'))];
const notStrict = tsconfigs.filter((file) => JSON.parse(readFileSync(file, 'utf8')).compilerOptions?.strict !== true);
if (notStrict.length) {
    console.error(`Strict-type gate FAILED: ${notStrict.length} tsconfig project(s) do not set strict=true:`);
    for (const file of notStrict) console.error(`  ${file}`);
    console.error('See docs/adr/0014-typed-domain-facade-and-strict-types.md for the rule.');
    process.exit(1);
}
console.log(`Strict-type gate passed: ${tsconfigs.length} tsconfig projects set strict=true.`);

// Policy 3=A: keep zero tracked PNG binaries in Git (SHA-256 manifests only).
if (existsSync(join(root, '.git'))) {
    const pngRes = spawnSync('git', ['ls-files', '*.png'], { cwd: root, encoding: 'utf8' });
    if (pngRes.status !== 0) {
        console.error('Asset gate FAILED: unable to inspect tracked PNG files via git ls-files.');
        process.exit(pngRes.status || 1);
    }
    const trackedPngs = (pngRes.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (trackedPngs.length) {
        console.error(`Asset gate FAILED: ${trackedPngs.length} tracked PNG file(s) violate policy 3=A:`);
        for (const file of trackedPngs) console.error(`  ${file}`);
        process.exit(1);
    }
    console.log('Asset gate passed: 0 tracked PNG files in Git (policy 3=A).');
}

// P09 / OVL-04: Quantitative CSS @layer consolidation gate (files <= 22, LOC <= 15000, .cn-* in >=3 files <= 20).
const cssRoot = join(root, 'apps/web/src/styles');
if (existsSync(cssRoot)) {
    const cssFiles = walk(cssRoot).filter((file) => file.endsWith('.css'));
    let cssLoc = 0;
    const selectorOwners = new Map();
    for (const file of cssFiles) {
        const text = readFileSync(file, 'utf8');
        cssLoc += text.split(/\r?\n/).length;
        for (const sel of new Set(text.match(/\.cn-[a-zA-Z0-9_-]+/g) || [])) {
            if (!selectorOwners.has(sel)) selectorOwners.set(sel, 0);
            selectorOwners.set(sel, selectorOwners.get(sel) + 1);
        }
    }
    const selectorsGe3 = [...selectorOwners.values()].filter((count) => count >= 3).length;
    if (cssFiles.length > 22 || cssLoc > 15000 || selectorsGe3 > 20) {
        console.error(
            `CSS gate FAILED: files=${cssFiles.length} (max 22), loc=${cssLoc} (max 15000), selectors_ge3=${selectorsGe3} (max 20).`,
        );
        process.exit(1);
    }
    console.log(
        `CSS gate passed: ${cssFiles.length} files (<=22), ${cssLoc} LOC (<=15000), ${selectorsGe3} cross-file .cn-* tokens (<=20).`,
    );
}

// P10/P11 / OVL-02 & OVL-07: FE production reachability (0 dead .mjs) + 9 God View LOC <= 600.
const webSrcRoot = join(root, 'apps/web/src');
if (existsSync(webSrcRoot)) {
    const webMjs = walk(webSrcRoot).filter((file) => file.endsWith('.mjs'));
    const reachable = new Set();
    const queue = [
        join(webSrcRoot, 'main.mjs'),
        join(webSrcRoot, 'theme-boot.js'),
        join(webSrcRoot, 'features/design-system/sample-gallery.mjs'),
    ].filter(existsSync);
    const staticRe = /(?:from|import)\s*['"](\.[^'"]+)['"]/g;
    const dynamicRe = /import\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    while (queue.length) {
        const current = queue.shift();
        if (reachable.has(current)) continue;
        reachable.add(current);
        const text = readFileSync(current, 'utf8');
        const dir = resolve(current, '..');
        for (const rx of [staticRe, dynamicRe]) {
            rx.lastIndex = 0;
            let match;
            while ((match = rx.exec(text))) {
                const target = resolve(dir, match[1]);
                if (existsSync(target) && !reachable.has(target)) queue.push(target);
            }
        }
    }
    const deadMjs = webMjs.filter((file) => !reachable.has(file)).map((file) => file.slice(webSrcRoot.length + 1).replaceAll('\\', '/')).sort();
    if (deadMjs.length) {
        console.error(`FE reachability gate FAILED: ${deadMjs.length} unreachable .mjs module(s) under apps/web/src/:`);
        for (const file of deadMjs) console.error(`  ${file}`);
        process.exit(1);
    }
    const godViewTargets = [
        'components/system-design/verdict.mjs',
        'components/system-design/workbench.mjs',
        'components/system-design/canvas.mjs',
        'components/system-design/inspector.mjs',
        'features/workspace/workspace-view.mjs',
        'features/authoring/author-view.mjs',
        'features/auth/auth-view.mjs',
        'features/game/game-view.mjs',
        'features/game/level-view.mjs',
        'features/catalog/catalog-view.mjs',
        'features/contests/contest-view.mjs',
        'features/history/history-view.mjs',
    ];
    const overBudget = [];
    for (const rel of godViewTargets) {
        const full = join(webSrcRoot, rel);
        if (!existsSync(full)) continue;
        const loc = readFileSync(full, 'utf8').split(/\r?\n/).length;
        if (loc > 600) overBudget.push(`${rel} (${loc} LOC > 600)`);
    }
    if (overBudget.length) {
        console.error(`God-view LOC gate FAILED: ${overBudget.length} view(s) exceed 600 LOC:`);
        for (const item of overBudget) console.error(`  ${item}`);
        process.exit(1);
    }
    console.log(
        `FE reachability & god-view gate passed: ${webMjs.length} .mjs reachable (0 dead), ${godViewTargets.length} core views <= 600 LOC.`,
    );

    // P3 / OVL2-06: the 600-LOC ceiling is universal for the whole Web source tree, not just
    // twelve god views. CSS files pinned by the phase-3 split use a shrinking ratchet: a listed
    // file may not grow past its recorded ceiling, and the entry must be deleted as soon as the
    // file drops to <= 600 LOC (a stale entry fails the gate).
    const WEB_MAX_LOC = 600;
    const CSS_SPLIT_PENDING = new Map([
        ['styles/design-system/components/catalog-workspace.css', 940],
        ['styles/design-system/components/shell-auth.css', 768],
        ['styles/design-system/features/studios.css', 649],
        ['styles/design-system/features/game.css', 648],
        ['styles/design-system/features/game-level.css', 640],
    ]);
    const locOf = (file) => readFileSync(file, 'utf8').split(/\r?\n/).length;
    const relOf = (file) => file.slice(webSrcRoot.length + 1).replaceAll('\\', '/');

    const mjsOver = webMjs.filter((file) => locOf(file) > WEB_MAX_LOC).map((file) => `${relOf(file)} (${locOf(file)} LOC)`);
    const cssOver = [];
    let pendingCount = 0;
    for (const file of walk(webSrcRoot).filter((entry) => entry.endsWith('.css'))) {
        const rel = relOf(file);
        const loc = locOf(file);
        const ceiling = CSS_SPLIT_PENDING.get(rel);
        if (ceiling === undefined) {
            if (loc > WEB_MAX_LOC) cssOver.push(`${rel} (${loc} LOC)`);
            continue;
        }
        pendingCount += 1;
        if (loc > ceiling) cssOver.push(`${rel} (${loc} LOC > recorded ceiling ${ceiling})`);
        else if (loc <= WEB_MAX_LOC) cssOver.push(`${rel} (${loc} LOC <= 600 — remove from CSS_SPLIT_PENDING)`);
    }
    if (mjsOver.length || cssOver.length) {
        console.error('Universal Web LOC gate FAILED:');
        for (const item of mjsOver) console.error(`  .mjs ${item}`);
        for (const item of cssOver) console.error(`  .css ${item}`);
        process.exit(1);
    }
    console.log(
        `Universal Web LOC gate passed: ${webMjs.length} .mjs <= ${WEB_MAX_LOC} LOC; ` +
            `${pendingCount} of ${CSS_SPLIT_PENDING.size} CSS split targets still on the ratchet.`,
    );
}
