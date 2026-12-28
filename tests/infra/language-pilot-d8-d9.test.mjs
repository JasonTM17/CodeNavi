/**
 * Phase 03 D8/D9 audit regression: reruns the clean-tree audit and requires exact
 * canonical parity with the committed evidence JSON, plus semantic assertions for
 * D8.A inventory, D8.B permission/error/replay/day, D9.A Memory vs embedded
 * MongoMemoryServer parity and D9.C public filtering/lifecycle/entrypoints.
 * Never reads plans/ or .git.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAudit, serializeCanonical, EVIDENCE_REL } from '../../infra/release/language-pilot-d8-d9-audit.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const EVIDENCE_PATH = resolve(ROOT, EVIDENCE_REL);
let auditPromise;

function rerunAudit() {
    if (!auditPromise) auditPromise = runAudit();
    return auditPromise;
}

test('language-pilot D8/D9 audit reproduces canonical evidence exactly', async () => {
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

test('D8.A lists all nine context groups with runtime open sites and fixture split', async () => {
    const doc = await rerunAudit();
    const d8a = doc.summary.d8a;
    assert.equal(d8a.totals.groups, 9);
    assert.equal(d8a.groups.length, 9);
    assert.deepEqual(
        d8a.groups.map((group) => group.group).sort(),
        ['audit', 'authoring', 'catalog', 'contest', 'game', 'identity', 'judging', 'leaderboard', 'submission'],
    );
    assert.equal(d8a.totals.businessCollections, 24);
    assert.equal(d8a.totals.infrastructureCollections, 1);
    assert.equal(d8a.totals.runtimeDistinctCollections, 25);
    assert.equal(d8a.totals.contextOpenSites, 24);
    assert.equal(d8a.totals.serviceExposedCollectionProperties, 17);
    assert.equal(d8a.runtimeCollections.length, 25);
    for (const group of d8a.groups) {
        assert.ok(group.collectionCount >= 1, `${group.group} owns at least one collection`);
        assert.equal(group.contextOpenSiteCount, group.collectionCount, `${group.group} opens each owned collection once`);
        assert.ok(group.fixtureApiCallSites >= 1, `${group.group} has fixture usage`);
    }
    assert.equal(d8a.ownership.ownershipDocMatchesGate, true);
    assert.equal(d8a.ownership.dataOwnershipDeclared, 24);
    assert.equal(d8a.ownership.inventoryDocRows, 24);
    assert.deepEqual(d8a.ownership.openSiteOwnerMismatches, []);
    assert.deepEqual(d8a.ownership.runtimeCollectionsMissingOwner, []);
    assert.deepEqual(d8a.ownership.runtimeCollectionsNotInInventoryDoc, []);
    assert.equal(d8a.ownership.fixtureOnlyInRuntimePathCount, 0);
    assert.ok(d8a.ownership.fixtureOnlyCollections.length >= 3);
    assert.equal(d8a.ownership.phantomRuntimeOccurrences['codenavi.contest_registrations'], 0);
    const records = d8a.runtimeCollections.find((row) => row.collection === 'records');
    assert.ok(records);
    assert.equal(records.owner, 'submission');
    assert.equal(records.contextOpenSiteCount, 1);
    assert.ok(records.storeInternalSiteCount >= 1, 'platform store internal reference separated from context open');
    const rateLimits = d8a.runtimeCollections.find((row) => row.collection === 'codenavi.ratelimits');
    assert.ok(rateLimits);
    assert.equal(rateLimits.infrastructure, true);
    assert.equal(rateLimits.owner, 'infrastructure');
});

test('D8.B proves permission-before-hold, send/receive errors, replay and day switch', async () => {
    const doc = await rerunAudit();
    const d8b = doc.summary.d8b;
    const cases = Object.fromEntries(d8b.permissionBeforeQuota.cases.map((entry) => [entry.name, entry]));
    assert.deepEqual(Object.keys(cases).sort(), [
        'guest',
        'invalidTopology',
        'noSubmitPermission',
        'staleRevision',
        'unknownLevel',
        'unverifiedEmail',
    ]);
    assert.deepEqual(cases.guest, { name: 'guest', status: 401, code: 'AUTHENTICATION_REQUIRED', gameRunRowsAfter: 0 });
    assert.deepEqual(cases.noSubmitPermission, {
        name: 'noSubmitPermission',
        status: 403,
        code: 'PERMISSION_DENIED',
        gameRunRowsAfter: 0,
    });
    assert.deepEqual(cases.unverifiedEmail, {
        name: 'unverifiedEmail',
        status: 403,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        gameRunRowsAfter: 0,
    });
    assert.deepEqual(cases.unknownLevel, {
        name: 'unknownLevel',
        status: 404,
        code: 'PROBLEM_NOT_FOUND',
        gameRunRowsAfter: 0,
    });
    assert.deepEqual(cases.invalidTopology, {
        name: 'invalidTopology',
        status: 400,
        code: 'INVALID_TOPOLOGY',
        gameRunRowsAfter: 0,
    });
    assert.deepEqual(cases.staleRevision, {
        name: 'staleRevision',
        status: 409,
        code: 'REVISION_CHANGED',
        gameRunRowsAfter: 0,
    });
    assert.equal(d8b.permissionBeforeQuota.gameRunRowsAfterRejections, 0);
    assert.equal(d8b.permissionBeforeQuota.recordsAfterRejections, 0);
    assert.equal(d8b.permissionBeforeQuota.tasksAfterRejections, 0);
    assert.equal(d8b.permissionBeforeQuota.operationsAfterRejections, 0);
    assert.equal(d8b.permissionBeforeQuota.learnerProfileRunsUsedAfterRejections, 0);
    assert.equal(d8b.permissionBeforeQuota.rejectedAttemptsConsumeQuota, false);
    assert.equal(d8b.permissionBeforeQuota.validSubmit.status, 202);
    assert.equal(d8b.permissionBeforeQuota.validSubmit.counted, true);
    assert.equal(d8b.permissionBeforeQuota.validSubmit.runsUsed, 1);
    assert.equal(d8b.permissionBeforeQuota.validSubmit.gameRunRowsAfter, 1);

    const errors = d8b.sendReceiveErrors;
    assert.equal(errors.throwInfra.verdict, 'SE');
    assert.equal(errors.throwInfra.reasonCode, 'WORKER_FAILURE');
    assert.equal(errors.throwInfra.lifecycle, 'finished');
    assert.equal(errors.throwInfra.detailHasStarsField, false);
    assert.equal(errors.throwInfra.holdSettled, true);
    assert.equal(errors.throwInfra.holdRefs, 0);
    assert.equal(errors.throwInfra.holdRecordLinked, true);
    assert.equal(errors.throwInfra.profileRunsUsedAfter, 1);
    assert.equal(errors.throwInfra.profileTotalStarsAfter, 0);
    assert.equal(errors.throwInfra.mapLevelStars, 0);
    assert.equal(errors.throwInfra.mapLevelEngineStars, 0);
    assert.equal(errors.throwInfra.quotaRestored, false);
    assert.equal(errors.errorObjectReturn.verdict, 'SE');
    assert.equal(errors.errorObjectReturn.reasonCode, 'INVALID_WORKER_RESULT');
    assert.equal(errors.errorObjectReturn.lifecycle, 'finished');
    assert.equal(errors.errorObjectReturn.detailHasStarsField, false);
    assert.equal(errors.errorObjectReturn.holdSettled, true);
    assert.equal(errors.errorObjectReturn.holdRefs, 0);
    assert.equal(errors.errorObjectReturn.profileRunsUsedAfter, 2);
    assert.equal(errors.errorObjectReturn.profileTotalStarsAfter, 0);
    assert.equal(errors.acControl.verdict, 'AC');
    assert.equal(errors.acControl.stars, 3);
    assert.equal(errors.acControl.lifecycle, 'finished');
    assert.equal(errors.acControl.holdSettled, true);
    assert.equal(errors.acControl.profileRunsUsedAfter, 3);
    assert.equal(errors.acControl.profileTotalStarsAfter, 3);

    const replay = d8b.idempotencyReplay;
    assert.equal(replay.replayStatus, 202);
    assert.equal(replay.sameRecordId, true);
    assert.equal(replay.replayCounted, false);
    assert.equal(replay.replayRunsUsed, 1);
    assert.equal(replay.gameRunRowsAfterReplay, 1);
    assert.equal(replay.recordsAfterReplay, 1);
    assert.equal(replay.operationsAfterReplay, 1);
    assert.equal(replay.conflictStatus, 409);
    assert.equal(replay.conflictCode, 'IDEMPOTENCY_CONFLICT');
    assert.equal(replay.gameRunRowsAfterConflict, 1);
    assert.equal(replay.recordsAfterConflict, 1);
    assert.equal(replay.operationsAfterConflict, 1);
    assert.equal(replay.originalRecordPreservedAfterConflict, true);

    const day = d8b.daySwitch;
    assert.equal(day.beforeInstant, '2026-03-03T16:59:59.999Z');
    assert.equal(day.afterInstant, '2026-03-03T17:00:00.000Z');
    assert.equal(day.progressionDayKeys.before, '2026-03-03');
    assert.equal(day.progressionDayKeys.after, '2026-03-04');
    assert.equal(day.progressionDayKeys.flipsAtVietnamMidnight, true);
    assert.equal(day.fixedClockReservation.before.counted, true);
    assert.equal(day.fixedClockReservation.before.dayKey, '2026-03-03');
    assert.equal(day.fixedClockReservation.before.holdSettled, false);
    assert.equal(day.fixedClockReservation.before.holdRefs, 1);
    assert.equal(day.fixedClockReservation.sameDayReplay.counted, false);
    assert.equal(day.fixedClockReservation.sameDayReplay.runsUsed, 1);
    assert.equal(day.fixedClockReservation.sameDayReplay.rowsAfter, 1);
    assert.equal(day.fixedClockReservation.afterMidnightSameDesign.counted, true);
    assert.equal(day.fixedClockReservation.afterMidnightSameDesign.dayKey, '2026-03-04');
    assert.equal(day.fixedClockReservation.afterMidnightSameDesign.runsUsed, 1);
    assert.equal(day.fixedClockReservation.rowsAcrossTwoVietnamDays, 2);
    assert.equal(day.wrongDayKeyCode, 'DAY_KEY_MISMATCH');
    assert.equal(d8b.finalCounts.gameRunRows, 3);
    assert.equal(d8b.finalCounts.records, 3);
    assert.equal(d8b.finalCounts.operations, 3);
    assert.equal(d8b.finalCounts.runsUsed, 3);
    assert.equal(d8b.finalCounts.totalStars, 3);
});

test('D9.A records capability split state and Memory vs embedded Mongo parity', async () => {
    const doc = await rerunAudit();
    const d9a = doc.summary.d9a;
    const split = d9a.staticSplit;
    assert.equal(split.collectionLikeHasAggregate, false);
    assert.equal(split.memoryCollectionHasAggregate, false);
    assert.equal(split.mongoStoreUsesDriverAggregateInternally, true);
    assert.deepEqual(split.readPorts.SubmissionRecordReadPort, [
        'acceptedStarRows',
        'finishedCampaignRecords',
        'finishedSubmitRecords',
        'hasSolvedSubmission',
        'hasSubmission',
        'scoreboardRecords',
        'weeklyCampaignRecords',
    ]);
    assert.deepEqual(split.readPorts.SubmissionAdmissionReadPort, ['submitAdmissionByKeyHash']);
    assert.deepEqual(split.readPorts.ProblemReadPort, ['publicProblemIds']);
    assert.deepEqual(split.readPorts.CatalogQueryPort, ['catalogQuery']);
    assert.equal(split.singleSubmissionRepositoryImplementsRecordAndAdmissionPorts, true);
    assert.equal(split.pickNarrowedPortTypesPresent, true);
    assert.equal(split.pickNarrowedPortCount, 3);
    assert.equal(split.namedNarrowRecordPortsPresent, true);
    assert.deepEqual(split.namedNarrowRecordPorts, {
        ContestRecordReadPort: true,
        GameRecordReadPort: true,
        LeaderboardRecordReadPort: true,
    });
    assert.equal(split.allConsumersUseNamedNarrowPort, true);
    assert.equal(split.catalogQueryPortNamedTypePresent, true);
    assert.equal(split.catalogQueryPortNamedTypeExported, true);
    assert.equal(split.catalogRepositoryImplementsCatalogQueryPort, true);
    assert.equal(split.storeExtendsCatalogQueryPort, true);
    assert.deepEqual(split.catalogQueryAdapterMethodProperties, {
        memoryStoreUsesPortProperty: true,
        mongoStoreUsesPortProperty: true,
    });
    assert.equal(split.catalogQueryParamsTypePresent, true);
    assert.equal(split.catalogQueryDeclarationCount, 1);
    assert.deepEqual(split.catalogQueryDeclarations, [
        { count: 1, file: 'apps/api/src/platform/contracts/ports.ts' },
        { count: 0, file: 'apps/api/src/platform/store/types.ts' },
        { count: 0, file: 'apps/api/src/platform/store/memory-store.ts' },
        { count: 0, file: 'apps/api/src/platform/store/mongo-store.ts' },
    ]);
    assert.equal(split.memoryUpsertHelperPresent, true);
    assert.equal(split.memoryUpsertConstructionSites, 1);
    assert.equal(split.memoryUpsertHelperCallSites, 2);
    assert.deepEqual(d9a.decision.criteria, {
        allConsumersUseNamedNarrowPort: true,
        catalogQueryPortNamedTypeExported: true,
        collectionLikeNoAggregate: true,
        memoryMongoParityAll: true,
        memoryUpsertHelperExtracted: true,
        narrowPickRecordPortsExported: true,
    });
    assert.equal(d9a.decision.allProven, true);
    assert.equal(d9a.decision.decision, 'tick');
    assert.deepEqual(d9a.decision.openGaps, []);
    assert.deepEqual(split.consumesFullRecordPort, []);
    assert.deepEqual(split.consumesProblemPort, ['leaderboard/repository/leaderboard-repository.ts']);
    assert.deepEqual(Object.keys(split.consumers).sort(), [
        'contest/repository/contest-repository.ts',
        'game/repository/game-repository.ts',
        'leaderboard/repository/leaderboard-repository.ts',
    ]);
    for (const consumer of Object.values(split.consumers)) {
        assert.equal(consumer.rawCollectionSource, false, 'no consumer takes raw CollectionLike as read source');
        assert.equal(consumer.recordsFullPort, false, 'no consumer takes the full SubmissionRecordReadPort');
        assert.equal(consumer.namedNarrowRecordPortUsed, true, 'consumer receives its Pick-narrowed record read port');
    }
    const parity = d9a.parity;
    assert.equal(parity.mongodbMemoryServer.binaryVersion, '7.0.24');
    assert.equal(parity.mongodbMemoryServer.embeddedTestMongod, true);
    assert.equal(parity.mongodbMemoryServer.productionMongoUsed, false);
    assert.equal(parity.mongodbMemoryServer.stoppedInFinally, true);
    assert.equal(parity.countsCompared.catalogQueries, 14);
    assert.equal(parity.countsCompared.readPortMethods, 10);
    assert.equal(parity.countsCompared.gameReads, 3);
    assert.equal(parity.parity.catalogParity, true);
    assert.equal(parity.parity.readPortParity, true);
    assert.equal(parity.parity.gameReadParity, true);
    assert.equal(parity.parity.allParity, true);
    assert.deepEqual(parity.mismatches, []);
    assert.deepEqual(parity.summary.catalogTotals.guestFirst.ids, [101, 102, 103]);
    assert.deepEqual(parity.summary.catalogTotals.lastPage.ids, [103]);
    assert.deepEqual(parity.summary.catalogTotals.emptyPage.ids, []);
    assert.deepEqual(parity.summary.catalogTotals.tagArray.ids, [101, 102]);
    assert.deepEqual(parity.summary.catalogTotals.tagLiteral.ids, [101]);
    assert.deepEqual(parity.summary.catalogTotals.qQuoted.ids, [102]);
    assert.deepEqual(parity.summary.catalogTotals.includeHiddenOwner.ids, [101, 102, 103, 104]);
    assert.deepEqual(parity.summary.catalogTotals.otherDomain.ids, [201]);
    assert.deepEqual(parity.summary.learner101, { progress: 'solved', bestStars: 3, bookmarked: true });
    assert.deepEqual(parity.summary.learner102, { progress: 'attempted', bestStars: 0, bookmarked: false });
    assert.deepEqual(parity.summary.learner103, { progress: 'unattempted', bestStars: 0, bookmarked: false });
    assert.equal(parity.summary.gameProfileTotalStars, 6);
    assert.equal(parity.summary.gameWeeklyTotalPlayers, 2);
});

test('D9.C proves public filtering, lifecycle close ownership and entrypoint compatibility', async () => {
    const doc = await rerunAudit();
    const d9c = doc.summary.d9c;
    const filtering = d9c.publicFiltering;
    assert.equal(filtering.sentinelMarkersChecked, 7);
    assert.equal(filtering.totalRequests, 10);
    assert.equal(filtering.totalLeaks, 0);
    assert.equal(filtering.totalForbiddenKeys, 0);
    assert.equal(filtering.zeroLeaks, true);
    assert.equal(filtering.leaderboardTotal, 1);
    assert.equal(filtering.previewModule.systemDesignPreviewHiddenWaveStripped, true);
    assert.equal(filtering.previewModule.systemDesignPreviewHiddenTimelineStripped, true);
    assert.equal(filtering.previewModule.systemDesignPreviewLeaks, 0);
    assert.equal(filtering.previewModule.designPatternPreviewHiddenKeyRejected, true);
    assert.equal(filtering.previewModule.designPatternPreviewRunPhaseCRejected, true);
    for (const response of filtering.requests) {
        assert.equal(response.leaks, 0, `${response.actor} ${response.endpoint} leaks`);
        assert.deepEqual(response.forbiddenKeys, [], `${response.actor} ${response.endpoint} forbidden keys`);
    }
    const guestDetail = filtering.requests.find(
        (entry) => entry.actor === 'guest' && entry.endpoint === 'submissionDetailOwner',
    );
    assert.equal(guestDetail.status, 401);

    const lifecycleAndEntry = d9c.lifecycleAndEntrypoints;
    const lifecycle = lifecycleAndEntry.lifecycle;
    assert.equal(lifecycle.closeBeforeStart.resolved, true);
    assert.equal(lifecycle.closeBeforeStart.doubleCloseResolved, true);
    assert.equal(lifecycle.closeBeforeStart.serverListeningAfterClose, false);
    assert.equal(lifecycle.injectedStore.healthBeforeCloseStatus, 200);
    assert.equal(lifecycle.injectedStore.portEphemeralNon8888, true);
    assert.equal(lifecycle.injectedStore.storeCloseCalls, 0);
    assert.equal(lifecycle.injectedStore.secondCloseResolved, true);
    assert.equal(lifecycle.injectedStore.serverListeningAfterClose, false);
    assert.equal(lifecycle.injectedStore.postCloseConnectionRefused, true);
    assert.equal(lifecycle.ownedStore.storeCloseCallsAfterDoubleClose, 1);
    assert.equal(lifecycle.ownedStore.serverListeningAfterClose, false);
    assert.equal(lifecycle.workerEnabled.closeResolved, true);
    assert.equal(lifecycle.workerEnabled.serverListeningAfterClose, false);

    const entry = lifecycleAndEntry.entrypoints;
    assert.deepEqual(entry.rootScriptsPresent, ['start', 'start:http', 'start:worker']);
    assert.equal(entry.apiPackageMain, './src/app.ts');
    assert.equal(entry.packageMainResolvesToAppTs, true);
    assert.equal(entry.appModuleChildImport.exitCode, 0);
    assert.deepEqual(entry.appModuleChildImport.exportedKeys, ['SlidingRateLimiter', 'createApp']);
    assert.equal(entry.appModuleChildImport.timedOut, false);
    assert.equal(entry.contractsPackageRequire.resolved, true);
    assert.equal(entry.contractsPackageRequire.exportedKeyCount, 18);
    assert.equal(entry.contractsPackageRequire.hasParseSubmissionRequest, true);
    assert.equal(entry.contractsPackageRequire.hasSanitizeSystemDesignPreview, true);
    assert.equal(entry.contractsPackageRequire.hasSanitizeDesignPatternPreview, true);
    assert.equal(entry.judgeRuntimeImportable, true);
    assert.equal(entry.runtimeConfigImportable, true);
    assert.equal(entry.mainEntryExecuted, false);
    assert.equal(entry.workerEntryExecuted, false);

    const structure = lifecycleAndEntry.staticStructure;
    assert.equal(structure.lifecycleModulePresent, true);
    assert.equal(structure.lifecycleFile, 'apps/api/src/bootstrap/lifecycle.ts');
    assert.equal(structure.lifecycleOwnsIdempotentClose, true);
    assert.equal(structure.createAppOwnsStartAndClose, true);
    assert.equal(structure.closePromiseIdempotent, true);
    assert.equal(structure.contractFilterModulesSplit, true);
    assert.equal(structure.previewFilterFile, 'packages/contracts/src/preview-filter.cjs');
    assert.equal(structure.sanitizeSystemDesignPreviewInIndexCjs, false);
    assert.equal(structure.sanitizeDesignPatternPreviewInIndexCjs, false);
    assert.equal(structure.sanitizeSystemDesignPreviewInPreviewFilter, true);
    assert.equal(structure.sanitizeDesignPatternPreviewInPreviewFilter, true);
    assert.equal(structure.previewSanitizersReexportedFromIndexCjs, true);
    assert.deepEqual(structure.contractsRootFiles, [
        'fixture-parity-v1.json',
        'index.cjs',
        'index.d.ts',
        'package.json',
        'tsconfig.json',
        'version-lock-v1.json',
    ]);
    assert.deepEqual(structure.contractsSourceFiles, ['packages/contracts/src/preview-filter.cjs']);
    assert.deepEqual(structure.bootstrapFiles, [
        'apps/api/src/bootstrap/config/runtime-config.ts',
        'apps/api/src/bootstrap/content/campaign-catalog.ts',
        'apps/api/src/bootstrap/content/problem-seeder.ts',
        'apps/api/src/bootstrap/judge/judge-runtime.ts',
        'apps/api/src/bootstrap/lifecycle.ts',
    ]);
    assert.deepEqual(d9c.decision.criteria, {
        contractFilterModulesSplit: true,
        entrypointsCompatible: true,
        lifecycleCloseOwnershipProven: true,
        lifecycleModuleSplitPresent: true,
        publicFilteringZeroLeaks: true,
    });
    assert.equal(d9c.decision.allProven, true);
    assert.equal(d9c.decision.decision, 'tick');
    assert.deepEqual(d9c.decision.openGaps, []);
    assert.deepEqual(doc.summary.boundaries.springLiveServer, 'NOT_RUN_SPRING_LIVE');
    assert.deepEqual(doc.summary.boundaries.ciGithubActions, 'NOT_RUN_CI');
    assert.equal(doc.summary.boundaries.productionMongoUsed, false);
    assert.equal(doc.summary.boundaries.embeddedTestMongodStopped, true);
});
