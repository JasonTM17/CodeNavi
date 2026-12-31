/**
 * LeetCode-inspired infrastructure + folder topology contract (ADR 0012).
 *
 * The gate proves that the repository exposes the expected platform zones, that
 * the judge plane is partitioned per track behind thin facades, that contexts
 * keep one layered shape, that infrastructure scripts are grouped by purpose,
 * that content/ stays data-only, that legacy flat layouts cannot reappear, and
 * that the CI workflow stays read-only and pinned.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const path = (relative) => resolve(root, relative);
const exists = (relative) => existsSync(path(relative));
const read = (relative) => readFileSync(path(relative), 'utf8');
const directoryEntries = (relative) => readdirSync(path(relative), { withFileTypes: true });

function walkFiles(relative) {
    const out = [];
    const walk = (dir) => {
        for (const entry of directoryEntries(dir)) {
            if (entry.isDirectory() && entry.name === '__pycache__') continue;
            const child = `${dir}/${entry.name}`;
            if (entry.isDirectory()) walk(child);
            else if (entry.isFile()) out.push(child.slice(relative.length + 1));
        }
    };
    walk(relative);
    return out.sort();
}

const INFRASTRUCTURE_ZONES = [
    'apps/web/src/main.mjs',
    'apps/web/src/features',
    'apps/web/src/components',
    'apps/web/src/domain',
    'apps/web/src/core',
    'apps/web/src/core/http/api.mjs',
    'apps/web/src/core/state/state.mjs',
    'apps/web/src/core/i18n/i18n.mjs',
    'apps/web/src/core/i18n/strings/game.mjs',
    'apps/web/src/core/ui/dom.mjs',
    'apps/web/src/core/interactions/palette.mjs',
    'apps/web/src/styles',
    'apps/api/src/app.ts',
    'apps/api/src/main.ts',
    'apps/api/src/worker.ts',
    'apps/api/src/application',
    'apps/api/src/bootstrap',
    'apps/api/src/bootstrap/config/runtime-config.ts',
    'apps/api/src/bootstrap/content/campaign-catalog.ts',
    'apps/api/src/bootstrap/content/problem-seeder.ts',
    'apps/api/src/bootstrap/judge/judge-runtime.ts',
    'apps/api/src/bootstrap/lifecycle.ts',
    'apps/api/src/contexts',
    'apps/api/src/domain',
    'apps/api/src/domain/validation.cjs',
    'apps/api/src/domain/validation/primitives.cjs',
    'apps/api/src/domain/validation/manifest.cjs',
    'apps/api/src/domain/validation/projection.cjs',
    'apps/api/src/domain/validation/lifecycle.cjs',
    'apps/api/src/executors',
    'apps/api/src/platform',
    'apps/api/src/platform/contracts/errors.ts',
    'apps/api/src/platform/contracts/ports.ts',
    'apps/api/src/platform/execution/evidence-identity.ts',
    'apps/api/src/platform/execution/execution-spec.ts',
    'apps/api/src/platform/execution/grading-ids.ts',
    'apps/api/src/platform/http/rate-limit.ts',
    'apps/api/src/platform/http/request.ts',
    'apps/api/src/platform/http/response.ts',
    'apps/api/src/platform/messaging/smtp-mailer.ts',
    'apps/api/src/platform/observability/index.ts',
    'apps/api/src/platform/observability/judge-metrics.ts',
    'apps/api/src/platform/observability/logger.ts',
    'apps/api/src/platform/observability/metrics.ts',
    'apps/api/src/platform/observability/routing.ts',
    'apps/api/src/platform/store.ts',
    'apps/api/src/transport',
    'apps/api/src/transport/api-context.ts',
    'apps/api/src/transport/types.ts',
    'apps/api/src/transport/middleware/index.ts',
    'apps/api/src/transport/middleware/compose.ts',
    'apps/api/src/transport/middleware/security-headers.ts',
    'apps/api/src/transport/middleware/telemetry.ts',
    'apps/api/src/transport/middleware/session.ts',
    'apps/api/src/transport/middleware/auth-guard.ts',
    'apps/api/src/transport/middleware/csrf-guard.ts',
    'apps/api/src/transport/middleware/error-handler.ts',
    'apps/api/src/transport/controllers/system-controller.ts',
    'apps/api/src/transport/controllers/static-controller.ts',
    'apps/api/src/transport/router/api-router.ts',
    'apps/api/src/transport/router/http-pipeline.ts',
    'apps/api/src/transport/routes',
    'apps/api/src/transport/routes/index.ts',
    'apps/api/src/transport/routes/types.ts',
    'apps/api/src/transport/routes/system.routes.ts',
    'apps/api/src/transport/routes/identity.routes.ts',
    'apps/api/src/transport/routes/catalog.routes.ts',
    'apps/api/src/transport/routes/authoring.routes.ts',
    'apps/api/src/transport/routes/submission.routes.ts',
    'apps/api/src/transport/routes/judging.routes.ts',
    'apps/api/src/transport/routes/contest.routes.ts',
    'apps/api/src/transport/routes/leaderboard.routes.ts',
    'apps/api/src/transport/routes/game.routes.ts',
    'apps/api/src/transport/routes/audit.routes.ts',
    'apps/api/src/transport/openapi.ts',
    'apps/api/src/transport/openapi/index.ts',
    'apps/api/src/transport/openapi/helpers.ts',
    'apps/api/src/transport/openapi/components.ts',
    'apps/api/src/transport/openapi/system.ts',
    'apps/api/src/transport/openapi/identity.ts',
    'apps/api/src/transport/openapi/audit.ts',
    'apps/api/src/transport/openapi/judging.ts',
    'apps/api/src/transport/openapi/leaderboard.ts',
    'apps/api/src/transport/openapi/catalog.ts',
    'apps/api/src/transport/openapi/submission.ts',
    'apps/api/src/transport/openapi/contest.ts',
    'apps/api/src/transport/openapi/authoring.ts',
    'apps/api/src/transport/openapi/game.ts',
    'packages/contracts',
    'packages/contracts/src/preview-filter.cjs',
    'packages/judge-algorithm',
    'packages/judge-patterns',
    'packages/judge-sysdesign',
    'workers/sql/src/codenavi_sql',
    'workers/sql/src/codenavi_sql/cli.py',
    'workers/sql/src/codenavi_sql/contracts/protocol.py',
    'workers/sql/src/codenavi_sql/grading/comparator.py',
    'workers/sql/src/codenavi_sql/execution/executor.py',
    'workers/sql/src/codenavi_sql/execution/drivers/postgresql.py',
    'workers/sql/src/codenavi_sql/transport/server.py',
    'workers/sql/src/codenavi_sql/certification/integration.py',
    'content/problems/algorithms',
    'content/problems/sql',
    'content/problems/system-design',
    'content/problems/design-patterns',
    'content/game/campaign.json',
    'content/game/topics.json',
    'infra/README.md',
    'infra/docker/compose.yaml',
    'infra/docker/images.lock.json',
    'infra/docker/app/Dockerfile.web',
    'infra/docker/app/dispatcher-health.mjs',
    'infra/docker/app/web-static-nginx.conf',
    'infra/docker/gateway/Caddyfile',
    'infra/docker/mongo/mongo-entrypoint.sh',
    'infra/docker/mongo/mongo-init.js',
    'infra/docker/sandbox/Dockerfile.sandbox',
    'infra/docker/sandbox/sandbox-mount.yaml',
    'infra/docker/sql/sql-entrypoint.py',
    'infra/scripts/gates/check.mjs',
    'infra/scripts/gates/boundaries.mjs',
    'infra/scripts/certify/certify-local-judges.mjs',
    'infra/scripts/content/content-campaign.mjs',
    'infra/scripts/ops/backup.sh',
    'infra/scripts/ops/restore.sh',
    'infra/scripts/local/prepare-local.mjs',
    'infra/scripts/local/compose.sh',
    'infra/scripts/lib/local-env.mjs',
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

const CONTEXT_NAMES = ['audit', 'authoring', 'catalog', 'contest', 'game', 'identity', 'judging', 'leaderboard', 'submission'];

const WEB_CORE_LAYOUT = {
    state: ['draft-author.mjs', 'draft-storage.mjs', 'draft-store.mjs', 'state.mjs'],
    i18n: ['error-messages.mjs', 'i18n.mjs', 'strings/game.mjs', 'strings/problem-titles.mjs'],
    ui: ['dom.mjs', 'element.mjs', 'icons.mjs', 'markdown.mjs', 'overlay.mjs', 'skin.mjs', 'theme.mjs'],
    http: ['api.mjs', 'catalog-cache.mjs', 'draft-sync-client.mjs'],
    interactions: ['command-search.mjs', 'help-focus.mjs', 'palette-commands.mjs', 'palette.mjs', 'shortcuts.mjs', 'tour.mjs'],
    router: ['navigation.mjs', 'scroll-restoration.mjs'],
};

const WEB_CORE_LAYER_DEPENDENCIES = {
    state: ['state'],
    i18n: ['state', 'i18n'],
    ui: ['state', 'i18n', 'ui'],
    http: ['state', 'i18n', 'ui', 'http', 'router'],
    interactions: ['state', 'i18n', 'ui', 'http', 'interactions'],
    router: ['router'],
};

const WEB_CORE_ALLOWED_EXTERNAL = {
    state: ['apps/web/src/domain/'],
    interactions: ['apps/web/src/domain/'],
};

const DOMAIN_LAYOUT = {
    validation: ['lifecycle.cjs', 'manifest.cjs', 'primitives.cjs', 'projection.cjs'],
};

const PLATFORM_LAYOUT = {
    analytics: ['consent.ts'],
    contracts: ['errors.ts', 'ports.ts'],
    execution: ['evidence-identity.ts', 'execution-spec.ts', 'grading-ids.ts'],
    http: ['rate-limit.ts', 'request.ts', 'response.ts'],
    messaging: ['smtp-mailer.ts'],
    observability: ['index.ts', 'judge-metrics.ts', 'logger.ts', 'metrics.ts', 'routing.ts'],
    store: ['memory-store.ts', 'mongo-store.ts', 'query.ts', 'types.ts'],
};

const BOOTSTRAP_LAYOUT = {
    config: ['runtime-config.ts'],
    content: ['campaign-catalog.ts', 'problem-seeder.ts'],
    judge: ['judge-runtime.ts'],
};

const OPENAPI_LAYOUT = [
    'audit.ts',
    'authoring.ts',
    'catalog.ts',
    'components.ts',
    'contest.ts',
    'game.ts',
    'helpers.ts',
    'identity.ts',
    'index.ts',
    'judging.ts',
    'leaderboard.ts',
    'submission.ts',
    'system.ts',
];

const TRANSPORT_LAYOUT = {
    middleware: [
        'auth-guard.ts',
        'compose.ts',
        'csrf-guard.ts',
        'error-handler.ts',
        'index.ts',
        'security-headers.ts',
        'session.ts',
        'telemetry.ts',
    ],
    controllers: ['static-controller.ts', 'system-controller.ts'],
    router: ['api-router.ts', 'http-pipeline.ts'],
    routes: [
        'audit.routes.ts',
        'authoring.routes.ts',
        'catalog.routes.ts',
        'contest.routes.ts',
        'game.routes.ts',
        'identity.routes.ts',
        'index.ts',
        'judging.routes.ts',
        'leaderboard.routes.ts',
        'submission.routes.ts',
        'system.routes.ts',
        'types.ts',
    ],
    openapi: OPENAPI_LAYOUT,
};

const SQL_WORKER_LAYOUT = {
    '': ['__init__.py', 'cli.py'],
    contracts: ['__init__.py', 'codec.py', 'errors.py', 'payload.py', 'protocol.py'],
    grading: ['__init__.py', 'comparator.py'],
    execution: ['__init__.py', 'executor.py', 'fault_probe.py', 'policy.py', 'readonly_guard.py', 'readonly_dialect_provisioner.py', 'reaper.py', 'slots.py'],
    'execution/drivers': ['__init__.py', 'common.py', 'mysql.py', 'postgresql.py'],
    transport: ['__init__.py', 'attempt_guard.py', 'pull_worker.py', 'server.py', 'spring_bridge.py'],
    certification: ['__init__.py', 'integration.py'],
};

const SQL_WORKER_LAYER_DEPENDENCIES = {
    contracts: ['contracts'],
    grading: ['contracts', 'grading'],
    execution: ['contracts', 'grading', 'execution'],
    transport: ['contracts', 'execution', 'transport'],
    certification: ['contracts', 'execution', 'certification'],
    cli: ['certification', 'contracts', 'execution', 'grading', 'transport', 'cli'],
};

const DOCKER_LAYOUT = {
    app: ['Dockerfile.web', 'dispatcher-health.mjs', 'web-static-nginx.conf'],
    gateway: ['Caddyfile'],
    mongo: ['mongo-entrypoint.sh', 'mongo-init.js'],
    postgres: ['initdb.d/10-codenavi-app-role.sh'],
    sandbox: ['Dockerfile.sandbox', 'healthcheck.mjs', 'sandbox-mount.yaml', 'seccomp-go-runner.json'],
    sql: ['sql-entrypoint.py'],
};

const INFRA_SCRIPT_GROUPS = {
    gates: ['ci-evidence-gate.mjs', 'ci-suite-runner.mjs', 'boundaries.mjs', 'check-doc-links.mjs', 'check.mjs', 'css-rule-manifest.mjs', 'duplication-baseline.mjs', 'test.mjs'],
    certify: [
        'certify-common.mjs',
        'certify-local-algorithm.mjs',
        'certify-local-judges.mjs',
        'certify-local-pattern.mjs',
        'certify-local-sql.mjs',
        'golden-vectors.mjs',
        'local-command.mjs',
        'merge-sql-evidence.mjs',
        'sysdesign-oracle.mjs',
    ],
    content: [
        'algorithms/advanced_pack.py',
        'algorithms/build_catalog.py',
        'content-campaign.mjs',
        'content-certify.mjs',
        'design-patterns/build_catalog.mjs',
        'design-patterns/packs/behavioral.mjs',
        'design-patterns/packs/creational.mjs',
        'design-patterns/packs/localized-display.mjs',
        'design-patterns/packs/structural.mjs',
        'sql/advanced_pack.py',
        'sql/generate_catalog.py',
        'system-design/generate_expansion.mjs',
    ],
    ops: [
        'backup.sh',
        'benchmark-queue.mjs',
        'capabilities.mjs',
        'capacity-budget.mjs',
        'mongo-integration.mjs',
        'ops-data.cjs',
        'pg-backup.sh',
        'pg-restore.sh',
        'post-restore-grants.sql',
        'reconcile-checks.mjs',
        'reconcile-data.mjs',
        'restore-acceptance.mjs',
        'restore.sh',
        'seed-restore-fixture.mjs',
    ],
    local: ['compose.sh', 'polyglot-projection-sync.mjs', 'prepare-local.mjs', 'spring-ide-browser.mjs', 'spring-ide-canvas.mjs', 'spring-ide-faults.mjs',
        'spring-judge-engine.mjs', 'spring-judge-smoke.mjs', 'spring-result-ack.mjs', 'spring-runtime-load.mjs',
        'spring-sandbox-check.mjs', 'spring-web-browser.mjs', 'spring-web-proof.mjs', 'spring-fault-worker.mjs', 'spring-worker-spawn.mjs'],
    lib: ['command-runner.mjs', 'local-env.mjs', 'restore-fixture.mjs'],
};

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
        'infra/scripts/gates/',
        'infra/scripts/certify/',
        'infra/scripts/content/',
        'infra/scripts/ops/',
        'infra/scripts/local/',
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
        'case-plan.ts',
        'dev-local-sandbox.ts',
        'executor-attestation.ts',
        'executor.ts',
        'gojudge-client.ts',
        'registration.ts',
        'sandbox-contract.ts',
    ]);
});

test('bounded contexts share one layered shape with only http.ts at each root', () => {
    const contextsRoot = 'apps/api/src/contexts';
    const contexts = directoryEntries(contextsRoot)
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    assert.deepEqual(contexts, [...CONTEXT_NAMES].sort(), 'the nine bounded contexts must stay pinned');

    for (const context of contexts) {
        const rootFiles = directoryEntries(`${contextsRoot}/${context}`)
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name)
            .sort();
        assert.deepEqual(rootFiles, ['http.ts'], `${context}/ root may contain only the http.ts entry facade`);
        const facade = read(`${contextsRoot}/${context}/http.ts`);
        const codeLines = facade.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('/**') && !line.trim().startsWith('*') && !line.trim().startsWith('//'));
        assert.ok(codeLines.length <= 2, `${context}/http.ts must stay a thin HTTP facade`);
        assert.match(facade, /export\s+\{[^}]+\}\s+from\s+['"]\.\/controller\/[a-z-]+\.ts['"]/, `${context}/http.ts must re-export its controller`);
        for (const layer of ['controller', 'dto', 'repository', 'service']) {
            const folder = `${contextsRoot}/${context}/${layer}`;
            assert.ok(exists(folder) && statSync(path(folder)).isDirectory(), `${context}/${layer}/ must exist`);
            const modules = directoryEntries(folder).filter((entry) => entry.isFile() && /\.(?:ts|cjs|mjs)$/.test(entry.name));
            assert.ok(modules.length > 0, `${context}/${layer}/ must contain at least one module`);
        }
    }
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

test('infra scripts are grouped by purpose and every package command target resolves', () => {
    const scriptsRoot = 'infra/scripts';
    const rootEntries = directoryEntries(scriptsRoot);
    assert.deepEqual(
        rootEntries.map((entry) => entry.name).sort(),
        Object.keys(INFRA_SCRIPT_GROUPS).sort(),
        'infra/scripts/ root must contain only the purpose folders, never flat scripts',
    );
    for (const entry of rootEntries) {
        assert.ok(entry.isDirectory(), `infra/scripts/${entry.name} must be a directory`);
        assert.deepEqual(
            walkFiles(`${scriptsRoot}/${entry.name}`),
            [...INFRA_SCRIPT_GROUPS[entry.name]].sort(),
            `infra/scripts/${entry.name}/ contains an undeclared or missing script`,
        );
    }
    const pkg = JSON.parse(read('package.json'));
    for (const [name, command] of Object.entries(pkg.scripts)) {
        for (const match of String(command).matchAll(/infra\/scripts\/[A-Za-z0-9_./-]+/g)) {
            assert.ok(exists(match[0]), `package.json script "${name}" points at missing ${match[0]}`);
        }
    }
});

test('content/ stays a data bank; authoring tools live under infra/scripts/content', () => {
    const contentFiles = walkFiles('content');
    assert.ok(contentFiles.length >= 100, `expected the published content bank, saw ${contentFiles.length} files`);
    for (const file of contentFiles) {
        assert.match(file, /\.(?:json|md)$/, `content/${file} must be data or prose; authoring code belongs in infra/scripts/content/`);
    }
    for (const tool of INFRA_SCRIPT_GROUPS.content) {
        assert.ok(exists(`infra/scripts/content/${tool}`), `missing content authoring tool: ${tool}`);
    }
    for (const tool of ['algorithms/build_catalog.py', 'sql/generate_catalog.py', 'design-patterns/build_catalog.mjs']) {
        const source = read(`infra/scripts/content/${tool}`);
        assert.ok(source.includes("content") && /problems/.test(source), `${tool} must resolve its data root under content/problems/`);
    }
});

test('web client core is layered into state, i18n, ui, http and interactions', () => {
    const coreRoot = 'apps/web/src/core';
    const entries = directoryEntries(coreRoot);
    assert.deepEqual(
        entries.map((entry) => entry.name).sort(),
        Object.keys(WEB_CORE_LAYOUT).sort(),
        'apps/web/src/core root may contain only its purpose folders',
    );
    for (const [group, files] of Object.entries(WEB_CORE_LAYOUT)) {
        assert.deepEqual(walkFiles(`${coreRoot}/${group}`), [...files].sort(), `apps/web/src/core/${group}/ layout drifted`);
    }
    for (const [group, files] of Object.entries(WEB_CORE_LAYOUT)) {
        const allowed = WEB_CORE_LAYER_DEPENDENCIES[group];
        for (const file of files) {
            const relativeFile = `${group}/${file}`;
            const source = read(`${coreRoot}/${relativeFile}`);
            for (const match of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
                const targetAbs = resolve(root, coreRoot, dirname(relativeFile), match[1]);
                assert.ok(existsSync(targetAbs) && statSync(targetAbs).isFile(), `${relativeFile} imports missing module ${match[1]}`);
                const repoRelative = relative(root, targetAbs).replaceAll('\\', '/');
                if (repoRelative.startsWith(`${coreRoot}/`)) {
                    const targetLayer = repoRelative.slice(coreRoot.length + 1).split('/')[0];
                    assert.ok(
                        allowed.includes(targetLayer),
                        `${relativeFile} imports ${targetLayer}; allowed core layers: ${allowed.join(', ')}`,
                    );
                } else {
                    const externalAllowed = WEB_CORE_ALLOWED_EXTERNAL[group] ?? [];
                    assert.ok(
                        externalAllowed.some((prefix) => repoRelative.startsWith(prefix)),
                        `${relativeFile} imports outside core: ${repoRelative}`,
                    );
                }
            }
        }
    }
});

test('domain rules keep the validation facade thin over concern modules', () => {
    const domainRoot = 'apps/api/src/domain';
    assert.deepEqual(
        directoryEntries(domainRoot).map((entry) => entry.name).sort(),
        [
            'archive.cjs',
            'archive.d.cts',
            // The one typed entry to the domain facade, plus the declarations that give it a contract.
            'bridge.ts',
            'constants.ts',
            'contest.cjs',
            'contest.d.cts',
            'leaderboard.cjs',
            'leaderboard.d.cts',
            'progression.cjs',
            'progression.d.cts',
            'validation',
            'validation.cjs',
            'validation.d.cts',
        ],
        'domain/ root layout drifted',
    );
    const bridge = read(`${domainRoot}/bridge.ts`);
    for (const moduleName of ['validation', 'contest', 'leaderboard', 'archive', 'progression']) {
        assert.ok(bridge.includes(`requireHere('./${moduleName}.cjs')`), `bridge.ts must load ${moduleName}.cjs`);
        assert.ok(
            bridge.includes(`typeof import('./${moduleName}.cjs')`),
            `bridge.ts must take ${moduleName}.cjs's type from its declaration`,
        );
    }
    assert.deepEqual(walkFiles(`${domainRoot}/validation`), [...DOMAIN_LAYOUT.validation].sort(), 'domain/validation/ layout drifted');
    const facade = read(`${domainRoot}/validation.cjs`);
    for (const moduleName of ['primitives', 'manifest', 'projection', 'lifecycle']) {
        assert.ok(
            facade.includes(`./validation/${moduleName}.cjs`),
            `domain/validation.cjs must re-export ${moduleName}.cjs`,
        );
    }
    const codeLines = facade.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('//'));
    assert.ok(codeLines.length <= 80, 'domain/validation.cjs must stay a thin public facade over validation/');
    assert.ok(!/^function\s/m.test(facade), 'domain/validation.cjs must not define new rule functions');
});

test('api shared kernel, bootstrap and transport follow their folder contracts', () => {
    const platformRoot = 'apps/api/src/platform';
    assert.deepEqual(
        directoryEntries(platformRoot).map((entry) => entry.name).sort(),
        ['analytics', 'contracts', 'execution', 'http', 'messaging', 'observability', 'store', 'store.ts'],
        'platform/ root may hold only store.ts and its concern folders',
    );
    for (const [group, files] of Object.entries(PLATFORM_LAYOUT)) {
        assert.deepEqual(walkFiles(`${platformRoot}/${group}`), [...files].sort(), `platform/${group}/ layout drifted`);
    }

    const bootstrapRoot = 'apps/api/src/bootstrap';
    const bootstrapEntries = directoryEntries(bootstrapRoot);
    assert.deepEqual(
        bootstrapEntries
            .filter((entry) => entry.isFile())
            .map((entry) => entry.name)
            .sort(),
        ['lifecycle.ts'],
        'bootstrap/ root may hold only the lifecycle helper',
    );
    assert.deepEqual(
        bootstrapEntries
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort(),
        Object.keys(BOOTSTRAP_LAYOUT).sort(),
        'bootstrap/ purpose folders drifted',
    );
    for (const [group, files] of Object.entries(BOOTSTRAP_LAYOUT)) {
        assert.deepEqual(walkFiles(`${bootstrapRoot}/${group}`), [...files].sort(), `bootstrap/${group}/ layout drifted`);
    }

    const transportRoot = 'apps/api/src/transport';
    assert.deepEqual(
        directoryEntries(transportRoot).map((entry) => entry.name).sort(),
        ['api-context.ts', 'controllers', 'middleware', 'openapi', 'openapi.ts', 'router', 'routes', 'types.ts'],
        'transport/ root may hold only api-context.ts, types.ts, openapi.ts and its layered concern folders',
    );
    for (const [group, files] of Object.entries(TRANSPORT_LAYOUT)) {
        assert.deepEqual(walkFiles(`${transportRoot}/${group}`), [...files].sort(), `transport/${group}/ layout drifted`);
    }
    const apiContextFacade = read(`${transportRoot}/api-context.ts`);
    const apiContextCodeLines = apiContextFacade.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('/**') && !line.trim().startsWith('*'));
    assert.ok(apiContextCodeLines.length <= 5, 'transport/api-context.ts must stay a thin compatibility facade');
    for (const mwFile of TRANSPORT_LAYOUT.middleware) {
        const mwSrc = read(`${transportRoot}/middleware/${mwFile}`);
        assert.doesNotMatch(mwSrc, /from\s+['"]\.\.\/(?:controllers|router)\//, `transport/middleware/${mwFile} must not depend on controllers/ or router/`);
    }
    const openApiFacade = read(`${transportRoot}/openapi.ts`);
    const facadeCodeLines = openApiFacade.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('/**') && !line.trim().startsWith('*'));
    assert.ok(facadeCodeLines.length <= 2, 'transport/openapi.ts must stay a thin facade');
    assert.match(openApiFacade, /export\s+\{\s*buildOpenApiDocument\s*\}\s+from\s+['"]\.\/openapi\/index\.ts['"]/);
    const openApiIndex = read(`${transportRoot}/openapi/index.ts`);
    for (const file of OPENAPI_LAYOUT) {
        if (['index.ts', 'helpers.ts', 'components.ts'].includes(file)) continue;
        const moduleName = `${file.replace(/\.ts$/, '')}Paths`;
        assert.ok(openApiIndex.includes(moduleName), `transport/openapi/index.ts must compose ${moduleName} from ${file}`);
    }
});

test('SQL worker Python package is layered by contracts, grading, execution, transport and certification', () => {
    const packageRoot = 'workers/sql/src/codenavi_sql';
    const expectedFiles = Object.entries(SQL_WORKER_LAYOUT)
        .flatMap(([group, files]) => files.map((file) => (group ? `${group}/${file}` : file)))
        .sort();
    const actualFiles = walkFiles(packageRoot)
        .filter((file) => file.endsWith('.py'))
        .sort();
    assert.deepEqual(actualFiles, expectedFiles, 'SQL worker source layout drifted from the published layer contract');

    const layerOf = (relative) => {
        const parts = relative.split('/');
        return parts.length === 1 ? parts[0].replace(/\.py$/, '') : parts[0];
    };
    const resolveTarget = (relative, dots, moduleName) => {
        const directory = relative.split('/').slice(0, -1);
        const start = directory.slice(0, Math.max(0, directory.length - (dots.length - 1)));
        return [...start, ...(moduleName ? moduleName.split('.') : [])].filter(Boolean);
    };
    for (const relative of actualFiles) {
        if (relative.endsWith('__init__.py')) continue;
        const source = read(`${packageRoot}/${relative}`);
        const fileLayer = layerOf(relative);
        const allowed = SQL_WORKER_LAYER_DEPENDENCIES[fileLayer];
        assert.ok(allowed, `${relative} belongs to an undeclared SQL worker layer`);
        for (const match of source.matchAll(/^\s*from\s+(\.+)([A-Za-z_][\w.]*)?\s+import\b/gm)) {
            const targetParts = resolveTarget(relative, match[1], match[2]);
            const targetLayer = targetParts[0];
            assert.ok(
                allowed.includes(targetLayer),
                `${relative} imports ${targetParts.join('.')} from layer ${targetLayer}; allowed: ${allowed.join(', ')}`,
            );
            const targetPath = `${packageRoot}/${targetParts.join('/')}`;
            assert.ok(
                exists(`${targetPath}.py`) || (exists(targetPath) && statSync(path(targetPath)).isDirectory()),
                `${relative} imports missing Python module ${targetParts.join('.')}`,
            );
        }
        for (const match of source.matchAll(/codenavi_sql\.([A-Za-z_][\w.]*)/g)) {
            const moduleName = match[1].replace(/\.+$/, '');
            const targetPath = `${packageRoot}/${moduleName.split('.').join('/')}`;
            assert.ok(
                exists(`${targetPath}.py`) || (exists(targetPath) && statSync(path(targetPath)).isDirectory()),
                `${relative} names missing module codenavi_sql.${moduleName}`,
            );
        }
    }
});

test('docker service assets are grouped per service and compose/Dockerfile references resolve', () => {
    const dockerRoot = 'infra/docker';
    const entries = directoryEntries(dockerRoot);
    assert.deepEqual(
        entries.map((entry) => entry.name).sort(),
        ['app', 'compose.yaml', 'gateway', 'images.lock.json', 'mongo', 'postgres', 'sandbox', 'sql'],
        'infra/docker/ root may hold only compose.yaml, images.lock.json and service folders',
    );
    for (const [group, files] of Object.entries(DOCKER_LAYOUT)) {
        assert.deepEqual(walkFiles(`${dockerRoot}/${group}`), [...files].sort(), `infra/docker/${group}/ layout drifted`);
    }

    const compose = read(`${dockerRoot}/compose.yaml`);
    for (const match of compose.matchAll(/context:\s*(\S+)\s*\n\s*dockerfile:\s*(\S+)/g)) {
        const resolvedDockerfile = relative(root, resolve(path(dockerRoot), match[1], match[2])).replaceAll('\\', '/');
        assert.ok(exists(resolvedDockerfile), `compose.yaml dockerfile path does not exist: ${resolvedDockerfile}`);
    }
    for (const match of compose.matchAll(/(?:-\s+|\[")\.\/([A-Za-z0-9_./-]+):/g)) {
        assert.ok(exists(`${dockerRoot}/${match[1]}`), `compose.yaml bind mount does not exist: ${match[1]}`);
    }
    const dockerTexts = [
        ['compose.yaml', compose],
        ['app/Dockerfile.web', read(`${dockerRoot}/app/Dockerfile.web`)],
        ['sandbox/Dockerfile.sandbox', read(`${dockerRoot}/sandbox/Dockerfile.sandbox`)],
    ];
    for (const [name, text] of dockerTexts) {
        for (const match of text.matchAll(/(?:\/app\/|COPY\s+)(infra\/docker\/[A-Za-z0-9_./-]+)/g)) {
            assert.ok(exists(match[1]), `${name} references missing container asset: ${match[1]}`);
        }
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
