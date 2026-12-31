/**
 * Phase 03 D8.D (D8.3) audit regression: reruns the clean-tree audit and requires
 * exact canonical parity with the committed evidence JSON, plus semantic
 * assertions for the route facade/ADR sync, import graph, indirect data access
 * findings, and pure in-memory negative controls.
 * Never reads plans/ or .git.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    runAudit,
    serializeCanonical,
    scanSourceGraph,
    EVIDENCE_REL,
} from '../../infra/release/language-pilot-d8d-audit.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EVIDENCE_PATH = resolve(ROOT, EVIDENCE_REL);
let auditPromise;

function rerunAudit() {
    if (!auditPromise) auditPromise = runAudit({ root: ROOT });
    return auditPromise;
}

test('language-pilot D8.D audit reproduces canonical evidence exactly', { timeout: 110000 }, async () => {
    const raw = readFileSync(EVIDENCE_PATH, 'utf8');
    assert.ok(!raw.includes('\r\n'), 'committed evidence must be LF only');
    assert.ok(raw.endsWith('\n'), 'committed evidence must end with newline');
    assert.ok(!/\u1eddI|\u1edfI/.test(raw), 'committed evidence must not contain forbidden sequence');
    const committed = JSON.parse(raw);
    assert.equal(raw, serializeCanonical(committed), 'committed evidence must be canonical sorted JSON');
    const rerun = await rerunAudit();
    assert.deepStrictEqual(rerun, committed, 'audit rerun must equal committed evidence exactly');
    assert.ok(!/\u1eddI|\u1edfI/.test(JSON.stringify(rerun)), 'rerun evidence must not contain forbidden sequence');
});

test('D8.3 test command and ADR 0009 gate pass on clean HEAD', async () => {
    const doc = await rerunAudit();
    const tests = doc.summary.d8_3Tests;
    assert.equal(tests.exitCode, 0);
    assert.equal(tests.signal, null);
    assert.deepEqual(tests.counts, {
        cancelled: 0,
        fail: 0,
        pass: 39,
        skipped: 0,
        suites: 0,
        tests: 39,
        todo: 0,
    });
    assert.equal(tests.allPassed, true);
    assert.deepEqual(tests.files, [
        'tests/api/architecture-layers.test.ts',
        'tests/infra/service-boundaries.test.mjs',
        'tests/infra/folder-layout.test.mjs',
    ]);

    const boundaries = doc.summary.boundaries;
    assert.equal(boundaries.exitCode, 0);
    assert.equal(boundaries.passed, true);
    // 1138 edges / 372 files: 344 files and 1051 edges before the SPA router + draft-sync
    // + simulation-labs wave added 16 web/worker modules (router/navigation.mjs,
    // router/scroll-restoration.mjs, core/http/draft-sync-client.mjs, sql-learning codecs,
    // sysdesign labs modules, go-runner/internal/algorithm/templates/runner.cjs); the
    // contest-entry wave added features/contests/contest-submit.mjs (+1 file, +8 edges);
    // Phase 5 added features/workspace/workspace-lifecycle.mjs (+2 files, +4 edges);
    // the web error/i18n wave added 2 edges (level-session -> i18n, catalog-query -> command-search);
    // the catalog-taxonomy + UI wave added 9 files and 28 edges (topic taxonomy and grouped topic
    // view, core/ui/element.mjs, core/ui/markdown.mjs, core/ui/confirm-modal.mjs,
    // components/support-ticket{,-modal}.mjs and their feature wiring).
    // the mobile-shell wave added components/mobile-nav-drawer.mjs thus +1 file and +9 edges
    // the 200Lab chill-lounge wave added game-chill-guide.mjs, game-chill-lounge.mjs and
    // game-juice.mjs plus their wiring (+3 files, +17 edges): 1164 edges / 376 files.
    // the workspace-IDE wave (LeetCode-grade panes: testcase panel, diagnostics panel,
    // editor prefs, settings popover and their tests) added 15 files / 48 edges:
    // now 1212 edges / 391 files.
    assert.equal(boundaries.internalImportEdges, 1212);
    assert.equal(boundaries.sourceFiles, 391);
    assert.equal(boundaries.importCycles, 0);
    assert.equal(boundaries.apiModules, 153);
    assert.equal(boundaries.trackedOrphans, 0);
    assert.equal(boundaries.collectionsOpenedByContext, 24);
    assert.equal(boundaries.declaredCollections, 24);
    assert.equal(boundaries.inventoryDocRows, 24);
    assert.equal(boundaries.ruleDocRows, 21);
    assert.equal(boundaries.enforcedRules, 21);
    assert.equal(boundaries.documentedExemptions, 0);
    assert.equal(boundaries.rulesDeclaredInGate, 21);
    assert.equal(boundaries.exemptionsDeclared, 0);
    assert.equal(boundaries.orphansDeclared, 0);
    assert.equal(boundaries.structuredCheck.failures, 0);
    assert.deepEqual(boundaries.consistency, {
        collectionsMatchDeclaredOwnership: true,
        gateCyclesMatchStructured: true,
        gateEdgesMatchStructured: true,
        gateFilesMatchStructured: true,
        inventoryRowsMatchDeclaredOwnership: true,
        ruleRowsMatchGateRules: true,
    });
    assert.ok(boundaries.outputLines.length >= 6);
    assert.match(boundaries.outputLines.join('\n'), /Import-cycle gate passed: 0 dependency cycles/);
});

test('route facade catalog, OpenAPI, snapshot and mounted inventory agree with zero mismatches', async () => {
    const doc = await rerunAudit();
    const route = doc.summary.routeFacade;
    assert.equal(route.snapshot.operations, 74);
    assert.deepEqual(route.snapshot.operationsByRole, { canonical: 62, 'legacy-alias': 12 });
    assert.deepEqual(route.snapshot.operationsByMethod, { GET: 42, POST: 32 });
    assert.equal(route.snapshot.devOnlyOperations, 2);
    assert.equal(route.snapshot.nonContractEdgeRoutes, 1);
    assert.equal(route.snapshot.handlerModuleCount, 13);
    assert.equal(route.snapshot.contextControllerHandlerModules, 11);
    assert.equal(route.snapshot.transportHandlerModules, 2);
    assert.equal(route.snapshot.allHandlerModulesExist, true);
    assert.deepEqual(route.snapshot.auditOperations, { count: 2, methods: ['GET', 'GET'] });
    assert.equal(route.snapshot.metaAliasGroupsClaim, 7);
    assert.equal(route.snapshot.metaAliasGroupsAnomaly, false);

    assert.equal(route.routeCatalog.routeFiles, 10);
    assert.equal(route.routeCatalog.groups, 10);
    assert.equal(route.routeCatalog.canonicalEntries, 62);
    assert.equal(route.routeCatalog.legacyAliasEntries, 12);
    assert.equal(route.routeCatalog.groupsWithLegacyAlias, 7);
    assert.equal(route.routeCatalog.distinctCanonicalPaths, 58);
    assert.equal(route.routeCatalog.distinctAliasPaths, 12);
    assert.equal(route.routeCatalog.routeFilesOnlyTypeImports, true);
    assert.equal(route.routeCatalog.routeFileDataAccessSites, 0);
    assert.equal(route.openApiStatic.paths, 70);
    assert.equal(route.openApiStatic.operations, 74);
    assert.equal(route.openApiStatic.scannedFiles, 13);
    assert.equal(route.openApiStatic.pathModuleFiles.length, 10);
    assert.deepEqual(route.openApiStatic.operationsByMethod, { GET: 42, POST: 32 });

    assert.equal(route.inventory.totalRoutes, 75);
    assert.equal(route.inventory.apiBranches, 68);
    assert.equal(route.inventory.edgeRoutes, 7);
    assert.equal(route.inventory.methodWildcardEdgeRoutes, 6);
    assert.deepEqual(route.inventory.nonContractEdgeRoutes, ['* /']);
    assert.equal(route.inventory.matchedSnapshotOperations, 74);
    assert.deepEqual(route.inventory.missingSnapshotOperations, []);
    assert.deepEqual(route.inventory.unmatchedInventoryRoutes, []);
    assert.equal(route.comparisons.mismatchCount, 0);
    assert.deepEqual(route.comparisons.snapshotVsCatalog, {
        extraInSnapshot: [],
        missingInSnapshot: [],
        roleMismatches: [],
    });
    assert.deepEqual(route.comparisons.snapshotVsOpenApi, {
        missingInSnapshot: [],
        snapshotMissingInOpenApi: [],
    });
    assert.deepEqual(route.comparisons.metaCountMismatches, []);
    assert.equal(route.handlers.allHandlerModulesExist, true);
    assert.deepEqual(route.handlers.domainMismatches, []);

    const facade = doc.summary.facade;
    assert.equal(facade.contextCount, 9);
    assert.deepEqual(facade.contextNames, [
        'audit',
        'authoring',
        'catalog',
        'contest',
        'game',
        'identity',
        'judging',
        'leaderboard',
        'submission',
    ]);
    assert.equal(facade.allNineThinFacades, true);
    assert.equal(facade.allNineHaveFourSubstantialLayers, true);
    assert.equal(facade.httpFacadeDeprecatedCommentCount, 0);
    assert.deepEqual(facade.controllerDataAccessSites, []);
    for (const context of facade.contexts) {
        assert.deepEqual(context.rootFiles, ['http.ts']);
        assert.equal(context.httpCodeLineCount, 1);
        assert.equal(context.reexportsOwnController, true);
        assert.equal(context.controllerTargetExists, true);
        assert.equal(context.controllerExportsHandler, true);
        assert.equal(context.httpHasCollectionAccess, false);
        assert.equal(context.httpHasPersistenceQuery, false);
        for (const layer of ['controller', 'dto', 'repository', 'service']) {
            assert.equal(context.layerFacts[layer].present, true);
            assert.equal(context.layerFacts[layer].substantial, true);
        }
    }
    assert.equal(facade.app.contextHttpImports, 9);
    assert.equal(facade.app.apiRoutesEntryCount, 9);
    assert.equal(facade.app.apiRoutesMatchImportedHandlers, true);
    assert.deepEqual(facade.app.handlerNameMismatches, []);
    assert.equal(facade.app.identityCookieHelperImportedSeparately, true);
    assert.equal(facade.app.cookieHelperInApiRoutes, false);
    assert.equal(facade.app.cookieHelperIsHandler, false);
});

test('ADR/doc sync closes facade, contract, README, snapshot-meta and indirect-data gaps', async () => {
    const doc = await rerunAudit();
    const adr = doc.summary.adrSync;
    assert.equal(adr.adr0009.ruleTableRows, 21);
    assert.equal(adr.adr0009.ruleTableMatchesGate, true);
    assert.equal(adr.adr0009.dataOwnershipDeclared, 24);
    assert.equal(adr.adr0009.inventoryDocRows, 24);
    assert.equal(adr.adr0009.ownershipDocMatchesGate, true);
    assert.deepEqual(adr.adr0009.ownershipDocMismatches, []);
    assert.equal(adr.adr0009.exemptionsDeclared, 0);
    assert.equal(adr.adr0009.orphansDeclared, 0);
    assert.equal(adr.adr0009.nineHandlersMountedClaim, true);
    assert.equal(adr.adr0009.nineHandlersMountedMeasured, 9);
    assert.equal(adr.adr0009.nineHandlersMountedMatches, true);
    assert.equal(adr.adr0009.auditOperations, 2);
    assert.equal(adr.adr0009.auditOperationsAllGet, true);
    assert.equal(adr.adr0009.auditControllerPresent, true);
    assert.equal(adr.adr0009.auditHttpFacadePresent, true);
    assert.equal(adr.adr0009.snapshotApiModulesClaim, 153);
    assert.equal(adr.adr0009.measuredApiModules, 153);
    assert.equal(adr.adr0009.snapshotApiModulesMatches, true);
    assert.equal(adr.adr0012.nineContextShapeClaim, true);
    assert.equal(adr.adr0012.choosesHttpTsRouteFacade, true);
    assert.equal(adr.adr0012.measuredNineContextShapeMatches, true);
    assert.equal(adr.adr0012.httpFacadeDeprecatedCommentCount, 0);
    assert.equal(adr.adr0012.deprecatedCommentConflictsWithAdr0012, false);
    assert.equal(adr.docs.apiContracts.staleAuditNoControllerClaim, false);
    assert.equal(adr.docs.apiContracts.staleLegacyRootFacadeLine, null);
    assert.equal(adr.docs.apiContracts.staleLegacyRootFacadeClaim, false);
    assert.equal(adr.docs.apiContracts.auditControllerPresent, true);
    assert.equal(adr.docs.apiContracts.legacyRootModuleCount, 0);
    assert.equal(adr.docs.apiContracts.synced, true);
    assert.equal(adr.docs.readme.importRuleCountClaim, 21);
    assert.equal(adr.docs.readme.importRuleCountMeasured, 21);
    assert.equal(adr.docs.readme.importRuleCountMatches, true);
    assert.equal(adr.docs.readme.apiModulesClaim, 153);
    assert.equal(adr.docs.readme.apiModulesMeasured, 153);
    assert.equal(adr.docs.readme.apiModulesMatches, true);
    assert.equal(adr.docs.architectureCurrent.auditControllerSynced, true);
    assert.equal(adr.mismatchCount, 0);
    assert.deepEqual(adr.mismatches, []);
    assert.equal(adr.syncedWithAdr, true);

    const graph = doc.summary.importGraph;
    assert.equal(graph.filesScanned, 391);
    assert.equal(graph.internalImportEdges, 1212);
    assert.equal(graph.forbiddenImportEdgeCount, 0);
    assert.deepEqual(graph.forbiddenImportEdges, []);
    assert.equal(graph.importCycles, 0);
    assert.deepEqual(graph.cycleFailures, []);
    assert.equal(graph.apiSourceFilesScanned, 153);
    assert.equal(graph.directCollectionAccessOutsideAllowedModules, 0);
    assert.equal(graph.indirectDataAccessConstraintHolds, true);
    assert.equal(graph.dataAccessViolationCount, 0);

    const data = graph.dataAccess;
    assert.equal(data.collectionOpens.total, 34);
    assert.equal(data.collectionOpens.contextRepository, 24);
    assert.equal(data.collectionOpens.platformStore, 8);
    assert.equal(data.collectionOpens.appInfrastructure, 2);
    assert.equal(data.collectionOpens.outsideAllowedZone, 0);
    assert.deepEqual(data.collectionOpens.violations, []);
    assert.equal(data.collectionOpens.allowedFiles.length, 16);
    assert.equal(data.persistenceQueries.allowedFiles.length, 15);
    assert.ok(!data.persistenceQueries.allowedFiles.includes('apps/api/src/bootstrap/content/problem-seeder.ts'));
    assert.equal(data.persistenceQueries.total, 120);
    assert.equal(data.persistenceQueries.contextRepository, 118);
    assert.equal(data.persistenceQueries.platformStore, 0);
    assert.equal(data.persistenceQueries.rateLimitInfrastructure, 2);
    assert.equal(data.persistenceQueries.outsideAllowedZone, 0);
    assert.equal(data.persistenceQueries.violations.length, 0);
    assert.deepEqual(data.persistenceQueries.violations, []);
    assert.equal(data.serviceCollectionHandles.exposedCount, 17);
    assert.equal(data.serviceCollectionHandles.exposedProperties.length, 17);
    assert.equal(data.serviceCollectionHandles.accessSiteCount, 0);
    assert.equal(data.serviceCollectionHandles.violations.length, 0);
    assert.deepEqual(data.serviceCollectionHandles.violations, []);
    assert.equal(data.ctxServiceCalls.total, 44);
    assert.equal(data.ctxServiceCalls.collectionPropertyCalls, 0);
    assert.deepEqual(data.ctxServiceCalls.collectionPropertySites, []);

    const decision = doc.summary.decision;
    assert.equal(decision.allProven, true);
    assert.equal(decision.decision, 'tick');
    assert.deepEqual(decision.criteria, {
        boundariesGateClean: true,
        d8_3TestCommandPassed: true,
        facadeCommentsAndDocsSyncedWithAdr: true,
        indirectDataAccessConstraintsHold: true,
        nineContextsHaveRealStructure: true,
        noConflictingDataOwners: true,
        noForbiddenImportEdges: true,
        noImportCycles: true,
        routeFacadeMatchesSnapshotAndOpenApi: true,
        syntheticViolationsDetectedWithCorrectReason: true,
    });
    assert.equal(decision.openGaps.length, 0);
    assert.deepEqual(decision.openGaps, []);
    assert.ok(!decision.openGaps.some((gap) => gap.includes('readme-api-modules')));
    assert.ok(!decision.openGaps.some((gap) => gap.includes('http-facade-deprecated-comment')));
    assert.ok(!decision.openGaps.some((gap) => gap.includes('docs-api-contracts')));
    assert.ok(!decision.openGaps.some((gap) => gap.includes('adr0009-snapshot-api-modules')));
    assert.ok(!decision.openGaps.some((gap) => gap.includes('indirect-data-access')));
    assert.ok(!decision.openGaps.some((gap) => gap.includes('service-collection-handle')));
    assert.ok(!decision.openGaps.some((gap) => gap.includes('problem-seeder.ts')));

    const neg = doc.summary.negativeControls;
    assert.equal(neg.totalCases, 14);
    assert.equal(neg.negativeCases, 13);
    assert.equal(neg.legalControls, 1);
    assert.equal(neg.allDetected, true);
    assert.ok(neg.cases.every((entry) => entry.detected));
});

test('pure scanSourceGraph rejects synthetic forbidden edges, cycles and indirect access with exact reasons', () => {
    const edgeScan = scanSourceGraph({
        'apps/api/src/contexts/catalog/controller/catalog-controller.ts':
            "import { CatalogRepository } from '../repository/catalog-repository.ts';\nexport const x = CatalogRepository;\n",
    });
    assert.equal(edgeScan.importCycles, 0);
    assert.equal(edgeScan.forbiddenImportEdges.length, 1);
    assert.deepEqual(edgeScan.forbiddenImportEdges[0].rules, ['context-controller-no-persistence']);
    assert.equal(edgeScan.forbiddenImportEdges[0].spec, '../repository/catalog-repository.ts');

    const cycleScan = scanSourceGraph({
        'apps/api/src/contexts/catalog/service/cycle-a.ts': "import { b } from './cycle-b.ts';\nexport const a = b;\n",
        'apps/api/src/contexts/catalog/service/cycle-b.ts': "import { a } from './cycle-a.ts';\nexport const b = a;\n",
    });
    assert.equal(cycleScan.importCycles, 1);
    assert.ok(cycleScan.cycleFailures.some((line) => line.includes('[import-cycle]')));

    const directScan = scanSourceGraph({
        'apps/api/src/contexts/catalog/service/catalog-service.ts':
            "export function leak(store: any) { return store.collection('records'); }\n",
    });
    assert.deepEqual(
        directScan.dataAccess.collectionOpens.violations.map((entry) => entry.reason),
        ['collection-open-outside-allowed-zone'],
    );

    const foreignScan = scanSourceGraph({
        'apps/api/src/contexts/catalog/repository/catalog-repository.ts':
            "export const leaked = store.collection('records');\n",
    });
    assert.deepEqual(
        foreignScan.dataAccess.collectionOpens.violations.map((entry) => entry.reason),
        ['foreign-collection-open'],
    );
    assert.equal(foreignScan.dataAccess.collectionOpens.violations[0].expectedOwner, 'submission');
    assert.equal(foreignScan.dataAccess.collectionOpens.violations[0].actualContext, 'catalog');

    const indirectScan = scanSourceGraph({
        'apps/api/src/application/codenavi-service.ts':
            'export class CodeNaviService {\n    public revisions: CollectionLike<any>;\n}\n',
        'apps/api/src/bootstrap/content/problem-seeder.ts':
            'export async function seed(service: any) { await service.revisions.updateOne({}, {}); }\n',
    });
    assert.deepEqual(
        indirectScan.dataAccess.persistenceQueries.violations.map((entry) => entry.reason),
        ['persistence-query-outside-allowed-zone'],
    );
    assert.deepEqual(
        indirectScan.dataAccess.serviceCollectionHandles.violations.map((entry) => entry.reason),
        ['service-collection-handle-access'],
    );

    const legalScan = scanSourceGraph({
        'apps/api/src/contexts/catalog/http.ts': "export { handler } from './controller/catalog-controller.ts';\n",
        'apps/api/src/contexts/catalog/controller/catalog-controller.ts':
            "import type { ApiContext } from '../../../transport/api-context.ts';\nexport async function handler(ctx: ApiContext) { return ctx.service.catalogList(ctx.domainId); }\n",
        'apps/api/src/contexts/catalog/service/catalog-service.ts':
            "import { CatalogRepository } from '../repository/catalog-repository.ts';\nexport class CatalogService { constructor(private repo: CatalogRepository) {} }\n",
        'apps/api/src/contexts/catalog/repository/catalog-repository.ts':
            "export class CatalogRepository { problems: any; constructor(private store: any) { this.problems = store.collection('problems'); } }\n",
    });
    assert.deepEqual(legalScan.forbiddenImportEdges, []);
    assert.equal(legalScan.importCycles, 0);
    assert.deepEqual(legalScan.dataAccess.collectionOpens.violations, []);
    assert.deepEqual(legalScan.dataAccess.persistenceQueries.violations, []);
    assert.deepEqual(legalScan.dataAccess.serviceCollectionHandles.violations, []);
    assert.equal(legalScan.dataAccess.collectionOpens.total, 1);
    assert.equal(legalScan.dataAccess.ctxServiceCalls.total, 1);
    assert.equal(legalScan.dataAccess.ctxServiceCalls.collectionPropertyCalls, 0);
});
