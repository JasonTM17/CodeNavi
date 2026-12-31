/**
 * Phase 10 live Spring auth/session/role/revocation verification.
 *
 * Validates the committed canonical evidence, exercises tamper rejection in the
 * invariant evaluator, then runs a fresh isolated live audit (own local
 * PostgreSQL 17 container, own Spring Boot process on an ephemeral loopback
 * port, real HTTP probes) and requires it to reproduce the committed evidence.
 * Never reads plans/ or .git; always cleans up its own container, process and
 * temp files.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    DEFAULT_REPO_ROOT,
    EVIDENCE_FILENAME,
    SCHEMA_VERSION,
    EXPECTED_LABELS,
    EXPECTED_HTTP_CONTROLLERS,
    EXPECTED_PUBLIC_API_CONTROLLERS,
    EXPECTED_DECLARED_ROUTE_GROUPS,
    EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER,
    EXPECTED_GROUP_CONTROLLERS,
    EXPECTED_PHASE12_SAMPLE_STATUSES,
    EXPECTED_SUBMISSION_HISTORY_ITEM_KEYS,
    EXPECTED_SHIPPED_COMPLETION_FEATURES,
    EXPECTED_OPEN_COMPLETION_GAPS,
    EXPECTED_PUBLIC_PROBLEM_DETAIL_KEYS,
    EXPECTED_FLYWAY_MIGRATIONS,
    EXPECTED_SPRING_TEST_SOURCE_INVENTORY,
    canonicalJson,
    evaluateEvidenceInvariants,
    runAudit,
} from '../../infra/release/spring-session-phase10-audit.mjs';

const repoRoot = DEFAULT_REPO_ROOT;
const evidencePath = path.join(repoRoot, 'infra', 'release', EVIDENCE_FILENAME);

function readCommitted() {
    assert.ok(fs.existsSync(evidencePath), `committed evidence missing: ${EVIDENCE_FILENAME}`);
    const raw = fs.readFileSync(evidencePath, 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(raw, canonicalJson(parsed), 'committed evidence must be canonical JSON (sorted keys, 2-space indent, LF, trailing newline)');
    return parsed;
}

test('committed spring session phase 10 evidence is canonical, invariants hold and remaining gaps stay open', () => {
    const evidence = readCommitted();
    assert.equal(evidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(evidence.invariantsOK, true);
    assert.equal(evidence.completionOK, false, 'remaining scope gaps must keep completionOK false');
    for (const [key, value] of Object.entries(EXPECTED_LABELS)) {
        assert.equal(evidence.labels[key], value, `label ${key}`);
    }

    // Spring runtime and source scan. Counts that moved with the shipped tree are derived from
    // the audit module or asserted against the value the scan measures, not frozen literals.
    assert.equal(evidence.spring.flywayMigrationsApplied, EXPECTED_FLYWAY_MIGRATIONS);
    assert.equal(evidence.spring.readyzStatus, 200);
    assert.equal(evidence.spring.healthzStatus, 200);
    assert.equal(evidence.spring.portNotForbidden8888, true);
    assert.equal(evidence.spring.loopbackOnly, true);
    assert.equal(evidence.spring.backend, 'spring-boot-kotlin-postgresql17');
    assert.equal(evidence.spring.mongodb, false);
    assert.equal(evidence.spring.secureCookiesConfigured, true);
    assert.deepEqual(evidence.identitySourceScan.httpControllers, [...EXPECTED_HTTP_CONTROLLERS]);
    assert.equal(evidence.identitySourceScan.httpControllerCount, EXPECTED_HTTP_CONTROLLERS.length);
    assert.deepEqual(evidence.identitySourceScan.publicApiControllers, [...EXPECTED_PUBLIC_API_CONTROLLERS]);
    assert.equal(evidence.identitySourceScan.publicApiControllerCount, EXPECTED_PUBLIC_API_CONTROLLERS.length);
    assert.equal(evidence.identitySourceScan.internalWorkerControllerCount, 2);
    // Re-anchored: the shipped surface sets session+csrf cookies on more than login/register
    // (account lifecycle, native login and refresh flows), measured by the scan as 7 calls.
    assert.equal(evidence.identitySourceScan.setCookieCalls, 7);
    assert.ok(evidence.identitySourceScan.passwordHashingReferences > 0);
    assert.ok(evidence.identitySourceScan.secureCookiePropertyReads > 0);
    assert.equal(evidence.identitySourceScan.authControllerPostMappings, 3);
    assert.equal(evidence.identitySourceScan.authControllerGetMappings, 1);
    // Re-anchored: password reset routes, bounded burst limiter and email verification persistence
    // are present in source, so the scan must see them. The labels stay source-truthful
    // (implemented-in-source, HTTP not probed here).
    assert.equal(evidence.identitySourceScan.oidcEndpointMappings, 1);
    // The single oidc mapping is provider discovery (`GET /auth/oidc/providers`,
    // AccountLifecycleController.kt:116); there is no authorize/callback/token route, so the
    // login-step count must be zero and OIDC login stays an open completion gap.
    assert.equal(evidence.identitySourceScan.oidcLoginEndpointMappings, 0);
    assert.equal(evidence.identitySourceScan.passwordResetEndpointMappings, 3);
    assert.equal(evidence.identitySourceScan.authRateLimitReferences, 11);
    assert.equal(evidence.identitySourceScan.emailPersistenceReferences, 23);
    // Controllers still own no role matrix: the scan counts role-check *APIs* (hasRole/isStaff/
    // requireRole), so a domain-state ForbiddenError thrown by ContestSubmissionController.kt:55
    // is no longer misread as controller-owned authorization.
    assert.equal(evidence.identitySourceScan.roleCheckCallsInControllers, 0);
    assert.ok(evidence.identitySourceScan.roleAuthorizationChecksInServices > 0);

    // Real HTTP register/login/cookies/CSRF.
    assert.equal(evidence.authSurface.registerStatus, 201);
    assert.equal(evidence.authSurface.registerUid, 101);
    assert.equal(evidence.authSurface.registerDomainId, 'default');
    assert.equal(evidence.authSurface.registerUsername, 'tc10-learner');
    assert.deepEqual(evidence.authSurface.registerResponseRoles, ['learner']);
    assert.equal(evidence.authSurface.registerTokenAbsent, true);
    assert.equal(evidence.authSurface.registerCsrfMatchesBody, true);
    assert.equal(evidence.authSurface.registerCookieAttributesMatchLogin, true);
    assert.equal(evidence.authSurface.registerSetCookieCount, 2);
    assert.deepEqual(evidence.authSurface.registerSetCookieNames, ['codenavi_csrf', 'codenavi_sid']);
    assert.equal(evidence.authSurface.cookieAttributes.session.httpOnly, true);
    assert.equal(evidence.authSurface.cookieAttributes.session.sameSite, 'Lax');
    assert.equal(evidence.authSurface.cookieAttributes.session.path, '/');
    assert.equal(evidence.authSurface.cookieAttributes.session.secure, true);
    assert.equal(evidence.authSurface.cookieAttributes.session.maxAge, 604800);
    assert.equal(evidence.authSurface.cookieAttributes.csrf.httpOnly, true);
    assert.equal(evidence.authSurface.cookieAttributes.csrf.secure, true);
    assert.equal(evidence.authSurface.loginStatus, 200);
    assert.equal(evidence.authSurface.loginTokenAbsent, true);
    assert.equal(evidence.authSurface.loginCsrfMatchesBody, true);
    assert.equal(evidence.authSurface.duplicateRegisterStatus, 409);
    assert.equal(evidence.authSurface.duplicateRegisterErrorCode, 'USERNAME_UNAVAILABLE');
    assert.equal(evidence.authSurface.escalationRegisterStatus, 400);
    assert.equal(evidence.authSurface.escalationRegisterErrorCode, 'INVALID_BODY');
    assert.equal(evidence.authSurface.escalationUserExists, false);
    assert.deepEqual(evidence.authSurface.storedRoles, ['learner']);
    assert.equal(evidence.authSurface.passwordHash.algorithm, 'pbkdf2_sha256');
    assert.equal(evidence.authSurface.passwordHash.iterations, 210000);
    assert.equal(evidence.authSurface.passwordHash.saltBytes, 16);
    assert.equal(evidence.authSurface.passwordHash.derivedBytes, 32);
    assert.equal(evidence.authSurface.passwordHash.partCount, 4);
    assert.equal(evidence.authSurface.passwordHash.prefixOk, true);
    assert.equal(evidence.authSurface.passwordHash.notPlaintext, true);
    assert.equal(evidence.authSurface.passwordHash.secondUserHashDiffers, true);
    assert.equal(evidence.authSurface.invalidPasswordStatus, 401);
    assert.equal(evidence.authSurface.invalidPasswordErrorCode, 'INVALID_CREDENTIALS');

    // Guest read-only surface, cookie session, CSRF.
    assert.equal(evidence.guest.sessionStatus, 200);
    assert.equal(evidence.guest.sessionAuthenticated, false);
    assert.deepEqual(evidence.guest.sessionRoles, []);
    assert.equal(evidence.guest.sessionResponseKeys.length, 7);
    assert.equal(evidence.guest.detailStatus, 200);
    assert.equal(evidence.guest.detailDocId, 9002);
    // Public detail projection (CatalogService.kt:85-112 + ProblemReadPort.kt:44-49): the guest
    // sees the merged public revision fields, still with no private/authoring payload.
    assert.deepEqual(evidence.guest.detailKeys, [...EXPECTED_PUBLIC_PROBLEM_DETAIL_KEYS]);
    assert.deepEqual(evidence.guest.listDocIds, [9002, 9004]);
    assert.equal(evidence.guest.listTotal, 2);
    assert.equal(evidence.guest.draftDetailStatus, 404);
    assert.equal(evidence.guest.draftDetailErrorCode, 'PROBLEM_NOT_FOUND');
    assert.equal(evidence.guest.bookmarkNoAuthStatus, 401);
    assert.equal(evidence.guest.bookmarkNoAuthErrorCode, 'AUTH_REQUIRED');
    assert.equal(evidence.webCookie.sessionStatus, 200);
    assert.equal(evidence.webCookie.authenticated, true);
    assert.equal(evidence.webCookie.domainId, 'default');
    assert.equal(evidence.webCookie.uid, 101);
    assert.equal(evidence.webCookie.username, 'tc10-learner');
    assert.deepEqual(evidence.webCookie.roles, ['learner']);
    assert.equal(evidence.webCookie.userId, 101);
    assert.equal(evidence.webCookie.userName, 'TC10 Learner');
    assert.deepEqual(evidence.webCookie.permissions, { author: false, publish: false, rejudge: false });
    assert.equal(evidence.webCookie.csrfTokenPresent, true);
    assert.equal(evidence.webCookie.csrfTokenMatchesCookie, true);
    assert.equal(evidence.webCookie.authMethodFieldAbsent, true);
    assert.equal(evidence.webCookie.setCookiePresentOnSessionGet, false);
    assert.equal(evidence.webCookie.csrfMissingStatus, 403);
    assert.equal(evidence.webCookie.csrfMissingErrorCode, 'CSRF_INVALID');
    assert.equal(evidence.webCookie.csrfMissingRequestIdEchoed, true);
    assert.equal(evidence.webCookie.csrfMissingCacheControl, 'no-store');
    assert.equal(evidence.webCookie.csrfMismatchStatus, 403);
    assert.equal(evidence.webCookie.csrfMismatchErrorCode, 'CSRF_INVALID');
    assert.equal(evidence.webCookie.csrfValidBookmarkStatus, 200);
    assert.equal(evidence.webCookie.csrfValidBookmarkProblemId, 9002);
    assert.equal(evidence.webCookie.csrfValidBookmarkValue, true);
    assert.equal(evidence.webCookie.csrfValidDraftBookmarkStatus, 404);
    assert.equal(evidence.webCookie.csrfValidDraftBookmarkErrorCode, 'PROBLEM_NOT_FOUND');
    assert.equal(evidence.webCookie.logoutWithoutCsrfStatus, 403);
    assert.equal(evidence.webCookie.logoutWithoutCsrfErrorCode, 'CSRF_INVALID');
    assert.deepEqual(evidence.webCookie.errorEnvelopeTopKeys, ['error']);
    assert.deepEqual(evidence.webCookie.errorBodyKeys, ['code', 'requestId']);

    // Native Bearer issuance, audience enforcement, rotation on login.
    assert.equal(evidence.nativeBearer.headerLoginStatus, 200);
    assert.equal(evidence.nativeBearer.headerTokenPresent, true);
    assert.equal(evidence.nativeBearer.headerTokenFormatOk, true);
    assert.equal(evidence.nativeBearer.headerTokenEqualsCookieSid, true);
    assert.equal(evidence.nativeBearer.bodyAudienceLoginStatus, 200);
    assert.equal(evidence.nativeBearer.bodyAudienceTokenPresent, true);
    assert.equal(evidence.nativeBearer.bodyAudienceTokenEqualsCookieSid, true);
    assert.equal(evidence.nativeBearer.bodyAudienceTokenDistinct, true);
    assert.equal(evidence.nativeBearer.sessionStatus, 200);
    assert.equal(evidence.nativeBearer.authenticated, true);
    assert.equal(evidence.nativeBearer.username, 'tc10-learner');
    assert.equal(evidence.nativeBearer.csrfTokenPresentOnBearer, false);
    assert.equal(evidence.nativeBearer.authMethodFieldAbsent, true);
    assert.equal(evidence.nativeBearer.bookmarkWithoutCsrfStatus, 200);
    assert.equal(evidence.nativeBearer.bookmarkProblemId, 9004);
    assert.equal(evidence.nativeBearer.bookmarkValue, true);
    assert.equal(evidence.nativeBearer.wrongAudienceStatus, 401);
    assert.equal(evidence.nativeBearer.wrongAudienceErrorCode, 'TOKEN_INVALID');
    assert.equal(evidence.nativeBearer.malformedTokenStatus, 401);
    assert.equal(evidence.nativeBearer.malformedTokenErrorCode, 'TOKEN_INVALID');
    assert.equal(evidence.nativeBearer.unknownSessionStatus, 401);
    assert.equal(evidence.nativeBearer.unknownSessionErrorCode, 'TOKEN_INVALID');
    assert.equal(evidence.sessionRotation.blockedLoginWithoutCsrfStatus, 403);
    assert.equal(evidence.sessionRotation.blockedLoginWithoutCsrfErrorCode, 'CSRF_INVALID');
    assert.equal(evidence.sessionRotation.oldSessionRowAfterBlockedLogin, 1);
    assert.equal(evidence.sessionRotation.rotatedLoginStatus, 200);
    assert.equal(evidence.sessionRotation.oldAndNewSidDiffer, true);
    assert.equal(evidence.sessionRotation.oldAndNewCsrfDiffer, true);
    assert.equal(evidence.sessionRotation.oldSessionRowAfter, 0);
    assert.equal(evidence.sessionRotation.oldCookieAuthenticatedAfter, false);
    assert.equal(evidence.sessionRotation.newSessionRowAfter, 1);
    assert.equal(evidence.sessionRotation.newCookieAuthenticatedAfter, true);
    assert.equal(evidence.sessionRotation.newCookieCsrfTokenMatchesCookie, true);

    // Domain isolation and role gates on new endpoints.
    assert.equal(evidence.domainIsolation.domainBUsername, 'tc10-bob');
    assert.equal(evidence.domainIsolation.domainBListTotal, 1);
    assert.deepEqual(evidence.domainIsolation.domainBListTitles, ['TC10 Problem B']);
    assert.equal(evidence.domainIsolation.domainBListContainsDomainATitles, false);
    assert.equal(evidence.domainIsolation.sameDocIdCrossDomainTitleDiffers, true);
    assert.deepEqual(evidence.domainIsolation.bookmarkRows, [
        'default|9002|101', 'default|9004|101', 'school-tc10|9002|101',
    ]);
    assert.equal(evidence.roleAuthorization.guestAuthoringPostStatus, 401);
    assert.equal(evidence.roleAuthorization.guestAuthoringPostErrorCode, 'AUTHENTICATION_REQUIRED');
    assert.equal(evidence.roleAuthorization.learnerAuthoringPostStatus, 403);
    assert.equal(evidence.roleAuthorization.learnerAuthoringPostErrorCode, 'PERMISSION_DENIED');
    assert.equal(evidence.roleAuthorization.learnerAdminAuditStatus, 403);
    assert.equal(evidence.roleAuthorization.authorAuthoringPostStatus, 201);
    assert.equal(evidence.roleAuthorization.authorAuthoringProblemId, 1);
    assert.equal(evidence.roleAuthorization.authorAuthoringProblemStatus, 'draft');
    assert.equal(evidence.roleAuthorization.authorAdminAuditStatus, 403);
    assert.equal(evidence.roleAuthorization.adminAuthoringPostStatus, 201);
    assert.equal(evidence.roleAuthorization.adminAuthoringProblemId, 2);
    assert.equal(evidence.roleAuthorization.adminAdminAuditStatus, 200);
    assert.equal(evidence.roleAuthorization.adminAdminAuditItemCount, 2);
    assert.deepEqual(evidence.roleAuthorization.adminAdminAuditActorUids, [102, 103]);
    assert.equal(evidence.roleAuthorization.adminAdminAuditContainsRevisionCreate, true);
    assert.equal(evidence.roleAuthorization.roleGatedBehaviorObserved, true);

    // Revocation and cleanup.
    assert.equal(evidence.revocation.cookieLogoutStatus, 200);
    assert.equal(evidence.revocation.cookieLogoutOk, true);
    assert.equal(evidence.revocation.cookieLogoutClearedCookieCount, 2);
    assert.equal(evidence.revocation.cookieLogoutClearedCookies.session.maxAge, 0);
    assert.equal(evidence.revocation.cookieLogoutClearedCookies.session.emptyValue, true);
    assert.equal(evidence.revocation.cookieLogoutClearedCookies.csrf.maxAge, 0);
    assert.equal(evidence.revocation.cookieSessionRowAfterLogout, 0);
    assert.equal(evidence.revocation.cookieSessionAfterLogoutAuthenticated, false);
    assert.equal(evidence.revocation.cookieMutateAfterLogoutStatus, 401);
    assert.equal(evidence.revocation.cookieMutateAfterLogoutErrorCode, 'AUTH_REQUIRED');
    assert.equal(evidence.revocation.perDevice.revokedDeviceCookieRowAfter, 0);
    assert.equal(evidence.revocation.perDevice.otherDeviceBearerRowAfter, 1);
    assert.equal(evidence.revocation.perDevice.otherDeviceBearerBookmarkAfterStatus, 200);
    assert.equal(evidence.revocation.bearerLogout.status, 200);
    assert.equal(evidence.revocation.bearerLogout.ok, true);
    assert.equal(evidence.revocation.bearerLogout.sessionRowAfter, 0);
    assert.equal(evidence.revocation.bearerLogout.subsequentBearerSessionStatus, 401);
    assert.equal(evidence.revocation.bearerLogout.subsequentBearerSessionErrorCode, 'TOKEN_INVALID');
    assert.equal(evidence.revocation.bearerLogout.subsequentBearerMutationStatus, 401);
    assert.equal(evidence.revocation.bearerLogout.otherCookieSessionStillAuthenticated, true);
    assert.equal(evidence.revocation.serverSideRevoke.bearerRowBeforeDbRevoke, 1);
    assert.equal(evidence.revocation.serverSideRevoke.bearerRowAfterDbRevoke, 0);
    assert.equal(evidence.revocation.serverSideRevoke.bearerGetAfterStatus, 401);
    assert.equal(evidence.logs.dbPasswordOccurrences, 0);
    assert.equal(evidence.logs.sessionSecretOccurrences, 0);
    assert.equal(evidence.logs.rawSessionIdOccurrences, 0);
    assert.equal(evidence.logs.csrfTokenOccurrences, 0);
    assert.equal(evidence.logs.bearerTokenOccurrences, 0);
    assert.equal(evidence.logs.probePasswordOccurrences, 0);
    assert.equal(Object.values(evidence.sanitization).every((v) => v === false), true);
    assert.equal(evidence.cleanup.leftoverContainersPrefix, 0);

    // Handoff and remaining open completion gaps.
    assert.equal(evidence.handoff.phase12.androidRealDeviceSync, 'NOT_RUN');
    assert.equal(evidence.handoff.phase12.realLoginEndpoint, true);
    assert.equal(evidence.handoff.phase12.submissionHistoryGetStatus, 200);
    assert.equal(evidence.handoff.phase12.submissionHistoryBodyIsEmptyArray, true);
    assert.equal(evidence.handoff.phase12.submissionSubmitUnauthenticatedStatus, 401);
    assert.equal(evidence.handoff.phase12.submissionSubmitPostStatus, 400);
    assert.equal(evidence.handoff.phase12.submissionSubmitPostErrorCode, 'PROBLEM_ID');
    assert.equal(evidence.handoff.phase12.submissionValidSubmitStatus, 202);
    assert.equal(evidence.handoff.phase12.submissionValidSubmitLifecycle, 'queued');
    assert.equal(evidence.handoff.phase12.submissionReplayStatus, 202);
    assert.equal(evidence.handoff.phase12.submissionConflictStatus, 409);
    assert.equal(evidence.handoff.phase12.submissionRunSampleStatus, 202);
    assert.equal(evidence.handoff.phase12.submissionHistoryAfterSubmitStatus, 200);
    assert.equal(evidence.handoff.phase12.submissionHistoryAfterSubmitCount, 1);
    assert.equal(evidence.handoff.phase12.submissionDetailStatus, 200);
    assert.equal(evidence.handoff.phase12.gameRunStatus, 202);
    assert.equal(evidence.handoff.phase12.gameRunLifecycle, 'queued');
    assert.deepEqual(evidence.handoff.phase15.declaredRouteGroups, [...EXPECTED_DECLARED_ROUTE_GROUPS]);
    assert.equal(evidence.handoff.phase15.declaredRouteGroupsCount, EXPECTED_DECLARED_ROUTE_GROUPS.length);
    assert.equal(evidence.handoff.phase15.publicApiControllerCount, EXPECTED_PUBLIC_API_CONTROLLERS.length);
    assert.deepEqual(evidence.handoff.phase15.publicApiControllers, [...EXPECTED_PUBLIC_API_CONTROLLERS]);
    assert.deepEqual(evidence.handoff.phase15.groupsWithPublicHttpController, [...EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER]);
    assert.deepEqual(evidence.handoff.phase15.groupsWithoutPublicHttpController, []);
    assert.equal(evidence.handoff.phase15.domainModuleHttpSurfaceComplete, true);
    assert.equal(evidence.handoff.phase15.groupSampleCount, EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER.length);
    assert.equal(evidence.handoff.phase15.allGroupSamplesHttp200, true);
    assert.deepEqual(evidence.handoff.phase15.groupsWithSampleStatus200, [...EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER]);

    // Service handoff: learner flow, Phase 12 samples, Phase 15 route groups, safety, logs, test inventory.
    const flow = evidence.serviceHandoff.learnerFlow;
    assert.equal(flow.submitStatus, 202);
    assert.equal(flow.submitPurpose, 'submit');
    assert.equal(flow.submitLifecycle, 'queued');
    assert.equal(flow.submitProblemId, 9002);
    assert.equal(flow.submitReplayed, false);
    assert.equal(flow.submitNoSourceFields, true);
    assert.equal(flow.submitNoPrivateFields, true);
    assert.equal(flow.submitReplayStatus, 202);
    assert.equal(flow.submitReplayReplayed, true);
    assert.equal(flow.submitReplaySameRecordId, true);
    assert.equal(flow.submitConflictStatus, 409);
    assert.equal(flow.submitConflictErrorCode, 'IDEMPOTENCY_CONFLICT');
    assert.equal(flow.submitHistoryAfterSubmitStatus, 200);
    assert.equal(flow.submitHistoryAfterSubmitCount, 1);
    assert.equal(flow.submitDetailStatus, 200);
    assert.equal(flow.submitDetailSameRecordId, true);
    assert.equal(flow.runSampleStatus, 202);
    assert.equal(flow.runSamplePurpose, 'run');
    assert.equal(flow.runSampleRunKind, 'sample');
    assert.equal(flow.submitHistoryAfterRunCount, 2);
    assert.equal(flow.gameMapStatus, 200);
    assert.equal(flow.gameMapWorldCount, 12);
    assert.equal(flow.gameMapLevelCount, 99);
    assert.equal(flow.gameMapPositionLevelId, '41');
    assert.equal(flow.gameProfileStatus, 200);
    assert.equal(flow.gameProfileSignedIn, true);
    assert.equal(flow.gameProfileUid, 101);
    assert.equal(flow.gameProfileRunsUsedBefore, 0);
    assert.equal(flow.gameProfileAfterRunRunsUsed, 1);
    assert.equal(flow.gameProfileRunLimit, 100);
    assert.equal(flow.gameWeeklyStatus, 200);
    assert.equal(flow.gameWeeklyTotalPlayers, 0);
    assert.equal(flow.gameRunStatus, 202);
    assert.equal(flow.gameRunLifecycle, 'queued');
    assert.equal(flow.gameRunQuotaCounted, true);
    assert.equal(flow.gameRunQuotaRunsUsed, 1);
    assert.equal(flow.gameRunReplayStatus, 202);
    assert.equal(flow.gameRunReplayReplayed, true);
    assert.equal(flow.gameRunReplayQuotaCounted, false);
    assert.equal(flow.submissionDbRecords, 3);
    assert.equal(flow.submissionDbOperations, 3);
    assert.equal(flow.submissionDbPayloads, 3);
    assert.equal(flow.submissionDbOutbox, 3);

    const p12Samples = evidence.serviceHandoff.phase12ApiSamples;
    assert.deepEqual(p12Samples.map((sample) => sample.name), Object.keys(EXPECTED_PHASE12_SAMPLE_STATUSES));
    for (const [name, status] of Object.entries(EXPECTED_PHASE12_SAMPLE_STATUSES)) {
        assert.equal(p12Samples.find((sample) => sample.name === name)?.status, status, `phase12 sample ${name}`);
    }
    const p12ByName = Object.fromEntries(p12Samples.map((sample) => [sample.name, sample]));
    assert.equal(p12ByName['auth.register'].setCookieCount, 2);
    assert.equal(p12ByName['auth.register'].tokenFieldAbsent, true);
    assert.equal(p12ByName['auth.login'].setCookieCount, 2);
    assert.equal(p12ByName['auth.session.cookie'].csrfTokenPresent, true);
    assert.equal(p12ByName['auth.session.bearer'].csrfTokenAbsent, true);
    assert.equal(p12ByName['submission.submit.valid'].lifecycle, 'queued');
    assert.equal(p12ByName['submission.submit.replay'].sameRecordId, true);
    // Re-anchored: the owner-scoped detail response carries the owner's own source while the
    // payload is not erased (PostgresSubmissionQuerySupport.kt:191-212); no private fields.
    assert.equal(p12ByName['submission.detail'].ownerSourceVisible, true);
    assert.equal(p12ByName['submission.detail'].noPrivateFields, true);

    const groups = evidence.serviceHandoff.phase15RouteGroups;
    assert.deepEqual(Object.keys(groups).sort(), [...EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER].sort());
    for (const group of EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER) {
        assert.equal(groups[group].controller, EXPECTED_GROUP_CONTROLLERS[group], `controller ${group}`);
        assert.equal(groups[group].method, 'GET');
        assert.equal(groups[group].status, 200);
        assert.equal(groups[group].secretOccurrences, 0);
        assert.equal(groups[group].privateKeyHits, 0);
        assert.ok(groups[group].path.startsWith('/codenavi/api/v1/'));
    }
    assert.equal(groups.authoring.itemsCount, 1);
    assert.equal(groups.authoring.firstItemStatus, 'draft');
    assert.equal(groups.catalog.itemsCount, 2);
    assert.equal(groups.contest.total, 0);
    assert.equal(groups.game.worldsCount, 12);
    assert.equal(groups.game.levelsCount, 99);
    assert.equal(groups.identity.username, 'tc10-learner');
    assert.equal(groups.judging.capabilitiesCount, 0);
    assert.equal(groups.leaderboard.total, 0);
    assert.equal(groups.submission.itemCount, 1);
    assert.deepEqual(groups.submission.itemKeys, [...EXPECTED_SUBMISSION_HISTORY_ITEM_KEYS]);
    assert.equal(groups.system.groupsCount, EXPECTED_DECLARED_ROUTE_GROUPS.length);
    assert.equal(groups.tutor.pillarsCount, 4);

    const safety = evidence.serviceHandoff.apiSampleSafety;
    assert.equal(safety.routeGroupSecretOccurrences, 0);
    assert.equal(safety.routeGroupPrivateKeyHits, 0);
    assert.equal(safety.learnerResponseSecretOccurrences, 0);
    assert.equal(safety.learnerResponsePrivateKeyHits, 0);
    assert.equal(safety.authLoginRegisterTokenFieldAbsent, true);
    assert.equal(safety.cookieSessionExpectedCsrfTokenOnly, true);
    assert.equal(safety.submissionResponsesNoSourceFields, true);
    assert.equal(safety.submissionResponsesNoPrivateFields, true);
    assert.equal(evidence.serviceHandoff.filteredLogs.allZero, true);
    assert.equal(evidence.serviceHandoff.filteredLogs.dbPasswordOccurrences, 0);
    assert.equal(evidence.serviceHandoff.filteredLogs.sessionSecretOccurrences, 0);
    assert.equal(evidence.serviceHandoff.filteredLogs.rawSessionIdOccurrences, 0);
    assert.equal(evidence.serviceHandoff.filteredLogs.csrfTokenOccurrences, 0);
    assert.equal(evidence.serviceHandoff.filteredLogs.bearerTokenOccurrences, 0);
    assert.equal(evidence.serviceHandoff.filteredLogs.probePasswordOccurrences, 0);
    assert.equal(evidence.sanitization.containsRecordId, false);
    assert.equal(evidence.sanitization.containsSubmissionSource, false);

    const inventory = evidence.springTestSourceInventory;
    assert.deepEqual(inventory, EXPECTED_SPRING_TEST_SOURCE_INVENTORY);
    assert.equal(evidence.serviceHandoff.springTestEvidence.auditRunsGradle, false);
    assert.equal(evidence.serviceHandoff.springTestEvidence.testMethodsTotal, EXPECTED_SPRING_TEST_SOURCE_INVENTORY.testMethodsTotal);
    assert.equal(evidence.serviceHandoff.springTestEvidence.gradleRunRecordedInDoc, 'docs/spring-session-phase10.md');

    const completionGaps = Object.entries(evidence.completion).filter(([key]) => key !== 'completionOK');
    assert.equal(
        completionGaps.length,
        EXPECTED_SHIPPED_COMPLETION_FEATURES.length + EXPECTED_OPEN_COMPLETION_GAPS.length,
    );
    // Re-anchored partition: the four capabilities now shipped in source are true, the eight
    // outstanding gaps (CI sandbox, Patroni/staging, real Android sync, human study, G6
    // certification, phase12/15 handoff completion) must stay false.
    for (const key of EXPECTED_SHIPPED_COMPLETION_FEATURES) {
        assert.equal(evidence.completion[key], true, `shipped feature ${key}`);
    }
    for (const key of EXPECTED_OPEN_COMPLETION_GAPS) {
        assert.equal(evidence.completion[key], false, `remaining completion gap ${key}`);
    }

    const evaluation = evaluateEvidenceInvariants(evidence);
    assert.equal(evaluation.ok, true, `committed evidence invariant errors: ${evaluation.errors.join('; ')}`);
    const allTrue = Object.entries(evidence.invariants).every(([, v]) => v === true);
    assert.equal(allTrue, true, 'every recorded invariant must be true');
});

test('evidence invariant evaluator rejects tampered enforcement, role, revocation, handoff, label, log, sanitization and cleanup values', () => {
    const base = readCommitted();
    assert.equal(evaluateEvidenceInvariants(base).ok, true, 'unmodified evidence must pass');

    const mutations = [
        ['schemaVersion changed', (e) => { e.schemaVersion = 'wrong'; }],
        ['scope changed', (e) => { e.scope = 'other'; }],
        ['invariantsOK false', (e) => { e.invariantsOK = false; }],
        ['completionOK overclaimed', (e) => { e.completionOK = true; }],
        ['recorded invariant tampered', (e) => { e.invariants.nativeBearerIssuedAndAudienceEnforced = false; }],
        ['label overclaims phase12 complete', (e) => { e.labels.phase12Handoff = 'COMPLETE'; }],
        ['label overclaims phase15 complete', (e) => { e.labels.phase15Handoff = 'COMPLETE'; }],
        ['login label reverted', (e) => { e.labels.springLoginHttpEndpoints = 'NOT_IMPLEMENTED'; }],
        ['role label reverted', (e) => { e.labels.springRoleAuthorization = 'ROLES_IN_SESSION_DTO_ONLY'; }],
        ['rotation label reverted', (e) => { e.labels.springHttpSessionRotation = 'SERVICE_ONLY'; }],
        ['bearer label reverted', (e) => { e.labels.nativeBearerAuth = 'NOT_IMPLEMENTED'; }],
        ['oidc label overclaimed', (e) => { e.labels.oidcHttpLogin = 'IMPLEMENTED'; }],
        ['rate limit label overclaimed', (e) => { e.labels.authRateLimit = 'ENFORCED'; }],
        ['email label overclaimed', (e) => { e.labels.emailVerificationPersistence = 'IMPLEMENTED'; }],
        ['android label overclaimed', (e) => { e.labels.realAndroidDeviceSync = 'PROVEN'; }],
        ['ci label overclaimed', (e) => { e.labels.ciGitHubActions = 'PASS'; }],
        ['human study label overclaimed', (e) => { e.labels.humanStudy = 'COMPLETE'; }],
        ['g6 label overclaimed', (e) => { e.labels.g6Certification = 'CERTIFIED'; }],
        ['gradle suite label overclaimed', (e) => { e.labels.gradleSuiteThisAudit = 'PASS'; }],
        ['linux sandbox label overclaimed', (e) => { e.labels.linuxCiSandbox = 'PROVEN'; }],
        ['ha staging label overclaimed', (e) => { e.labels.patroniHAAndStaging = 'PROVEN'; }],
        ['flyway migration count wrong', (e) => { e.spring.flywayMigrationsApplied = 12; }],
        ['readyz status wrong', (e) => { e.spring.readyzStatus = 503; }],
        ['healthz status wrong', (e) => { e.spring.healthzStatus = 503; }],
        ['forbidden port claimed safe', (e) => { e.spring.portNotForbidden8888 = false; }],
        ['loopback claimed false', (e) => { e.spring.loopbackOnly = false; }],
        ['backend label wrong', (e) => { e.spring.backend = 'node'; }],
        ['mongodb unexpectedly true', (e) => { e.spring.mongodb = true; }],
        ['secure cookie config false', (e) => { e.spring.secureCookiesConfigured = false; }],
        ['register status wrong', (e) => { e.authSurface.registerStatus = 200; }],
        ['register cookie count wrong', (e) => { e.authSurface.registerSetCookieCount = 1; }],
        ['register cookie names wrong', (e) => { e.authSurface.registerSetCookieNames = ['codenavi_sid']; }],
        ['register body keys wrong', (e) => { e.authSurface.registerBodyKeys = ['ok']; }],
        ['register token claimed present', (e) => { e.authSurface.registerTokenAbsent = false; }],
        ['register csrf mismatch', (e) => { e.authSurface.registerCsrfMatchesBody = false; }],
        ['register cookie attrs differ', (e) => { e.authSurface.registerCookieAttributesMatchLogin = false; }],
        ['register domain wrong', (e) => { e.authSurface.registerDomainId = 'school-tc10'; }],
        ['register username wrong', (e) => { e.authSurface.registerUsername = 'other'; }],
        ['register uid wrong', (e) => { e.authSurface.registerUid = 102; }],
        ['register roles escalated', (e) => { e.authSurface.registerResponseRoles = ['admin']; }],
        ['login status wrong', (e) => { e.authSurface.loginStatus = 201; }],
        ['login cookie count wrong', (e) => { e.authSurface.loginSetCookieCount = 1; }],
        ['login cookie names wrong', (e) => { e.authSurface.loginSetCookieNames = ['codenavi_sid']; }],
        ['login body keys wrong', (e) => { e.authSurface.loginBodyKeys = ['ok']; }],
        ['login token claimed present', (e) => { e.authSurface.loginTokenAbsent = false; }],
        ['login csrf mismatch', (e) => { e.authSurface.loginCsrfMatchesBody = false; }],
        ['invalid password accepted', (e) => { e.authSurface.invalidPasswordStatus = 200; }],
        ['invalid password code wrong', (e) => { e.authSurface.invalidPasswordErrorCode = 'AUTH_REQUIRED'; }],
        ['duplicate register status wrong', (e) => { e.authSurface.duplicateRegisterStatus = 201; }],
        ['duplicate register code wrong', (e) => { e.authSurface.duplicateRegisterErrorCode = 'ALREADY'; }],
        ['escalation register accepted', (e) => { e.authSurface.escalationRegisterStatus = 201; }],
        ['escalation error code wrong', (e) => { e.authSurface.escalationRegisterErrorCode = 'INVALID_EMAIL'; }],
        ['escalation user created', (e) => { e.authSurface.escalationUserExists = true; }],
        ['stored roles escalated', (e) => { e.authSurface.storedRoles = ['admin']; }],
        ['password algorithm wrong', (e) => { e.authSurface.passwordHash.algorithm = 'bcrypt'; }],
        ['password iterations wrong', (e) => { e.authSurface.passwordHash.iterations = 10000; }],
        ['password salt bytes wrong', (e) => { e.authSurface.passwordHash.saltBytes = 8; }],
        ['password derived bytes wrong', (e) => { e.authSurface.passwordHash.derivedBytes = 16; }],
        ['password part count wrong', (e) => { e.authSurface.passwordHash.partCount = 3; }],
        ['password prefix flag false', (e) => { e.authSurface.passwordHash.prefixOk = false; }],
        ['password plaintext claimed', (e) => { e.authSurface.passwordHash.notPlaintext = false; }],
        ['password salt reuse claimed', (e) => { e.authSurface.passwordHash.secondUserHashDiffers = false; }],
        ['session cookie httpOnly false', (e) => { e.authSurface.cookieAttributes.session.httpOnly = false; }],
        ['session cookie sameSite wrong', (e) => { e.authSurface.cookieAttributes.session.sameSite = 'None'; }],
        ['session cookie path wrong', (e) => { e.authSurface.cookieAttributes.session.path = '/x'; }],
        ['session cookie insecure', (e) => { e.authSurface.cookieAttributes.session.secure = false; }],
        ['session cookie maxAge wrong', (e) => { e.authSurface.cookieAttributes.session.maxAge = 3600; }],
        ['session cookie empty claimed', (e) => { e.authSurface.cookieAttributes.session.emptyValue = true; }],
        ['session cookie length wrong', (e) => { e.authSurface.cookieAttributes.session.valueLength = 32; }],
        ['session cookie name wrong', (e) => { e.authSurface.cookieAttributes.session.name = 'sid'; }],
        ['csrf cookie httpOnly false', (e) => { e.authSurface.cookieAttributes.csrf.httpOnly = false; }],
        ['csrf cookie sameSite wrong', (e) => { e.authSurface.cookieAttributes.csrf.sameSite = 'None'; }],
        ['csrf cookie path wrong', (e) => { e.authSurface.cookieAttributes.csrf.path = '/x'; }],
        ['csrf cookie insecure', (e) => { e.authSurface.cookieAttributes.csrf.secure = false; }],
        ['csrf cookie maxAge wrong', (e) => { e.authSurface.cookieAttributes.csrf.maxAge = 0; }],
        ['csrf cookie empty claimed', (e) => { e.authSurface.cookieAttributes.csrf.emptyValue = true; }],
        ['csrf cookie length wrong', (e) => { e.authSurface.cookieAttributes.csrf.valueLength = 0; }],
        ['csrf cookie name wrong', (e) => { e.authSurface.cookieAttributes.csrf.name = 'csrf'; }],
        ['guest session status wrong', (e) => { e.guest.sessionStatus = 500; }],
        ['guest session authenticated', (e) => { e.guest.sessionAuthenticated = true; }],
        ['guest roles not empty', (e) => { e.guest.sessionRoles = ['learner']; }],
        ['guest domainId claimed', (e) => { e.guest.sessionDomainIdNull = false; }],
        ['guest uid claimed', (e) => { e.guest.sessionUidNull = false; }],
        ['guest username claimed', (e) => { e.guest.sessionUsernameNull = false; }],
        ['guest user claimed', (e) => { e.guest.sessionUserNull = false; }],
        ['guest csrfToken leaked', (e) => { e.guest.sessionCsrfTokenAbsent = false; }],
        ['guest session field leaked', (e) => { e.guest.sessionFieldAbsent = false; }],
        ['guest session keys wrong', (e) => { e.guest.sessionResponseKeys = ['authenticated']; }],
        ['guest permission author true', (e) => { e.guest.sessionPermissions.author = true; }],
        ['guest permission publish true', (e) => { e.guest.sessionPermissions.publish = true; }],
        ['guest permission rejudge true', (e) => { e.guest.sessionPermissions.rejudge = true; }],
        ['guest detail status wrong', (e) => { e.guest.detailStatus = 404; }],
        ['guest detail docId wrong', (e) => { e.guest.detailDocId = 9003; }],
        ['guest detail title wrong', (e) => { e.guest.detailTitle = 'TC10 Problem B'; }],
        ['guest detail keys extra', (e) => { e.guest.detailKeys = [...e.guest.detailKeys, 'metadata']; }],
        ['guest detail metadata leaked', (e) => { e.guest.detailMetadataAbsent = false; }],
        ['guest detail privateField leaked', (e) => { e.guest.detailPrivateFieldAbsent = false; }],
        ['guest detail privateResult leaked', (e) => { e.guest.detailPrivateResultAbsent = false; }],
        ['guest list status wrong', (e) => { e.guest.listStatus = 401; }],
        ['guest list docIds wrong', (e) => { e.guest.listDocIds = [9002]; }],
        ['guest list titles wrong', (e) => { e.guest.listTitles = ['TC10 Problem A']; }],
        ['guest list total wrong', (e) => { e.guest.listTotal = 1; }],
        ['guest draft detail exposed', (e) => { e.guest.draftDetailStatus = 200; }],
        ['guest draft code wrong', (e) => { e.guest.draftDetailErrorCode = 'FOUND'; }],
        ['guest bookmark unauthorized', (e) => { e.guest.bookmarkNoAuthStatus = 200; }],
        ['guest bookmark code wrong', (e) => { e.guest.bookmarkNoAuthErrorCode = 'AUTHENTICATION_REQUIRED'; }],
        ['web session status wrong', (e) => { e.webCookie.sessionStatus = 401; }],
        ['web session unauthenticated', (e) => { e.webCookie.authenticated = false; }],
        ['web domain wrong', (e) => { e.webCookie.domainId = 'school-tc10'; }],
        ['web uid wrong', (e) => { e.webCookie.uid = 102; }],
        ['web username wrong', (e) => { e.webCookie.username = 'x'; }],
        ['web roles escalated', (e) => { e.webCookie.roles = ['admin']; }],
        ['web user id wrong', (e) => { e.webCookie.userId = 102; }],
        ['web user name wrong', (e) => { e.webCookie.userName = 'x'; }],
        ['web permission author true', (e) => { e.webCookie.permissions.author = true; }],
        ['web permission publish true', (e) => { e.webCookie.permissions.publish = true; }],
        ['web permission rejudge true', (e) => { e.webCookie.permissions.rejudge = true; }],
        ['web csrf token absent', (e) => { e.webCookie.csrfTokenPresent = false; }],
        ['web csrf token mismatch', (e) => { e.webCookie.csrfTokenMatchesCookie = false; }],
        ['web authMethod leaked', (e) => { e.webCookie.authMethodFieldAbsent = false; }],
        ['web session keys wrong', (e) => { e.webCookie.sessionResponseKeys = ['authenticated']; }],
        ['web session GET sets cookie', (e) => { e.webCookie.setCookiePresentOnSessionGet = true; }],
        ['csrf missing not rejected', (e) => { e.webCookie.csrfMissingStatus = 200; }],
        ['csrf missing code wrong', (e) => { e.webCookie.csrfMissingErrorCode = 'AUTH_REQUIRED'; }],
        ['csrf requestId not echoed', (e) => { e.webCookie.csrfMissingRequestIdEchoed = false; }],
        ['csrf cache control wrong', (e) => { e.webCookie.csrfMissingCacheControl = 'public'; }],
        ['csrf mismatch not rejected', (e) => { e.webCookie.csrfMismatchStatus = 200; }],
        ['csrf mismatch code wrong', (e) => { e.webCookie.csrfMismatchErrorCode = 'AUTH_REQUIRED'; }],
        ['csrf valid bookmark failed', (e) => { e.webCookie.csrfValidBookmarkStatus = 403; }],
        ['csrf bookmark problem wrong', (e) => { e.webCookie.csrfValidBookmarkProblemId = 9003; }],
        ['csrf bookmark value wrong', (e) => { e.webCookie.csrfValidBookmarkValue = false; }],
        ['csrf draft bookmark allowed', (e) => { e.webCookie.csrfValidDraftBookmarkStatus = 200; }],
        ['csrf draft bookmark code wrong', (e) => { e.webCookie.csrfValidDraftBookmarkErrorCode = 'FOUND'; }],
        ['logout without csrf allowed', (e) => { e.webCookie.logoutWithoutCsrfStatus = 200; }],
        ['logout without csrf code wrong', (e) => { e.webCookie.logoutWithoutCsrfErrorCode = 'AUTH_REQUIRED'; }],
        ['error envelope top keys wrong', (e) => { e.webCookie.errorEnvelopeTopKeys = ['error', 'extra']; }],
        ['error body keys wrong', (e) => { e.webCookie.errorBodyKeys = ['code']; }],
        ['native header login failed', (e) => { e.nativeBearer.headerLoginStatus = 401; }],
        ['native header token absent', (e) => { e.nativeBearer.headerTokenPresent = false; }],
        ['native header token format wrong', (e) => { e.nativeBearer.headerTokenFormatOk = false; }],
        ['native header token sid mismatch', (e) => { e.nativeBearer.headerTokenEqualsCookieSid = false; }],
        ['native header cookie count wrong', (e) => { e.nativeBearer.headerLoginSetCookieCount = 1; }],
        ['body audience login failed', (e) => { e.nativeBearer.bodyAudienceLoginStatus = 400; }],
        ['body audience token absent', (e) => { e.nativeBearer.bodyAudienceTokenPresent = false; }],
        ['body audience token format wrong', (e) => { e.nativeBearer.bodyAudienceTokenFormatOk = false; }],
        ['body audience token sid mismatch', (e) => { e.nativeBearer.bodyAudienceTokenEqualsCookieSid = false; }],
        ['body audience token reused', (e) => { e.nativeBearer.bodyAudienceTokenDistinct = false; }],
        ['cookie login issued token', (e) => { e.nativeBearer.cookieLoginTokenAbsent = false; }],
        ['bearer session failed', (e) => { e.nativeBearer.sessionStatus = 401; }],
        ['bearer session unauthenticated', (e) => { e.nativeBearer.authenticated = false; }],
        ['bearer domain wrong', (e) => { e.nativeBearer.domainId = 'school-tc10'; }],
        ['bearer uid wrong', (e) => { e.nativeBearer.uid = 102; }],
        ['bearer username wrong', (e) => { e.nativeBearer.username = 'x'; }],
        ['bearer roles escalated', (e) => { e.nativeBearer.roles = ['admin']; }],
        ['bearer csrfToken leaked', (e) => { e.nativeBearer.csrfTokenPresentOnBearer = true; }],
        ['bearer authMethod leaked', (e) => { e.nativeBearer.authMethodFieldAbsent = false; }],
        ['bearer csrf enforcement claimed', (e) => { e.nativeBearer.bookmarkWithoutCsrfStatus = 403; }],
        ['bearer bookmark problem wrong', (e) => { e.nativeBearer.bookmarkProblemId = 9002; }],
        ['bearer bookmark value wrong', (e) => { e.nativeBearer.bookmarkValue = false; }],
        ['wrong audience accepted', (e) => { e.nativeBearer.wrongAudienceStatus = 200; }],
        ['wrong audience code wrong', (e) => { e.nativeBearer.wrongAudienceErrorCode = 'AUTH_REQUIRED'; }],
        ['wrong audience session GET accepted', (e) => { e.nativeBearer.wrongAudienceSessionGetStatus = 200; }],
        ['wrong audience session GET code wrong', (e) => { e.nativeBearer.wrongAudienceSessionGetErrorCode = 'AUTH_REQUIRED'; }],
        ['malformed token accepted', (e) => { e.nativeBearer.malformedTokenStatus = 200; }],
        ['malformed token code wrong', (e) => { e.nativeBearer.malformedTokenErrorCode = 'AUTH_REQUIRED'; }],
        ['unknown session accepted', (e) => { e.nativeBearer.unknownSessionStatus = 200; }],
        ['unknown session code wrong', (e) => { e.nativeBearer.unknownSessionErrorCode = 'AUTH_REQUIRED'; }],
        ['rotation initial login failed', (e) => { e.sessionRotation.initialLoginStatus = 401; }],
        ['rotation blocked login allowed', (e) => { e.sessionRotation.blockedLoginWithoutCsrfStatus = 200; }],
        ['rotation blocked login code wrong', (e) => { e.sessionRotation.blockedLoginWithoutCsrfErrorCode = 'AUTH_REQUIRED'; }],
        ['rotation blocked login revoked session', (e) => { e.sessionRotation.oldSessionRowAfterBlockedLogin = 0; }],
        ['rotation login failed', (e) => { e.sessionRotation.rotatedLoginStatus = 401; }],
        ['rotation csrf mismatch', (e) => { e.sessionRotation.rotatedLoginCsrfMatchesBody = false; }],
        ['rotation sid not rotated', (e) => { e.sessionRotation.oldAndNewSidDiffer = false; }],
        ['rotation csrf not rotated', (e) => { e.sessionRotation.oldAndNewCsrfDiffer = false; }],
        ['rotation old row survived', (e) => { e.sessionRotation.oldSessionRowAfter = 1; }],
        ['rotation old cookie valid', (e) => { e.sessionRotation.oldCookieAuthenticatedAfter = true; }],
        ['rotation new row missing', (e) => { e.sessionRotation.newSessionRowAfter = 0; }],
        ['rotation new cookie invalid', (e) => { e.sessionRotation.newCookieAuthenticatedAfter = false; }],
        ['rotation new username wrong', (e) => { e.sessionRotation.newCookieUsername = 'x'; }],
        ['rotation new csrf absent', (e) => { e.sessionRotation.newCookieCsrfTokenPresent = false; }],
        ['rotation new csrf mismatch', (e) => { e.sessionRotation.newCookieCsrfTokenMatchesCookie = false; }],
        ['domainA changed', (e) => { e.domainIsolation.domainA = 'other'; }],
        ['domainB changed', (e) => { e.domainIsolation.domainB = 'other'; }],
        ['domainB session failed', (e) => { e.domainIsolation.domainBSessionStatus = 401; }],
        ['domainB session domain wrong', (e) => { e.domainIsolation.domainBDomainId = 'default'; }],
        ['domainB uid wrong', (e) => { e.domainIsolation.domainBUid = 102; }],
        ['domainB username wrong', (e) => { e.domainIsolation.domainBUsername = 'x'; }],
        ['domainB roles escalated', (e) => { e.domainIsolation.domainBRoles = ['admin']; }],
        ['domainB list failed', (e) => { e.domainIsolation.domainBListStatus = 401; }],
        ['domainB list count inflated', (e) => { e.domainIsolation.domainBListTotal = 2; }],
        ['domainB list leaked title', (e) => { e.domainIsolation.domainBListTitles = ['TC10 Problem A']; }],
        ['domainB list leaked domain A', (e) => { e.domainIsolation.domainBListContainsDomainATitles = true; }],
        ['domainA detail wrong', (e) => { e.domainIsolation.domainADetailTitle = 'TC10 Problem B'; }],
        ['domainB detail wrong', (e) => { e.domainIsolation.domainBDetailTitle = 'TC10 Problem A'; }],
        ['cross-domain title differs false', (e) => { e.domainIsolation.sameDocIdCrossDomainTitleDiffers = false; }],
        ['domainB bookmark failed', (e) => { e.domainIsolation.domainBBookmarkStatus = 404; }],
        ['domainB bookmark value wrong', (e) => { e.domainIsolation.domainBBookmarkValue = false; }],
        ['cross-domain bookmark row missing', (e) => { e.domainIsolation.bookmarkRows = e.domainIsolation.bookmarkRows.slice(0, 2); }],
        ['domain default bookmark count wrong', (e) => { e.domainIsolation.domainDefaultBookmarkRows = 1; }],
        ['domain school bookmark count wrong', (e) => { e.domainIsolation.domainSchoolBookmarkRows = 2; }],
        ['guest authoring allowed', (e) => { e.roleAuthorization.guestAuthoringPostStatus = 200; }],
        ['guest authoring code wrong', (e) => { e.roleAuthorization.guestAuthoringPostErrorCode = 'AUTH_REQUIRED'; }],
        ['learner authoring allowed', (e) => { e.roleAuthorization.learnerAuthoringPostStatus = 200; }],
        ['learner authoring code wrong', (e) => { e.roleAuthorization.learnerAuthoringPostErrorCode = 'FORBIDDEN'; }],
        ['learner audit allowed', (e) => { e.roleAuthorization.learnerAdminAuditStatus = 200; }],
        ['learner audit code wrong', (e) => { e.roleAuthorization.learnerAdminAuditErrorCode = 'FORBIDDEN'; }],
        ['author session failed', (e) => { e.roleAuthorization.authorSessionStatus = 401; }],
        ['author username wrong', (e) => { e.roleAuthorization.authorUsername = 'x'; }],
        ['author roles wrong', (e) => { e.roleAuthorization.authorRoles = ['admin']; }],
        ['author create forbidden', (e) => { e.roleAuthorization.authorAuthoringPostStatus = 403; }],
        ['author problem id wrong', (e) => { e.roleAuthorization.authorAuthoringProblemId = 2; }],
        ['author problem status wrong', (e) => { e.roleAuthorization.authorAuthoringProblemStatus = 'published'; }],
        ['author audit allowed', (e) => { e.roleAuthorization.authorAdminAuditStatus = 200; }],
        ['author audit code wrong', (e) => { e.roleAuthorization.authorAdminAuditErrorCode = 'FORBIDDEN'; }],
        ['admin session failed', (e) => { e.roleAuthorization.adminSessionStatus = 401; }],
        ['admin username wrong', (e) => { e.roleAuthorization.adminUsername = 'x'; }],
        ['admin roles wrong', (e) => { e.roleAuthorization.adminRoles = ['author']; }],
        ['admin create forbidden', (e) => { e.roleAuthorization.adminAuthoringPostStatus = 403; }],
        ['admin problem id wrong', (e) => { e.roleAuthorization.adminAuthoringProblemId = 3; }],
        ['admin problem status wrong', (e) => { e.roleAuthorization.adminAuthoringProblemStatus = 'published'; }],
        ['admin audit forbidden', (e) => { e.roleAuthorization.adminAdminAuditStatus = 403; }],
        ['admin audit items not array', (e) => { e.roleAuthorization.adminAdminAuditItemsIsArray = false; }],
        ['admin audit count wrong', (e) => { e.roleAuthorization.adminAdminAuditItemCount = 1; }],
        ['admin audit actor uids wrong', (e) => { e.roleAuthorization.adminAdminAuditActorUids = [102]; }],
        ['admin audit action missing', (e) => { e.roleAuthorization.adminAdminAuditContainsRevisionCreate = false; }],
        ['admin audit limit wrong', (e) => { e.roleAuthorization.adminAdminAuditLimit = 100; }],
        ['admin audit keys wrong', (e) => { e.roleAuthorization.adminAdminAuditResponseKeys = ['items']; }],
        ['role gated behavior false', (e) => { e.roleAuthorization.roleGatedBehaviorObserved = false; }],
        ['cookie logout failed', (e) => { e.revocation.cookieLogoutStatus = 403; }],
        ['cookie logout ok false', (e) => { e.revocation.cookieLogoutOk = false; }],
        ['cookie logout cleared count wrong', (e) => { e.revocation.cookieLogoutClearedCookieCount = 1; }],
        ['cookie logout cleared names wrong', (e) => { e.revocation.cookieLogoutClearedCookieNames = ['codenavi_sid']; }],
        ['cleared session cookie name wrong', (e) => { e.revocation.cookieLogoutClearedCookies.session.name = 'x'; }],
        ['cleared session cookie httpOnly false', (e) => { e.revocation.cookieLogoutClearedCookies.session.httpOnly = false; }],
        ['cleared session cookie sameSite wrong', (e) => { e.revocation.cookieLogoutClearedCookies.session.sameSite = 'None'; }],
        ['cleared session cookie path wrong', (e) => { e.revocation.cookieLogoutClearedCookies.session.path = '/x'; }],
        ['cleared session cookie insecure', (e) => { e.revocation.cookieLogoutClearedCookies.session.secure = false; }],
        ['cleared session cookie maxAge wrong', (e) => { e.revocation.cookieLogoutClearedCookies.session.maxAge = 604800; }],
        ['cleared session cookie not empty', (e) => { e.revocation.cookieLogoutClearedCookies.session.emptyValue = false; }],
        ['cleared session cookie length wrong', (e) => { e.revocation.cookieLogoutClearedCookies.session.valueLength = 64; }],
        ['cleared csrf cookie name wrong', (e) => { e.revocation.cookieLogoutClearedCookies.csrf.name = 'x'; }],
        ['cleared csrf cookie httpOnly false', (e) => { e.revocation.cookieLogoutClearedCookies.csrf.httpOnly = false; }],
        ['cleared csrf cookie sameSite wrong', (e) => { e.revocation.cookieLogoutClearedCookies.csrf.sameSite = 'None'; }],
        ['cleared csrf cookie path wrong', (e) => { e.revocation.cookieLogoutClearedCookies.csrf.path = '/x'; }],
        ['cleared csrf cookie insecure', (e) => { e.revocation.cookieLogoutClearedCookies.csrf.secure = false; }],
        ['cleared csrf cookie maxAge wrong', (e) => { e.revocation.cookieLogoutClearedCookies.csrf.maxAge = 604800; }],
        ['cleared csrf cookie not empty', (e) => { e.revocation.cookieLogoutClearedCookies.csrf.emptyValue = false; }],
        ['cleared csrf cookie length wrong', (e) => { e.revocation.cookieLogoutClearedCookies.csrf.valueLength = 64; }],
        ['cookie logout left session row', (e) => { e.revocation.cookieSessionRowAfterLogout = 1; }],
        ['cookie logout still authenticated', (e) => { e.revocation.cookieSessionAfterLogoutAuthenticated = true; }],
        ['cookie mutate after logout allowed', (e) => { e.revocation.cookieMutateAfterLogoutStatus = 200; }],
        ['cookie mutate after logout code wrong', (e) => { e.revocation.cookieMutateAfterLogoutErrorCode = 'TOKEN_INVALID'; }],
        ['per-device revoked cookie row survived', (e) => { e.revocation.perDevice.revokedDeviceCookieRowAfter = 1; }],
        ['per-device revoked cookie still auth', (e) => { e.revocation.perDevice.revokedDeviceCookieAuthenticatedAfter = true; }],
        ['per-device revocation killed other device', (e) => { e.revocation.perDevice.otherDeviceBearerRowAfter = 0; }],
        ['per-device other device session failed', (e) => { e.revocation.perDevice.otherDeviceBearerSessionStatusAfter = 401; }],
        ['per-device other device unauthenticated', (e) => { e.revocation.perDevice.otherDeviceBearerAuthenticatedAfter = false; }],
        ['per-device other device bookmark failed', (e) => { e.revocation.perDevice.otherDeviceBearerBookmarkAfterStatus = 403; }],
        ['per-device other device bookmark false', (e) => { e.revocation.perDevice.otherDeviceBearerBookmarkAfterValue = false; }],
        ['bearer logout failed', (e) => { e.revocation.bearerLogout.status = 403; }],
        ['bearer logout ok false', (e) => { e.revocation.bearerLogout.ok = false; }],
        ['bearer logout cleared count wrong', (e) => { e.revocation.bearerLogout.clearedCookieCount = 1; }],
        ['bearer logout cleared names wrong', (e) => { e.revocation.bearerLogout.clearedCookieNames = ['codenavi_sid']; }],
        ['bearer logout left session row', (e) => { e.revocation.bearerLogout.sessionRowAfter = 1; }],
        ['bearer logout subsequent GET accepted', (e) => { e.revocation.bearerLogout.subsequentBearerSessionStatus = 200; }],
        ['bearer logout subsequent GET code wrong', (e) => { e.revocation.bearerLogout.subsequentBearerSessionErrorCode = 'AUTH_REQUIRED'; }],
        ['bearer logout subsequent mutation accepted', (e) => { e.revocation.bearerLogout.subsequentBearerMutationStatus = 200; }],
        ['bearer logout subsequent mutation code wrong', (e) => { e.revocation.bearerLogout.subsequentBearerMutationErrorCode = 'AUTH_REQUIRED'; }],
        ['bearer logout killed other cookie', (e) => { e.revocation.bearerLogout.otherCookieSessionStillAuthenticated = false; }],
        ['bearer logout claims no revoke', (e) => { e.revocation.bearerLogout.nativeLogoutRevokesBearer = false; }],
        ['db revoke row before wrong', (e) => { e.revocation.serverSideRevoke.bearerRowBeforeDbRevoke = 0; }],
        ['db revoke row survived', (e) => { e.revocation.serverSideRevoke.bearerRowAfterDbRevoke = 1; }],
        ['db revoke bearer GET accepted', (e) => { e.revocation.serverSideRevoke.bearerGetAfterStatus = 200; }],
        ['db revoke bearer GET code wrong', (e) => { e.revocation.serverSideRevoke.bearerGetAfterErrorCode = 'AUTH_REQUIRED'; }],
        ['db revoke bearer bookmark accepted', (e) => { e.revocation.serverSideRevoke.bearerBookmarkAfterStatus = 200; }],
        ['db revoke bearer bookmark code wrong', (e) => { e.revocation.serverSideRevoke.bearerBookmarkAfterErrorCode = 'AUTH_REQUIRED'; }],
        ['db revoke killed other cookie', (e) => { e.revocation.serverSideRevoke.otherCookieSessionStillAuthenticated = false; }],
        // Re-anchored mutations: the shipped source now *has* these capabilities, so tampering
        // means removing them (0), not injecting a count into a formerly zero baseline.
        ['oidc provider discovery mapping removed', (e) => { e.identitySourceScan.oidcEndpointMappings = 0; }],
        // The login-step predicate must stay false: injecting a login mapping would make the
        // committed "open gap" read as shipped, which the evaluator must reject.
        ['oidc login mapping injected', (e) => { e.identitySourceScan.oidcLoginEndpointMappings = 1; }],
        ['password reset mapping removed', (e) => { e.identitySourceScan.passwordResetEndpointMappings = 0; }],
        ['auth rate limit reference removed', (e) => { e.identitySourceScan.authRateLimitReferences = 0; }],
        ['email persistence reference removed', (e) => { e.identitySourceScan.emailPersistenceReferences = 0; }],
        ['source set-cookie call removed', (e) => { e.identitySourceScan.setCookieCalls = 0; }],
        ['source secure-cookie read removed', (e) => { e.identitySourceScan.secureCookiePropertyReads = 0; }],
        ['source password hash removed', (e) => { e.identitySourceScan.passwordHashingReferences = 0; }],
        ['source auth post mappings wrong', (e) => { e.identitySourceScan.authControllerPostMappings = 2; }],
        ['source auth get mappings wrong', (e) => { e.identitySourceScan.authControllerGetMappings = 2; }],
        ['source scanned files zero', (e) => { e.identitySourceScan.kotlinFilesScanned = 0; }],
        ['source role checks in services zero', (e) => { e.identitySourceScan.roleAuthorizationChecksInServices = 0; }],
        ['source role checks in controllers injected', (e) => { e.identitySourceScan.roleCheckCallsInControllers = 1; }],
        ['db password leaked to log', (e) => { e.logs.dbPasswordOccurrences = 1; }],
        ['session secret leaked to log', (e) => { e.logs.sessionSecretOccurrences = 1; }],
        ['raw session id leaked to log', (e) => { e.logs.rawSessionIdOccurrences = 1; }],
        ['csrf token leaked to log', (e) => { e.logs.csrfTokenOccurrences = 1; }],
        ['bearer token leaked to log', (e) => { e.logs.bearerTokenOccurrences = 1; }],
        ['probe password leaked to log', (e) => { e.logs.probePasswordOccurrences = 1; }],
        ['sanitization db password flag', (e) => { e.sanitization.containsDbPassword = true; }],
        ['sanitization session secret flag', (e) => { e.sanitization.containsSessionSecret = true; }],
        ['sanitization raw sid flag', (e) => { e.sanitization.containsRawSessionId = true; }],
        ['sanitization csrf flag', (e) => { e.sanitization.containsCsrfToken = true; }],
        ['sanitization bearer flag', (e) => { e.sanitization.containsBearerToken = true; }],
        ['sanitization probe password flag', (e) => { e.sanitization.containsProbePassword = true; }],
        ['sanitization port flag', (e) => { e.sanitization.containsLoopbackPort = true; }],
        ['sanitization container flag', (e) => { e.sanitization.containsContainerName = true; }],
        ['sanitization host path flag', (e) => { e.sanitization.containsHostPath = true; }],
        ['sanitization timestamp flag', (e) => { e.sanitization.containsTimestamp = true; }],
        ['phase12 real-http claim removed', (e) => { e.handoff.phase12.sessionAndBookmarkOverRealHttp = false; }],
        ['phase12 login endpoint claim removed', (e) => { e.handoff.phase12.realLoginEndpoint = false; }],
        ['phase12 history GET wrong', (e) => { e.handoff.phase12.submissionHistoryGetStatus = 500; }],
        ['phase12 history body not empty', (e) => { e.handoff.phase12.submissionHistoryBodyIsEmptyArray = false; }],
        ['phase12 unauth submit accepted', (e) => { e.handoff.phase12.submissionSubmitUnauthenticatedStatus = 200; }],
        ['phase12 unauth submit code wrong', (e) => { e.handoff.phase12.submissionSubmitUnauthenticatedErrorCode = 'TOKEN_INVALID'; }],
        ['phase12 submit status wrong', (e) => { e.handoff.phase12.submissionSubmitPostStatus = 202; }],
        ['phase12 submit code wrong', (e) => { e.handoff.phase12.submissionSubmitPostErrorCode = 'INTERNAL_ERROR'; }],
        ['phase12 android device claim changed', (e) => { e.handoff.phase12.androidRealDeviceSync = 'PROVEN'; }],
        ['phase15 route group count wrong', (e) => { e.handoff.phase15.declaredRouteGroupsCount = 10; }],
        ['phase15 route groups wrong', (e) => { e.handoff.phase15.declaredRouteGroups = ['system']; }],
        ['phase15 controller count wrong', (e) => { e.handoff.phase15.httpControllerCount = 5; }],
        ['phase15 controller list wrong', (e) => { e.handoff.phase15.httpControllers = ['AuthController']; }],
        ['phase15 public controller count wrong', (e) => { e.handoff.phase15.publicApiControllerCount = 4; }],
        ['phase15 worker count wrong', (e) => { e.handoff.phase15.internalWorkerControllerCount = 3; }],
        ['phase15 worker list wrong', (e) => { e.handoff.phase15.internalWorkerControllers = []; }],
        ['phase15 public controllers wrong', (e) => { e.handoff.phase15.publicApiControllers = ['AuthController']; }],
        ['phase15 covered groups wrong', (e) => { e.handoff.phase15.groupsWithPublicHttpController = ['identity']; }],
        ['phase15 uncovered group injected', (e) => { e.handoff.phase15.groupsWithoutPublicHttpController = ['audit']; }],
        ['phase15 surface complete false', (e) => { e.handoff.phase15.domainModuleHttpSurfaceComplete = false; }],
        ['phase15 group sample count wrong', (e) => { e.handoff.phase15.groupSampleCount = 10; }],
        ['phase15 group samples 200 flag false', (e) => { e.handoff.phase15.allGroupSamplesHttp200 = false; }],
        ['phase15 sampled groups wrong', (e) => { e.handoff.phase15.groupsWithSampleStatus200 = ['audit']; }],
        ['phase12 valid submit status wrong', (e) => { e.handoff.phase12.submissionValidSubmitStatus = 200; }],
        ['phase12 valid submit lifecycle wrong', (e) => { e.handoff.phase12.submissionValidSubmitLifecycle = 'finished'; }],
        ['phase12 replay status wrong', (e) => { e.handoff.phase12.submissionReplayStatus = 409; }],
        ['phase12 conflict status wrong', (e) => { e.handoff.phase12.submissionConflictStatus = 202; }],
        ['phase12 run sample status wrong', (e) => { e.handoff.phase12.submissionRunSampleStatus = 400; }],
        ['phase12 history after submit wrong', (e) => { e.handoff.phase12.submissionHistoryAfterSubmitStatus = 500; }],
        ['phase12 history after submit count wrong', (e) => { e.handoff.phase12.submissionHistoryAfterSubmitCount = 0; }],
        ['phase12 detail status wrong', (e) => { e.handoff.phase12.submissionDetailStatus = 404; }],
        ['phase12 game run status wrong', (e) => { e.handoff.phase12.gameRunStatus = 500; }],
        ['phase12 game run lifecycle wrong', (e) => { e.handoff.phase12.gameRunLifecycle = 'finished'; }],
        ['handoff learner submit status wrong', (e) => { e.serviceHandoff.learnerFlow.submitStatus = 200; }],
        ['handoff learner submit purpose wrong', (e) => { e.serviceHandoff.learnerFlow.submitPurpose = 'run'; }],
        ['handoff learner submit lifecycle wrong', (e) => { e.serviceHandoff.learnerFlow.submitLifecycle = 'finished'; }],
        ['handoff learner submit problem wrong', (e) => { e.serviceHandoff.learnerFlow.submitProblemId = 9004; }],
        ['handoff learner submit replayed overclaimed', (e) => { e.serviceHandoff.learnerFlow.submitReplayed = true; }],
        ['handoff learner submit source flag false', (e) => { e.serviceHandoff.learnerFlow.submitNoSourceFields = false; }],
        ['handoff learner submit private flag false', (e) => { e.serviceHandoff.learnerFlow.submitNoPrivateFields = false; }],
        ['handoff learner replay status wrong', (e) => { e.serviceHandoff.learnerFlow.submitReplayStatus = 409; }],
        ['handoff learner replay flag wrong', (e) => { e.serviceHandoff.learnerFlow.submitReplayReplayed = false; }],
        ['handoff learner replay record mismatch', (e) => { e.serviceHandoff.learnerFlow.submitReplaySameRecordId = false; }],
        ['handoff learner conflict status wrong', (e) => { e.serviceHandoff.learnerFlow.submitConflictStatus = 202; }],
        ['handoff learner conflict code wrong', (e) => { e.serviceHandoff.learnerFlow.submitConflictErrorCode = 'PROBLEM_ID'; }],
        ['handoff learner history status wrong', (e) => { e.serviceHandoff.learnerFlow.submitHistoryAfterSubmitStatus = 500; }],
        ['handoff learner history count wrong', (e) => { e.serviceHandoff.learnerFlow.submitHistoryAfterSubmitCount = 2; }],
        ['handoff learner detail status wrong', (e) => { e.serviceHandoff.learnerFlow.submitDetailStatus = 404; }],
        ['handoff learner detail record mismatch', (e) => { e.serviceHandoff.learnerFlow.submitDetailSameRecordId = false; }],
        ['handoff learner detail keys wrong', (e) => { e.serviceHandoff.learnerFlow.submitDetailKeys = ['createdAt']; }],
        ['handoff learner run sample status wrong', (e) => { e.serviceHandoff.learnerFlow.runSampleStatus = 200; }],
        ['handoff learner run sample purpose wrong', (e) => { e.serviceHandoff.learnerFlow.runSamplePurpose = 'submit'; }],
        ['handoff learner run sample runKind wrong', (e) => { e.serviceHandoff.learnerFlow.runSampleRunKind = 'custom'; }],
        ['handoff learner history after run count wrong', (e) => { e.serviceHandoff.learnerFlow.submitHistoryAfterRunCount = 1; }],
        ['handoff learner game map status wrong', (e) => { e.serviceHandoff.learnerFlow.gameMapStatus = 500; }],
        ['handoff learner game map worlds wrong', (e) => { e.serviceHandoff.learnerFlow.gameMapWorldCount = 11; }],
        ['handoff learner game map levels wrong', (e) => { e.serviceHandoff.learnerFlow.gameMapLevelCount = 98; }],
        ['handoff learner game map position wrong', (e) => { e.serviceHandoff.learnerFlow.gameMapPositionLevelId = '42'; }],
        ['handoff learner game profile status wrong', (e) => { e.serviceHandoff.learnerFlow.gameProfileStatus = 401; }],
        ['handoff learner game profile signedIn wrong', (e) => { e.serviceHandoff.learnerFlow.gameProfileSignedIn = false; }],
        ['handoff learner game profile uid wrong', (e) => { e.serviceHandoff.learnerFlow.gameProfileUid = 102; }],
        ['handoff learner game profile runs before wrong', (e) => { e.serviceHandoff.learnerFlow.gameProfileRunsUsedBefore = 1; }],
        ['handoff learner game profile runs after wrong', (e) => { e.serviceHandoff.learnerFlow.gameProfileAfterRunRunsUsed = 0; }],
        ['handoff learner game profile limit wrong', (e) => { e.serviceHandoff.learnerFlow.gameProfileRunLimit = 99; }],
        ['handoff learner game weekly status wrong', (e) => { e.serviceHandoff.learnerFlow.gameWeeklyStatus = 500; }],
        ['handoff learner game weekly viewers wrong', (e) => { e.serviceHandoff.learnerFlow.gameWeeklyTotalPlayers = 1; }],
        ['handoff learner game run status wrong', (e) => { e.serviceHandoff.learnerFlow.gameRunStatus = 200; }],
        ['handoff learner game run lifecycle wrong', (e) => { e.serviceHandoff.learnerFlow.gameRunLifecycle = 'finished'; }],
        ['handoff learner game run pid wrong', (e) => { e.serviceHandoff.learnerFlow.gameRunPid = 9002; }],
        ['handoff learner game run quota counted wrong', (e) => { e.serviceHandoff.learnerFlow.gameRunQuotaCounted = false; }],
        ['handoff learner game run quota runs wrong', (e) => { e.serviceHandoff.learnerFlow.gameRunQuotaRunsUsed = 2; }],
        ['handoff learner game run quota limit wrong', (e) => { e.serviceHandoff.learnerFlow.gameRunQuotaLimit = 10; }],
        ['handoff learner game run replay replayed wrong', (e) => { e.serviceHandoff.learnerFlow.gameRunReplayReplayed = false; }],
        ['handoff learner game run replay quota counted wrong', (e) => { e.serviceHandoff.learnerFlow.gameRunReplayQuotaCounted = true; }],
        ['handoff learner game run db rows wrong', (e) => { e.serviceHandoff.learnerFlow.gameRunDbRows = 2; }],
        ['handoff learner game run settled rows wrong', (e) => { e.serviceHandoff.learnerFlow.gameRunDbSettledRows = 0; }],
        ['handoff learner db records wrong', (e) => { e.serviceHandoff.learnerFlow.submissionDbRecords = 2; }],
        ['handoff learner db operations wrong', (e) => { e.serviceHandoff.learnerFlow.submissionDbOperations = 2; }],
        ['handoff learner db payloads wrong', (e) => { e.serviceHandoff.learnerFlow.submissionDbPayloads = 2; }],
        ['handoff learner db outbox wrong', (e) => { e.serviceHandoff.learnerFlow.submissionDbOutbox = 2; }],
        ['phase12 sample list reordered', (e) => { e.serviceHandoff.phase12ApiSamples.reverse(); }],
        ['phase12 sample missing', (e) => { e.serviceHandoff.phase12ApiSamples.pop(); }],
        ['phase12 sample status tampered', (e) => {
            e.serviceHandoff.phase12ApiSamples.find((sample) => sample.name === 'submission.submit.valid').status = 200;
        }],
        ['phase12 register cookie count wrong', (e) => {
            e.serviceHandoff.phase12ApiSamples.find((sample) => sample.name === 'auth.register').setCookieCount = 1;
        }],
        ['phase12 register token flag wrong', (e) => {
            e.serviceHandoff.phase12ApiSamples.find((sample) => sample.name === 'auth.register').tokenFieldAbsent = false;
        }],
        ['phase12 cookie session csrf flag wrong', (e) => {
            e.serviceHandoff.phase12ApiSamples.find((sample) => sample.name === 'auth.session.cookie').csrfTokenPresent = false;
        }],
        ['phase12 bearer session csrf flag wrong', (e) => {
            e.serviceHandoff.phase12ApiSamples.find((sample) => sample.name === 'auth.session.bearer').csrfTokenAbsent = false;
        }],
        ['phase12 valid submit lifecycle wrong', (e) => {
            e.serviceHandoff.phase12ApiSamples.find((sample) => sample.name === 'submission.submit.valid').lifecycle = 'finished';
        }],
        ['phase12 replay same record wrong', (e) => {
            e.serviceHandoff.phase12ApiSamples.find((sample) => sample.name === 'submission.submit.replay').sameRecordId = false;
        }],
        // Re-anchored: the detail response legitimately carries the owner's own source, so the
        // tamper is hiding it (ownerSourceVisible=false), which the evidence invariant rejects.
        ['phase12 detail owner source flag wrong', (e) => {
            e.serviceHandoff.phase12ApiSamples.find((sample) => sample.name === 'submission.detail').ownerSourceVisible = false;
        }],
        ['phase12 run sample purpose wrong', (e) => {
            e.serviceHandoff.phase12ApiSamples.find((sample) => sample.name === 'submission.run.sample').purpose = 'submit';
        }],
        ['phase12 game profile signedIn wrong', (e) => {
            e.serviceHandoff.phase12ApiSamples.find((sample) => sample.name === 'game.profile').signedIn = false;
        }],
        ['phase15 group sample missing', (e) => { delete e.serviceHandoff.phase15RouteGroups.tutor; }],
        ['phase15 group sample status wrong', (e) => { e.serviceHandoff.phase15RouteGroups.audit.status = 500; }],
        ['phase15 group sample controller wrong', (e) => { e.serviceHandoff.phase15RouteGroups.catalog.controller = 'SystemController'; }],
        ['phase15 group sample method wrong', (e) => { e.serviceHandoff.phase15RouteGroups.game.method = 'POST'; }],
        ['phase15 group sample path wrong', (e) => { e.serviceHandoff.phase15RouteGroups.system.path = '/wrong'; }],
        ['phase15 group sample secret leaked', (e) => { e.serviceHandoff.phase15RouteGroups.identity.secretOccurrences = 1; }],
        ['phase15 group sample private key leaked', (e) => { e.serviceHandoff.phase15RouteGroups.audit.privateKeyHits = 1; }],
        ['phase15 group sample shape wrong', (e) => { e.serviceHandoff.phase15RouteGroups.submission.responseShape = 'object'; }],
        ['phase15 authoring sample count wrong', (e) => { e.serviceHandoff.phase15RouteGroups.authoring.itemsCount = 2; }],
        ['phase15 authoring sample status wrong', (e) => { e.serviceHandoff.phase15RouteGroups.authoring.firstItemStatus = 'published'; }],
        ['phase15 contest total wrong', (e) => { e.serviceHandoff.phase15RouteGroups.contest.total = 1; }],
        ['phase15 judging capabilities wrong', (e) => { e.serviceHandoff.phase15RouteGroups.judging.capabilitiesCount = 2; }],
        ['phase15 leaderboard total wrong', (e) => { e.serviceHandoff.phase15RouteGroups.leaderboard.total = 1; }],
        ['phase15 submission sample item count wrong', (e) => { e.serviceHandoff.phase15RouteGroups.submission.itemCount = 2; }],
        ['phase15 system groups count wrong', (e) => { e.serviceHandoff.phase15RouteGroups.system.groupsCount = 10; }],
        ['phase15 tutor pillars count wrong', (e) => { e.serviceHandoff.phase15RouteGroups.tutor.pillarsCount = 3; }],
        ['handoff safety route group secrets leaked', (e) => { e.serviceHandoff.apiSampleSafety.routeGroupSecretOccurrences = 1; }],
        ['handoff safety route group private keys leaked', (e) => { e.serviceHandoff.apiSampleSafety.routeGroupPrivateKeyHits = 1; }],
        ['handoff safety learner secrets leaked', (e) => { e.serviceHandoff.apiSampleSafety.learnerResponseSecretOccurrences = 1; }],
        ['handoff safety learner private keys leaked', (e) => { e.serviceHandoff.apiSampleSafety.learnerResponsePrivateKeyHits = 1; }],
        ['handoff safety auth token flag wrong', (e) => { e.serviceHandoff.apiSampleSafety.authLoginRegisterTokenFieldAbsent = false; }],
        ['handoff safety cookie csrf flag wrong', (e) => { e.serviceHandoff.apiSampleSafety.cookieSessionExpectedCsrfTokenOnly = false; }],
        ['handoff safety submission source flag wrong', (e) => { e.serviceHandoff.apiSampleSafety.submissionResponsesNoSourceFields = false; }],
        ['handoff safety submission private flag wrong', (e) => { e.serviceHandoff.apiSampleSafety.submissionResponsesNoPrivateFields = false; }],
        ['handoff filtered logs not all zero', (e) => { e.serviceHandoff.filteredLogs.allZero = false; }],
        ['handoff filtered logs db password leaked', (e) => { e.serviceHandoff.filteredLogs.dbPasswordOccurrences = 1; }],
        ['handoff filtered logs session secret leaked', (e) => { e.serviceHandoff.filteredLogs.sessionSecretOccurrences = 1; }],
        ['handoff filtered logs raw sid leaked', (e) => { e.serviceHandoff.filteredLogs.rawSessionIdOccurrences = 1; }],
        ['handoff filtered logs csrf leaked', (e) => { e.serviceHandoff.filteredLogs.csrfTokenOccurrences = 1; }],
        ['handoff filtered logs bearer leaked', (e) => { e.serviceHandoff.filteredLogs.bearerTokenOccurrences = 1; }],
        ['handoff filtered logs probe password leaked', (e) => { e.serviceHandoff.filteredLogs.probePasswordOccurrences = 1; }],
        ['sanitization record id flag', (e) => { e.sanitization.containsRecordId = true; }],
        ['sanitization submission source flag', (e) => { e.sanitization.containsSubmissionSource = true; }],
        ['spring test inventory total wrong', (e) => { e.springTestSourceInventory.testMethodsTotal = 66; }],
        ['spring test inventory files wrong', (e) => { e.springTestSourceInventory.testFilesWithMethods = 19; }],
        ['spring test inventory source files wrong', (e) => { e.springTestSourceInventory.testSourceFiles = 20; }],
        ['spring test inventory integration suite wrong', (e) => { e.springTestSourceInventory.suites.integration.methods = 37; }],
        ['spring test inventory architecture suite wrong', (e) => { e.springTestSourceInventory.suites.architecture.methods = 7; }],
        ['spring test inventory contract suite wrong', (e) => { e.springTestSourceInventory.suites.contract.methods = 5; }],
        ['spring test inventory unit suite wrong', (e) => { e.springTestSourceInventory.suites.unit.methods = 8; }],
        ['spring test evidence audit ran gradle overclaimed', (e) => { e.serviceHandoff.springTestEvidence.auditRunsGradle = true; }],
        ['spring test evidence methods wrong', (e) => { e.serviceHandoff.springTestEvidence.testMethodsTotal = 66; }],
        ['spring test evidence doc wrong', (e) => { e.serviceHandoff.springTestEvidence.gradleRunRecordedInDoc = 'docs/other.md'; }],
        ['spring test evidence files wrong', (e) => { e.serviceHandoff.springTestEvidence.testSourceFiles = 20; }],
        ['spring test evidence test files wrong', (e) => { e.serviceHandoff.springTestEvidence.testFilesWithMethods = 19; }],
        ['completion gap flipped true', (e) => { e.completion.phase12HandoffComplete = true; }],
        // Re-anchored: OIDC *login* is an open gap, so tampering closes it without evidence.
        ['completion oidc gap flipped true', (e) => { e.completion.oidcHttpLoginEndpointPresent = true; }],
        // The shipped provider-discovery flag must not be hidden either.
        ['completion oidc provider discovery flipped false', (e) => { e.completion.oidcProviderDiscoveryEndpointPresent = false; }],
        ['completion android gap flipped true', (e) => { e.completion.realAndroidDeviceSyncProven = true; }],
        ['completion recorded removed', (e) => { delete e.completion.g6Certified; }],
        ['cleanup leftover container reported', (e) => { e.cleanup.leftoverContainersPrefix = 1; }],
        ['cleanup container not removed', (e) => { e.cleanup.containerRemoved = false; }],
        ['cleanup spring process not stopped', (e) => { e.cleanup.springProcessStopped = false; }],
        ['cleanup temp directory not cleaned', (e) => { e.cleanup.tempDirectoryCleaned = false; }],
    ];
    assert.ok(mutations.length >= 250, `expected >= 250 tamper mutations, got ${mutations.length}`);
    for (const [name, mutate] of mutations) {
        const clone = structuredClone(base);
        mutate(clone);
        const result = evaluateEvidenceInvariants(clone);
        assert.equal(result.ok, false, `tampered evidence must be rejected: ${name}`);
    }
});

test('fresh live Spring+PostgreSQL17 auth/session/role audit reproduces the committed canonical evidence', { timeout: 120000 }, async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc10sess-test-'));
    const freshPath = path.join(tempDir, 'fresh-evidence.json');
    try {
        const fresh = await runAudit({ repoRoot, outputPath: freshPath });
        const rawFresh = fs.readFileSync(freshPath, 'utf8');
        assert.equal(rawFresh, canonicalJson(fresh), 'fresh audit output must be canonical JSON LF');
        const committed = readCommitted();
        assert.deepEqual(fresh, committed, 'fresh live audit must reproduce committed canonical evidence');
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
