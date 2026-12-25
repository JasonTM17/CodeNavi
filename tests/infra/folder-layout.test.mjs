/**
 * LeetCode-inspired infrastructure + folder topology contract (ADR 0012).
 *
 * The gate proves that the repository exposes the expected platform zones, that
 * the judge plane is partitioned per track behind thin facades, that legacy flat
 * layouts cannot reappear, and that the CI workflow stays read-only and pinned.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const path = (relative) => resolve(root, relative);
const exists = (relative) => existsSync(path(relative));
const read = (relative) => readFileSync(path(relative), 'utf8');
const directoryEntries = (relative) => readdirSync(path(relative), { withFileTypes: true });

const INFRASTRUCTURE_ZONES = [
    'apps/web/src/main.mjs',
    'apps/web/src/features',
    'apps/web/src/components',
    'apps/web/src/domain',
    'apps/web/src/core',
    'apps/web/src/styles',
    'apps/api/src/app.ts',
    'apps/api/src/main.ts',
    'apps/api/src/worker.ts',
    'apps/api/src/application',
    'apps/api/src/bootstrap',
    'apps/api/src/contexts',
    'apps/api/src/domain',
    'apps/api/src/executors',
    'apps/api/src/platform',
    'apps/api/src/transport',
    'packages/contracts',
    'packages/judge-algorithm',
    'packages/judge-patterns',
    'packages/judge-sysdesign',
    'workers/sql/src/codenavi_sql',
    'content/problems/algorithms',
    'content/problems/sql',
    'content/problems/system-design',
    'content/problems/design-patterns',
    'content/game/campaign.json',
    'content/game/topics.json',
    'infra/docker/compose.yaml',
    'infra/docker/Dockerfile.web',
    'infra/docker/Dockerfile.sandbox',
    'infra/scripts/check.mjs',
    'infra/scripts/boundaries.mjs',
    '.github/workflows/ci.yml',
    'docs/architecture-current.md',
    'docs/infrastructure-map.md',
    'docs/adr/0009-modular-monolith-service-boundaries.md',
    'docs/adr/0012-leetcode-inspired-infrastructure-and-folder-topology.md',
    'tests',
];

const LEGACY_FLAT_PATHS = [
    'backend',
    'frontend',
    'problems',
    'services/sql-worker',
    'apps/api/src/modules',
    'apps/api/src/http',
];

const EXECUTOR_TRACKS = ['algorithm', 'pattern', 'sql', 'sysdesign'];
const ROOT_FACADES = EXECUTOR_TRACKS.map((track) => `${track}-executor.ts`).sort();

test('LeetCode-inspired infrastructure zones exist at their documented paths', () => {
    for (const zone of INFRASTRUCTURE_ZONES) {
        assert.ok(exists(zone), `missing infrastructure zone: ${zone}`);
    }
    const map = read('docs/infrastructure-map.md');
    for (const needle of [
        'apps/web/',
        'apps/api/src/contexts/',
        'apps/api/src/executors/algorithm/',
        'workers/sql/',
        'content/problems/',
        '.github/workflows/ci.yml',
    ]) {
        assert.ok(map.includes(needle), `docs/infrastructure-map.md must reference ${needle}`);
    }
});

test('legacy flat Hydro-era directories are absent from the root taxonomy', () => {
    for (const legacy of LEGACY_FLAT_PATHS) {
        assert.equal(exists(legacy), false, `${legacy} must not return; use the apps/packages/workers taxonomy`);
    }
});

test('judge plane is partitioned by track with thin root executor facades', () => {
    const executorsRoot = 'apps/api/src/executors';
    const rootFiles = directoryEntries(executorsRoot)
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort();
    assert.deepEqual(rootFiles, ROOT_FACADES, 'executors/ root must contain only the four compatibility facades');

    for (const track of EXECUTOR_TRACKS) {
        const folder = `${executorsRoot}/${track}`;
        assert.ok(exists(folder) && statSync(path(folder)).isDirectory(), `${folder} must exist`);
        assert.ok(exists(`${folder}/executor.ts`), `${folder}/executor.ts must own the ${track} adapter`);
        const facade = read(`${executorsRoot}/${track}-executor.ts`);
        assert.match(
            facade,
            new RegExp(`export\\s+\\*\\s+from\\s+['"]\\./${track}/executor\\.ts['"]`),
            `${track}-executor.ts must re-export its track folder`,
        );
        const codeLines = facade.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('//'));
        assert.ok(codeLines.length <= 2, `${track}-executor.ts must stay a thin facade`);
    }

    const algorithmFiles = directoryEntries(`${executorsRoot}/algorithm`)
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort();
    assert.deepEqual(algorithmFiles, [
        'dev-local-sandbox.ts',
        'executor-attestation.ts',
        'executor.ts',
        'gojudge-client.ts',
        'sandbox-contract.ts',
    ]);
});

test('web feature folders are non-empty route slices without stale duplicate directories', () => {
    const featuresRoot = 'apps/web/src/features';
    const features = directoryEntries(featuresRoot).filter((entry) => entry.isDirectory());
    assert.ok(features.length >= 7, `expected the route feature slices, saw ${features.length}`);
    for (const feature of features) {
        const files = directoryEntries(`${featuresRoot}/${feature.name}`).filter((entry) => entry.isFile());
        assert.ok(files.length > 0, `apps/web/src/features/${feature.name} must not be an empty stale directory`);
    }
});

test('CI workflow is read-only, pinned, trigger-safe and covers checks, browser and mongo jobs', () => {
    const workflow = read('.github/workflows/ci.yml');
    assert.match(workflow, /^name:\s*CI/m);
    assert.match(workflow, /permissions:\s*\n\s+contents:\s*read/);
    assert.doesNotMatch(workflow, /pull_request_target/);
    assert.match(workflow, /concurrency:/);
    for (const job of ['checks', 'browser', 'mongo']) {
        assert.match(workflow, new RegExp(`^\\s{2}${job}:`, 'm'), `missing CI job ${job}`);
    }
    for (const command of ['npm run build -- --force', 'npm run check', 'npm test', 'npm run test:sql', 'npm run test:e2e', 'npm run test:mongo']) {
        assert.ok(workflow.includes(command), `CI workflow must run ${command}`);
    }
    const usesLines = workflow.split(/\r?\n/).filter((line) => /^\s*(?:-\s+)?uses:/.test(line));
    assert.ok(usesLines.length >= 4, 'CI workflow should use pinned actions');
    for (const line of usesLines) {
        assert.match(line.trim(), /^(?:-\s+)?uses:\s+[^@\s]+@[0-9a-f]{40}$/, `action must be pinned to a full commit SHA: ${line.trim()}`);
    }
});
