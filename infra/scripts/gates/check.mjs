#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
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
    if (/(^|\/)\.[^/]+$/.test(normalized)) {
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
