/**
 * Phase 77 Android <-> Spring live handoff audit tests.
 *
 * Deterministic and offline at Node gate time: re-runs the static source audit
 * against the current tree, validates the recorded live Spring + Android JVM
 * handoff evidence (production OkHttpApiClient + SessionManager + dual-contract
 * codecs + full unit suite) and the bounded completion decision. The Node test
 * never starts Docker/Spring/Gradle; the recorded Gradle JUnit XML and live
 * Spring probe summary were produced by the documented live audit run.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
    EVIDENCE_REL,
    EXPECTED_ANDROID_DYNAMIC_VALUE,
    EXPECTED_ANDROID_MARKERS,
    EXPECTED_ANDROID_TEST_CLASS,
    EXPECTED_ANDROID_TEST_METHOD,
    EXPECTED_API_CLIENT_METHODS,
    EXPECTED_CATALOG_LIST_MISSING_KEYS,
    EXPECTED_SOURCE_CATALOG_LIST_MISSING_KEYS,
    EXPECTED_SOURCE_CARD_MISSING_KEYS,
    EXPECTED_SOURCE_DETAIL_MISSING_KEYS,
    EXPECTED_SPRING_CATALOG_PAGE_KEYS,
    EXPECTED_SPRING_PROBLEM_CARD_KEYS,
    EXPECTED_SPRING_PROBLEM_DETAIL_KEYS,
    EXPECTED_FAKE_TARGET_TEST_CLASS,
    EXPECTED_FAKE_TARGET_TEST_COUNT,
    EXPECTED_FINAL_BOOKMARK_ROWS,
    EXPECTED_FULL_SUITE_TOTALS,
    EXPECTED_ITEM_MISSING_KEYS,
    EXPECTED_LABELS,
    EXPECTED_NAV_COUNTS,
    EXPECTED_NAV_COUNTS_MARKER,
    EXPECTED_NODE_BOOKMARK_ROWS,
    EXPECTED_OFFLINE_COMPAT_TEST_CLASS,
    EXPECTED_OFFLINE_COMPAT_TEST_COUNT,
    EXPECTED_PROBLEM_PAGE_REQUIRED_KEYS,
    EXPECTED_PROBLEM_SUMMARY_REQUIRED_KEYS,
    EXPECTED_SESSION_MISSING_KEYS,
    EXPECTED_SESSION_REQUIRED_KEYS,
    EXPECTED_SPRING_COMPAT_FUNCTIONS,
    CANONICAL_TRANSPORT_REL,
    canonicalJson,
    evaluateEvidenceInvariants,
    runAudit,
} from '../../infra/release/android-spring-handoff-phase77-audit.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const EVIDENCE_PATH = join(ROOT, ...EVIDENCE_REL.split('/'));

function loadEvidence() {
    return JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));
}

function probesByName(evidence) {
    return Object.fromEntries(evidence.springLive.probes.map((probe) => [probe.name, probe]));
}

function suiteByName(run, className) {
    return run.suites.find((suite) => suite.name === className);
}

test('evidence JSON is canonical, LF-only, sorted keys and free of host paths, ports or volatile fields', () => {
    const raw = readFileSync(EVIDENCE_PATH, 'utf8');
    assert.equal(raw.includes('\r'), false, 'evidence JSON must be LF-only');
    assert.equal(raw.endsWith('\n'), true, 'evidence JSON must end with a newline');
    const parsed = JSON.parse(raw);
    assert.equal(raw, canonicalJson(parsed), 'evidence JSON must be byte-identical to canonical sorted JSON');
    assert.equal(/[A-Za-z]:\\/.test(raw), false, 'evidence must not contain drive-letter host paths');
    assert.equal(/AppData|\/Users\/|hs_err_pid/i.test(raw), false, 'evidence must not contain host path fragments');
    assert.equal(/127\.0\.0\.1|localhost/i.test(raw), false, 'evidence must not contain loopback addresses');
    assert.equal(/"wallMs"|"durationMs"|"timestamp"|"generatedAt"|"rootDir"|"hostPath"|"appPort"|"pgPort"|"containerName"|"sessionSecret"\s*:/i.test(raw), false);
    assert.equal(/"dbPassword"\s*:|"passwordHash"\s*:/i.test(raw), false, 'evidence must not contain secret fields');
});

test('static audit on the current tree deep-equals committed evidence', () => {
    const evidence = loadEvidence();
    const fresh = runAudit({
        rootDir: ROOT,
        springLive: evidence.springLive,
        androidLiveRun: evidence.androidLiveRun,
        androidFullUnitRun: evidence.androidFullUnitRun,
    });
    assert.deepStrictEqual(fresh, evidence);
    assert.deepStrictEqual(
        runAudit({
            rootDir: ROOT,
            springLive: evidence.springLive,
            androidLiveRun: evidence.androidLiveRun,
            androidFullUnitRun: evidence.androidFullUnitRun,
        }),
        fresh,
    );
});

test('evidence invariants pass, completion stays bounded and labels declare NOT_RUN boundaries', () => {
    const evidence = loadEvidence();
    assert.equal(evidence.schemaVersion, 'android-spring-handoff-phase77-evidence-v1');
    assert.equal(evidence.scope, 'local-spring-pg17-live-http-and-android-jvm-client-handoff');
    assert.equal(evidence.invariantsOK, true);
    assert.equal(evidence.completionOK, false);
    assert.deepStrictEqual(evidence.labels, { ...EXPECTED_LABELS });
    assert.equal(evidence.labels.physicalDevice, 'NOT_RUN_PHYSICAL_DEVICE');
    assert.equal(evidence.labels.talkback, 'NOT_RUN_TALKBACK');
    assert.equal(evidence.labels.ciGitHubActions, 'NOT_RUN_CI');
    assert.equal(evidence.labels.humanStudy, 'NOT_RUN_HUMAN_STUDY');
    assert.equal(evidence.labels.oidc, 'NOT_RUN');
    assert.equal(evidence.labels.androidUiLoginFlow, 'NOT_RUN');
    assert.equal(evidence.labels.gradleInNodeTest, 'NOT_RUN_GRADLE_IN_NODE_TEST');
    assert.equal(evidence.labels.androidProductionApiClientSpringCompatibility, 'VERIFIED_LIVE_LOCAL_SPRING_PG17_AND_OFFLINE_DUAL_CONTRACT');
    assert.equal(evidence.labels.androidApiClientLoginRegisterBookmarkMethods, 'IMPLEMENTED_AND_LIVE_VERIFIED');
    assert.equal(evidence.labels.androidFullUnitSuite, 'VERIFIED_LOCAL_JVM_NO_DEVICE_LIVE_TEST_SKIPPED_WITHOUT_ENV');
    assert.deepStrictEqual(evidence.gaps, []);
    assert.equal(Object.values(evidence.invariants).every((value) => value === true), true);
    assert.equal(Object.values(evidence.completion).filter((value) => value === false).length, 8);
    assert.equal(evidence.completion.androidProductionClientCompatibilityProven, true);
    assert.equal(evidence.completion.phase77EvidenceHandoffItemComplete, true);
    assert.equal(evidence.completion.androidUiLoginFlowProven, false);
    assert.equal(evidence.completion.physicalDeviceProven, false);
    assert.equal(evidence.completion.talkbackProven, false);
    assert.equal(evidence.completion.oidcProven, false);
    assert.equal(evidence.completion.ciGitHubActionsProven, false);
    assert.equal(evidence.completion.humanStudyComplete, false);
    assert.equal(evidence.completion.productionReadyOverall, false);
    assert.equal(evidence.completion.completionOK, false);
    const verdict = evaluateEvidenceInvariants(evidence);
    assert.deepStrictEqual(verdict, { ok: true, errors: [] });
});

test('Android production client surface, dual-contract bridge and fake-server 4-target table are recorded from source', () => {
    const { staticAudit, acceptance } = loadEvidence();
    const {
        androidClient, fakeServerFourTargets, wireCodec, springCompatCodec,
        springSource, shapeCompatibility, androidLiveTestSource, offlineCompatTestSource,
    } = staticAudit;

    assert.deepStrictEqual(androidClient.apiClientMethods, [...EXPECTED_API_CLIENT_METHODS]);
    assert.equal(androidClient.apiClientMethodCount, EXPECTED_API_CLIENT_METHODS.length);
    assert.deepStrictEqual(androidClient.apiClientLocalMethods, ['getCatalog', 'getProblem', 'getSession', 'refreshTokens']);
    assert.deepStrictEqual(androidClient.apiClientInheritedMethods, ['register', 'login', 'logout', 'setBookmark']);
    assert.equal(androidClient.apiClientExposesAuthApiClient, true);
    assert.equal(androidClient.apiClientHasLoginMethod, true);
    assert.equal(androidClient.apiClientHasBookmarkMethod, true);
    assert.deepStrictEqual(androidClient.okHttpApiClientMethods, [...EXPECTED_API_CLIENT_METHODS]);
    assert.equal(androidClient.okHttpApiClientHasCookieJar, true);
    assert.equal(androidClient.okHttpApiClientCookieJarOwner, CANONICAL_TRANSPORT_REL);
    assert.equal(androidClient.okHttpApiClientSendsCsrfHeader, true);
    assert.equal(androidClient.okHttpApiClientCsrfHeaderOwner, CANONICAL_TRANSPORT_REL);
    assert.equal(androidClient.okHttpApiClientSendsOriginHeader, true);
    assert.equal(androidClient.okHttpApiClientOriginHeaderOwner, CANONICAL_TRANSPORT_REL);
    assert.equal(androidClient.okHttpApiClientUsesSpringCompatCodec, true);
    assert.equal(androidClient.okHttpApiClientSpringCompatCallCount, 7);
    assert.equal(androidClient.okHttpApiClientUsesSessionTokenBinding, true);
    assert.equal(androidClient.okHttpApiClientNativeAuthHeaderCount, 2);
    assert.equal(androidClient.okHttpApiClientClearSessionOnLogout, true);
    assert.equal(androidClient.inMemoryCookieJarPresent, true);
    assert.equal(androidClient.inMemoryCookieJarHonorsSecureLoopback, true);
    assert.equal(androidClient.inMemoryCookieJarNeverPersists, true);
    assert.equal(androidClient.fakeApiClientImplementsApiClient, true);
    assert.deepStrictEqual(androidClient.fakeApiClientOverrideMethods, ['getCatalog', 'getProblem', 'getSession', 'refreshTokens']);
    assert.equal(androidClient.fakeApiClientMethodCount, EXPECTED_API_CLIENT_METHODS.length);
    assert.equal(androidClient.fakeApiClientDelegatesAuthGateway, true);
    assert.equal(androidClient.fakeApiClientZeroSockets, true);
    assert.equal(androidClient.sessionManagerBindsTokenProvider, true);
    assert.equal(androidClient.inMemoryTokenStorePresent, true);
    assert.equal(androidClient.inMemoryTokenStoreMainSourceClean, true);

    assert.deepStrictEqual(springCompatCodec.functions, [...EXPECTED_SPRING_COMPAT_FUNCTIONS].sort());
    assert.equal(springCompatCodec.functionCount, EXPECTED_SPRING_COMPAT_FUNCTIONS.length);
    assert.equal(springCompatCodec.mapsDocIdToProblemId, true);
    assert.equal(springCompatCodec.acceptsMissingCsrfToken, true);
    assert.equal(springCompatCodec.defaultsTotalToItemsSize, true);
    assert.equal(springCompatCodec.supportsBearerTokenField, true);
    assert.equal(springCompatCodec.rejectsWrongTypesFailClosed, true);
    assert.equal(springCompatCodec.fallbackRevisionPrefix, true);

    assert.equal(offlineCompatTestSource.exists, true);
    assert.equal(offlineCompatTestSource.testAnnotationCount, EXPECTED_OFFLINE_COMPAT_TEST_COUNT);
    assert.equal(offlineCompatTestSource.usesSpringCompatCodec, true);
    assert.equal(offlineCompatTestSource.usesProductionOkHttpApiClient, true);
    assert.equal(offlineCompatTestSource.usesLocalHttpServer, true);
    assert.equal(offlineCompatTestSource.usesSessionManager, true);
    assert.equal(offlineCompatTestSource.checksStrictWireCodecStillRejectsSpringShapes, true);

    // Strict mobile-v1 WireCodec requirements stay untouched; Spring raw shapes still differ statically.
    assert.equal(wireCodec.facadeDelegatesToImplementation, true);
    assert.deepStrictEqual(wireCodec.sessionRequiredKeys, [...EXPECTED_SESSION_REQUIRED_KEYS]);
    assert.deepStrictEqual(wireCodec.problemSummaryRequiredKeys, [...EXPECTED_PROBLEM_SUMMARY_REQUIRED_KEYS]);
    assert.deepStrictEqual(wireCodec.problemPageRequiredKeys, [...EXPECTED_PROBLEM_PAGE_REQUIRED_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.catalogListMissingRequiredKeys, [...EXPECTED_SOURCE_CATALOG_LIST_MISSING_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.catalogListItemMissingRequiredKeys, [...EXPECTED_SOURCE_CARD_MISSING_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.problemDetailMissingRequiredKeys, [...EXPECTED_SOURCE_DETAIL_MISSING_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.guestSessionMissingRequiredKeys, [...EXPECTED_SESSION_MISSING_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.bearerSessionMissingRequiredKeys, [...EXPECTED_SESSION_MISSING_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.cookieSessionMissingRequiredKeys, []);
    assert.equal(shapeCompatibility.loginResponseDecodableByWireCodecSession, true);
    assert.equal(acceptance.strictWireCodecStillRequiresMobileV1Fields, true);

    assert.equal(springSource.authControllerPostMappings, 3);
    assert.equal(springSource.authControllerGetMappings, 1);
    // Contract re-baseline: legacy "/api/v1/session" alias retired in 526821e65.
    // The canonical GET /auth/session must exist exactly once, and the alias must
    // stay gone, so a silent drop or an alias revival both fail here.
    assert.equal(springSource.sessionRouteHasAlias, false);
    assert.equal(springSource.sessionLegacyAliasCount, 0);
    assert.equal(springSource.sessionCanonicalRouteCount, 1);
    assert.equal(springSource.loginIssuesBearerOnNativeHeader, true);
    assert.equal(springSource.registerIssuesBearerOnNativeHeader, true);
    assert.equal(springSource.loginSupportsBodyAudienceHint, true);
    assert.equal(springSource.bearerSessionOmitsCsrfToken, true);
    assert.equal(springSource.guestSessionOmitsCsrfToken, true);
    assert.deepStrictEqual(springSource.bookmarkResponseKeys, ['bookmarked', 'problemId']);
    assert.deepStrictEqual(springSource.catalogPageKeys, [...EXPECTED_SPRING_CATALOG_PAGE_KEYS]);
    assert.deepStrictEqual(springSource.catalogProblemCardKeys, [...EXPECTED_SPRING_PROBLEM_CARD_KEYS]);
    assert.deepStrictEqual(springSource.catalogProblemDetailKeys, [...EXPECTED_SPRING_PROBLEM_DETAIL_KEYS]);

    assert.equal(fakeServerFourTargets.navCountsMarkerPresent, true);
    assert.equal(fakeServerFourTargets.navCountsMarker, EXPECTED_NAV_COUNTS_MARKER);
    assert.deepStrictEqual(fakeServerFourTargets.navCounts, [...EXPECTED_NAV_COUNTS]);
    assert.equal(fakeServerFourTargets.scenariosCount, 4);
    assert.equal(fakeServerFourTargets.maliciousLinkCount, 20);
    assert.equal(fakeServerFourTargets.testFileCount, 1);
    assert.equal(acceptance.fakeServer4TargetsProven, true);

    assert.equal(androidLiveTestSource.testAnnotationCount, 1);
    assert.equal(androidLiveTestSource.usesEnvVar, true);
    assert.equal(androidLiveTestSource.usesProductionOkHttpApiClient, true);
    assert.equal(androidLiveTestSource.usesRawOkHttpClient, false);
    assert.equal(androidLiveTestSource.usesSessionManager, true);
    // Live test still imports the test-only InMemoryTokenStore from src/test (never shipped in src/main).
    assert.equal(androidLiveTestSource.usesInMemoryTokenStore, true);
    assert.equal(staticAudit.androidClient.inMemoryTokenStorePresent, true);
    assert.equal(androidLiveTestSource.usesCookieJar, true);
    assert.equal(androidLiveTestSource.coversAuthLifecycle, true);
    assert.equal(androidLiveTestSource.coversCatalogProblemSession, true);
    assert.equal(androidLiveTestSource.coversCsrfRejection, true);
    assert.equal(androidLiveTestSource.coversBearerLogoutRevocation, true);
});

test('live Spring PostgreSQL 17 probes verify login, session, catalog shape and bookmark safety', () => {
    const evidence = loadEvidence();
    const { spring, probes, bookmarkRowsAfterNodeProbes, bookmarkRowsFinal, logs, sanitization, cleanup } =
        evidence.springLive;
    const byName = probesByName(evidence);

    assert.equal(spring.postgresImage, 'postgres:17');
    assert.equal(spring.containerPrefix, 'codenavi-tc77-');
    assert.equal(spring.flywayMigrationsApplied, 13);
    assert.equal(spring.readyzStatus, 200);
    assert.equal(spring.healthzStatus, 200);
    assert.equal(spring.backend, 'spring-boot-kotlin-postgresql17');
    assert.equal(spring.mongodb, false);
    assert.equal(spring.loopbackOnly, true);
    assert.equal(spring.portNotForbidden8888, true);

    assert.equal(byName['auth.register'].status, 201);
    assert.equal(byName['auth.register'].uid, 1);
    assert.equal(byName['auth.register'].tokenFieldAbsent, true);
    assert.equal(byName['auth.register'].csrfTokenMatchesCookie, true);
    assert.equal(byName['auth.login.cookie'].status, 200);
    assert.equal(byName['auth.login.cookie'].tokenFieldAbsent, true);
    assert.equal(byName['auth.login.cookie'].cookieAttributesMatchRegister, true);
    assert.equal(byName['auth.login.nativeHeader'].tokenEqualsCookieSid, true);
    assert.equal(byName['auth.login.nativeHeader'].tokenFormatOk, true);
    assert.equal(byName['auth.login.nativeBody'].tokenDistinctFromHeader, true);
    assert.equal(byName['auth.login.wrongPassword'].status, 401);
    assert.equal(byName['auth.login.wrongPassword'].errorCode, 'INVALID_CREDENTIALS');

    assert.equal(byName['auth.session.guest'].csrfTokenAbsent, true);
    assert.equal(byName['auth.session.cookie'].csrfTokenMatchesCookie, true);
    assert.equal(byName['auth.session.bearer'].csrfTokenAbsent, true);

    assert.equal(byName['catalog.list.bearer'].status, 200);
    assert.deepStrictEqual(byName['catalog.list.bearer'].responseKeys, ['items', 'nextDocId', 'nextSortKey']);
    assert.deepStrictEqual(byName['catalog.list.bearer'].docIds, [9002, 9004]);
    assert.deepStrictEqual(byName['catalog.list.bearer'].missingAndroidSummaryFields, [...EXPECTED_ITEM_MISSING_KEYS]);
    assert.equal(byName['catalog.detail'].status, 200);
    assert.equal(byName['catalog.detail'].metadataAbsent, true);
    assert.equal(byName['catalog.detail'].privateFieldAbsent, true);
    assert.deepStrictEqual(byName['catalog.detail'].missingAndroidSummaryFields, [...EXPECTED_ITEM_MISSING_KEYS]);

    assert.equal(byName['catalog.bookmark.cookieCsrf'].status, 200);
    assert.equal(byName['catalog.bookmark.cookieCsrf'].bookmarked, true);
    assert.equal(byName['catalog.bookmark.cookieNoCsrf'].status, 403);
    assert.equal(byName['catalog.bookmark.cookieNoCsrf'].errorCode, 'CSRF_INVALID');
    assert.equal(byName['catalog.bookmark.cookieUncheck'].bookmarked, false);
    assert.equal(byName['catalog.bookmark.cookieUncheck'].dbRowCount, 0);
    assert.equal(byName['catalog.bookmark.cookieRecheck'].bookmarked, true);
    assert.equal(byName['catalog.bookmark.cookieRecheck'].dbRowCount, 1);
    assert.equal(byName['catalog.bookmark.bearer'].status, 200);
    assert.equal(byName['catalog.bookmark.bearer'].problemId, 9004);
    assert.equal(byName['catalog.bookmark.bearer'].bookmarked, true);
    assert.equal(byName['catalog.bookmark.draft'].status, 404);
    assert.equal(byName['catalog.bookmark.draft'].errorCode, 'PROBLEM_NOT_FOUND');
    assert.equal(byName['catalog.bookmark.unauth'].status, 401);
    assert.equal(byName['catalog.bookmark.unauth'].errorCode, 'AUTH_REQUIRED');

    assert.deepStrictEqual(bookmarkRowsAfterNodeProbes, [...EXPECTED_NODE_BOOKMARK_ROWS]);
    assert.deepStrictEqual(bookmarkRowsFinal, [...EXPECTED_FINAL_BOOKMARK_ROWS]);
    assert.equal(Object.values(logs).every((count) => count === 0), true);
    assert.equal(Object.values(sanitization).every((flag) => flag === false), true);
    assert.deepStrictEqual(cleanup, {
        containerRemoved: true,
        leftoverContainersPrefix: 0,
        springProcessStopped: true,
        tempDirectoryCleaned: true,
    });
});

test('recorded Android JVM focused run passed production client, dual-contract and fake 4-target suites', () => {
    const { androidLiveRun, androidFullUnitRun, acceptance } = loadEvidence();
    const markers = androidLiveRun.probeMarkers;

    assert.deepStrictEqual(androidLiveRun.targetClasses, [
        EXPECTED_ANDROID_TEST_CLASS, EXPECTED_OFFLINE_COMPAT_TEST_CLASS, EXPECTED_FAKE_TARGET_TEST_CLASS,
    ]);
    assert.deepStrictEqual(androidLiveRun.totals, {
        suites: 3, tests: 1 + EXPECTED_OFFLINE_COMPAT_TEST_COUNT + EXPECTED_FAKE_TARGET_TEST_COUNT,
        failures: 0, errors: 0, skipped: 0,
    });
    assert.equal(suiteByName(androidLiveRun, EXPECTED_ANDROID_TEST_CLASS).tests, 1);
    assert.equal(suiteByName(androidLiveRun, EXPECTED_OFFLINE_COMPAT_TEST_CLASS).tests, EXPECTED_OFFLINE_COMPAT_TEST_COUNT);
    assert.equal(suiteByName(androidLiveRun, EXPECTED_FAKE_TARGET_TEST_CLASS).tests, EXPECTED_FAKE_TARGET_TEST_COUNT);
    assert.equal(androidLiveRun.testCases.length, androidLiveRun.totals.tests);
    assert.equal(androidLiveRun.testCases.every((tc) => tc.status === 'PASS'), true);
    const liveCases = androidLiveRun.testCases.filter((tc) => tc.className === EXPECTED_ANDROID_TEST_CLASS);
    assert.equal(liveCases.length, 1);
    assert.equal(liveCases[0].name, EXPECTED_ANDROID_TEST_METHOD);
    assert.equal(androidLiveRun.scopeLabel, 'JVM_PRODUCTION_OKHTTP_API_CLIENT_LIVE_LOCAL_SPRING_PLUS_OFFLINE_DUAL_CONTRACT_NO_DEVICE');
    assert.equal(androidLiveRun.rerunSafeguard, 'OWN_TEST_RESULTS_DIR_CLEARED_BEFORE_GRADLE_RUN');
    assert.equal(androidLiveRun.fakeServerFourTargetMarker, EXPECTED_NAV_COUNTS_MARKER);
    assert.ok(androidLiveRun.command.includes('--offline'));
    assert.ok(androidLiveRun.command.includes(EXPECTED_ANDROID_TEST_CLASS));
    assert.ok(androidLiveRun.command.includes(EXPECTED_OFFLINE_COMPAT_TEST_CLASS));
    assert.ok(androidLiveRun.command.includes(EXPECTED_FAKE_TARGET_TEST_CLASS));

    for (const [key, value] of Object.entries(EXPECTED_ANDROID_MARKERS)) {
        assert.equal(markers[key], value, `marker ${key}`);
    }
    assert.equal(markers.TC77_ANDROID_API_CLIENT_REGISTER_USER_ID, EXPECTED_ANDROID_DYNAMIC_VALUE);
    assert.equal(markers.TC77_ANDROID_API_CLIENT_SESSION_BEARER_USER_ID, EXPECTED_ANDROID_DYNAMIC_VALUE);
    assert.equal(
        Object.keys(markers).length,
        Object.keys(EXPECTED_ANDROID_MARKERS).length + 2,
    );

    assert.equal(acceptance.androidProductionApiClientRegisterLoginLogoutLiveVerified, true);
    assert.equal(acceptance.androidProductionApiClientSessionCatalogProblemLiveVerified, true);
    assert.equal(acceptance.androidProductionApiClientBookmarkCsrfAndBearerLiveVerified, true);
    assert.equal(acceptance.androidApiClientExposesLoginRegisterLogoutBookmark, true);
    assert.equal(acceptance.androidDualContractOfflineTestsPassed, true);
    assert.equal(acceptance.androidOkHttpApiClientSpringCompatible, true);
    assert.equal(acceptance.androidAppEndToEndLoginBookmarkAgainstSpringProven, true);
    assert.equal(acceptance.phase77HandoffItemFullySatisfied, true);

    assert.deepStrictEqual(androidFullUnitRun.totals, { ...EXPECTED_FULL_SUITE_TOTALS });
    assert.equal(androidFullUnitRun.suites.length, EXPECTED_FULL_SUITE_TOTALS.suites);
    assert.equal(androidFullUnitRun.suites.every((suite) => suite.failures === 0 && suite.errors === 0), true);
    assert.equal(suiteByName(androidFullUnitRun, EXPECTED_ANDROID_TEST_CLASS).skipped, 1);
    assert.equal(suiteByName(androidFullUnitRun, EXPECTED_OFFLINE_COMPAT_TEST_CLASS).tests, EXPECTED_OFFLINE_COMPAT_TEST_COUNT);
    assert.equal(suiteByName(androidFullUnitRun, EXPECTED_OFFLINE_COMPAT_TEST_CLASS).skipped, 0);
    assert.equal(androidFullUnitRun.scopeLabel, 'FULL_ANDROID_JVM_UNIT_SUITE_NO_DEVICE_LIVE_SPRING_SKIPPED_WITHOUT_ENV');
    assert.equal(androidFullUnitRun.rerunSafeguard, 'OWN_TEST_RESULTS_DIR_CLEARED_BEFORE_GRADLE_RUN');
    assert.ok(androidFullUnitRun.command.includes('--offline'));
    assert.ok(androidFullUnitRun.command.includes(':app:testDebugUnitTest'));
    assert.equal(acceptance.androidFullUnitSuiteVerified, true);
});
