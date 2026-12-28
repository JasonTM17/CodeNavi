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

    // Spring runtime and source scan.
    assert.equal(evidence.spring.flywayMigrationsApplied, 13);
    assert.equal(evidence.spring.readyzStatus, 200);
    assert.equal(evidence.spring.healthzStatus, 200);
    assert.equal(evidence.spring.portNotForbidden8888, true);
    assert.equal(evidence.spring.loopbackOnly, true);
    assert.equal(evidence.spring.backend, 'spring-boot-kotlin-postgresql17');
    assert.equal(evidence.spring.mongodb, false);
    assert.equal(evidence.spring.secureCookiesConfigured, true);
    assert.deepEqual(evidence.identitySourceScan.httpControllers, [...EXPECTED_HTTP_CONTROLLERS]);
    assert.equal(evidence.identitySourceScan.httpControllerCount, 12);
    assert.deepEqual(evidence.identitySourceScan.publicApiControllers, [...EXPECTED_PUBLIC_API_CONTROLLERS]);
    assert.equal(evidence.identitySourceScan.publicApiControllerCount, 11);
    assert.equal(evidence.identitySourceScan.internalWorkerControllerCount, 1);
    assert.equal(evidence.identitySourceScan.setCookieCalls, 4);
    assert.ok(evidence.identitySourceScan.passwordHashingReferences > 0);
    assert.ok(evidence.identitySourceScan.secureCookiePropertyReads > 0);
    assert.equal(evidence.identitySourceScan.authControllerPostMappings, 3);
    assert.equal(evidence.identitySourceScan.authControllerGetMappings, 1);
    assert.equal(evidence.identitySourceScan.oidcEndpointMappings, 0);
    assert.equal(evidence.identitySourceScan.passwordResetEndpointMappings, 0);
    assert.equal(evidence.identitySourceScan.authRateLimitReferences, 0);
    assert.equal(evidence.identitySourceScan.emailPersistenceReferences, 0);
    assert.equal(evidence.identitySourceScan.roleAuthorizationChecksInControllers, 0);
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
    assert.deepEqual(evidence.guest.detailKeys, [
        'activeRevisionId', 'difficulty', 'docId', 'mode', 'pillar', 'slug', 'tags', 'title',
    ]);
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
    assert.deepEqual(evidence.handoff.phase15.declaredRouteGroups, [...EXPECTED_DECLARED_ROUTE_GROUPS]);
    assert.equal(evidence.handoff.phase15.declaredRouteGroupsCount, 11);
    assert.equal(evidence.handoff.phase15.publicApiControllerCount, 11);
    assert.deepEqual(evidence.handoff.phase15.publicApiControllers, [...EXPECTED_PUBLIC_API_CONTROLLERS]);
    assert.deepEqual(evidence.handoff.phase15.groupsWithPublicHttpController, [...EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER]);
    assert.deepEqual(evidence.handoff.phase15.groupsWithoutPublicHttpController, []);
    assert.equal(evidence.handoff.phase15.domainModuleHttpSurfaceComplete, true);
    const completionGaps = Object.entries(evidence.completion).filter(([key]) => key !== 'completionOK');
    assert.equal(completionGaps.length, 12);
    assert.equal(completionGaps.every(([, value]) => value === false), true, 'every remaining completion gap must stay false');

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
        ['oidc mapping injected', (e) => { e.identitySourceScan.oidcEndpointMappings = 1; }],
        ['password reset mapping injected', (e) => { e.identitySourceScan.passwordResetEndpointMappings = 1; }],
        ['auth rate limit reference injected', (e) => { e.identitySourceScan.authRateLimitReferences = 1; }],
        ['email persistence reference injected', (e) => { e.identitySourceScan.emailPersistenceReferences = 1; }],
        ['source set-cookie call removed', (e) => { e.identitySourceScan.setCookieCalls = 0; }],
        ['source secure-cookie read removed', (e) => { e.identitySourceScan.secureCookiePropertyReads = 0; }],
        ['source password hash removed', (e) => { e.identitySourceScan.passwordHashingReferences = 0; }],
        ['source auth post mappings wrong', (e) => { e.identitySourceScan.authControllerPostMappings = 2; }],
        ['source auth get mappings wrong', (e) => { e.identitySourceScan.authControllerGetMappings = 2; }],
        ['source scanned files zero', (e) => { e.identitySourceScan.kotlinFilesScanned = 0; }],
        ['source role checks in services zero', (e) => { e.identitySourceScan.roleAuthorizationChecksInServices = 0; }],
        ['source role checks in controllers injected', (e) => { e.identitySourceScan.roleAuthorizationChecksInControllers = 1; }],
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
        ['phase15 worker count wrong', (e) => { e.handoff.phase15.internalWorkerControllerCount = 2; }],
        ['phase15 worker list wrong', (e) => { e.handoff.phase15.internalWorkerControllers = []; }],
        ['phase15 public controllers wrong', (e) => { e.handoff.phase15.publicApiControllers = ['AuthController']; }],
        ['phase15 covered groups wrong', (e) => { e.handoff.phase15.groupsWithPublicHttpController = ['identity']; }],
        ['phase15 uncovered group injected', (e) => { e.handoff.phase15.groupsWithoutPublicHttpController = ['audit']; }],
        ['phase15 surface complete false', (e) => { e.handoff.phase15.domainModuleHttpSurfaceComplete = false; }],
        ['completion gap flipped true', (e) => { e.completion.phase12HandoffComplete = true; }],
        ['completion oidc gap flipped true', (e) => { e.completion.oidcHttpLoginEndpointPresent = true; }],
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
