/**
 * Phase 77 Android <-> Spring live handoff audit tests.
 *
 * Deterministic and offline at Node gate time: re-runs the static source audit
 * against the current tree, validates the recorded live Spring + Android JVM
 * handoff evidence and the exact gaps that keep the Phase 77 handoff item open.
 * The Node test never starts Docker/Spring/Gradle; the recorded Gradle JUnit XML
 * and live Spring probe summary were produced by the documented live audit run.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
    EVIDENCE_REL,
    EXPECTED_ANDROID_MARKERS,
    EXPECTED_API_CLIENT_METHODS,
    EXPECTED_CATALOG_LIST_MISSING_KEYS,
    EXPECTED_FINAL_BOOKMARK_ROWS,
    EXPECTED_ITEM_MISSING_KEYS,
    EXPECTED_LABELS,
    EXPECTED_NAV_COUNTS,
    EXPECTED_NAV_COUNTS_MARKER,
    EXPECTED_NODE_BOOKMARK_ROWS,
    EXPECTED_PROBLEM_PAGE_REQUIRED_KEYS,
    EXPECTED_PROBLEM_SUMMARY_REQUIRED_KEYS,
    EXPECTED_SESSION_MISSING_KEYS,
    EXPECTED_SESSION_REQUIRED_KEYS,
    EXPECTED_ANDROID_TEST_CLASS,
    EXPECTED_ANDROID_TEST_METHOD,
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
    });
    assert.deepStrictEqual(fresh, evidence);
    assert.deepStrictEqual(
        runAudit({ rootDir: ROOT, springLive: evidence.springLive, androidLiveRun: evidence.androidLiveRun }),
        fresh,
    );
});

test('evidence invariants pass, completion stays open and labels declare NOT_RUN boundaries', () => {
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
    assert.equal(evidence.labels.androidApiClientLoginBookmarkMethods, 'NOT_IMPLEMENTED');
    assert.equal(evidence.labels.gradleInNodeTest, 'NOT_RUN_GRADLE_IN_NODE_TEST');
    assert.equal(Object.values(evidence.invariants).every((value) => value === true), true);
    assert.equal(Object.values(evidence.completion).every((value) => value === false), true);
    const verdict = evaluateEvidenceInvariants(evidence);
    assert.deepStrictEqual(verdict, { ok: true, errors: [] });
});

test('Android client surface and fake-server 4-target deep-link table are recorded from source', () => {
    const { staticAudit } = loadEvidence();
    const { androidClient, fakeServerFourTargets, wireCodec, androidLiveTestSource } = staticAudit;

    assert.deepStrictEqual(androidClient.apiClientMethods, [...EXPECTED_API_CLIENT_METHODS]);
    assert.equal(androidClient.apiClientHasLoginMethod, false);
    assert.equal(androidClient.apiClientHasBookmarkMethod, false);
    assert.deepStrictEqual(androidClient.okHttpApiClientMethods, [...EXPECTED_API_CLIENT_METHODS]);
    assert.equal(androidClient.okHttpApiClientHasCookieJar, false);
    assert.equal(androidClient.okHttpApiClientSendsCsrfHeader, false);
    assert.equal(androidClient.fakeApiClientImplementsApiClient, true);
    assert.equal(androidClient.fakeApiClientZeroSockets, true);
    assert.equal(androidClient.inMemoryTokenStorePresent, true);

    assert.equal(fakeServerFourTargets.navCountsMarkerPresent, true);
    assert.equal(fakeServerFourTargets.navCountsMarker, EXPECTED_NAV_COUNTS_MARKER);
    assert.deepStrictEqual(fakeServerFourTargets.navCounts, [...EXPECTED_NAV_COUNTS]);
    assert.equal(fakeServerFourTargets.scenariosCount, 4);
    assert.equal(fakeServerFourTargets.maliciousLinkCount, 20);
    assert.equal(fakeServerFourTargets.testFileCount, 1);

    assert.deepStrictEqual(wireCodec.sessionRequiredKeys, [...EXPECTED_SESSION_REQUIRED_KEYS]);
    assert.deepStrictEqual(wireCodec.problemSummaryRequiredKeys, [...EXPECTED_PROBLEM_SUMMARY_REQUIRED_KEYS]);
    assert.deepStrictEqual(wireCodec.problemPageRequiredKeys, [...EXPECTED_PROBLEM_PAGE_REQUIRED_KEYS]);

    assert.equal(androidLiveTestSource.testAnnotationCount, 1);
    assert.equal(androidLiveTestSource.usesEnvVar, true);
    assert.equal(androidLiveTestSource.usesOkHttpClient, true);
    assert.equal(androidLiveTestSource.usesWireCodecDecodeSession, true);
    assert.equal(androidLiveTestSource.usesSessionManager, true);
    assert.equal(androidLiveTestSource.usesInMemoryTokenStore, true);
    assert.equal(androidLiveTestSource.probesExistingOkHttpApiClient, true);
});

test('Spring DTOs are statically incompatible with existing Android WireCodec/OkHttpApiClient shapes', () => {
    const { staticAudit } = loadEvidence();
    const { springSource, shapeCompatibility } = staticAudit;

    assert.equal(springSource.authControllerPostMappings, 3);
    assert.equal(springSource.authControllerGetMappings, 1);
    assert.equal(springSource.loginIssuesBearerOnNativeHeader, true);
    assert.equal(springSource.loginSupportsBodyAudienceHint, true);
    assert.equal(springSource.bearerSessionOmitsCsrfToken, true);
    assert.equal(springSource.guestSessionOmitsCsrfToken, true);
    assert.deepStrictEqual(springSource.bookmarkResponseKeys, ['bookmarked', 'problemId']);
    assert.deepStrictEqual(springSource.catalogPageKeys, ['items', 'nextDocId', 'nextSortKey']);
    assert.deepStrictEqual(springSource.catalogProblemCardKeys, [
        'difficulty', 'docId', 'mode', 'pillar', 'slug', 'sortKey', 'tags', 'title',
    ]);
    assert.deepStrictEqual(springSource.catalogProblemDetailKeys, [
        'activeRevisionId', 'difficulty', 'docId', 'mode', 'pillar', 'slug', 'tags', 'title',
    ]);

    assert.deepStrictEqual(shapeCompatibility.catalogListMissingRequiredKeys, [...EXPECTED_CATALOG_LIST_MISSING_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.catalogListItemMissingRequiredKeys, [...EXPECTED_ITEM_MISSING_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.problemDetailMissingRequiredKeys, [...EXPECTED_ITEM_MISSING_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.guestSessionMissingRequiredKeys, [...EXPECTED_SESSION_MISSING_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.bearerSessionMissingRequiredKeys, [...EXPECTED_SESSION_MISSING_KEYS]);
    assert.deepStrictEqual(shapeCompatibility.cookieSessionMissingRequiredKeys, []);
    assert.equal(shapeCompatibility.loginResponseDecodableByWireCodecSession, true);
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

test('recorded Android JVM run against live Spring passed and documented the exact compatibility gap', () => {
    const { androidLiveRun, acceptance } = loadEvidence();
    const markers = androidLiveRun.probeMarkers;

    assert.equal(androidLiveRun.totals.suites, 1);
    assert.equal(androidLiveRun.totals.tests, 1);
    assert.equal(androidLiveRun.totals.failures, 0);
    assert.equal(androidLiveRun.totals.errors, 0);
    assert.equal(androidLiveRun.totals.skipped, 0);
    assert.equal(androidLiveRun.testCases.length, 1);
    assert.equal(androidLiveRun.testCases[0].name, EXPECTED_ANDROID_TEST_METHOD);
    assert.equal(androidLiveRun.testCases[0].status, 'PASS');
    assert.equal(androidLiveRun.suites[0].name, EXPECTED_ANDROID_TEST_CLASS);
    assert.equal(androidLiveRun.scopeLabel, 'JVM_OKHTTP_AND_WIRECODEC_LIVE_LOCAL_SPRING_NO_DEVICE');
    assert.equal(androidLiveRun.rerunSafeguard, 'OWN_TEST_RESULTS_DIR_CLEARED_BEFORE_GRADLE_RUN');
    assert.ok(androidLiveRun.command.includes('--offline'));
    assert.ok(androidLiveRun.command.includes(EXPECTED_ANDROID_TEST_CLASS));

    for (const [key, value] of Object.entries(EXPECTED_ANDROID_MARKERS)) {
        assert.equal(markers[key], value, `marker ${key}`);
    }
    assert.equal(markers.TC77_ANDROID_WIRE_CODEC_LOGIN_USER_ID, '2');
    assert.equal(Object.keys(markers).length, Object.keys(EXPECTED_ANDROID_MARKERS).length + 1);

    assert.equal(acceptance.fakeServer4TargetsProven, true);
    assert.equal(acceptance.springLoginAndBookmarkLiveVerified, true);
    assert.equal(acceptance.androidWireCodecDecodedLiveSpringLogin, true);
    assert.equal(acceptance.androidSessionManagerStoredLiveSpringToken, true);
    assert.equal(acceptance.androidOkHttpBookmarkCookieAndBearerVerified, true);
    assert.equal(acceptance.androidOkHttpApiClientSpringCompatible, false);
    assert.equal(acceptance.androidApiClientHasLoginAndBookmarkMethods, false);
    assert.equal(acceptance.androidAppEndToEndLoginBookmarkAgainstSpringProven, false);
    assert.equal(acceptance.phase77HandoffItemFullySatisfied, false);
});
