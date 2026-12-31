/**
 * Phase 76 Android state / ViewModel / Room v3 audit tests.
 *
 * The audit is deterministic and offline. The Node test re-runs the static
 * source inspection against the current tree and validates the recorded
 * Gradle JVM test summary (26 suites / 86 tests / 0 failures / 0 errors /
 * 0 skipped) generated from real JUnit XML by the documented Gradle run.
 * It does not invoke Gradle itself: a cold Android compile exceeds the
 * 120 s Node gate budget on this host, so the Gradle evidence is recorded
 * separately and validated structurally here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
    EVIDENCE_REL,
    BASE_GRADLE_COMMAND,
    OBSERVED_GRADLE_COMMAND,
    canonicalJson,
    normalizeGradleTestRun,
    runAudit,
} from '../../infra/release/android-state-phase76-audit.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const EVIDENCE_PATH = join(ROOT, ...EVIDENCE_REL.split('/'));

function loadEvidence() {
    return JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
}

test('evidence JSON is canonical, LF-only, sorted keys and free of host paths or volatile fields', () => {
    const raw = readFileSync(EVIDENCE_PATH, 'utf8');
    assert.equal(raw.includes('\r'), false, 'evidence JSON must be LF-only');
    assert.equal(raw.endsWith('\n'), true, 'evidence JSON must end with a single newline');
    const parsed = JSON.parse(raw);
    assert.equal(raw, canonicalJson(parsed), 'evidence JSON must be byte-identical to canonical sorted JSON');
    assert.equal(/[A-Za-z]:\\/.test(raw), false, 'evidence must not contain drive-letter host paths');
    assert.equal(/AppData|\/Users\/|hs_err_pid/i.test(raw), false, 'evidence must not contain host path fragments');
    assert.equal(/"wallMs"|"durationMs"|"timestamp"|"generatedAt"|"rootDir"|"hostPath"/i.test(raw), false);
});

test('static audit on the current tree deep-equals committed evidence', () => {
    const evidence = loadEvidence();
    const fresh = runAudit({ rootDir: ROOT, gradleTestRun: evidence.gradleTestRun });
    assert.deepStrictEqual(fresh, evidence);
    assert.deepStrictEqual(runAudit({ rootDir: ROOT, gradleTestRun: evidence.gradleTestRun }), fresh);
});

test('WorkspaceScreen maps immutable WorkspaceUiState through lifecycle collection and one-shot effects', () => {
    const { staticAudit } = loadEvidence();
    const { composeScreen, uiState, oneShotEffects, wiring } = staticAudit;

    assert.equal(composeScreen.exists, true);
    assert.equal(composeScreen.lineCount, 225);
    assert.equal(composeScreen.composableWithViewModelParameter, true);
    assert.equal(composeScreen.statelessStateOverload, true);
    assert.equal(composeScreen.collectsStateWithLifecycle, true);
    assert.equal(composeScreen.lifecycleImportPresent, true);
    assert.equal(composeScreen.collectsOneShotEffectsInLaunchedEffect, true);
    assert.deepStrictEqual(composeScreen.invokesViewModel, {
        onTextChanged: true,
        persistNow: true,
        submit: true,
    });
    for (const field of ['text', 'cursorPosition', 'selectionEnd', 'pendingSave', 'dirty', 'loaded', 'mode', 'problemTitle', 'problemStatement', 'errorMessage', 'submitting']) {
        assert.ok(composeScreen.mappedUiStateFields.includes(field), `screen must map state.${field}`);
    }
    assert.deepStrictEqual(composeScreen.uiStateFieldsNotRendered, ['accountId', 'problemId', 'revisionId', 'restoredFromRoom']);
    assert.deepStrictEqual(composeScreen.stringKeysUsed, [
        'workspace_editor_label',
        'workspace_loading',
        'workspace_save',
        'workspace_status_saved',
        'workspace_status_saving',
        'workspace_submit',
    ]);
    assert.equal(composeScreen.testTags.includes('workspace_editor'), true);
    assert.equal(composeScreen.testTags.includes('workspace_error'), true);
    assert.equal(composeScreen.testTags.includes('workspace_save'), true);

    assert.equal(uiState.dataClassDeclared, true);
    assert.equal(uiState.immutableValsOnly, true);
    assert.equal(uiState.fieldCount, 15);
    assert.equal(uiState.effectOrChannelFieldInsideState, false);
    assert.equal(uiState.fields.includes('submitting'), true);

    assert.equal(oneShotEffects.sealedInterfacePresent, true);
    assert.deepStrictEqual(oneShotEffects.variants, ['NavigateToProblem', 'NavigateToHistory', 'ShowMessage']);
    assert.equal(oneShotEffects.channelBacked, true);
    assert.equal(oneShotEffects.receiveAsFlow, true);
    assert.equal(oneShotEffects.exposedAsStateFlow, true);
    assert.equal(oneShotEffects.trySendCallCount, 6);
    assert.equal(oneShotEffects.trySendOnlyInUserActions, true);
    assert.equal(oneShotEffects.trySendInInit, false);

    // Honest gap: Compose screen compiles in main sources but is not yet hosted by MainActivity/NavHost.
    assert.equal(wiring.workspaceScreenWiredInMainActivity, false);
    assert.equal(wiring.appContainerExposesDraftStore, true);
    assert.equal(wiring.appContainerExposesWorkspaceViewModelFactory, true);
    assert.equal(wiring.lifecycleRuntimeComposeDependencyPresent, true);
    assert.equal(wiring.navHostStatus, 'NOT_IMPLEMENTED_PHASE_12');
});

test('Room v3 stores drafts keyed by accountId + mode + problemId + revisionId with expand-only 2->3 migration', () => {
    const { roomV3 } = loadEvidence().staticAudit;

    assert.equal(roomV3.databaseVersion, 3);
    assert.equal(roomV3.exportSchemaEnabled, true);
    assert.equal(roomV3.databaseDeclaresDraftEntity, true);
    assert.equal(roomV3.draftEntityTable, 'drafts');
    assert.deepStrictEqual(roomV3.draftEntityPrimaryKeys, ['accountId', 'mode', 'problemId', 'revisionId']);
    assert.equal(roomV3.draftEntityFieldCount, 9);
    assert.equal(roomV3.modeColumnPresentInEntity, true);
    assert.equal(roomV3.revisionIdColumnPresentInEntity, true);
    assert.equal(roomV3.baseVersionColumnPresentInEntity, true);
    assert.equal(roomV3.selectionEndColumnPresentInEntity, true);
    assert.equal(roomV3.schemaV3Version, 3);
    assert.deepStrictEqual(roomV3.schemaV3DraftPrimaryKeys, ['accountId', 'mode', 'problemId', 'revisionId']);
    assert.equal(roomV3.schemaV3DraftFieldCount, 9);
    assert.equal(roomV3.schemaV3HasModeColumn, true);
    assert.equal(roomV3.schemaV3MatchesEntityKey, true);
    assert.equal(roomV3.migration1to2Present, true);
    assert.equal(roomV3.migration2to3Present, true);
    assert.equal(roomV3.migration2to3AddsModeColumn, true);
    assert.equal(roomV3.migration2to3PreservesV2RowsWithEmptyMode, true);
    assert.equal(roomV3.allMigrationsRegistered, true);
    assert.equal(roomV3.migrationsCount, 2);
    assert.equal(roomV3.daoDraftSelectQueryCount, 2);
    assert.equal(roomV3.daoDraftSelectQueriesScopedByAllFourKeyColumns, 2);
    assert.equal(roomV3.daoDraftQueriesFullyModeScoped, true);
    assert.equal(roomV3.destructiveFallbackDisabled, true);
    assert.equal(roomV3.viewModelStoresRevisionAsBaseVersion, true);
});

test('FakeApiClient implements every ApiClient method with zero sockets and Phase 09 codecs are fixture-tested', () => {
    const { fakeServer09, stringsParity, sourceTests } = loadEvidence().staticAudit;

    assert.equal(fakeServer09.fakeApiClientImplementsApiClient, true);
    assert.deepStrictEqual(fakeServer09.apiClientMethodNames, ['getCatalog', 'getProblem', 'getSession', 'refreshTokens']);
    assert.deepStrictEqual(fakeServer09.fakeApiClientOverrideMethods, fakeServer09.apiClientMethodNames);
    assert.deepStrictEqual(fakeServer09.missingApiClientMethods, []);
    assert.deepStrictEqual(fakeServer09.extraFakeMethods, []);
    assert.equal(fakeServer09.implementsEveryApiClientMethod, true);
    assert.equal(fakeServer09.zeroSocketClient, true);
    assert.deepStrictEqual(fakeServer09.apiClientSubmitRunHistoryMethods, []);
    assert.equal(fakeServer09.apiClientSubmitRunHistoryMethodsImplemented, false);
    assert.equal(fakeServer09.phase09ContractLockPresent, true);
    assert.equal(fakeServer09.phase09MobileV1ManifestPresent, true);
    assert.equal(fakeServer09.mobileV1FixtureTestFileCount, 4);

    assert.equal(stringsParity.valuesKeyCount, 60);
    assert.equal(stringsParity.valuesEnKeyCount, 60);
    assert.equal(stringsParity.exactKeyParity, true);
    assert.equal(stringsParity.placeholderParity, true);
    assert.equal(stringsParity.workspaceKeyCount, 6);
    assert.equal(stringsParity.workspaceKeysParity, true);
    assert.equal(stringsParity.localeParityTestAsserts15Keys, false);

    assert.deepStrictEqual(sourceTests.testCounts, {
        DraftRecoveryAndRotationTest: 3,
        ModeScopedDraftIsolationTest: 1,
        RoomMigrationTest: 2,
    });
    assert.equal(sourceTests.totalTestsAcrossFocusFiles, 6);
    assert.equal(sourceTests.draftRecoveryCoversRotation, true);
    assert.equal(sourceTests.draftRecoveryCoversProcessDeath, true);
    assert.equal(sourceTests.draftRecoveryCoversAccountIsolation, true);
    assert.equal(sourceTests.draftRecoveryAssertsNoEffectReplay, true);
    assert.equal(sourceTests.modeScopedCoversAlgorithmSqlAndLegacyEmpty, true);
    assert.equal(sourceTests.roomMigrationCovers2to3, true);
});

test('recorded Gradle JVM test run has 26 suites, 86 passing tests and zero failures/errors/skipped', () => {
    const run = loadEvidence().gradleTestRun;
    assert.ok(run, 'gradleTestRun evidence block must be present');
    assert.equal(run.command, OBSERVED_GRADLE_COMMAND);
    assert.equal(run.baseCommand, BASE_GRADLE_COMMAND);
    assert.equal(run.scopeLabel, 'JVM_ROBOLECTRIC_UNIT_TESTS_OFFLINE');
    assert.equal(run.environmentAdaptation, 'base-command-hit-host-paging-file-oom-lowered-gradle-heap-and-kotlin-in-process');
    assert.deepStrictEqual(run.totals, { suites: 26, tests: 86, failures: 0, errors: 0, skipped: 0 });
    assert.equal(run.suites.length, 26);
    assert.equal(run.suites.reduce((n, s) => n + s.tests, 0), 86);
    for (const suite of run.suites) {
        assert.equal(suite.failures, 0, `${suite.name} failures`);
        assert.equal(suite.errors, 0, `${suite.name} errors`);
        assert.equal(suite.skipped, 0, `${suite.name} skipped`);
    }
    assert.equal(run.focusTestCases.length, 6);
    assert.equal(run.focusTestCases.every((tc) => tc.status === 'PASS'), true);
    const bySuite = Object.fromEntries(run.suites.map((s) => [s.name, s.tests]));
    assert.equal(bySuite['dev.codenavi.app.feature.workspace.DraftRecoveryAndRotationTest'], 3);
    assert.equal(bySuite['dev.codenavi.app.feature.workspace.ModeScopedDraftIsolationTest'], 1);
    assert.equal(bySuite['dev.codenavi.app.core.database.RoomMigrationTest'], 2);
    assert.equal(
        run.focusTestCases.some((tc) => tc.name === 'migration2to3PreservesV2DraftsWithEmptyModeAndModeScopedRowsCoexist'),
        true,
    );
});

test('acceptance flags tick items 1 and 2, keep screenshot/handoff item 3 open, and declare NOT_RUN boundaries', () => {
    const evidence = loadEvidence();
    const { acceptance, screenshot } = evidence.staticAudit;
    const { notRun } = evidence;

    assert.equal(acceptance.item1ComposeMappingImmutableStateOneShotEventsModeScopedDraft, true);
    assert.equal(acceptance.item2LifecycleFlowOneShotRoomDraftVersionFakeServer09, true);
    assert.equal(acceptance.item3RecoveryTestsPresent, true);
    assert.equal(acceptance.item3ComposeScreenshotCommitted, false);
    assert.equal(acceptance.item3HandoffComplete, false);
    assert.equal(acceptance.wiringGapsRemain, true);
    assert.equal(screenshot.status, 'NOT_RUN');
    assert.deepStrictEqual(screenshot.committedArtifacts, []);
    assert.deepStrictEqual(notRun, {
        composeScreenshot: 'NOT_RUN_SCREENSHOT',
        physicalDevice: 'NOT_RUN_PHYSICAL_DEVICE',
        talkback: 'NOT_RUN_TALKBACK',
        ci: 'NOT_RUN_CI',
        humanStudy: 'NOT_RUN_HUMAN_STUDY',
    });
});

test('normalizeGradleTestRun rejects failing, skipped or host-path-contaminated recordings', () => {
    const run = loadEvidence().gradleTestRun;
    assert.equal(normalizeGradleTestRun(null), null);

    const withFailure = structuredClone(run);
    withFailure.totals.failures = 1;
    withFailure.suites.find((s) => s.name.includes('ModeScoped')).failures = 1;
    assert.throws(() => normalizeGradleTestRun(withFailure), /zero failures/);

    const withSkip = structuredClone(run);
    withSkip.totals.skipped = 1;
    withSkip.totals.tests -= 1;
    withSkip.suites.find((s) => s.name.includes('DraftRecovery')).tests -= 1;
    withSkip.suites.find((s) => s.name.includes('DraftRecovery')).skipped = 1;
    assert.throws(() => normalizeGradleTestRun(withSkip), /zero failures/);

    const withBadFocus = structuredClone(run);
    withBadFocus.focusTestCases[0].status = 'FAIL';
    assert.throws(() => normalizeGradleTestRun(withBadFocus), /Focused test did not pass/);

    const withHostPath = structuredClone(run);
    withHostPath.command = `${run.command} ${'C'.concat(':', String.fromCharCode(92), 'Users', String.fromCharCode(92), 'example')}`;
    assert.throws(() => normalizeGradleTestRun(withHostPath), /host paths/);

    const withMismatchedTotals = structuredClone(run);
    withMismatchedTotals.totals.tests = 1;
    assert.throws(() => normalizeGradleTestRun(withMismatchedTotals), /does not equal suite sum/);
});
