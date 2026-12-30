/**
 * Phase 4 Track C (Step C) — boundary-gate sunset readiness.
 *
 * Proves the ADR 0009 gate keeps enforcing the workspace boundaries
 * (web / packages / workers / content) after `apps/api/src` is deleted in
 * Phase 6, while the legacy-monolith rules only run while that tree exists.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    RULES,
    activeRules,
    apiSourcePresent,
    checkBoundaries,
    violationsFor,
} from '../../infra/scripts/gates/boundaries.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const WORKSPACE_RULES = ['packages-no-apps', 'workers-leaf', 'web-feature-no-siblings', 'web-shared-leaf', 'web-domain-leaf', 'content-no-runtime-import'];

function writeFile(rootDir, rel, content) {
    const full = join(rootDir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
}

test('live tree: apps/api/src is present, every rule runs, gate reports without crashing', () => {
    assert.equal(apiSourcePresent(ROOT), true, 'apps/api/src must still exist during Phase 4');
    assert.equal(activeRules(true).length, RULES.length, 'all rules must run while the monolith exists');
    const result = checkBoundaries({ rootDir: ROOT });
    assert.equal(result.apiSource, true);
    assert.deepEqual(result.skipped, [], 'nothing is skipped while apps/api/src exists');
    // The absolute zero-violation contract is enforced by `npm run check` at the
    // serialised release gate; this unit test must not couple to concurrent
    // Track A/B edits, so it asserts structural health of the gate itself.
    assert.ok(Array.isArray(result.failures));
    const structural = result.failures.filter((failure) =>
        /\[(missing-inventory|missing-rule-section|missing-rule-row|stale-exception|stale-orphan|unjustified-orphan|unreachable-module|doc-owner-mismatch)\]/.test(failure),
    );
    assert.deepEqual(structural, [], `gate self-consistency failures:\n${structural.join('\n')}`);
});

test('sunset mode: a tree without apps/api/src still enforces web/packages/workers/content', () => {
    const tree = mkdtempSync(join(tmpdir(), 'codenavi-boundary-sunset-'));
    try {
        // Legitimate workspace files (must stay clean).
        writeFile(tree, 'apps/web/src/main.mjs', "import '../packages/core/index.mjs';\n");
        writeFile(tree, 'packages/core/index.mjs', 'export const core = 1;\n');
        writeFile(tree, 'workers/go-runner/x.mjs', 'export const w = 1;\n');
        writeFile(tree, 'content/problems/p1.md', '# problem\n');
        // One deliberate violation per mandatory workspace rule.
        writeFile(tree, 'packages/core/leak.mjs', "import '../../apps/web/src/main.mjs';\n");
        writeFile(tree, 'apps/web/src/features/a/a.mjs', "import '../b/b.mjs';\n");
        writeFile(tree, 'apps/web/src/features/b/b.mjs', 'export const b = 1;\n');
        writeFile(tree, 'workers/x/leak.mjs', "import '../../apps/web/src/main.mjs';\n");
        writeFile(tree, 'apps/web/src/content-leak.mjs', "import '../../../content/problems/p1.md';\n");

        assert.equal(apiSourcePresent(tree), false, 'fixture must not contain apps/api/src');
        const result = checkBoundaries({ rootDir: tree });
        assert.equal(result.apiSource, false);
        assert.equal(result.activeRules, RULES.length - 15, 'only workspace rules run in sunset mode');
        assert.ok(result.skipped.includes('reachability'));
        assert.ok(result.skipped.includes('data-ownership'));
        assert.ok(result.skipped.includes('api-freeze'));

        const ids = result.failures.map((failure) => /\[([a-z-]+)\]/.exec(failure)?.[1]).filter(Boolean);
        const expected = ['content-no-runtime-import', 'packages-no-apps', 'web-feature-no-siblings', 'workers-leaf'];
        for (const id of expected) {
            assert.ok(ids.includes(id), `sunset tree must still enforce ${id}; got ${ids.join(', ') || 'none'}\n${result.failures.join('\n')}`);
        }
        for (const id of ids) {
            assert.ok(!['domain-pure', 'context-no-siblings', 'transport-no-context', 'worker-headless'].includes(id), `api-only rule ${id} must not fire in sunset mode`);
            assert.ok(WORKSPACE_RULES.includes(id), `unexpected rule fired in sunset mode: ${id}`);
        }
        assert.equal(result.failures.length, 4, `expected exactly the four mandatory violations:\n${result.failures.join('\n')}`);
    } finally {
        rmSync(tree, { recursive: true, force: true });
    }
});

test('rule catalogue stays complete and api rules are only gated by presence', () => {
    const ids = new Set(RULES.map((rule) => rule.id));
    for (const id of WORKSPACE_RULES) assert.ok(ids.has(id), `workspace rule ${id} must stay declared`);
    const sunsetIds = new Set(activeRules(false).map((rule) => rule.id));
    for (const id of WORKSPACE_RULES) assert.ok(sunsetIds.has(id), `${id} must survive apps/api sunset`);
    assert.ok(!sunsetIds.has('domain-pure'));
    assert.ok(!sunsetIds.has('executor-track-isolated'));
    // The oracle itself is not weakened: api edges still violate while declared.
    assert.ok(violationsFor('apps/api/src/domain/a', 'apps/api/src/application/b').includes('domain-pure'));
    assert.ok(violationsFor('apps/web/src/features/a/a', 'apps/web/src/features/b/b').includes('web-feature-no-siblings'));
});
