/**
 * Legacy `apps/api` seal regression (revised path R1, replacing the unsafe
 * `git rm -r apps/api` of v2 Phase 6 Step 6.5).
 *
 * The frozen Node monolith is a read-only behavioural reference oracle. The
 * production backend is the Spring Boot app in `apps/server`. The seal exists
 * because 766 real references still use `apps/api` as an oracle, while the port
 * APIs that would replace them do not exist in `packages/*` yet: deleting the
 * directory now would red the suites and destroy the behaviour evidence.
 *
 * Rule `legacy-api-sealed`:
 * - forbidden: `apps/server/**`, `apps/web/**`, `packages/**` (non-test),
 *   `workers/**`, `infra/docker/**`, `content/**` may not import the sealed tree;
 * - allowed oracle consumers: `tests/api/**`, `infra/release/**`, `tests/infra/**`
 *   (they execute the oracle; they are outside the forbidden zones anyway);
 * - `apps/api/SEALED.md` must state `status: sealed`, `deployed: false` and
 *   `delete-after: owner decision`.
 *
 * The rule is scanned over a temporary fixture first (it must fire) and then
 * over the live tree (it must be silent), so the gate is proven in both
 * directions rather than assumed.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    SEALED_MARKER,
    legacySealFindings,
    legacySealScan,
} from '../../infra/scripts/gates/boundaries.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

const MARKER_BODY = [
    '# apps/api — SEALED reference oracle',
    '',
    '- status: sealed',
    '- deployed: false',
    '- delete-after: owner decision',
    '',
].join('\n');

function writeFixtureFile(rootDir, relPath, content) {
    const full = join(rootDir, ...relPath.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
}

function withFixture(build) {
    const dir = mkdtempSync(join(tmpdir(), 'codenavi-seal-'));
    try {
        writeFixtureFile(dir, 'apps/api/src/domain/rules.ts', 'export const rules = 1;\n');
        writeFixtureFile(dir, SEALED_MARKER, MARKER_BODY);
        build(dir);
        return legacySealScan({ rootDir: dir });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test('fixture: forbidden zones importing the sealed tree fail with rule id legacy-api-sealed', () => {
    const { failures } = withFixture((dir) => {
        writeFixtureFile(dir, 'apps/web/src/leak.mjs', "import { rules } from '../../api/src/domain/rules.ts';\n");
        writeFixtureFile(dir, 'workers/go-runner/leak.mjs', "const rules = require('../../apps/api/src/domain/rules.ts');\n");
        writeFixtureFile(dir, 'packages/contracts/leak.cjs', "const rules = await import('../../apps/api/src/domain/rules.ts');\n");
        writeFixtureFile(dir, 'packages/contracts/alias.mjs', "export { rules } from '@codenavi/api';\n");
        writeFixtureFile(dir, 'infra/docker/app/leak.mjs', "import { rules } from '../../../apps/api/src/domain/rules.ts';\n");
        writeFixtureFile(dir, 'content/leak.mjs', "import { rules } from '../apps/api/src/domain/rules.ts';\n");
    });
    assert.equal(failures.length, 6, `expected six seal violations, saw:\n${failures.join('\n')}`);
    for (const failure of failures) assert.match(failure, /\[legacy-api-sealed\]/);
    assert.equal(
        failures.some((failure) => failure.includes('apps/web/src/leak.mjs')),
        true,
        'the web app import must be reported with its file path',
    );
});

test('fixture: oracle consumers and non-import mentions are not violations', () => {
    const { failures, checked } = withFixture((dir) => {
        writeFixtureFile(dir, 'tests/api/oracle.ts', "import { createApp } from '../../apps/api/src/app.ts';\n");
        writeFixtureFile(dir, 'infra/release/oracle.mjs', "export { createApp } from '../../apps/api/src/app.ts';\n");
        writeFixtureFile(dir, 'packages/contracts/probe.test.mjs', "import { rules } from '../../apps/api/src/domain/rules.ts';\n");
        writeFixtureFile(dir, 'apps/web/src/comment.mjs', "// the sealed oracle lives in `apps/api/src/app.ts`\n/* import { rules } from '../../apps/api/src/domain/rules.ts'; */\nexport const ok = 1;\n");
    });
    assert.deepEqual(failures, []);
    assert.ok(checked > 0, 'the forbidden zones must still be scanned');
});

test('fixture: a missing or dishonest seal marker fails the same rule', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codenavi-seal-marker-'));
    try {
        writeFixtureFile(dir, 'apps/api/src/domain/rules.ts', 'export const rules = 1;\n');
        writeFixtureFile(dir, SEALED_MARKER, '# apps/api\n\n- status: live\n- deployed: true\n');
        const { failures } = legacySealScan({ rootDir: dir });
        assert.ok(failures.length >= 1, 'a marker without status: sealed / deployed: false must fail');
        for (const failure of failures) assert.match(failure, /\[legacy-api-sealed\]/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('live tree: zero forbidden imports into the sealed tree', () => {
    const { failures, checked } = legacySealScan();
    assert.ok(checked > 0, 'expected the forbidden zones to contain source files');
    assert.deepEqual(failures, [], `live tree violates the seal:\n${failures.join('\n')}`);
});

test('live tree: apps/api/SEALED.md declares the sealed, undeployed, owner-decided exit', () => {
    const text = readFileSync(join(ROOT, SEALED_MARKER), 'utf8');
    assert.match(text, /status:\s*sealed/i);
    assert.match(text, /deployed:\s*false/i);
    assert.match(text, /delete-after:\s*owner decision/i);
    assert.match(text, /2026-12-30/, 'the seal must record the freeze date');
    assert.match(text, /6c1c4050f/, 'the seal must record the base commit');
    assert.match(text, /apps\/server/, 'the seal must name the production backend');
});

test('pure rule: every forbidden zone is represented in SEAL_FORBIDDEN', () => {
    const zones = [
        ['apps/server/app/src/main/kotlin/x.mjs', true],
        ['apps/web/src/x.mjs', true],
        ['packages/contracts/index.cjs', true],
        ['workers/sql/src/x.mjs', true],
        ['infra/docker/app/x.mjs', true],
        ['content/x.mjs', true],
        ['packages/contracts/schema.test.mjs', false],
    ];
    for (const [file, expected] of zones) {
        const source = "export { rules } from '@codenavi/api';\n";
        const { failures } = legacySealFindings({ files: [{ path: file, source }] });
        assert.equal(failures.length > 0, expected, `${file}: expected forbidden=${expected}`);
    }
});
