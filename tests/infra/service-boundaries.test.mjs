/**
 * Self-test for the ADR 0009 boundary gate (infra/scripts/gates/boundaries.mjs).
 *
 * The gate is the only thing that keeps "modular monolith" from decaying back into
 * a flat API, so it needs the same treatment as production code: each rule is
 * proven to fire on an illegal edge and to stay silent on the legal edge next to
 * it, the live tree is proven clean, and the reachability half is proven to fire
 * on an orphan nobody imports. Without this, deleting or neutering a rule would
 * keep `npm run check` green.
 *
 * The two inventory halves are tested the same way: a synthetic footprint first (so every failure mode is
 * reachable without corrupting the repository), then the live tree and the live doc, so neither the
 * enforced ownership map nor the migration list published to humans can drift silently.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
    RULES,
    EXCEPTIONS,
    ORPHANS,
    DATA_OWNERSHIP,
    INVENTORY_DOC,
    RULE_DOC,
    violationsFor,
    cycleFindings,
    checkBoundaries,
    reachabilityFindings,
    dataOwnershipFindings,
    ownershipDocFindings,
    ruleDocFindings,
} from '../../infra/scripts/gates/boundaries.mjs';

// `from` carries its extension (a real file path), `to` is extension-stripped the
// way resolveSpecifier produces it.
const CASES = [
    {
        rule: 'domain-pure',
        illegal: ['apps/api/src/domain/contest.cjs', 'apps/api/src/platform/store'],
        legal: ['apps/api/src/domain/contest.cjs', 'apps/api/src/domain/leaderboard.cjs'],
    },
    {
        rule: 'platform-leaf',
        illegal: ['apps/api/src/platform/store.ts', 'apps/api/src/contexts/judging/judging-context'],
        legal: ['apps/api/src/platform/store.ts', 'apps/api/src/domain/contest.cjs'],
    },
    {
        rule: 'context-no-siblings',
        illegal: ['apps/api/src/contexts/judging/service/judging-context.ts', 'apps/api/src/contexts/submission/service/submission-context'],
        legal: ['apps/api/src/contexts/judging/service/judging-context.ts', 'apps/api/src/contexts/judging/queue'],
    },
    {
        rule: 'context-no-composition',
        illegal: ['apps/api/src/contexts/identity/service/auth-service.ts', 'apps/api/src/application/codenavi-service'],
        legal: ['apps/api/src/contexts/identity/service/auth-service.ts', 'apps/api/src/platform/contracts/ports'],
    },
    {
        rule: 'context-dto-pure',
        illegal: ['apps/api/src/contexts/catalog/dto/catalog-dto.ts', 'apps/api/src/contexts/catalog/service/catalog-service'],
        legal: ['apps/api/src/contexts/catalog/dto/catalog-dto.ts', 'apps/api/src/contexts/catalog/dto/catalog-other-dto'],
    },
    {
        rule: 'context-controller-no-persistence',
        illegal: ['apps/api/src/contexts/catalog/controller/catalog-controller.ts', 'apps/api/src/contexts/catalog/repository/catalog-repository'],
        legal: ['apps/api/src/contexts/catalog/controller/catalog-controller.ts', 'apps/api/src/contexts/catalog/service/catalog-service'],
    },
    {
        rule: 'context-service-no-edge',
        illegal: ['apps/api/src/contexts/catalog/service/catalog-service.ts', 'apps/api/src/contexts/catalog/controller/catalog-controller'],
        legal: ['apps/api/src/contexts/catalog/service/catalog-service.ts', 'apps/api/src/contexts/catalog/repository/catalog-repository'],
    },
    {
        rule: 'context-repository-no-use-case',
        illegal: ['apps/api/src/contexts/catalog/repository/catalog-repository.ts', 'apps/api/src/contexts/catalog/service/catalog-service'],
        legal: ['apps/api/src/contexts/catalog/repository/catalog-repository.ts', 'apps/api/src/contexts/catalog/dto/catalog-dto'],
    },
    {
        rule: 'transport-via-http',
        illegal: ['apps/api/src/contexts/catalog/service/catalog-service.ts', 'apps/api/src/transport/api-context'],
        legal: ['apps/api/src/contexts/catalog/controller/catalog-controller.ts', 'apps/api/src/transport/api-context'],
    },
    {
        rule: 'executor-no-facade',
        illegal: ['apps/api/src/executors/sql-executor.ts', 'apps/api/src/application/codenavi-service'],
        legal: ['apps/api/src/executors/sql-executor.ts', 'apps/api/src/platform/contracts/ports'],
    },
    {
        rule: 'executor-track-isolated',
        illegal: ['apps/api/src/executors/sql/executor.ts', 'apps/api/src/executors/algorithm/executor-attestation'],
        legal: ['apps/api/src/executors/sql/executor.ts', 'apps/api/src/platform/execution/evidence-identity'],
    },
    {
        rule: 'transport-no-context',
        illegal: ['apps/api/src/transport/api-context.ts', 'apps/api/src/contexts/judging/judging-context'],
        legal: ['apps/api/src/transport/api-context.ts', 'apps/api/src/application/codenavi-service'],
    },
    {
        rule: 'bootstrap-no-transport',
        illegal: ['apps/api/src/bootstrap/judge/judge-runtime.ts', 'apps/api/src/transport/api-context'],
        legal: ['apps/api/src/bootstrap/content/problem-seeder.ts', 'apps/api/src/application/codenavi-service'],
    },
    {
        rule: 'worker-headless',
        illegal: ['apps/api/src/worker.ts', 'apps/api/src/transport/api-context'],
        legal: ['apps/api/src/worker.ts', 'apps/api/src/bootstrap/judge/judge-runtime'],
    },
    {
        rule: 'packages-no-apps',
        illegal: ['packages/contracts/index.ts', 'apps/api/src/platform/store'],
        legal: ['packages/contracts/index.ts', 'packages/judge-algorithm/index'],
    },
    {
        rule: 'workers-leaf',
        illegal: ['workers/sql/src/sandbox.ts', 'apps/api/src/platform/store'],
        legal: ['workers/sql/src/sandbox.ts', 'packages/contracts/index'],
    },
    {
        rule: 'web-http-only',
        illegal: ['apps/web/src/features/catalog/catalog-view.mjs', 'apps/api/src/app'],
        legal: ['apps/web/src/features/catalog/catalog-view.mjs', 'apps/web/src/core/api'],
    },
    {
        rule: 'web-feature-no-siblings',
        illegal: ['apps/web/src/features/history/history-view.mjs', 'apps/web/src/features/leaderboard/leaderboard-view'],
        legal: ['apps/web/src/features/history/history-view.mjs', 'apps/web/src/features/history/history-filters'],
    },
    {
        rule: 'web-shared-leaf',
        illegal: ['apps/web/src/components/profile-strip.mjs', 'apps/web/src/features/history/history-view'],
        legal: ['apps/web/src/components/profile-strip.mjs', 'apps/web/src/domain/engagement'],
    },
    {
        rule: 'web-domain-leaf',
        illegal: ['apps/web/src/domain/engagement.mjs', 'apps/web/src/components/profile-strip'],
        legal: ['apps/web/src/domain/engagement.mjs', 'apps/web/src/core/i18n'],
    },
    {
        rule: 'content-no-runtime-import',
        illegal: ['apps/api/src/bootstrap/content/problem-seeder.ts', 'content/problems/design-patterns/catalog.json'],
        legal: ['apps/api/src/bootstrap/content/problem-seeder.ts', 'apps/api/src/platform/store'],
    },
];

test('boundary gate declares one testable case per rule, no more and no less', () => {
    const declared = RULES.map((r) => r.id);
    const covered = CASES.map((c) => c.rule);
    assert.deepEqual([...covered].sort(), [...declared].sort(), 'every rule needs an illegal + legal edge case');
    assert.equal(new Set(declared).size, declared.length, 'rule ids must be unique');
    for (const rule of RULES) assert.ok(rule.describe.length > 20, `${rule.id} needs a self-explaining describe`);
});

test('each boundary rule fires on its illegal edge and stays silent on its legal edge', () => {
    for (const { rule, illegal, legal } of CASES) {
        assert.ok(violationsFor(...illegal).includes(rule), `rule ${rule} did not fire on ${illegal[0]} -> ${illegal[1]}`);
        assert.ok(!violationsFor(...legal).includes(rule), `rule ${rule} fired on the legal edge ${legal[0]} -> ${legal[1]}`);
    }
});

const TRANSPORT_EDGE_CASES = [
    ['apps/api/src/contexts/catalog/service/catalog-service.ts', true],
    ['apps/api/src/contexts/catalog/service/catalog-service.ts', true],
    ['apps/api/src/contexts/catalog/dto/catalog-dto.ts', true],
    ['apps/api/src/contexts/catalog/repository/catalog-repository.ts', true],
    ['apps/api/src/contexts/catalog/http-helper.ts', true],
    ['apps/api/src/contexts/catalog/http.ts', false],
    ['apps/api/src/contexts/catalog/controller/catalog-controller.ts', false],
];

test('transport-via-http fires on synthetic non-http paths and allows only http.ts or controller/', () => {
    for (const [from, illegal] of TRANSPORT_EDGE_CASES) {
        const fired = violationsFor(from, 'apps/api/src/transport/api-context').includes('transport-via-http');
        assert.equal(fired, illegal, `${from} produced the wrong transport-via-http verdict`);
    }
});

const EXECUTOR_TRACK_EDGE_CASES = [
    // The original cross-track edge: SQL and Pattern imported algorithm's attestation module, which only
    // re-exported the shared identity helpers. The edge is still cross-track and must stay forbidden.
    ['apps/api/src/executors/sql/executor.ts', 'apps/api/src/executors/algorithm/executor-attestation', true],
    ['apps/api/src/executors/pattern/executor.ts', 'apps/api/src/executors/algorithm/executor-attestation', true],
    ['apps/api/src/executors/algorithm/executor.ts', 'apps/api/src/executors/pattern/executor', true],
    // The root compatibility facades are re-exports too, so reaching another track through one is forbidden.
    ['apps/api/src/executors/sysdesign/executor.ts', 'apps/api/src/executors/algorithm-executor', true],
    ['apps/api/src/executors/sql-executor.ts', 'apps/api/src/executors/algorithm/executor', true],
    // Root files under executors/ that are not this track's facade are shared helpers
    // trying to escape platform/: reaching one is still cross-boundary.
    ['apps/api/src/executors/sql/executor.ts', 'apps/api/src/executors/shared-helper', true],
    ['apps/api/src/executors/pattern/executor.ts', 'apps/api/src/executors/shared-helper', true],
    // Shared dependencies have an explicit home in platform/ and are legal for every track.
    ['apps/api/src/executors/sql/executor.ts', 'apps/api/src/platform/execution/evidence-identity', false],
    ['apps/api/src/executors/pattern/executor.ts', 'apps/api/src/platform/execution/evidence-identity', false],
    ['apps/api/src/executors/algorithm/executor-attestation.ts', 'apps/api/src/platform/execution/evidence-identity', false],
    // A track still uses its own internal modules and its own compatibility facade.
    ['apps/api/src/executors/algorithm/executor.ts', 'apps/api/src/executors/algorithm/executor-attestation', false],
    ['apps/api/src/executors/algorithm-executor.ts', 'apps/api/src/executors/algorithm/executor', false],
    // Non-executor callers may keep consuming the root facades.
    ['apps/api/src/bootstrap/judge/judge-runtime.ts', 'apps/api/src/executors/algorithm-executor', false],
];

test('executor-track-isolated forbids cross-track imports, including via re-export, and allows platform shared code', () => {
    for (const [from, to, illegal] of EXECUTOR_TRACK_EDGE_CASES) {
        const fired = violationsFor(from, to).includes('executor-track-isolated');
        assert.equal(fired, illegal, `${from} -> ${to} produced the wrong executor-track-isolated verdict`);
    }
});

test('the live tree honours every boundary rule', () => {
    const { failures, edges, files, cycles } = checkBoundaries();
    assert.ok(files > 80 && edges > 200, `expected a substantial import graph, saw ${files} files / ${edges} edges`);
    assert.equal(cycles, 0, 'the live import graph must stay acyclic');
    assert.deepEqual(failures, [], `illegal import edges:\n${failures.join('\n')}`);
});

test('import-cycle gate fires on a synthetic cycle and stays silent on a DAG', () => {
    const cyclic = new Map([
        ['apps/api/src/a', ['apps/api/src/b']],
        ['apps/api/src/b', ['apps/api/src/c']],
        ['apps/api/src/c', ['apps/api/src/a']],
    ]);
    const cycle = cycleFindings(cyclic);
    assert.equal(cycle.cycles, 1);
    assert.match(cycle.failures[0], /\[import-cycle\]/);
    assert.match(cycle.failures[0], /apps\/api\/src\/a -> apps\/api\/src\/b -> apps\/api\/src\/c -> apps\/api\/src\/a/);

    const acyclic = new Map([
        ['apps/api/src/a', ['apps/api/src/b']],
        ['apps/api/src/b', ['apps/api/src/c']],
        ['apps/api/src/c', []],
    ]);
    assert.deepEqual(cycleFindings(acyclic).failures, []);
    assert.equal(cycleFindings(acyclic).cycles, 0);
});

test('practice Pattern rendering is owned by shared components, not a sibling feature', () => {
    const workspace = fileURLToPath(new URL('../../apps/web/src/features/workspace/workspace-run-controller.mjs', import.meta.url));
    const shared = fileURLToPath(new URL('../../apps/web/src/components/pattern-studio.mjs', import.meta.url));
    const source = readFileSync(workspace, 'utf8');
    assert.ok(existsSync(shared), 'the shared Pattern renderer must exist at components/pattern-studio.mjs');
    assert.match(source, /components\/pattern-studio\.mjs/, 'workspace must consume the shared Pattern renderer');
    assert.doesNotMatch(source, /from\s+['"]\.\.\/design-patterns\/pattern-studio\.mjs['"]/, 'workspace must not import a sibling feature');
});

test('shared Pattern renderer is partitioned under components/pattern-studio/ behind a thin facade', () => {
    const facadeUrl = new URL('../../apps/web/src/components/pattern-studio.mjs', import.meta.url);
    const facade = readFileSync(facadeUrl, 'utf8');
    assert.match(facade, /\.\/pattern-studio\/index\.mjs/, 'the root facade must delegate to the pattern-studio folder');
    const folder = fileURLToPath(new URL('../../apps/web/src/components/pattern-studio', import.meta.url));
    for (const file of ['index.mjs', 'blueprint.mjs', 'verdict.mjs', 'labels.mjs']) {
        assert.ok(existsSync(`${folder}/${file}`), `components/pattern-studio/${file} must exist`);
    }
    const sources = [facadeUrl, ...['index.mjs', 'blueprint.mjs', 'verdict.mjs', 'labels.mjs'].map((file) => new URL(`../../apps/web/src/components/pattern-studio/${file}`, import.meta.url))];
    let resolvedEdges = 0;
    for (const sourceUrl of sources) {
        const source = readFileSync(sourceUrl, 'utf8');
        for (const match of source.matchAll(/\bfrom\s+['"](\.[^'"]+)['"]/g)) {
            resolvedEdges += 1;
            const resolved = new URL(match[1], sourceUrl);
            assert.ok(existsSync(resolved), `${match[1]} must resolve from ${sourceUrl.pathname} to ${resolved.href}`);
        }
    }
    assert.ok(resolvedEdges >= 5, 'the nested Pattern renderer modules must retain their core DOM/i18n imports');
});

test('System Design result rendering is owned by components/system-design/ behind its legacy facade', () => {
    const implementation = fileURLToPath(new URL('../../apps/web/src/components/system-design/verdict.mjs', import.meta.url));
    const facade = readFileSync(new URL('../../tests/spec-models/components/sd-verdict.mjs', import.meta.url), 'utf8');
    assert.ok(existsSync(implementation), 'components/system-design/verdict.mjs must hold the renderer');
    assert.ok(facade.trim().split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('//')).length <= 2, 'sd-verdict.mjs must stay a thin facade');
    assert.match(facade, /components\/system-design\/verdict\.mjs/);
    const workbench = readFileSync(new URL('../../apps/web/src/components/system-design/workbench.mjs', import.meta.url), 'utf8');
    assert.match(workbench, /from\s+['"]\.\/verdict\.mjs['"]/, 'workbench must consume the local system-design verdict module');
});

test('shared platform Store kernel is partitioned under platform/store/ behind the store.ts facade', () => {
    const root = new URL('../../apps/api/src/platform/', import.meta.url);
    const facade = readFileSync(new URL('store.ts', root), 'utf8');
    for (const file of ['types.ts', 'query.ts', 'memory-store.ts', 'mongo-store.ts']) {
        assert.ok(existsSync(new URL(`store/${file}`, root)), `platform/store/${file} must exist`);
        assert.match(facade, new RegExp(`\\./store/${file.replace('.', '\\.')}`), `store.ts facade must re-export from store/${file}`);
    }
    assert.doesNotMatch(facade, /class\s+(?:MemoryStore|MongoStore)/, 'store.ts must stay a facade, not own the implementations');
});

test('documented exemptions are all still load-bearing (an empty inventory is valid)', () => {
    const { exempted } = checkBoundaries();
    assert.equal(
        exempted,
        EXCEPTIONS.length,
        `${EXCEPTIONS.length - exempted} exemption(s) no longer match a real edge — delete them, they are stale`,
    );
    for (const ex of EXCEPTIONS) {
        assert.ok(ex.reason.length > 30, `${ex.from} -> ${ex.to} needs a real rationale and removal condition`);
        assert.ok(violationsFor(ex.from, ex.to).includes(ex.rule), `${ex.rule} no longer flags the edge it waives`);
    }
});

// A synthetic tree, because the reachability half has to be proven to fire without deleting a real file
// from the repository to make it fire. Ids are extension-stripped the way checkBoundaries stores them.
const SYNTH_IMPORTS = new Map([['apps/api/src/app', ['apps/api/src/contexts/catalog/catalog-context']]]);
const SYNTH_MODULES = new Map([
    ['apps/api/src/app', 'apps/api/src/app.ts'],
    ['apps/api/src/contexts/catalog/catalog-context', 'apps/api/src/contexts/catalog/catalog-context.ts'],
    ['apps/api/src/contexts/catalog/dead-helper', 'apps/api/src/contexts/catalog/dead-helper.ts'],
]);
const entry = (module) => ({ module, reason: 'synthetic fixture orphan for the gate self-test.', removeWhen: 'deleted.' });

test('reachability gate fires on a module no entrypoint imports and stays silent once it is tracked', () => {
    const untracked = reachabilityFindings({ importsFrom: SYNTH_IMPORTS, moduleIds: SYNTH_MODULES, inventory: [] });
    assert.deepEqual(untracked.found, ['apps/api/src/contexts/catalog/dead-helper']);
    assert.equal(untracked.tracked, 1);
    assert.match(untracked.failures.join('\n'), /dead-helper\.ts \[unreachable-module\]/, 'an untracked orphan must fail the build');

    const tracked = reachabilityFindings({
        importsFrom: SYNTH_IMPORTS,
        moduleIds: SYNTH_MODULES,
        inventory: [entry('apps/api/src/contexts/catalog/dead-helper')],
    });
    assert.deepEqual(tracked.failures, [], 'a listed orphan is named debt, not a failure');
});

test('orphan inventory fails when it stops matching the tree, in every direction it can rot', () => {
    const gone = reachabilityFindings({
        importsFrom: SYNTH_IMPORTS,
        moduleIds: SYNTH_MODULES,
        inventory: [entry('apps/api/src/contexts/catalog/deleted-module')],
    });
    assert.match(gone.failures.join('\n'), /\[stale-orphan\] the tracked orphan no longer exists/);

    const wired = reachabilityFindings({
        importsFrom: new Map([['apps/api/src/app', ['apps/api/src/contexts/catalog/dead-helper']]]),
        moduleIds: SYNTH_MODULES,
        inventory: [entry('apps/api/src/contexts/catalog/dead-helper')],
    });
    assert.match(wired.failures.join('\n'), /\[stale-orphan\] a production entrypoint now reaches/);

    const blank = reachabilityFindings({
        importsFrom: SYNTH_IMPORTS,
        moduleIds: SYNTH_MODULES,
        inventory: [
            { module: 'apps/api/src/contexts/catalog/dead-helper', reason: '   ', removeWhen: 'someday' },
            { module: 'apps/api/src/contexts/catalog/dead-helper', reason: 'kept for a reason nobody states twice.' },
        ],
    });
    assert.match(blank.failures.join('\n'), /\[unjustified-orphan\]/, 'an inventory entry must justify itself or the list becomes a parking lot');
});

const countSourceFiles = (dir) =>
    readdirSync(dir, { withFileTypes: true }).reduce(
        (total, entry) =>
            entry.isDirectory() ? total + countSourceFiles(`${dir}/${entry.name}`) : total + (entry.name.endsWith('.ts') ? 1 : 0),
        0,
    );

test('the live tree carries no tracked orphan and every inventory entry explains itself', () => {
    const { failures, tracked, modules } = checkBoundaries();
    assert.deepEqual(failures, [], `boundary violations:\n${failures.join('\n')}`);
    // Independent of the gate's own walker: if the contexts on disk are not all counted, the reachability
    // half is silently measuring less than the tree and its verdict means nothing.
    const contextSources = countSourceFiles(fileURLToPath(new URL('../../apps/api/src/contexts', import.meta.url)));
    assert.ok(
        modules >= contextSources + 3,
        `the gate counted ${modules} API modules but the context directories alone hold ${contextSources}, plus 3 entrypoints`,
    );
    assert.equal(tracked, 0, 'no module under apps/api/src may be unreachable from a production entrypoint');
    assert.equal(
        tracked,
        ORPHANS.length,
        `the unreachable-module count moved to ${tracked}: wire or delete the module, or add a justified inventory entry`,
    );
    for (const orphan of ORPHANS) {
        assert.match(orphan.module, /^apps\/api\/src\/contexts\//, 'tracked debt lives in a context directory, where extraction reaches it');
        assert.ok(orphan.reason.length > 40, `${orphan.module} needs a real reason`);
        assert.ok(orphan.removeWhen.length > 15, `${orphan.module} needs a real removal condition`);
    }
});

const opens = (entries) => new Map(entries.map(([collection, owners]) => [collection, new Set(owners)]));
const owns = (collection, owner) => ({ collection, owner });

test('data-ownership gate is silent on a clean footprint and fires on every way it can rot', () => {
    assert.deepEqual(dataOwnershipFindings({ opens: opens([['codenavi.audit', ['audit']]]), inventory: [owns('codenavi.audit', 'audit')] }).failures, []);
    assert.match(
        dataOwnershipFindings({ opens: opens([['codenavi.secrets', ['audit']]]), inventory: [owns('codenavi.audit', 'audit')] }).failures.join('\n'),
        /contexts\/audit opens codenavi\.secrets \[undeclared-collection\]/,
        'a context opening an undeclared collection must fail the build',
    );
    assert.match(
        dataOwnershipFindings({
            opens: opens([['codenavi.audit', ['audit', 'leaderboard']]]),
            inventory: [owns('codenavi.audit', 'audit')],
        }).failures.join('\n'),
        /\[shared-collection\].*leaderboard/,
        'a second writer is a shared datastore and must fail',
    );
    assert.match(
        dataOwnershipFindings({ opens: opens([['codenavi.audit', ['leaderboard']]]), inventory: [owns('codenavi.audit', 'audit')] }).failures.join('\n'),
        /\[foreign-collection\]/,
    );
    assert.match(
        dataOwnershipFindings({ opens: new Map(), inventory: [owns('codenavi.gone', 'audit')] }).failures.join('\n'),
        /\[stale-ownership\]/,
        'a declaration nobody opens any more has to be removed, the same way a stale exemption does',
    );
});

test('the live datastore footprint is single-owner, declared and consistently named', () => {
    const { failures, collections, owned } = checkBoundaries();
    assert.deepEqual(failures, [], `gate violations:\n${failures.join('\n')}`);
    assert.equal(collections, owned, `${owned} declared owner(s) but ${collections} opened by a context`);
    assert.ok(owned >= 15, `expected a substantial datastore footprint, saw ${owned}`);
    // Derived from the tree, so adding a bounded context cannot silently retire this assertion.
    const contexts = new Set(
        readdirSync(new URL('../../apps/api/src/contexts', import.meta.url), { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name),
    );
    assert.ok(contexts.size >= 8, `expected at least the eight shipped contexts, found ${[...contexts].join(', ')}`);
    for (const entry of DATA_OWNERSHIP) {
        assert.ok(contexts.has(entry.owner), `${entry.collection} must be owned by a real bounded context (${[...contexts].sort().join(', ')})`);
        const native = ['problems', 'bookmarks', 'records', 'tasks', 'record.histories'].includes(entry.collection);
        assert.equal(!!entry.lineage, native, `${entry.collection} lineage flag must match the native Hydro shapes`);
        if (entry.collection.startsWith('codenavi.')) {
            assert.ok(!entry.collection.includes('_'), `${entry.collection}: dotted segments only — the underscore form is how the dead contest module ended up with a phantom collection`);
        }
    }
});

// A synthetic published table, built from the inventory it is supposed to mirror, so the failure modes can
// be exercised without corrupting the real doc. Backticks are concatenated rather than templated because the
// cell syntax is what the parser keys on.
const inventoryDoc = (rows) =>
    '# Database Inventory\n\n## Authoritative collections\n\n' +
    '| Collection | Owning context | Purpose |\n| --- | --- | --- |\n' +
    rows.map(([collection, owner]) => '| `' + collection + '` | ' + owner + ' | purpose |').join('\n') +
    '\n\n## Inventory observations\n\n1. `tasks` is mentioned again here and must not be parsed as a row.\n';

test('the published inventory table is held to DATA_OWNERSHIP in every direction it can rot', () => {
    const clean = inventoryDoc([['codenavi.audit', 'audit'], ['tasks', 'judging']]);
    const inventory = [owns('codenavi.audit', 'audit'), { collection: 'tasks', owner: 'judging' }];
    assert.deepEqual(ownershipDocFindings({ markdown: clean, inventory }).failures, [], 'a matching table must be silent');

    const joins = (cases) => cases.map((c) => c.failures.join('\n')).join('\n');
    assert.match(
        joins([ownershipDocFindings({ markdown: inventoryDoc([['codenavi.audit', 'catalog'], ['tasks', 'judging']]), inventory })]),
        /\[doc-owner-mismatch\] docs\/audit\/database-inventory\.md says catalog, DATA_OWNERSHIP says audit/,
        'a doc that names a different owner than the gate is the drift an extractor would copy',
    );
    assert.match(
        joins([ownershipDocFindings({ markdown: inventoryDoc([['tasks', 'judging']]), inventory })]),
        /codenavi\.audit \[missing-doc-row\].*owned|DATA_OWNERSHIP assigns it to audit/,
    );
    assert.match(
        joins([ownershipDocFindings({ markdown: inventoryDoc([['codenavi.audit', 'audit'], ['tasks', 'judging'], ['codenavi.ghosts', 'audit']]), inventory })]),
        /codenavi\.ghosts \[doc-undeclared-collection\]/,
    );
    assert.match(
        joins([ownershipDocFindings({ markdown: inventoryDoc([['codenavi.audit', 'audit'], ['tasks', 'judging'], ['tasks', 'judging']]), inventory })]),
        /\[duplicate-doc-row\]/,
    );
    assert.match(
        joins([ownershipDocFindings({ markdown: clean.replace('## Authoritative collections', '## Collections'), inventory })]),
        /\[missing-inventory\]/,
    );
    assert.equal(ownershipDocFindings({ markdown: clean, inventory }).documented, 2, 'the prose mention in the next section is not a row');
});

test('the live database-inventory.md publishes exactly the enforced ownership map', () => {
    const { failures, docRows } = checkBoundaries();
    assert.deepEqual(failures, [], `gate violations:\n${failures.join('\n')}`);
    assert.equal(docRows, DATA_OWNERSHIP.length, `${INVENTORY_DOC} must carry one row per DATA_OWNERSHIP entry, not ${docRows}`);
    assert.match(INVENTORY_DOC, /^docs\/audit\//, 'the extraction migration list is published under docs/audit/');
});

const rulesDoc = (ids) =>
    '# ADR 0009\n\n### 5. Boundaries are enforced by a gate, not by review discipline\n\n' +
    '| Rule | Contract | Extraction it protects |\n|---|---|---|\n' +
    ids.map((id) => '| `' + id + '` | contract | extraction |').join('\n') +
    '\n\n### 6. What is explicitly NOT decided here\n\n- No service is split.\n';
const ruleIds = ['domain-pure', 'worker-headless'];

test('the ADR rule table is held to RULES in every direction it can rot', () => {
    const rules = ruleIds.map((id) => ({ id, describe: 'x'.repeat(30), check: () => false }));
    assert.deepEqual(ruleDocFindings({ markdown: rulesDoc(ruleIds), rules }).failures, [], 'a matching table must be silent');

    const seen = (markdown) => ruleDocFindings({ markdown, rules }).failures.join('\n');
    assert.match(seen(rulesDoc(['domain-pure'])), /worker-headless \[missing-rule-row\]/, 'an enforced rule nobody published is an invisible contract');
    assert.match(seen(rulesDoc([...ruleIds, 'ghost-rule'])), /ghost-rule \[doc-undeclared-rule\]/);
    assert.match(seen(rulesDoc([...ruleIds, 'domain-pure'])), /\[duplicate-rule-row\]/);
    assert.match(seen(rulesDoc(ruleIds).replace('### 5. Boundaries are enforced by a gate', '### 5. Enforcement')), /\[missing-rule-section\]/);
    assert.equal(ruleDocFindings({ markdown: rulesDoc(ruleIds), rules }).documented, 2);
});

test('the live ADR publishes exactly the enforced rules', () => {
    const { failures, ruleRows } = checkBoundaries();
    assert.deepEqual(failures, [], `gate violations:\n${failures.join('\n')}`);
    assert.equal(ruleRows, RULES.length, `${RULE_DOC} must publish one row per enforced rule, not ${ruleRows}`);
});


