/**
 * Worker modularization LOC gate (Phase 4 Track C, OVL2-04 / RD-05).
 *
 * Hard budget: every production Go file under workers/go-runner and every
 * Python file under workers/sql/src or workers/tutor-index/src stays <= 600
 * physical lines. audit-tagged packages (internal/audit, internal/schedaudit)
 * are exempt because they are offline certification harnesses, never part of
 * the production worker binary.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const MAX_LOC = 600;

function walk(dir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'node_modules' || entry.name === '.venv') continue;
            out.push(...walk(full));
        } else {
            out.push(full);
        }
    }
    return out;
}

function toRel(absPath) {
    return relative(ROOT, absPath).replaceAll('\\', '/');
}

function countLoc(absPath) {
    return readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n').split('\n').length - 1;
}

const AUDIT_DIRS = ['workers/go-runner/internal/audit/', 'workers/go-runner/internal/schedaudit/'];

function productionGoFiles() {
    return walk(join(ROOT, 'workers/go-runner'))
        .filter((path) => path.endsWith('.go'))
        .filter((path) => !path.endsWith('_test.go'))
        .map(toRel)
        .filter((rel) => !AUDIT_DIRS.some((dir) => rel.startsWith(dir)));
}

function workerPythonFiles() {
    return [join(ROOT, 'workers/sql/src'), join(ROOT, 'workers/tutor-index/src')]
        .flatMap(walk)
        .filter((path) => path.endsWith('.py'))
        .map(toRel);
}

function overBudget(files) {
    return files
        .map((rel) => ({ rel, loc: countLoc(join(ROOT, rel)) }))
        .filter((entry) => entry.loc > MAX_LOC)
        .sort((a, b) => b.loc - a.loc);
}

test('production Go worker files stay <= 600 LOC', () => {
    const files = productionGoFiles();
    assert.ok(files.length >= 25, `expected >=25 production Go files, got ${files.length}`);
    const offenders = overBudget(files);
    assert.deepEqual(
        offenders,
        [],
        `Go worker files exceed 600 LOC:\n${offenders.map((e) => `  ${e.rel} (${e.loc} LOC)`).join('\n')}`,
    );
});

test('SQL and Tutor Python worker sources stay <= 600 LOC', () => {
    const files = workerPythonFiles();
    assert.ok(files.length >= 20, `expected >=20 worker Python files, got ${files.length}`);
    const offenders = overBudget(files);
    assert.deepEqual(
        offenders,
        [],
        `Worker Python files exceed 600 LOC:\n${offenders.map((e) => `  ${e.rel} (${e.loc} LOC)`).join('\n')}`,
    );
});

test('audit-only Go packages are excluded from the production LOC budget', () => {
    const rel = toRel(join(ROOT, 'workers/go-runner/internal/schedaudit/osdrill.go'));
    assert.ok(!productionGoFiles().includes(rel), 'schedaudit must not be part of the production LOC gate');
    assert.ok(countLoc(join(ROOT, rel)) > MAX_LOC, 'expected the audit package to still hold the large drill harness');
});
