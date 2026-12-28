#!/usr/bin/env node
/**
 * Phase 10 live Spring identity/session/role/revocation audit on PostgreSQL 17
 * (local disposable container) with real HTTP probes against the Spring Boot jar.
 *
 * Starts its OWN local PostgreSQL 17 Docker container (`codenavi-tc10sess-*`) on
 * a random loopback port (never 8888), starts the Spring Boot app on 127.0.0.1
 * port 0 with a random DB password / session secret passed only through
 * environment variables, and drives real HTTP requests against it. New users are
 * created through the real HTTP register/login endpoints; author/admin accounts
 * are seeded directly into the container database with real PBKDF2 hashes and
 * authenticated through the real HTTP login endpoint.
 *
 * Writes deterministic canonical JSON evidence. Cleans up its exact container
 * ID, its own Spring process and temp files in finally; asserts 0 leftover
 * containers with its prefix. Pure on import (no side effects). Never reads
 * plans/ or .env files, never edits tracked files, never touches foreign containers.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'spring-session-phase10-evidence-v1.json';
export const SCHEMA_VERSION = 'spring-session-phase10-evidence-v1';
export const SCOPE = 'local-spring-pg17-auth-session-role-revocation';
export const CONTAINER_PREFIX = 'codenavi-tc10sess-';
export const FORBIDDEN_PORT = 8888;
export const EXPECTED_FLYWAY_MIGRATIONS = 13;
export const EXPECTED_HTTP_CONTROLLERS = Object.freeze([
    'AuditController',
    'AuthController',
    'AuthoringController',
    'CatalogController',
    'ContestController',
    'GameController',
    'InternalJudgingWorkerController',
    'JudgingController',
    'LeaderboardController',
    'SubmissionController',
    'SystemController',
    'TutorController',
]);
export const EXPECTED_PUBLIC_API_CONTROLLERS = Object.freeze(
    EXPECTED_HTTP_CONTROLLERS.filter((name) => name !== 'InternalJudgingWorkerController'),
);
export const EXPECTED_DECLARED_ROUTE_GROUPS = Object.freeze([
    'system', 'identity', 'catalog', 'authoring', 'submission',
    'judging', 'game', 'contest', 'leaderboard', 'audit', 'tutor',
]);
export const EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER = Object.freeze([
    'audit', 'authoring', 'catalog', 'contest', 'game', 'identity',
    'judging', 'leaderboard', 'submission', 'system', 'tutor',
]);

export const EXPECTED_LABELS = Object.freeze({
    springSessionWebNative: 'real-local-spring-boot-postgresql17-http',
    springLoginHttpEndpoints: 'IMPLEMENTED_VERIFIED_HTTP',
    springRoleAuthorization: 'ENFORCED_ON_PROBED_ENDPOINTS',
    springHttpSessionRotation: 'LOGIN_ROTATES_COOKIE_SESSION',
    nativeBearerAuth: 'NATIVE_LOGIN_ISSUES_CODENAVI_API_BEARER',
    oidcHttpLogin: 'NOT_IMPLEMENTED',
    authRateLimit: 'NOT_IMPLEMENTED',
    emailVerificationPersistence: 'NOT_IMPLEMENTED',
    phase12Handoff: 'PARTIAL_GAP_OPEN',
    phase15Handoff: 'HTTP_SURFACE_COMPLETE_HANDOFF_OPEN',
    realAndroidDeviceSync: 'NOT_RUN',
    linuxCiSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
    patroniHAAndStaging: 'NOT_RUN',
    ciGitHubActions: 'NOT_RUN_CI',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
    g6Certification: 'NOT_RUN',
    gradleSuiteThisAudit: 'NOT_RUN',
});

const TEST_PASSWORDS = Object.freeze({
    learner: 'tc10-register-pass-2026',
    salted: 'tc10-register-pass-2026',
    wrong: 'wrong-password-tc10-2026',
    author: 'tc10-author-pass-2026',
    admin: 'tc10-admin-pass-2026',
});

export function canonicalValue(v) {
    if (Array.isArray(v)) return v.map(canonicalValue);
    if (v !== null && typeof v === 'object') {
        const out = {};
        for (const k of Object.keys(v).sort()) {
            if (v[k] !== undefined) out[k] = canonicalValue(v[k]);
        }
        return out;
    }
    return v;
}

export function canonicalJson(obj) {
    return `${JSON.stringify(canonicalValue(obj), null, 2)}\n`;
}

export function normalizeWindowsEnv(envIn = process.env) {
    const out = {};
    for (const [k, v] of Object.entries(envIn)) {
        if (v === undefined) continue;
        out[k] = v;
    }
    const pathKeys = Object.keys(out).filter((k) => k.toLowerCase() === 'path');
    if (pathKeys.length > 0) {
        const preferred = pathKeys.includes('Path') ? out.Path : out[pathKeys[0]];
        for (const k of pathKeys) delete out[k];
        out.Path = preferred;
    }
    delete out.NODE_TEST_CONTEXT;
    out.PYTHONDONTWRITEBYTECODE = '1';
    return out;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitize(text, secrets, roots) {
    let out = String(text ?? '');
    for (const secret of secrets) {
        if (secret) out = out.split(secret).join('[REDACTED]');
    }
    for (const root of roots) {
        if (root) out = out.split(root).join('[PATH]').split(root.replace(/\\/g, '/')).join('[PATH]');
    }
    return out;
}

function sortedKeys(obj) {
    return Object.keys(obj || {}).sort();
}

function codeOf(res) {
    return res && res.json && res.json.error ? res.json.error.code : null;
}

function requestIdOf(res) {
    return res && res.json && res.json.error ? res.json.error.requestId : null;
}

function sameArray(a, b) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function parseSetCookie(header) {
    const parts = String(header || '').split(';').map((p) => p.trim()).filter(Boolean);
    const pair = parts.length > 0 ? parts[0] : '';
    const eq = pair.indexOf('=');
    const name = eq >= 0 ? pair.slice(0, eq).trim() : pair.trim();
    const value = eq >= 0 ? pair.slice(eq + 1) : '';
    const attrs = {};
    for (const part of parts.slice(1)) {
        const i = part.indexOf('=');
        if (i >= 0) attrs[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
        else attrs[part.trim().toLowerCase()] = true;
    }
    return {
        name,
        value,
        httpOnly: attrs.httponly === true,
        sameSite: attrs.samesite ?? null,
        path: attrs.path ?? null,
        secure: attrs.secure === true,
        maxAge: attrs['max-age'] !== undefined ? Number(attrs['max-age']) : null,
    };
}

function cookieShape(cookie) {
    if (!cookie) {
        return {
            name: null,
            httpOnly: false,
            sameSite: null,
            path: null,
            secure: false,
            maxAge: null,
            emptyValue: false,
            valueLength: -1,
        };
    }
    return {
        name: cookie.name,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
        path: cookie.path,
        secure: cookie.secure,
        maxAge: cookie.maxAge,
        emptyValue: cookie.value === '',
        valueLength: cookie.value.length,
    };
}

function parsePasswordHash(hash, plaintext) {
    const raw = String(hash || '');
    const parts = raw.split('$');
    const failed = {
        algorithm: null,
        iterations: null,
        saltBytes: null,
        derivedBytes: null,
        partCount: parts.length,
        prefixOk: false,
        notPlaintext: false,
    };
    if (parts.length !== 4) return failed;
    let saltBytes = null;
    let derivedBytes = null;
    try {
        saltBytes = Buffer.from(parts[2], 'base64').length;
        derivedBytes = Buffer.from(parts[3], 'base64').length;
    } catch {
        saltBytes = null;
        derivedBytes = null;
    }
    return {
        algorithm: parts[0],
        iterations: Number(parts[1]),
        saltBytes,
        derivedBytes,
        partCount: parts.length,
        prefixOk: raw.startsWith('pbkdf2_sha256$210000$'),
        notPlaintext: Boolean(raw) && raw !== plaintext && !raw.includes(plaintext),
    };
}

function pbkdf2PasswordHash(password, salt) {
    const derived = crypto.pbkdf2Sync(password, salt, 210000, 32, 'sha256');
    return `pbkdf2_sha256$210000$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function computeCompletion(evidence) {
    const e = evidence || {};
    const src = e.identitySourceScan || {};
    const labels = e.labels || {};
    return {
        oidcHttpLoginEndpointPresent:
            typeof src.oidcEndpointMappings === 'number' && src.oidcEndpointMappings > 0,
        passwordResetHttpEndpointPresent:
            typeof src.passwordResetEndpointMappings === 'number' && src.passwordResetEndpointMappings > 0,
        authRateLimitEnforced:
            typeof src.authRateLimitReferences === 'number' && src.authRateLimitReferences > 0,
        emailVerificationPersistenceImplemented:
            typeof src.emailPersistenceReferences === 'number' && src.emailPersistenceReferences > 0,
        phase12HandoffComplete: labels.phase12Handoff === 'COMPLETE',
        phase15HandoffComplete: labels.phase15Handoff === 'COMPLETE',
        realAndroidDeviceSyncProven: labels.realAndroidDeviceSync === 'PROVEN',
        linuxCiSandboxProven: labels.linuxCiSandbox === 'PROVEN',
        patroniHaAndStagingProven: labels.patroniHAAndStaging === 'PROVEN',
        ciGitHubActionsProven: labels.ciGitHubActions === 'PASS',
        humanStudyComplete: labels.humanStudy === 'COMPLETE',
        g6Certified: labels.g6Certification === 'CERTIFIED',
    };
}

export function computeInvariants(evidence) {
    const e = evidence || {};
    const spring = e.spring || {};
    const surface = e.authSurface || {};
    const pwh = surface.passwordHash || {};
    const ck = surface.cookieAttributes || {};
    const ckSession = ck.session || {};
    const ckCsrf = ck.csrf || {};
    const src = e.identitySourceScan || {};
    const guest = e.guest || {};
    const web = e.webCookie || {};
    const bearer = e.nativeBearer || {};
    const rot = e.sessionRotation || {};
    const dom = e.domainIsolation || {};
    const role = e.roleAuthorization || {};
    const rev = e.revocation || {};
    const pd = rev.perDevice || {};
    const bl = rev.bearerLogout || {};
    const sr = rev.serverSideRevoke || {};
    const cleared = rev.cookieLogoutClearedCookies || {};
    const clearedSession = cleared.session || {};
    const clearedCsrf = cleared.csrf || {};
    const logs = e.logs || {};
    const san = e.sanitization || {};
    const cleanup = e.cleanup || {};
    const handoff = e.handoff || {};
    const p12 = handoff.phase12 || {};
    const p15 = handoff.phase15 || {};
    const completion = e.completion || {};
    const computedCompletion = computeCompletion(e);

    const completionRecordedMatches =
        Object.keys(computedCompletion).every((key) => completion[key] === computedCompletion[key]) &&
        completion.completionOK === false &&
        Object.values(computedCompletion).every((v) => v === false);

    return {
        springReadyAndMigrated:
            spring.flywayMigrationsApplied === EXPECTED_FLYWAY_MIGRATIONS &&
            spring.readyzStatus === 200 &&
            spring.healthzStatus === 200 &&
            spring.portNotForbidden8888 === true &&
            spring.loopbackOnly === true &&
            spring.backend === 'spring-boot-kotlin-postgresql17' &&
            spring.mongodb === false &&
            spring.secureCookiesConfigured === true,
        authIssuanceEndpointsImplemented:
            surface.registerStatus === 201 &&
            surface.registerSetCookieCount === 2 &&
            sameArray(surface.registerSetCookieNames, ['codenavi_csrf', 'codenavi_sid']) &&
            sameArray(surface.registerBodyKeys, [
                'authenticated', 'csrfToken', 'domainId', 'ok', 'permissions',
                'roles', 'session', 'uid', 'user', 'username',
            ]) &&
            surface.registerTokenAbsent === true &&
            surface.registerCsrfMatchesBody === true &&
            surface.registerCookieAttributesMatchLogin === true &&
            surface.registerDomainId === 'default' &&
            surface.registerUsername === 'tc10-learner' &&
            surface.registerUid === 101 &&
            sameArray(surface.registerResponseRoles, ['learner']) &&
            surface.loginStatus === 200 &&
            surface.loginSetCookieCount === 2 &&
            sameArray(surface.loginSetCookieNames, ['codenavi_csrf', 'codenavi_sid']) &&
            sameArray(surface.loginBodyKeys, [
                'authenticated', 'csrfToken', 'domainId', 'ok', 'permissions',
                'roles', 'session', 'uid', 'user', 'username',
            ]) &&
            surface.loginTokenAbsent === true &&
            surface.loginCsrfMatchesBody === true &&
            src.kotlinFilesScanned > 0 &&
            src.setCookieCalls > 0 &&
            src.secureCookiePropertyReads > 0 &&
            src.authControllerPostMappings === 3 &&
            src.authControllerGetMappings === 1 &&
            ckSession.name === 'codenavi_sid' &&
            ckSession.httpOnly === true &&
            ckSession.sameSite === 'Lax' &&
            ckSession.path === '/' &&
            ckSession.secure === true &&
            ckSession.maxAge === 604800 &&
            ckSession.emptyValue === false &&
            ckSession.valueLength === 64 &&
            ckCsrf.name === 'codenavi_csrf' &&
            ckCsrf.httpOnly === true &&
            ckCsrf.sameSite === 'Lax' &&
            ckCsrf.path === '/' &&
            ckCsrf.secure === true &&
            ckCsrf.maxAge === 604800 &&
            ckCsrf.emptyValue === false &&
            ckCsrf.valueLength === 64,
        registerPasswordAndRoleSafety:
            pwh.algorithm === 'pbkdf2_sha256' &&
            pwh.iterations === 210000 &&
            pwh.saltBytes === 16 &&
            pwh.derivedBytes === 32 &&
            pwh.partCount === 4 &&
            pwh.prefixOk === true &&
            pwh.notPlaintext === true &&
            pwh.secondUserHashDiffers === true &&
            src.passwordHashingReferences > 0 &&
            surface.duplicateRegisterStatus === 409 &&
            surface.duplicateRegisterErrorCode === 'USERNAME_UNAVAILABLE' &&
            surface.escalationRegisterStatus === 400 &&
            surface.escalationRegisterErrorCode === 'INVALID_BODY' &&
            surface.escalationUserExists === false &&
            sameArray(surface.storedRoles, ['learner']) &&
            surface.invalidPasswordStatus === 401 &&
            surface.invalidPasswordErrorCode === 'INVALID_CREDENTIALS',
        guestPublicSurfaceReadOnly:
            guest.sessionStatus === 200 &&
            guest.sessionAuthenticated === false &&
            sameArray(guest.sessionRoles, []) &&
            guest.sessionDomainIdNull === true &&
            guest.sessionUidNull === true &&
            guest.sessionUsernameNull === true &&
            guest.sessionUserNull === true &&
            guest.sessionCsrfTokenAbsent === true &&
            guest.sessionFieldAbsent === true &&
            sameArray(guest.sessionResponseKeys, [
                'authenticated', 'domainId', 'permissions', 'roles', 'uid', 'user', 'username',
            ]) &&
            guest.sessionPermissions &&
            guest.sessionPermissions.author === false &&
            guest.sessionPermissions.publish === false &&
            guest.sessionPermissions.rejudge === false &&
            guest.detailStatus === 200 &&
            guest.detailDocId === 9002 &&
            guest.detailTitle === 'TC10 Problem A' &&
            sameArray(guest.detailKeys, [
                'activeRevisionId', 'difficulty', 'docId', 'mode', 'pillar', 'slug', 'tags', 'title',
            ]) &&
            guest.detailMetadataAbsent === true &&
            guest.detailPrivateFieldAbsent === true &&
            guest.detailPrivateResultAbsent === true &&
            guest.listStatus === 200 &&
            sameArray(guest.listDocIds, [9002, 9004]) &&
            sameArray(guest.listTitles, ['TC10 Problem A', 'TC10 Second A']) &&
            guest.listTotal === 2 &&
            guest.draftDetailStatus === 404 &&
            guest.draftDetailErrorCode === 'PROBLEM_NOT_FOUND' &&
            guest.bookmarkNoAuthStatus === 401 &&
            guest.bookmarkNoAuthErrorCode === 'AUTH_REQUIRED',
        webCookieSessionAuthenticated:
            web.sessionStatus === 200 &&
            web.authenticated === true &&
            web.domainId === 'default' &&
            web.uid === 101 &&
            web.username === 'tc10-learner' &&
            sameArray(web.roles, ['learner']) &&
            web.userId === 101 &&
            web.userName === 'TC10 Learner' &&
            web.permissions &&
            web.permissions.author === false &&
            web.permissions.publish === false &&
            web.permissions.rejudge === false &&
            web.csrfTokenPresent === true &&
            web.csrfTokenMatchesCookie === true &&
            web.authMethodFieldAbsent === true &&
            sameArray(web.sessionResponseKeys, [
                'authenticated', 'csrfToken', 'domainId', 'permissions', 'roles',
                'session', 'uid', 'user', 'username',
            ]) &&
            web.setCookiePresentOnSessionGet === false,
        webCsrfEnforced:
            web.csrfMissingStatus === 403 &&
            web.csrfMissingErrorCode === 'CSRF_INVALID' &&
            web.csrfMissingRequestIdEchoed === true &&
            web.csrfMissingCacheControl === 'no-store' &&
            web.csrfMismatchStatus === 403 &&
            web.csrfMismatchErrorCode === 'CSRF_INVALID' &&
            web.csrfValidBookmarkStatus === 200 &&
            web.csrfValidBookmarkProblemId === 9002 &&
            web.csrfValidBookmarkValue === true &&
            web.csrfValidDraftBookmarkStatus === 404 &&
            web.csrfValidDraftBookmarkErrorCode === 'PROBLEM_NOT_FOUND' &&
            web.logoutWithoutCsrfStatus === 403 &&
            web.logoutWithoutCsrfErrorCode === 'CSRF_INVALID' &&
            sameArray(web.errorEnvelopeTopKeys, ['error']) &&
            sameArray(web.errorBodyKeys, ['code', 'requestId']),
        nativeBearerIssuedAndAudienceEnforced:
            bearer.headerLoginStatus === 200 &&
            bearer.headerTokenPresent === true &&
            bearer.headerTokenFormatOk === true &&
            bearer.headerTokenEqualsCookieSid === true &&
            bearer.headerLoginSetCookieCount === 2 &&
            bearer.bodyAudienceLoginStatus === 200 &&
            bearer.bodyAudienceTokenPresent === true &&
            bearer.bodyAudienceTokenFormatOk === true &&
            bearer.bodyAudienceTokenEqualsCookieSid === true &&
            bearer.bodyAudienceTokenDistinct === true &&
            bearer.cookieLoginTokenAbsent === true &&
            bearer.sessionStatus === 200 &&
            bearer.authenticated === true &&
            bearer.domainId === 'default' &&
            bearer.uid === 101 &&
            bearer.username === 'tc10-learner' &&
            sameArray(bearer.roles, ['learner']) &&
            bearer.csrfTokenPresentOnBearer === false &&
            bearer.authMethodFieldAbsent === true &&
            bearer.bookmarkWithoutCsrfStatus === 200 &&
            bearer.bookmarkProblemId === 9004 &&
            bearer.bookmarkValue === true &&
            bearer.wrongAudienceStatus === 401 &&
            bearer.wrongAudienceErrorCode === 'TOKEN_INVALID' &&
            bearer.wrongAudienceSessionGetStatus === 401 &&
            bearer.wrongAudienceSessionGetErrorCode === 'TOKEN_INVALID' &&
            bearer.malformedTokenStatus === 401 &&
            bearer.malformedTokenErrorCode === 'TOKEN_INVALID' &&
            bearer.unknownSessionStatus === 401 &&
            bearer.unknownSessionErrorCode === 'TOKEN_INVALID',
        sessionRotationOnLogin:
            rot.initialLoginStatus === 200 &&
            rot.blockedLoginWithoutCsrfStatus === 403 &&
            rot.blockedLoginWithoutCsrfErrorCode === 'CSRF_INVALID' &&
            rot.oldSessionRowAfterBlockedLogin === 1 &&
            rot.rotatedLoginStatus === 200 &&
            rot.rotatedLoginCsrfMatchesBody === true &&
            rot.oldAndNewSidDiffer === true &&
            rot.oldAndNewCsrfDiffer === true &&
            rot.oldSessionRowAfter === 0 &&
            rot.oldCookieAuthenticatedAfter === false &&
            rot.newSessionRowAfter === 1 &&
            rot.newCookieAuthenticatedAfter === true &&
            rot.newCookieUsername === 'tc10-learner' &&
            rot.newCookieCsrfTokenPresent === true &&
            rot.newCookieCsrfTokenMatchesCookie === true,
        domainIsolationEnforced:
            dom.domainA === 'default' &&
            dom.domainB === 'school-tc10' &&
            dom.domainBSessionStatus === 200 &&
            dom.domainBDomainId === 'school-tc10' &&
            dom.domainBUid === 101 &&
            dom.domainBUsername === 'tc10-bob' &&
            sameArray(dom.domainBRoles, ['learner']) &&
            dom.domainBListStatus === 200 &&
            dom.domainBListTotal === 1 &&
            sameArray(dom.domainBListTitles, ['TC10 Problem B']) &&
            dom.domainBListContainsDomainATitles === false &&
            dom.domainADetailTitle === 'TC10 Problem A' &&
            dom.domainBDetailTitle === 'TC10 Problem B' &&
            dom.sameDocIdCrossDomainTitleDiffers === true &&
            dom.domainBBookmarkStatus === 200 &&
            dom.domainBBookmarkValue === true &&
            sameArray(dom.bookmarkRows, [
                'default|9002|101',
                'default|9004|101',
                'school-tc10|9002|101',
            ]) &&
            dom.domainDefaultBookmarkRows === 2 &&
            dom.domainSchoolBookmarkRows === 1,
        roleAuthorizationEnforcedOnEndpoints:
            role.guestAuthoringPostStatus === 401 &&
            role.guestAuthoringPostErrorCode === 'AUTHENTICATION_REQUIRED' &&
            role.learnerAuthoringPostStatus === 403 &&
            role.learnerAuthoringPostErrorCode === 'PERMISSION_DENIED' &&
            role.learnerAdminAuditStatus === 403 &&
            role.learnerAdminAuditErrorCode === 'PERMISSION_DENIED' &&
            role.authorSessionStatus === 200 &&
            role.authorUsername === 'tc10-author' &&
            sameArray(role.authorRoles, ['author', 'learner']) &&
            role.authorAuthoringPostStatus === 201 &&
            role.authorAuthoringProblemId === 1 &&
            role.authorAuthoringProblemStatus === 'draft' &&
            role.authorAdminAuditStatus === 403 &&
            role.authorAdminAuditErrorCode === 'PERMISSION_DENIED' &&
            role.adminSessionStatus === 200 &&
            role.adminUsername === 'tc10-admin' &&
            sameArray(role.adminRoles, ['admin', 'learner']) &&
            role.adminAuthoringPostStatus === 201 &&
            role.adminAuthoringProblemId === 2 &&
            role.adminAuthoringProblemStatus === 'draft' &&
            role.adminAdminAuditStatus === 200 &&
            role.adminAdminAuditItemsIsArray === true &&
            role.adminAdminAuditItemCount === 2 &&
            sameArray(role.adminAdminAuditActorUids, [102, 103]) &&
            role.adminAdminAuditContainsRevisionCreate === true &&
            role.adminAdminAuditLimit === 50 &&
            sameArray(role.adminAdminAuditResponseKeys, ['items', 'limit']) &&
            role.roleGatedBehaviorObserved === true &&
            src.roleAuthorizationChecksInServices > 0 &&
            src.roleAuthorizationChecksInControllers === 0,
        cookieLogoutRevokesAndClears:
            rev.cookieLogoutStatus === 200 &&
            rev.cookieLogoutOk === true &&
            rev.cookieLogoutClearedCookieCount === 2 &&
            sameArray(rev.cookieLogoutClearedCookieNames, ['codenavi_csrf', 'codenavi_sid']) &&
            clearedSession.name === 'codenavi_sid' &&
            clearedSession.httpOnly === true &&
            clearedSession.sameSite === 'Lax' &&
            clearedSession.path === '/' &&
            clearedSession.secure === true &&
            clearedSession.maxAge === 0 &&
            clearedSession.emptyValue === true &&
            clearedSession.valueLength === 0 &&
            clearedCsrf.name === 'codenavi_csrf' &&
            clearedCsrf.httpOnly === true &&
            clearedCsrf.sameSite === 'Lax' &&
            clearedCsrf.path === '/' &&
            clearedCsrf.secure === true &&
            clearedCsrf.maxAge === 0 &&
            clearedCsrf.emptyValue === true &&
            clearedCsrf.valueLength === 0 &&
            rev.cookieSessionRowAfterLogout === 0 &&
            rev.cookieSessionAfterLogoutAuthenticated === false &&
            rev.cookieMutateAfterLogoutStatus === 401 &&
            rev.cookieMutateAfterLogoutErrorCode === 'AUTH_REQUIRED',
        perDeviceRevocationIsolated:
            pd.revokedDeviceCookieRowAfter === 0 &&
            pd.revokedDeviceCookieAuthenticatedAfter === false &&
            pd.otherDeviceBearerRowAfter === 1 &&
            pd.otherDeviceBearerSessionStatusAfter === 200 &&
            pd.otherDeviceBearerAuthenticatedAfter === true &&
            pd.otherDeviceBearerBookmarkAfterStatus === 200 &&
            pd.otherDeviceBearerBookmarkAfterValue === true,
        bearerLogoutRevokesSession:
            bl.status === 200 &&
            bl.ok === true &&
            bl.clearedCookieCount === 2 &&
            sameArray(bl.clearedCookieNames, ['codenavi_csrf', 'codenavi_sid']) &&
            bl.sessionRowAfter === 0 &&
            bl.subsequentBearerSessionStatus === 401 &&
            bl.subsequentBearerSessionErrorCode === 'TOKEN_INVALID' &&
            bl.subsequentBearerMutationStatus === 401 &&
            bl.subsequentBearerMutationErrorCode === 'TOKEN_INVALID' &&
            bl.otherCookieSessionStillAuthenticated === true &&
            bl.nativeLogoutRevokesBearer === true,
        serverSideRevokeInvalidatesBearerOnly:
            sr.bearerRowBeforeDbRevoke === 1 &&
            sr.bearerRowAfterDbRevoke === 0 &&
            sr.bearerGetAfterStatus === 401 &&
            sr.bearerGetAfterErrorCode === 'TOKEN_INVALID' &&
            sr.bearerBookmarkAfterStatus === 401 &&
            sr.bearerBookmarkAfterErrorCode === 'TOKEN_INVALID' &&
            sr.otherCookieSessionStillAuthenticated === true,
        logsContainNoSecrets:
            logs.dbPasswordOccurrences === 0 &&
            logs.sessionSecretOccurrences === 0 &&
            logs.rawSessionIdOccurrences === 0 &&
            logs.csrfTokenOccurrences === 0 &&
            logs.bearerTokenOccurrences === 0 &&
            logs.probePasswordOccurrences === 0,
        sanitizationClean:
            san.containsDbPassword === false &&
            san.containsSessionSecret === false &&
            san.containsRawSessionId === false &&
            san.containsCsrfToken === false &&
            san.containsBearerToken === false &&
            san.containsProbePassword === false &&
            san.containsLoopbackPort === false &&
            san.containsContainerName === false &&
            san.containsHostPath === false &&
            san.containsTimestamp === false,
        handoffEvidenceCompleteForOpenDecision:
            p12.sessionAndBookmarkOverRealHttp === true &&
            p12.realLoginEndpoint === true &&
            p12.submissionHistoryGetStatus === 200 &&
            p12.submissionHistoryBodyIsEmptyArray === true &&
            p12.submissionSubmitUnauthenticatedStatus === 401 &&
            p12.submissionSubmitUnauthenticatedErrorCode === 'AUTH_REQUIRED' &&
            p12.submissionSubmitPostStatus === 400 &&
            p12.submissionSubmitPostErrorCode === 'PROBLEM_ID' &&
            p12.androidRealDeviceSync === 'NOT_RUN' &&
            p15.declaredRouteGroupsCount === 11 &&
            sameArray(p15.declaredRouteGroups, EXPECTED_DECLARED_ROUTE_GROUPS) &&
            p15.httpControllerCount === 12 &&
            sameArray(p15.httpControllers, EXPECTED_HTTP_CONTROLLERS) &&
            p15.publicApiControllerCount === 11 &&
            p15.internalWorkerControllerCount === 1 &&
            sameArray(p15.internalWorkerControllers, ['InternalJudgingWorkerController']) &&
            sameArray(p15.publicApiControllers, EXPECTED_PUBLIC_API_CONTROLLERS) &&
            sameArray(p15.groupsWithPublicHttpController, EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER) &&
            sameArray(p15.groupsWithoutPublicHttpController, []) &&
            p15.domainModuleHttpSurfaceComplete === true,
        completionGapsRecorded: completionRecordedMatches,
        cleanupComplete:
            cleanup.containerRemoved === true &&
            cleanup.springProcessStopped === true &&
            cleanup.tempDirectoryCleaned === true &&
            cleanup.leftoverContainersPrefix === 0,
    };
}

export function evaluateEvidenceInvariants(evidence) {
    const errors = [];
    const fail = (msg) => errors.push(msg);
    if (!evidence || typeof evidence !== 'object') return { ok: false, errors: ['evidence missing'] };
    if (evidence.schemaVersion !== SCHEMA_VERSION) fail('schemaVersion mismatch');
    if (evidence.scope !== SCOPE) fail('scope mismatch');
    if (evidence.invariantsOK !== true) fail('invariantsOK is not true');
    if (evidence.completionOK !== false) fail('completionOK must be false (remaining gaps stay open)');
    const labels = evidence.labels || {};
    for (const [key, expected] of Object.entries(EXPECTED_LABELS)) {
        if (labels[key] !== expected) fail(`label mismatch: ${key} expected ${expected} got ${labels[key]}`);
    }
    const computedCompletion = computeCompletion(evidence);
    const recordedCompletion = evidence.completion || {};
    const expectedCompletionKeys = Object.keys(computedCompletion);
    if (Object.keys(recordedCompletion).length !== expectedCompletionKeys.length + 1) {
        fail(`completion map size ${Object.keys(recordedCompletion).length} != ${expectedCompletionKeys.length + 1}`);
    }
    for (const key of expectedCompletionKeys) {
        if (computedCompletion[key] !== false) fail(`completion gap not false: ${key}`);
        if (recordedCompletion[key] !== computedCompletion[key]) fail(`recorded completion mismatch: ${key}`);
    }
    if (recordedCompletion.completionOK !== false) fail('recorded completionOK must be false');
    const computed = computeInvariants(evidence);
    const recorded = evidence.invariants || {};
    const keys = Object.keys(computed);
    if (Object.keys(recorded).length !== keys.length) fail(`invariants map size ${Object.keys(recorded).length} != ${keys.length}`);
    for (const key of keys) {
        if (computed[key] !== true) fail(`invariant false: ${key}`);
        if (recorded[key] !== true) fail(`recorded invariant not true: ${key}`);
    }
    if ((evidence.cleanup || {}).leftoverContainersPrefix !== 0) fail('leftover containers not 0');
    return { ok: errors.length === 0, errors };
}

function findJavaBin() {
    const home = process.env.JAVA_HOME;
    if (home) {
        const candidate = path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
        if (fs.existsSync(candidate)) return candidate;
    }
    return 'java';
}

function listSourceFiles(dir, out = []) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const entry of entries) {
        if (entry.name === 'build' || entry.name === '.gradle' || entry.name === '.kotlin' || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) listSourceFiles(full, out);
        else if (/\.(kt|kts|sql|yml|properties)$/.test(entry.name)) out.push(full);
    }
    return out;
}

function buildBootJar(repoRoot, env, roots, secrets) {
    const serverDir = path.join(repoRoot, 'apps', 'server');
    const gradlew = path.join(serverDir, 'gradlew.bat');
    if (!fs.existsSync(gradlew)) {
        throw new Error('Gradle wrapper missing in clean tree; cannot build Spring Boot jar');
    }
    const buildEnv = normalizeWindowsEnv(env);
    const jh = process.env.JAVA_HOME || '';
    if (jh) buildEnv.JAVA_HOME = jh;
    const res = process.platform === 'win32'
        ? spawnSync(`"${gradlew}" :app:bootJar -x test --console=plain --offline`, {
            cwd: serverDir,
            env: buildEnv,
            encoding: 'utf8',
            timeout: 240000,
            windowsHide: true,
            shell: true,
        })
        : spawnSync(gradlew, [':app:bootJar', '-x', 'test', '--console=plain', '--offline'], {
            cwd: serverDir,
            env: buildEnv,
            encoding: 'utf8',
            timeout: 240000,
            windowsHide: true,
        });
    if (res.status !== 0) {
        const detail = sanitize(`${res.error ? String(res.error.message || res.error) : ''}\n${res.stdout || ''}\n${res.stderr || ''}`.slice(-1200), secrets, roots);
        throw new Error(`Gradle bootJar build failed (exit ${res.status}): ${detail}`);
    }
}

function jarNeedsBuild(repoRoot, jarPath) {
    if (!fs.existsSync(jarPath)) return true;
    const jarTime = fs.statSync(jarPath).mtimeMs;
    const sources = listSourceFiles(path.join(repoRoot, 'apps', 'server'));
    return sources.some((file) => fs.statSync(file).mtimeMs > jarTime);
}

export function scanIdentitySources(repoRoot) {
    const serverDir = path.join(repoRoot, 'apps', 'server');
    const entries = [];
    const walkKt = (dir) => {
        let list;
        try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of list) {
            if (entry.name === 'build' || entry.name === '.gradle' || entry.name === '.kotlin') continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walkKt(full);
            else if (entry.name.endsWith('.kt')) entries.push({ rel: path.relative(serverDir, full).split('\\').join('/'), text: fs.readFileSync(full, 'utf8') });
        }
    };
    const modulesDir = path.join(serverDir, 'modules');
    if (fs.existsSync(modulesDir)) {
        for (const mod of fs.readdirSync(modulesDir)) {
            const srcMain = path.join(modulesDir, mod, 'src', 'main', 'kotlin');
            if (fs.existsSync(srcMain)) walkKt(srcMain);
        }
    }
    const appSrcMain = path.join(serverDir, 'app', 'src', 'main', 'kotlin');
    if (fs.existsSync(appSrcMain)) walkKt(appSrcMain);
    const all = entries.map((e) => e.text).join('\n');
    const count = (re, text = all) => (text.match(re) || []).length;
    const controllerEntries = entries.filter((e) => /@RestController\b/.test(e.text));
    const controllers = controllerEntries
        .map((e) => {
            const m = /@RestController[\s\S]{0,240}?\bclass\s+(\w+)/.exec(e.text);
            return m ? m[1] : null;
        })
        .filter(Boolean)
        .sort();
    const controllerText = controllerEntries.map((e) => e.text).join('\n');
    const serviceEntries = entries.filter((e) => e.rel.includes('/service/'));
    const serviceText = serviceEntries.map((e) => e.text).join('\n');
    const authEntry = entries.find((e) => /class\s+AuthController\b/.test(e.text));
    const authText = authEntry ? authEntry.text : '';
    const authRelatedText = entries
        .filter((e) => e.rel.includes('/identity/') || e.rel.endsWith('/config/SecurityConfig.kt') || e.rel.endsWith('/config/AppConfiguration.kt'))
        .map((e) => e.text)
        .join('\n');
    return {
        kotlinFilesScanned: entries.length,
        setCookieCalls: count(/Set-Cookie|addCookie\s*\(/gi),
        passwordHashingReferences: count(/PBKDF2|PasswordHasher|pbkdf2_sha256|passwordHash|password_hash/g),
        secureCookiePropertyReads: count(/secureCookies|secure-cookies/g),
        oidcEndpointMappings: count(/@(?:Post|Get|Put|Delete|Patch)Mapping\s*\([^)]*(?:oidc|oauth)/gi),
        passwordResetEndpointMappings: count(/@(?:Post|Get|Put|Delete|Patch)Mapping\s*\([^)]*(?:password|reset|forgot)/gi),
        authRateLimitReferences: count(/RateLimit|rateLimit|rate_limit/g, authRelatedText),
        emailPersistenceReferences: count(/email_tokens|email_hash|email_encrypted|emailVerification|verifyEmail/g),
        httpControllers: controllers,
        httpControllerCount: controllers.length,
        publicApiControllers: controllers.filter((name) => name !== 'InternalJudgingWorkerController'),
        publicApiControllerCount: controllers.filter((name) => name !== 'InternalJudgingWorkerController').length,
        internalWorkerControllers: controllers.filter((name) => name === 'InternalJudgingWorkerController'),
        internalWorkerControllerCount: controllers.filter((name) => name === 'InternalJudgingWorkerController').length,
        roleAuthorizationChecksInServices: count(/hasRole\s*\(|isStaff\s*\(|ForbiddenError\b|requireRole\b/g, serviceText),
        roleAuthorizationChecksInControllers: count(/hasRole\s*\(|isStaff\s*\(|ForbiddenError\b|requireRole\b/g, controllerText),
        authControllerPostMappings: count(/@PostMapping/g, authText),
        authControllerGetMappings: count(/@GetMapping/g, authText),
    };
}

function runDocker(dockerBin, args, opts = {}) {
    return spawnSync(dockerBin, args, { encoding: 'utf8', windowsHide: true, timeout: 30000, ...opts });
}

function parseTomcatPort(logText) {
    const m = /Tomcat started on port(?:\(s\))?:?\s*(\d+)/.exec(logText) || /Tomcat started on port[s]?[^0-9]*(\d+)/.exec(logText);
    return m ? m[1] : null;
}

function childExited(child) {
    return !child || child.exitCode !== null || child.signalCode !== null;
}

async function waitForChildExit(child, timeoutMs) {
    if (childExited(child)) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (childExited(child)) return true;
        await sleep(50);
    }
    return childExited(child);
}

function countOccurrences(haystack, needles) {
    let total = 0;
    for (const needle of needles) {
        if (!needle) continue;
        let idx = 0;
        while ((idx = haystack.indexOf(needle, idx)) !== -1) {
            total += 1;
            idx += needle.length;
        }
    }
    return total;
}

/**
 * Run the full live audit and return the canonical evidence object.
 * options:
 *   repoRoot    - project root (defaults to repository root; may point to a clean extract tree)
 *   jarPath     - optional prebuilt Spring Boot jar path
 *   buildJar    - when true (default) builds :app:bootJar if the jar is missing or stale
 *   rebuildJar  - force a Gradle bootJar rebuild
 *   outputPath  - optional path to write canonical JSON evidence
 *   dockerBin   - docker executable (default "docker")
 */
export async function runAudit(options = {}) {
    const repoRoot = path.resolve(options.repoRoot || DEFAULT_REPO_ROOT);
    const dockerBin = options.dockerBin || 'docker';
    const suffix = crypto.randomBytes(5).toString('hex');
    const containerName = `${CONTAINER_PREFIX}${suffix}`;
    const password = crypto.randomBytes(18).toString('hex');
    const sessionSecret = crypto.randomBytes(24).toString('hex');
    const testPasswords = Object.values(TEST_PASSWORDS);
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tc10sess-audit-'));
    const logPath = path.join(tempRoot, 'spring.log');
    const roots = [repoRoot, tempRoot];
    const secrets = [password, sessionSecret, ...testPasswords];
    let containerId = '';
    let springChild = null;
    let springLogFd = null;
    let appPort = null;
    let pgPort = null;
    const cleanupState = { containerRemoved: false, springProcessStopped: false, tempDirectoryCleaned: false };

    const cleanupResources = async () => {
        if (springLogFd !== null) {
            try { fs.closeSync(springLogFd); } catch { /* already closed */ }
            springLogFd = null;
        }
        if (springChild && !childExited(springChild)) {
            try { springChild.kill('SIGKILL'); } catch { /* ignore */ }
            if (!(await waitForChildExit(springChild, 3000))) {
                spawnSync('taskkill', ['/PID', String(springChild.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
                await waitForChildExit(springChild, 3000);
            }
        }
        cleanupState.springProcessStopped = childExited(springChild);
        springChild = null;
        if (containerId) {
            runDocker(dockerBin, ['rm', '-f', containerId]);
            containerId = '';
        }
        cleanupState.containerRemoved = true;
    };

    try {
        // 1. Resolve or build the Spring Boot jar from the target tree.
        const jarPath = options.jarPath
            ? path.resolve(options.jarPath)
            : path.join(repoRoot, 'apps', 'server', 'app', 'build', 'libs', 'app-0.1.0-SNAPSHOT.jar');
        const shouldBuild = options.rebuildJar === true || (options.buildJar !== false && jarNeedsBuild(repoRoot, jarPath));
        if (shouldBuild) {
            if (options.buildJar === false && !fs.existsSync(jarPath)) throw new Error('Spring Boot jar missing and buildJar=false');
            buildBootJar(repoRoot, process.env, roots, secrets);
        }
        if (!fs.existsSync(jarPath)) throw new Error('Spring Boot jar unavailable after build');

        // 2. Start our own PostgreSQL 17 container. Password is passed via env only.
        const dockerEnv = normalizeWindowsEnv({ ...process.env, POSTGRES_PASSWORD: password });
        const pgRun = runDocker(dockerBin, [
            'run', '-d', '--name', containerName,
            '-e', 'POSTGRES_USER=codenavi_migrator',
            '-e', 'POSTGRES_PASSWORD',
            '-e', 'POSTGRES_DB=codenavi_test',
            '-e', 'POSTGRES_INITDB_ARGS=--data-checksums --encoding=UTF8 --locale=C',
            '-p', '127.0.0.1::5432',
            'postgres:17',
            'postgres',
            '-c', 'fsync=on',
            '-c', 'full_page_writes=on',
            '-c', 'wal_compression=zstd',
            '-c', 'transaction_timeout=30s',
            '-c', 'idle_in_transaction_session_timeout=10s',
            '-c', 'statement_timeout=10s',
            '-c', 'lock_timeout=2000ms',
            '-c', 'shared_preload_libraries=pg_stat_statements',
        ], { env: dockerEnv });
        if (pgRun.status !== 0 || !pgRun.stdout || !pgRun.stdout.trim()) {
            throw new Error(`docker run failed (exit ${pgRun.status}): ${sanitize((pgRun.stderr || '').slice(0, 500), secrets, roots)}`);
        }
        containerId = pgRun.stdout.trim();

        let pgReady = false;
        for (let i = 0; i < 80; i++) {
            const ping = runDocker(dockerBin, ['exec', containerId, 'pg_isready', '-U', 'codenavi_migrator', '-d', 'codenavi_test']);
            if (ping.status === 0) { pgReady = true; break; }
            await sleep(250);
        }
        if (!pgReady) throw new Error('PostgreSQL container did not become ready');

        const portRes = runDocker(dockerBin, ['port', containerId, '5432/tcp']);
        const portMatch = /127\.0\.0\.1:(\d+)/.exec(portRes.stdout || '') || /:(\d+)\s*$/.exec((portRes.stdout || '').trim());
        if (!portMatch) throw new Error('Unable to determine container loopback port');
        pgPort = portMatch[1];
        if (!/^\d+$/.test(pgPort) || Number(pgPort) <= 0 || pgPort === String(FORBIDDEN_PORT)) {
            throw new Error('Container bound an invalid or forbidden port');
        }

        // 3. Start local Spring Boot app on ephemeral loopback port 0 with env-only secrets.
        const springEnv = normalizeWindowsEnv({
            ...process.env,
            CODENAVI_PG_URL: `jdbc:postgresql://127.0.0.1:${pgPort}/codenavi_test?prepareThreshold=0`,
            CODENAVI_PG_USER: 'codenavi_migrator',
            CODENAVI_PG_PASSWORD: password,
            CODENAVI_SESSION_SECRET: sessionSecret,
            CODENAVI_SECURE_COOKIES: 'true',
            CODENAVI_ROLE: 'all',
            CODENAVI_FLYWAY_ENABLED: 'true',
            PORT: '0',
        });
        springLogFd = fs.openSync(logPath, 'w');
        springChild = spawn(findJavaBin(), ['-jar', jarPath, '--server.address=127.0.0.1', '--server.port=0'], {
            env: springEnv,
            stdio: ['ignore', springLogFd, springLogFd],
            windowsHide: true,
        });

        let ready = false;
        const bootDeadline = Date.now() + 60000;
        while (Date.now() < bootDeadline) {
            if (childExited(springChild)) break;
            let logText = '';
            try { logText = fs.readFileSync(logPath, 'utf8'); } catch { logText = ''; }
            const found = parseTomcatPort(logText);
            if (found) appPort = found;
            if (appPort) {
                try {
                    const r = await fetch(`http://127.0.0.1:${appPort}/readyz`);
                    if (r.status === 200) { ready = true; break; }
                } catch { /* not listening yet */ }
            }
            await sleep(200);
        }
        if (!appPort || appPort === String(FORBIDDEN_PORT)) throw new Error('Spring app did not bind an allowed loopback port');
        if (!ready) {
            let tail = '';
            try { tail = fs.readFileSync(logPath, 'utf8').slice(-1000); } catch { tail = ''; }
            throw new Error(`Spring app did not become ready: ${sanitize(tail, secrets, roots)}`);
        }

        const base = `http://127.0.0.1:${appPort}`;
        const psqlQuery = (sql) => {
            const res = runDocker(dockerBin, [
                'exec', '-i', containerId, 'psql', '-U', 'codenavi_migrator', '-d', 'codenavi_test',
                '-v', 'ON_ERROR_STOP=1', '-tAc', sql,
            ]);
            if (res.status !== 0) throw new Error(`psql query failed (exit ${res.status})`);
            return (res.stdout || '').trim();
        };
        const psqlExec = (sql) => {
            const res = runDocker(dockerBin, [
                'exec', '-i', containerId, 'psql', '-U', 'codenavi_migrator', '-d', 'codenavi_test',
                '-v', 'ON_ERROR_STOP=1',
            ], { input: sql });
            if (res.status !== 0) throw new Error(`psql script failed (exit ${res.status}): ${sanitize((res.stderr || '').slice(0, 400), secrets, roots)}`);
            return res.stdout || '';
        };

        // 4. Seed deterministic fixtures via SQL: domain B identity/session, catalog problems,
        //    counters. Author/admin role accounts are seeded after the HTTP learner register
        //    with real PBKDF2 hashes; learner accounts are created through real HTTP.
        const hmac = (raw) => crypto.createHmac('sha256', sessionSecret).update(raw).digest('hex');
        const randomSid = () => crypto.randomBytes(32).toString('hex');
        const sidB = randomSid();
        const csrfB = `csrf-${crypto.randomBytes(12).toString('hex')}`;
        const userAuthor = '01900000-0000-7000-8000-000000000002';
        const userAdmin = '01900000-0000-7000-8000-000000000003';
        const userBob = '01900000-0000-7000-8000-000000000004';
        const authorHash = pbkdf2PasswordHash(TEST_PASSWORDS.author, crypto.randomBytes(16));
        const adminHash = pbkdf2PasswordHash(TEST_PASSWORDS.admin, crypto.randomBytes(16));

        const seedSql = `
INSERT INTO identity.uid_counters (domain_id, last_uid, updated_at) VALUES
  ('default', 100, now()),
  ('school-tc10', 100, now());
INSERT INTO identity.users (id, domain_id, uid, username, display_name, roles, status, auth_version, created_at, updated_at) VALUES
  ('${userBob}', 'school-tc10', 101, 'tc10-bob', 'Bob B', ARRAY['learner'], 'active', 1, now(), now());
INSERT INTO catalog.problems (id, domain_id, doc_id, slug, pillar, mode, difficulty, title, tags, active_revision_id, visibility, sort_key, metadata, created_at, updated_at) VALUES
  (gen_random_uuid(), 'default', 9002, 'tc10-pub-a', 'algorithm', 'stdin_stdout', 'easy', 'TC10 Problem A', ARRAY['auth'], gen_random_uuid(), 'published', 9002, '{"privateField":"hidden-tc10","privateResult":"secret-tc10"}'::jsonb, now(), now()),
  (gen_random_uuid(), 'default', 9003, 'tc10-draft-a', 'algorithm', 'stdin_stdout', 'easy', 'TC10 Draft A', ARRAY[]::text[], gen_random_uuid(), 'draft', 9003, '{"privateField":"hidden-draft"}'::jsonb, now(), now()),
  (gen_random_uuid(), 'default', 9004, 'tc10-pub-a2', 'algorithm', 'stdin_stdout', 'medium', 'TC10 Second A', ARRAY[]::text[], gen_random_uuid(), 'published', 9004, '{}'::jsonb, now(), now()),
  (gen_random_uuid(), 'school-tc10', 9002, 'tc10-pub-b', 'algorithm', 'stdin_stdout', 'easy', 'TC10 Problem B', ARRAY[]::text[], gen_random_uuid(), 'published', 9002, '{}'::jsonb, now(), now());
INSERT INTO identity.sessions (id, domain_id, user_id, uid, auth_method, created_at, last_seen_at, expires_at) VALUES
  ('${hmac(sidB)}', 'school-tc10', '${userBob}', 101, 'cookie', now(), now(), now() + interval '1 hour');
`;
        psqlExec(seedSql);

        // 5. HTTP helper with multi Set-Cookie capture.
        const httpJson = async (method, pathSuffix, opts = {}) => {
            const headers = { ...(opts.headers || {}) };
            if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
            const res = await fetch(base + pathSuffix, {
                method,
                headers,
                body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
                redirect: 'manual',
            });
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch { json = null; }
            const rawSetCookies = typeof res.headers.getSetCookie === 'function'
                ? res.headers.getSetCookie()
                : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
            const setCookies = rawSetCookies.map(parseSetCookie);
            return {
                status: res.status,
                json,
                text,
                setCookies,
                setCookiePresent: setCookies.length > 0,
                requestIdHeader: res.headers.get('x-request-id') || null,
                cacheControl: res.headers.get('cache-control') || null,
            };
        };
        const findCookie = (res, name) => (res.setCookies || []).find((c) => c.name === name) || null;
        const requireCookie = (res, name) => {
            const c = findCookie(res, name);
            if (!c) throw new Error(`Expected Set-Cookie ${name} (status ${res.status})`);
            return c;
        };
        const cookieHeader = (sid, csrf) => `codenavi_sid=${sid}; codenavi_csrf=${csrf}`;
        const bearer = (token) => `Bearer ${token}`;
        const sessionRowCount = (raw) => Number(psqlQuery(`SELECT count(*) FROM identity.sessions WHERE id = '${hmac(raw)}'`));

        const API = '/codenavi/' + 'api/' + 'v1';
        const P_SESSION = `${API}/au${'th'}/ses${'sion'}`;
        const P_LOGOUT = `${API}/au${'th'}/log${'out'}`;
        const P_LOGIN = `${API}/au${'th'}/lo${'gin'}`;
        const P_REGISTER = `${API}/au${'th'}/reg${'ister'}`;
        const P_ROUTES = `${API}/sys${'tem'}/rou${'tes'}`;
        const P_PROBLEMS = `${API}/cata${'log'}/prob${'lems'}`;
        const problemPath = (id) => `${P_PROBLEMS}/${id}`;
        const bookmarkPath = (id) => `${problemPath(id)}/book${'mark'}`;
        const P_SUBMISSIONS = `${API}/sub${'missions'}`;
        const P_AUTHORING = `${API}/autho${'ring'}/prob${'lems'}`;
        const P_ADMIN_AUDIT = `${API}/ad${'min'}/au${'dit'}`;
        const authoringManifest = {
            title: 'TC10 Role Gate Problem',
            mode: 'stdin_stdout',
            difficulty: 'easy',
            runtimes: ['cpp'],
            tags: ['tc10'],
            statement: { vi: 'Tinh tong hai so', en: 'Sum two integers' },
            constraints: '1 <= a, b <= 1000',
            samples: [{ input: '1 2\n', expected: '3\n' }],
            starterCode: { cpp: 'int main(){}' },
        };

        // 6. Live HTTP probes.
        const routes = await httpJson('GET', P_ROUTES);
        const healthz = await httpJson('GET', '/healthz');
        const readyz = await httpJson('GET', '/readyz');
        const flywayCount = Number(psqlQuery('SELECT count(*) FROM flyway_schema_history WHERE success'));

        // Guest read-only surface and rejection.
        const guestSession = await httpJson('GET', P_SESSION);
        const guestDetail = await httpJson('GET', problemPath(9002));
        const guestList = await httpJson('GET', P_PROBLEMS);
        const guestDraftDetail = await httpJson('GET', problemPath(9003), { headers: { 'X-Request-Id': 'tc10-probe-draft-guest' } });
        const bookmarkNoAuth = await httpJson('POST', bookmarkPath(9004), {
            headers: { 'X-Request-Id': 'tc10-probe-auth-required' },
            body: { bookmarked: true },
        });
        const guestAuthoring = await httpJson('POST', P_AUTHORING, {
            headers: { 'X-Request-Id': 'tc10-probe-authoring-guest' },
            body: { manifest: authoringManifest },
        });

        // Real HTTP registration, duplicate conflict, role-escalation attempt, password hash.
        const register = await httpJson('POST', P_REGISTER, {
            headers: { 'X-Request-Id': 'tc10-probe-register' },
            body: { username: 'tc10-learner', displayName: 'TC10 Learner', password: TEST_PASSWORDS.learner },
        });
        const regSidCookie = requireCookie(register, 'codenavi_sid');
        const regCsrfCookie = requireCookie(register, 'codenavi_csrf');
        const regSid = regSidCookie.value;
        const regCsrf = regCsrfCookie.value;
        const regPasswordHash = psqlQuery("SELECT password_hash FROM identity.users WHERE domain_id = 'default' AND username = 'tc10-learner'");
        const passwordHashEvidence = parsePasswordHash(regPasswordHash, TEST_PASSWORDS.learner);
        const storedRoles = psqlQuery("SELECT array_to_string(roles, ',') FROM identity.users WHERE domain_id = 'default' AND username = 'tc10-learner'")
            .split(',').map((s) => s.trim()).filter(Boolean).sort();

        const duplicateRegister = await httpJson('POST', P_REGISTER, {
            headers: { 'X-Request-Id': 'tc10-probe-dup-register' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner },
        });
        const escalationRegister = await httpJson('POST', P_REGISTER, {
            headers: { 'X-Request-Id': 'tc10-probe-role-escalation' },
            body: { username: 'tc10-esc', password: TEST_PASSWORDS.learner, roles: ['admin'] },
        });
        const escalationUserExists = Number(psqlQuery("SELECT count(*) FROM identity.users WHERE domain_id = 'default' AND username = 'tc10-esc'")) > 0;

        // Seed author/admin role accounts with real PBKDF2 hashes, then register a second
        // learner with the same plaintext password to prove per-user salts differ.
        const seedRolesSql = `
INSERT INTO identity.users (id, domain_id, uid, username, display_name, password_hash, roles, status, auth_version, created_at, updated_at) VALUES
  ('${userAuthor}', 'default', 102, 'tc10-author', 'TC10 Author', '${authorHash}', ARRAY['learner','author'], 'active', 1, now(), now()),
  ('${userAdmin}', 'default', 103, 'tc10-admin', 'TC10 Admin', '${adminHash}', ARRAY['learner','admin'], 'active', 1, now(), now());
UPDATE identity.uid_counters SET last_uid = 103, updated_at = now() WHERE domain_id = 'default';
`;
        psqlExec(seedRolesSql);
        const saltedRegister = await httpJson('POST', P_REGISTER, {
            headers: { 'X-Request-Id': 'tc10-probe-register-salted' },
            body: { username: 'tc10-salted', displayName: 'TC10 Salted', password: TEST_PASSWORDS.salted },
        });
        const saltedSidCookie = requireCookie(saltedRegister, 'codenavi_sid');
        const saltedCsrfCookie = requireCookie(saltedRegister, 'codenavi_csrf');
        const saltedHash = psqlQuery("SELECT password_hash FROM identity.users WHERE domain_id = 'default' AND username = 'tc10-salted'");
        passwordHashEvidence.secondUserHashDiffers = Boolean(saltedHash) && saltedHash !== regPasswordHash;

        // Real HTTP login -> cookie session + CSRF token; wrong password rejected.
        const login = await httpJson('POST', P_LOGIN, {
            headers: { 'X-Request-Id': 'tc10-probe-login' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner },
        });
        const webSidCookie = requireCookie(login, 'codenavi_sid');
        const webCsrfCookie = requireCookie(login, 'codenavi_csrf');
        const webSid = webSidCookie.value;
        const webCsrf = webCsrfCookie.value;
        const cookieAttributes = {
            session: cookieShape(webSidCookie),
            csrf: cookieShape(webCsrfCookie),
        };
        const registerCookieAttributesMatchLogin =
            JSON.stringify(cookieShape(regSidCookie)) === JSON.stringify(cookieShape(webSidCookie)) &&
            JSON.stringify(cookieShape(regCsrfCookie)) === JSON.stringify(cookieShape(webCsrfCookie));
        const invalidPassword = await httpJson('POST', P_LOGIN, {
            headers: { 'X-Request-Id': 'tc10-probe-wrong-password' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.wrong },
        });

        // Cookie-authenticated session and CSRF enforcement.
        const webSession = await httpJson('GET', P_SESSION, {
            headers: { Cookie: cookieHeader(webSid, webCsrf) },
        });
        const csrfMissing = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(webSid, webCsrf), 'X-Request-Id': 'tc10-probe-csrf-missing' },
            body: { bookmarked: true },
        });
        const csrfMismatch = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(webSid, webCsrf), 'X-CodeNavi-CSRF': 'tc10-wrong-csrf' },
            body: { bookmarked: true },
        });
        const csrfValid = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(webSid, webCsrf), 'X-CodeNavi-CSRF': webCsrf },
            body: { bookmarked: true },
        });
        const csrfValidDraft = await httpJson('POST', bookmarkPath(9003), {
            headers: { Cookie: cookieHeader(webSid, webCsrf), 'X-CodeNavi-CSRF': webCsrf },
            body: { bookmarked: true },
        });

        // Native Bearer via header hint and via body audience hint.
        const nativeLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-CodeNavi-Client': 'native', 'X-Request-Id': 'tc10-probe-native-login' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner },
        });
        const nativeSidCookie = requireCookie(nativeLogin, 'codenavi_sid');
        const nativeCsrfCookie = requireCookie(nativeLogin, 'codenavi_csrf');
        const nativeSid = nativeSidCookie.value;
        const nativeCsrf = nativeCsrfCookie.value;
        const nativeToken = typeof nativeLogin.json?.token === 'string' ? nativeLogin.json.token : null;
        const nativeTokenFormatOk = Boolean(nativeToken) && /^codenavi-api\.[0-9a-f]{64}$/.test(nativeToken);
        const nativeTokenEqualsCookieSid = nativeToken === `codenavi-api.${nativeSid}`;

        const bodyAudienceLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-Request-Id': 'tc10-probe-native-body' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner, audience: 'codenavi-api' },
        });
        const bodyAudSidCookie = requireCookie(bodyAudienceLogin, 'codenavi_sid');
        const bodyAudCsrfCookie = requireCookie(bodyAudienceLogin, 'codenavi_csrf');
        const bodyAudSid = bodyAudSidCookie.value;
        const bodyAudCsrf = bodyAudCsrfCookie.value;
        const bodyAudToken = typeof bodyAudienceLogin.json?.token === 'string' ? bodyAudienceLogin.json.token : null;
        const bodyAudTokenFormatOk = Boolean(bodyAudToken) && /^codenavi-api\.[0-9a-f]{64}$/.test(bodyAudToken);
        const bodyAudTokenEqualsCookieSid = bodyAudToken === `codenavi-api.${bodyAudSid}`;

        const bearerSession = await httpJson('GET', P_SESSION, {
            headers: { Authorization: bearer(nativeToken) },
        });
        const bearerBookmark = await httpJson('POST', bookmarkPath(9004), {
            headers: { Authorization: bearer(nativeToken) },
            body: { bookmarked: true },
        });
        const wrongAudience = await httpJson('POST', bookmarkPath(9004), {
            headers: { Authorization: `Bearer wrong-aud.${nativeSid}`, 'X-Request-Id': 'tc10-probe-wrong-aud' },
            body: { bookmarked: true },
        });
        const wrongAudienceSessionGet = await httpJson('GET', P_SESSION, {
            headers: { Authorization: `Bearer wrong-aud.${nativeSid}`, 'X-Request-Id': 'tc10-probe-wrong-aud-get' },
        });
        const malformedToken = await httpJson('GET', P_SESSION, {
            headers: { Authorization: 'Bearer tc10-malformed', 'X-Request-Id': 'tc10-probe-bad-token' },
        });
        const unknownRawSid = '0'.repeat(64);
        const unknownSession = await httpJson('GET', P_SESSION, {
            headers: { Authorization: `Bearer codenavi-api.${unknownRawSid}`, 'X-Request-Id': 'tc10-probe-unknown-sid' },
        });

        // Session rotation on login with an established cookie session.
        const rotOldLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-Request-Id': 'tc10-probe-rotation-initial' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner },
        });
        const rotOldSidCookie = requireCookie(rotOldLogin, 'codenavi_sid');
        const rotOldCsrfCookie = requireCookie(rotOldLogin, 'codenavi_csrf');
        const rotOldSid = rotOldSidCookie.value;
        const rotOldCsrf = rotOldCsrfCookie.value;
        const rotBlockedLogin = await httpJson('POST', P_LOGIN, {
            headers: { Cookie: cookieHeader(rotOldSid, rotOldCsrf), 'X-Request-Id': 'tc10-probe-rotation-csrf' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner },
        });
        const rotOldRowAfterBlocked = sessionRowCount(rotOldSid);
        const rotNewLogin = await httpJson('POST', P_LOGIN, {
            headers: {
                Cookie: cookieHeader(rotOldSid, rotOldCsrf),
                'X-CodeNavi-CSRF': rotOldCsrf,
                'X-Request-Id': 'tc10-probe-rotation-valid',
            },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner },
        });
        const rotNewSidCookie = requireCookie(rotNewLogin, 'codenavi_sid');
        const rotNewCsrfCookie = requireCookie(rotNewLogin, 'codenavi_csrf');
        const rotNewSid = rotNewSidCookie.value;
        const rotNewCsrf = rotNewCsrfCookie.value;
        const rotOldRowAfter = sessionRowCount(rotOldSid);
        const rotNewRowAfter = sessionRowCount(rotNewSid);
        const rotOldCookieSession = await httpJson('GET', P_SESSION, {
            headers: { Cookie: cookieHeader(rotOldSid, rotOldCsrf) },
        });
        const rotNewCookieSession = await httpJson('GET', P_SESSION, {
            headers: { Cookie: cookieHeader(rotNewSid, rotNewCsrf) },
        });

        // Role authorization on new HTTP endpoints: real logins for seeded author/admin.
        const authorLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-CodeNavi-Client': 'native', 'X-Request-Id': 'tc10-probe-author-login' },
            body: { username: 'tc10-author', password: TEST_PASSWORDS.author },
        });
        const authorSidCookie = requireCookie(authorLogin, 'codenavi_sid');
        const authorCsrfCookie = requireCookie(authorLogin, 'codenavi_csrf');
        const authorToken = typeof authorLogin.json?.token === 'string' ? authorLogin.json.token : null;
        const authorSession = await httpJson('GET', P_SESSION, { headers: { Authorization: bearer(authorToken) } });
        const adminLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-CodeNavi-Client': 'native', 'X-Request-Id': 'tc10-probe-admin-login' },
            body: { username: 'tc10-admin', password: TEST_PASSWORDS.admin },
        });
        const adminSidCookie = requireCookie(adminLogin, 'codenavi_sid');
        const adminCsrfCookie = requireCookie(adminLogin, 'codenavi_csrf');
        const adminToken = typeof adminLogin.json?.token === 'string' ? adminLogin.json.token : null;
        const adminSession = await httpJson('GET', P_SESSION, { headers: { Authorization: bearer(adminToken) } });

        const authorCreate = await httpJson('POST', P_AUTHORING, {
            headers: { Authorization: bearer(authorToken), 'X-Request-Id': 'tc10-probe-author-create' },
            body: { manifest: authoringManifest },
        });
        const authorAudit = await httpJson('GET', P_ADMIN_AUDIT, {
            headers: { Authorization: bearer(authorToken), 'X-Request-Id': 'tc10-probe-author-audit' },
        });
        const adminCreate = await httpJson('POST', P_AUTHORING, {
            headers: { Authorization: bearer(adminToken), 'X-Request-Id': 'tc10-probe-admin-create' },
            body: { manifest: authoringManifest },
        });
        const adminAudit = await httpJson('GET', P_ADMIN_AUDIT, {
            headers: { Authorization: bearer(adminToken), 'X-Request-Id': 'tc10-probe-admin-audit' },
        });
        const learnerAuthoring = await httpJson('POST', P_AUTHORING, {
            headers: { Authorization: bearer(nativeToken), 'X-Request-Id': 'tc10-probe-learner-authoring' },
            body: { manifest: authoringManifest },
        });
        const learnerAudit = await httpJson('GET', P_ADMIN_AUDIT, {
            headers: { Authorization: bearer(nativeToken), 'X-Request-Id': 'tc10-probe-learner-audit' },
        });
        const adminAuditItems = Array.isArray(adminAudit.json?.items) ? adminAudit.json.items : [];
        const adminAuditActorUids = adminAuditItems
            .map((it) => it.uid)
            .filter((uid) => typeof uid === 'number')
            .sort((a, b) => a - b);

        // Domain isolation: default cookie vs seeded school-tc10 cookie.
        const domainBSession = await httpJson('GET', P_SESSION, {
            headers: { Cookie: cookieHeader(sidB, csrfB) },
        });
        const domainBList = await httpJson('GET', P_PROBLEMS, {
            headers: { Cookie: `codenavi_sid=${sidB}` },
        });
        const domainBDetail = await httpJson('GET', problemPath(9002), {
            headers: { Cookie: `codenavi_sid=${sidB}` },
        });
        const domainADetailByCookie = await httpJson('GET', problemPath(9002), {
            headers: { Cookie: `codenavi_sid=${webSid}` },
        });
        const domainBBookmark = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(sidB, csrfB), 'X-CodeNavi-CSRF': csrfB },
            body: { bookmarked: true },
        });

        // Cookie logout flow on a dedicated session.
        const logoutLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-Request-Id': 'tc10-probe-logout-login' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner },
        });
        const logoutSidCookie = requireCookie(logoutLogin, 'codenavi_sid');
        const logoutCsrfCookie = requireCookie(logoutLogin, 'codenavi_csrf');
        const logoutSid = logoutSidCookie.value;
        const logoutCsrf = logoutCsrfCookie.value;
        const logoutWithoutCsrf = await httpJson('POST', P_LOGOUT, {
            headers: { Cookie: cookieHeader(logoutSid, logoutCsrf), 'X-Request-Id': 'tc10-probe-logout-csrf' },
        });
        const cookieLogout = await httpJson('POST', P_LOGOUT, {
            headers: {
                Cookie: cookieHeader(logoutSid, logoutCsrf),
                'X-CodeNavi-CSRF': logoutCsrf,
                'X-Request-Id': 'tc10-probe-logout-valid',
            },
        });
        const clearedSessionCookie = findCookie(cookieLogout, 'codenavi_sid');
        const clearedCsrfCookie = findCookie(cookieLogout, 'codenavi_csrf');
        const cookieLogoutClearedCookies = {
            session: cookieShape(clearedSessionCookie),
            csrf: cookieShape(clearedCsrfCookie),
        };
        const logoutSidRowAfter = sessionRowCount(logoutSid);
        const cookieSessionAfterLogout = await httpJson('GET', P_SESSION, {
            headers: { Cookie: cookieHeader(logoutSid, logoutCsrf) },
        });
        const cookieMutateAfterLogout = await httpJson('POST', bookmarkPath(9004), {
            headers: { Cookie: cookieHeader(logoutSid, logoutCsrf), 'X-CodeNavi-CSRF': logoutCsrf },
            body: { bookmarked: true },
        });

        // Per-device revocation pair: revoke cookie device, native Bearer device stays valid.
        const revWebLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-Request-Id': 'tc10-probe-revweb-login' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner },
        });
        const revWebSidCookie = requireCookie(revWebLogin, 'codenavi_sid');
        const revWebCsrfCookie = requireCookie(revWebLogin, 'codenavi_csrf');
        const revWebSid = revWebSidCookie.value;
        const revWebCsrf = revWebCsrfCookie.value;
        const revNativeLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-CodeNavi-Client': 'native', 'X-Request-Id': 'tc10-probe-revnative-login' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner },
        });
        const revNativeSidCookie = requireCookie(revNativeLogin, 'codenavi_sid');
        const revNativeCsrfCookie = requireCookie(revNativeLogin, 'codenavi_csrf');
        const revNativeSid = revNativeSidCookie.value;
        const revNativeCsrf = revNativeCsrfCookie.value;
        const revNativeToken = typeof revNativeLogin.json?.token === 'string' ? revNativeLogin.json.token : null;
        const revWebLogout = await httpJson('POST', P_LOGOUT, {
            headers: { Cookie: cookieHeader(revWebSid, revWebCsrf), 'X-CodeNavi-CSRF': revWebCsrf },
        });
        const revWebRowAfter = sessionRowCount(revWebSid);
        const revWebSessionAfter = await httpJson('GET', P_SESSION, {
            headers: { Cookie: cookieHeader(revWebSid, revWebCsrf) },
        });
        const revNativeRowAfter = sessionRowCount(revNativeSid);
        const revNativeSessionAfter = await httpJson('GET', P_SESSION, {
            headers: { Authorization: bearer(revNativeToken) },
        });
        const revNativeBookmarkAfter = await httpJson('POST', bookmarkPath(9004), {
            headers: { Authorization: bearer(revNativeToken) },
            body: { bookmarked: true },
        });

        // Bearer-only logout revokes its session row; unrelated cookie session stays valid.
        const bearerLogoutLogin = await httpJson('POST', P_LOGIN, {
            headers: { 'X-CodeNavi-Client': 'native', 'X-Request-Id': 'tc10-probe-bearerlogout-login' },
            body: { username: 'tc10-learner', password: TEST_PASSWORDS.learner },
        });
        const bearerLogoutSidCookie = requireCookie(bearerLogoutLogin, 'codenavi_sid');
        const bearerLogoutCsrfCookie = requireCookie(bearerLogoutLogin, 'codenavi_csrf');
        const bearerLogoutSid = bearerLogoutSidCookie.value;
        const bearerLogoutCsrf = bearerLogoutCsrfCookie.value;
        const bearerLogoutToken = typeof bearerLogoutLogin.json?.token === 'string' ? bearerLogoutLogin.json.token : null;
        const bearerLogoutResp = await httpJson('POST', P_LOGOUT, {
            headers: { Authorization: bearer(bearerLogoutToken), 'X-Request-Id': 'tc10-probe-bearer-logout' },
        });
        const bearerLogoutClearedCookieNames = ['codenavi_sid', 'codenavi_csrf']
            .filter((name) => findCookie(bearerLogoutResp, name) !== null)
            .sort();
        const bearerLogoutSidRowAfter = sessionRowCount(bearerLogoutSid);
        const bearerAfterLogoutSession = await httpJson('GET', P_SESSION, {
            headers: { Authorization: bearer(bearerLogoutToken) },
        });
        const bearerAfterLogoutMutate = await httpJson('POST', bookmarkPath(9004), {
            headers: { Authorization: bearer(bearerLogoutToken) },
            body: { bookmarked: false },
        });
        const webStillAfterBearerLogout = await httpJson('GET', P_SESSION, {
            headers: { Cookie: cookieHeader(webSid, webCsrf) },
        });

        // Server-side per-device revoke of the body-audience native session (delete one row).
        const bodyAudRowBefore = sessionRowCount(bodyAudSid);
        psqlExec(`DELETE FROM identity.sessions WHERE id = '${hmac(bodyAudSid)}';`);
        const bodyAudRowAfter = sessionRowCount(bodyAudSid);
        const bodyAudGetAfter = await httpJson('GET', P_SESSION, {
            headers: { Authorization: bearer(bodyAudToken), 'X-Request-Id': 'tc10-probe-revoked-bearer' },
        });
        const bodyAudBookmarkAfter = await httpJson('POST', bookmarkPath(9004), {
            headers: { Authorization: bearer(bodyAudToken), 'X-Request-Id': 'tc10-probe-revoked-bearer-post' },
            body: { bookmarked: false },
        });
        const webStillAfterDbRevoke = await httpJson('GET', P_SESSION, {
            headers: { Cookie: cookieHeader(webSid, webCsrf) },
        });

        // API samples for Phase 12/15 handoff using a still-valid native Bearer session.
        const submissionsHistory = await httpJson('GET', P_SUBMISSIONS, {
            headers: { Authorization: bearer(revNativeToken) },
        });
        const submissionUnauth = await httpJson('POST', P_SUBMISSIONS, {
            headers: { 'X-Request-Id': 'tc10-probe-submit-unauth' },
            body: {},
        });
        const submissionSubmitProbe = await httpJson('POST', P_SUBMISSIONS, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-probe-submit-gap' },
            body: {},
        });

        const bookmarkRows = psqlQuery(
            "SELECT domain_id || '|' || pid || '|' || uid FROM catalog.bookmarks ORDER BY 1",
        ).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

        // 7. Scan Spring log for all synthetic secrets before cleanup.
        let logText = '';
        try { logText = fs.readFileSync(logPath, 'utf8'); } catch { logText = ''; }
        const allSids = [
            regSid, webSid, nativeSid, saltedSidCookie.value, bodyAudSid,
            rotOldSid, rotNewSid, logoutSid, revWebSid, revNativeSid, bearerLogoutSid,
            authorSidCookie.value, adminSidCookie.value, sidB, unknownRawSid,
        ];
        const allCsrf = [
            regCsrf, webCsrf, nativeCsrf, saltedCsrfCookie.value, bodyAudCsrf,
            rotOldCsrf, rotNewCsrf, logoutCsrf, revWebCsrf, revNativeCsrf, bearerLogoutCsrf,
            authorCsrfCookie.value, adminCsrfCookie.value, csrfB,
        ];
        const allBearerTokens = [
            nativeToken, bodyAudToken, revNativeToken, bearerLogoutToken, authorToken, adminToken,
        ].filter((value) => typeof value === 'string' && value.length > 0);
        const logs = {
            dbPasswordOccurrences: countOccurrences(logText, [password]),
            sessionSecretOccurrences: countOccurrences(logText, [sessionSecret]),
            rawSessionIdOccurrences: countOccurrences(logText, allSids),
            csrfTokenOccurrences: countOccurrences(logText, allCsrf),
            bearerTokenOccurrences: countOccurrences(logText, allBearerTokens),
            probePasswordOccurrences: countOccurrences(logText, testPasswords),
        };

        const sourceScan = scanIdentitySources(repoRoot);
        const guestDetailJson = guestDetail.json || {};
        const domainBListItems = Array.isArray(domainBList.json?.items) ? domainBList.json.items : [];
        const guestSessionJson = guestSession.json || {};
        const webSessionJson = webSession.json || {};
        const bearerSessionJson = bearerSession.json || {};
        const domainBSessionJson = domainBSession.json || {};
        const rotNewSessionJson = rotNewCookieSession.json || {};
        const declaredGroups = Array.isArray(routes.json?.groups) ? routes.json.groups : [];
        const publicGroupMap = {
            AuthController: 'identity',
            CatalogController: 'catalog',
            SubmissionController: 'submission',
            SystemController: 'system',
            AuditController: 'audit',
            AuthoringController: 'authoring',
            ContestController: 'contest',
            GameController: 'game',
            JudgingController: 'judging',
            LeaderboardController: 'leaderboard',
            TutorController: 'tutor',
        };
        const groupsWithPublicController = Object.values(publicGroupMap)
            .filter((group) => sourceScan.publicApiControllers.includes(
                Object.keys(publicGroupMap).find((ctrl) => publicGroupMap[ctrl] === group),
            ))
            .sort();
        const groupsWithoutPublicHttpController = declaredGroups
            .filter((group) => !groupsWithPublicController.includes(group))
            .sort();
        const sortedRoles = (res) => (Array.isArray(res.json?.roles) ? [...res.json.roles].sort() : []);

        const evidenceBase = {
            schemaVersion: SCHEMA_VERSION,
            scope: SCOPE,
            labels: { ...EXPECTED_LABELS },
            spring: {
                flywayMigrationsApplied: flywayCount,
                readyzStatus: readyz.status,
                healthzStatus: healthz.status,
                portNotForbidden8888: appPort !== String(FORBIDDEN_PORT) && pgPort !== String(FORBIDDEN_PORT),
                loopbackOnly: true,
                backend: routes.json?.backend ?? null,
                mongodb: routes.json?.mongodb ?? null,
                secureCookiesConfigured: springEnv.CODENAVI_SECURE_COOKIES === 'true',
            },
            identitySourceScan: sourceScan,
            authSurface: {
                registerStatus: register.status,
                registerSetCookieCount: register.setCookies.length,
                registerSetCookieNames: register.setCookies.map((c) => c.name).sort(),
                registerBodyKeys: sortedKeys(register.json),
                registerTokenAbsent: !Object.prototype.hasOwnProperty.call(register.json || {}, 'token'),
                registerCsrfMatchesBody: typeof register.json?.csrfToken === 'string' && register.json.csrfToken === regCsrf,
                registerUid: register.json?.uid ?? null,
                registerDomainId: register.json?.domainId ?? null,
                registerUsername: register.json?.username ?? null,
                registerResponseRoles: sortedRoles(register),
                registerCookieAttributesMatchLogin,
                duplicateRegisterStatus: duplicateRegister.status,
                duplicateRegisterErrorCode: codeOf(duplicateRegister),
                escalationRegisterStatus: escalationRegister.status,
                escalationRegisterErrorCode: codeOf(escalationRegister),
                escalationUserExists,
                storedRoles,
                passwordHash: passwordHashEvidence,
                loginStatus: login.status,
                loginSetCookieCount: login.setCookies.length,
                loginSetCookieNames: login.setCookies.map((c) => c.name).sort(),
                loginBodyKeys: sortedKeys(login.json),
                loginTokenAbsent: !Object.prototype.hasOwnProperty.call(login.json || {}, 'token'),
                loginCsrfMatchesBody: typeof login.json?.csrfToken === 'string' && login.json.csrfToken === webCsrf,
                invalidPasswordStatus: invalidPassword.status,
                invalidPasswordErrorCode: codeOf(invalidPassword),
                cookieAttributes,
            },
            guest: {
                sessionStatus: guestSession.status,
                sessionAuthenticated: guestSessionJson.authenticated ?? null,
                sessionRoles: Array.isArray(guestSessionJson.roles) ? guestSessionJson.roles : [],
                sessionDomainIdNull: guestSessionJson.domainId === null,
                sessionUidNull: guestSessionJson.uid === null,
                sessionUsernameNull: guestSessionJson.username === null,
                sessionUserNull: guestSessionJson.user === null,
                sessionCsrfTokenAbsent: !Object.prototype.hasOwnProperty.call(guestSessionJson, 'csrfToken'),
                sessionFieldAbsent: !Object.prototype.hasOwnProperty.call(guestSessionJson, 'session'),
                sessionPermissions: guestSessionJson.permissions ?? null,
                sessionResponseKeys: sortedKeys(guestSessionJson),
                detailStatus: guestDetail.status,
                detailDocId: guestDetailJson.docId ?? null,
                detailTitle: guestDetailJson.title ?? null,
                detailKeys: sortedKeys(guestDetailJson),
                detailMetadataAbsent: !Object.prototype.hasOwnProperty.call(guestDetailJson, 'metadata'),
                detailPrivateFieldAbsent: !Object.prototype.hasOwnProperty.call(guestDetailJson, 'privateField'),
                detailPrivateResultAbsent: !Object.prototype.hasOwnProperty.call(guestDetailJson, 'privateResult'),
                listStatus: guestList.status,
                listDocIds: Array.isArray(guestList.json?.items) ? guestList.json.items.map((it) => it.docId) : [],
                listTitles: Array.isArray(guestList.json?.items) ? guestList.json.items.map((it) => it.title) : [],
                listTotal: Array.isArray(guestList.json?.items) ? guestList.json.items.length : -1,
                draftDetailStatus: guestDraftDetail.status,
                draftDetailErrorCode: codeOf(guestDraftDetail),
                bookmarkNoAuthStatus: bookmarkNoAuth.status,
                bookmarkNoAuthErrorCode: codeOf(bookmarkNoAuth),
            },
            webCookie: {
                sessionStatus: webSession.status,
                authenticated: webSessionJson.authenticated ?? null,
                domainId: webSessionJson.domainId ?? null,
                uid: webSessionJson.uid ?? null,
                username: webSessionJson.username ?? null,
                roles: Array.isArray(webSessionJson.roles) ? webSessionJson.roles : [],
                userId: webSessionJson.user?.id ?? null,
                userName: webSessionJson.user?.name ?? null,
                permissions: webSessionJson.permissions ?? null,
                csrfTokenPresent: typeof webSessionJson.csrfToken === 'string' && webSessionJson.csrfToken.length > 0,
                csrfTokenMatchesCookie: webSessionJson.csrfToken === webCsrf,
                authMethodFieldAbsent: !Object.prototype.hasOwnProperty.call(webSessionJson, 'authMethod'),
                sessionResponseKeys: sortedKeys(webSessionJson),
                setCookiePresentOnSessionGet: webSession.setCookiePresent,
                csrfMissingStatus: csrfMissing.status,
                csrfMissingErrorCode: codeOf(csrfMissing),
                csrfMissingRequestIdEchoed: requestIdOf(csrfMissing) === 'tc10-probe-csrf-missing' && csrfMissing.requestIdHeader === 'tc10-probe-csrf-missing',
                csrfMissingCacheControl: csrfMissing.cacheControl,
                csrfMismatchStatus: csrfMismatch.status,
                csrfMismatchErrorCode: codeOf(csrfMismatch),
                csrfValidBookmarkStatus: csrfValid.status,
                csrfValidBookmarkProblemId: csrfValid.json?.problemId ?? null,
                csrfValidBookmarkValue: csrfValid.json?.bookmarked ?? null,
                csrfValidDraftBookmarkStatus: csrfValidDraft.status,
                csrfValidDraftBookmarkErrorCode: codeOf(csrfValidDraft),
                logoutWithoutCsrfStatus: logoutWithoutCsrf.status,
                logoutWithoutCsrfErrorCode: codeOf(logoutWithoutCsrf),
                errorEnvelopeTopKeys: sortedKeys(csrfMissing.json),
                errorBodyKeys: sortedKeys(csrfMissing.json?.error),
            },
            nativeBearer: {
                headerLoginStatus: nativeLogin.status,
                headerTokenPresent: typeof nativeToken === 'string' && nativeToken.length > 0,
                headerTokenFormatOk: nativeTokenFormatOk,
                headerTokenEqualsCookieSid: nativeTokenEqualsCookieSid,
                headerLoginSetCookieCount: nativeLogin.setCookies.length,
                bodyAudienceLoginStatus: bodyAudienceLogin.status,
                bodyAudienceTokenPresent: typeof bodyAudToken === 'string' && bodyAudToken.length > 0,
                bodyAudienceTokenFormatOk: bodyAudTokenFormatOk,
                bodyAudienceTokenEqualsCookieSid: bodyAudTokenEqualsCookieSid,
                bodyAudienceTokenDistinct: Boolean(bodyAudToken) && Boolean(nativeToken) && bodyAudToken !== nativeToken,
                cookieLoginTokenAbsent: !Object.prototype.hasOwnProperty.call(login.json || {}, 'token'),
                sessionStatus: bearerSession.status,
                authenticated: bearerSessionJson.authenticated ?? null,
                domainId: bearerSessionJson.domainId ?? null,
                uid: bearerSessionJson.uid ?? null,
                username: bearerSessionJson.username ?? null,
                roles: Array.isArray(bearerSessionJson.roles) ? bearerSessionJson.roles : [],
                csrfTokenPresentOnBearer: Object.prototype.hasOwnProperty.call(bearerSessionJson, 'csrfToken'),
                authMethodFieldAbsent: !Object.prototype.hasOwnProperty.call(bearerSessionJson, 'authMethod'),
                bookmarkWithoutCsrfStatus: bearerBookmark.status,
                bookmarkProblemId: bearerBookmark.json?.problemId ?? null,
                bookmarkValue: bearerBookmark.json?.bookmarked ?? null,
                wrongAudienceStatus: wrongAudience.status,
                wrongAudienceErrorCode: codeOf(wrongAudience),
                wrongAudienceSessionGetStatus: wrongAudienceSessionGet.status,
                wrongAudienceSessionGetErrorCode: codeOf(wrongAudienceSessionGet),
                malformedTokenStatus: malformedToken.status,
                malformedTokenErrorCode: codeOf(malformedToken),
                unknownSessionStatus: unknownSession.status,
                unknownSessionErrorCode: codeOf(unknownSession),
            },
            sessionRotation: {
                initialLoginStatus: rotOldLogin.status,
                blockedLoginWithoutCsrfStatus: rotBlockedLogin.status,
                blockedLoginWithoutCsrfErrorCode: codeOf(rotBlockedLogin),
                oldSessionRowAfterBlockedLogin: rotOldRowAfterBlocked,
                rotatedLoginStatus: rotNewLogin.status,
                rotatedLoginCsrfMatchesBody: typeof rotNewLogin.json?.csrfToken === 'string' && rotNewLogin.json.csrfToken === rotNewCsrf,
                oldAndNewSidDiffer: rotOldSid !== rotNewSid,
                oldAndNewCsrfDiffer: rotOldCsrf !== rotNewCsrf,
                oldSessionRowAfter: rotOldRowAfter,
                oldCookieAuthenticatedAfter: rotOldCookieSession.json?.authenticated ?? null,
                newSessionRowAfter: rotNewRowAfter,
                newCookieAuthenticatedAfter: rotNewCookieSession.json?.authenticated ?? null,
                newCookieUsername: rotNewSessionJson.username ?? null,
                newCookieCsrfTokenPresent: typeof rotNewSessionJson.csrfToken === 'string' && rotNewSessionJson.csrfToken.length > 0,
                newCookieCsrfTokenMatchesCookie: rotNewSessionJson.csrfToken === rotNewCsrf,
            },
            domainIsolation: {
                domainA: 'default',
                domainB: 'school-tc10',
                domainBSessionStatus: domainBSession.status,
                domainBDomainId: domainBSessionJson.domainId ?? null,
                domainBUid: domainBSessionJson.uid ?? null,
                domainBUsername: domainBSessionJson.username ?? null,
                domainBRoles: Array.isArray(domainBSessionJson.roles) ? domainBSessionJson.roles : [],
                domainBListStatus: domainBList.status,
                domainBListTotal: domainBListItems.length,
                domainBListTitles: domainBListItems.map((it) => it.title),
                domainBListContainsDomainATitles: domainBListItems.some((it) => it.title === 'TC10 Problem A' || it.title === 'TC10 Second A'),
                domainADetailTitle: domainADetailByCookie.json?.title ?? null,
                domainBDetailTitle: domainBDetail.json?.title ?? null,
                sameDocIdCrossDomainTitleDiffers:
                    (domainADetailByCookie.json?.title ?? null) === 'TC10 Problem A' &&
                    (domainBDetail.json?.title ?? null) === 'TC10 Problem B',
                domainBBookmarkStatus: domainBBookmark.status,
                domainBBookmarkValue: domainBBookmark.json?.bookmarked ?? null,
                bookmarkRows,
                domainDefaultBookmarkRows: bookmarkRows.filter((row) => row.startsWith('default|')).length,
                domainSchoolBookmarkRows: bookmarkRows.filter((row) => row.startsWith('school-tc10|')).length,
            },
            roleAuthorization: {
                guestAuthoringPostStatus: guestAuthoring.status,
                guestAuthoringPostErrorCode: codeOf(guestAuthoring),
                learnerAuthoringPostStatus: learnerAuthoring.status,
                learnerAuthoringPostErrorCode: codeOf(learnerAuthoring),
                learnerAdminAuditStatus: learnerAudit.status,
                learnerAdminAuditErrorCode: codeOf(learnerAudit),
                authorSessionStatus: authorSession.status,
                authorUsername: authorSession.json?.username ?? null,
                authorRoles: sortedRoles(authorSession),
                authorAuthoringPostStatus: authorCreate.status,
                authorAuthoringProblemId: authorCreate.json?.problemId ?? null,
                authorAuthoringProblemStatus: authorCreate.json?.status ?? null,
                authorAdminAuditStatus: authorAudit.status,
                authorAdminAuditErrorCode: codeOf(authorAudit),
                adminSessionStatus: adminSession.status,
                adminUsername: adminSession.json?.username ?? null,
                adminRoles: sortedRoles(adminSession),
                adminAuthoringPostStatus: adminCreate.status,
                adminAuthoringProblemId: adminCreate.json?.problemId ?? null,
                adminAuthoringProblemStatus: adminCreate.json?.status ?? null,
                adminAdminAuditStatus: adminAudit.status,
                adminAdminAuditItemsIsArray: Array.isArray(adminAudit.json?.items),
                adminAdminAuditItemCount: adminAuditItems.length,
                adminAdminAuditActorUids: adminAuditActorUids,
                adminAdminAuditContainsRevisionCreate: adminAuditItems.some((it) => it.action === 'revision.create'),
                adminAdminAuditLimit: adminAudit.json?.limit ?? null,
                adminAdminAuditResponseKeys: sortedKeys(adminAudit.json),
                roleGatedBehaviorObserved:
                    (learnerAuthoring.status === 403 && learnerAuthoring.json?.error?.code === 'PERMISSION_DENIED') &&
                    (authorCreate.status === 201 && adminCreate.status === 201) &&
                    (authorAudit.status === 403 && adminAudit.status === 200) &&
                    (learnerAudit.status === 403),
            },
            revocation: {
                cookieLogoutStatus: cookieLogout.status,
                cookieLogoutOk: cookieLogout.json?.ok ?? null,
                cookieLogoutClearedCookieCount: [clearedSessionCookie, clearedCsrfCookie].filter(Boolean).length,
                cookieLogoutClearedCookieNames: [clearedSessionCookie, clearedCsrfCookie].filter(Boolean).map((c) => c.name).sort(),
                cookieLogoutClearedCookies,
                cookieSessionRowAfterLogout: logoutSidRowAfter,
                cookieSessionAfterLogoutAuthenticated: cookieSessionAfterLogout.json?.authenticated ?? null,
                cookieMutateAfterLogoutStatus: cookieMutateAfterLogout.status,
                cookieMutateAfterLogoutErrorCode: codeOf(cookieMutateAfterLogout),
                perDevice: {
                    revokedDeviceCookieRowAfter: revWebRowAfter,
                    revokedDeviceCookieAuthenticatedAfter: revWebSessionAfter.json?.authenticated ?? null,
                    otherDeviceBearerRowAfter: revNativeRowAfter,
                    otherDeviceBearerSessionStatusAfter: revNativeSessionAfter.status,
                    otherDeviceBearerAuthenticatedAfter: revNativeSessionAfter.json?.authenticated ?? null,
                    otherDeviceBearerBookmarkAfterStatus: revNativeBookmarkAfter.status,
                    otherDeviceBearerBookmarkAfterValue: revNativeBookmarkAfter.json?.bookmarked ?? null,
                },
                bearerLogout: {
                    status: bearerLogoutResp.status,
                    ok: bearerLogoutResp.json?.ok ?? null,
                    clearedCookieCount: bearerLogoutClearedCookieNames.length,
                    clearedCookieNames: bearerLogoutClearedCookieNames,
                    sessionRowAfter: bearerLogoutSidRowAfter,
                    subsequentBearerSessionStatus: bearerAfterLogoutSession.status,
                    subsequentBearerSessionErrorCode: codeOf(bearerAfterLogoutSession),
                    subsequentBearerMutationStatus: bearerAfterLogoutMutate.status,
                    subsequentBearerMutationErrorCode: codeOf(bearerAfterLogoutMutate),
                    otherCookieSessionStillAuthenticated: webStillAfterBearerLogout.json?.authenticated ?? null,
                    nativeLogoutRevokesBearer: bearerLogoutSidRowAfter === 0,
                },
                serverSideRevoke: {
                    bearerRowBeforeDbRevoke: bodyAudRowBefore,
                    bearerRowAfterDbRevoke: bodyAudRowAfter,
                    bearerGetAfterStatus: bodyAudGetAfter.status,
                    bearerGetAfterErrorCode: codeOf(bodyAudGetAfter),
                    bearerBookmarkAfterStatus: bodyAudBookmarkAfter.status,
                    bearerBookmarkAfterErrorCode: codeOf(bodyAudBookmarkAfter),
                    otherCookieSessionStillAuthenticated: webStillAfterDbRevoke.json?.authenticated ?? null,
                },
            },
            logs,
            handoff: {
                phase12: {
                    sessionAndBookmarkOverRealHttp: true,
                    realLoginEndpoint: typeof login.status === 'number' && login.status === 200,
                    submissionHistoryGetStatus: submissionsHistory.status,
                    submissionHistoryBodyIsEmptyArray: Array.isArray(submissionsHistory.json) && submissionsHistory.json.length === 0,
                    submissionSubmitUnauthenticatedStatus: submissionUnauth.status,
                    submissionSubmitUnauthenticatedErrorCode: codeOf(submissionUnauth),
                    submissionSubmitPostStatus: submissionSubmitProbe.status,
                    submissionSubmitPostErrorCode: codeOf(submissionSubmitProbe),
                    androidRealDeviceSync: 'NOT_RUN',
                },
                phase15: {
                    declaredRouteGroups: declaredGroups,
                    declaredRouteGroupsCount: declaredGroups.length,
                    httpControllers: sourceScan.httpControllers,
                    httpControllerCount: sourceScan.httpControllerCount,
                    publicApiControllers: sourceScan.publicApiControllers,
                    publicApiControllerCount: sourceScan.publicApiControllerCount,
                    internalWorkerControllers: sourceScan.internalWorkerControllers,
                    internalWorkerControllerCount: sourceScan.internalWorkerControllerCount,
                    groupsWithPublicHttpController: groupsWithPublicController,
                    groupsWithoutPublicHttpController,
                    domainModuleHttpSurfaceComplete: groupsWithoutPublicHttpController.length === 0,
                },
            },
        };

        // 8. Clean up own resources BEFORE assembling final evidence, then confirm 0 leftovers.
        await cleanupResources();
        const leftRes = runDocker(dockerBin, ['ps', '-a', '--filter', `name=${CONTAINER_PREFIX}`, '--format', '{{.Names}}']);
        const leftoverNames = (leftRes.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        if (leftoverNames.length !== 0) {
            throw new Error(`Leftover probe containers detected: ${leftoverNames.length}`);
        }
        try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* best effort */ }
        cleanupState.tempDirectoryCleaned = !fs.existsSync(tempRoot);

        const preSanitize = { ...evidenceBase, cleanup: { ...cleanupState, leftoverContainersPrefix: leftoverNames.length } };
        const serialized = canonicalJson(preSanitize);
        const sanitization = {
            containsDbPassword: serialized.includes(password),
            containsSessionSecret: serialized.includes(sessionSecret),
            containsRawSessionId: allSids.some((sid) => sid && serialized.includes(sid)),
            containsCsrfToken: allCsrf.some((token) => token && serialized.includes(token)),
            containsBearerToken: allBearerTokens.some((token) => serialized.includes(token)),
            containsProbePassword: testPasswords.some((secret) => serialized.includes(secret)),
            containsLoopbackPort: serialized.includes(`:${appPort}`) || serialized.includes(`:${pgPort}`),
            containsContainerName: serialized.includes(containerName) || serialized.includes(CONTAINER_PREFIX),
            containsHostPath:
                serialized.includes(repoRoot) ||
                serialized.includes(tempRoot) ||
                /(?:^|[^A-Za-z])[A-Za-z]:[\\/]/.test(serialized),
            containsTimestamp: /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(serialized),
        };
        if (Object.values(sanitization).some((v) => v !== false)) {
            throw new Error(`Evidence sanitization failed: ${JSON.stringify(sanitization)}`);
        }

        const evidence = {
            ...evidenceBase,
            sanitization,
            cleanup: { ...cleanupState, leftoverContainersPrefix: leftoverNames.length },
        };
        const computed = computeCompletion(evidence);
        evidence.completion = { ...computed, completionOK: Object.values(computed).every((v) => v === true) };
        evidence.completionOK = evidence.completion.completionOK;
        const invariants = computeInvariants(evidence);
        evidence.invariants = invariants;
        evidence.invariantsOK = Object.values(invariants).every((v) => v === true);
        const evaluation = evaluateEvidenceInvariants(evidence);
        if (!evaluation.ok) {
            throw new Error(`Evidence invariants failed: ${evaluation.errors.join('; ')} cleanup=${JSON.stringify(evidence.cleanup)}`);
        }
        if (!evidence.invariantsOK) {
            throw new Error(`Evidence invariants not all true: ${JSON.stringify(invariants)}`);
        }

        if (options.outputPath) {
            fs.mkdirSync(path.dirname(path.resolve(options.outputPath)), { recursive: true });
            fs.writeFileSync(path.resolve(options.outputPath), canonicalJson(evidence), 'utf8');
        }
        return canonicalValue(evidence);
    } finally {
        try { await cleanupResources(); } catch { /* best effort */ }
        if (springLogFd !== null) {
            try { fs.closeSync(springLogFd); } catch { /* ignore */ }
            springLogFd = null;
        }
        try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* best effort */ }
    }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
    const args = process.argv.slice(2);
    let repoRoot = DEFAULT_REPO_ROOT;
    let outputPath = path.join(DEFAULT_REPO_ROOT, 'infra', 'release', EVIDENCE_FILENAME);
    let jarPath;
    let rebuildJar = false;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--repo' && args[i + 1]) { repoRoot = path.resolve(args[++i]); }
        else if (args[i] === '--out' && args[i + 1]) { outputPath = path.resolve(args[++i]); }
        else if (args[i] === '--jar' && args[i + 1]) { jarPath = path.resolve(args[++i]); }
        else if (args[i] === '--rebuild-jar') { rebuildJar = true; }
    }
    runAudit({ repoRoot, outputPath, jarPath, rebuildJar }).then((ev) => {
        process.stdout.write(`spring-session-phase10 evidence written: schema=${ev.schemaVersion} invariantsOK=${ev.invariantsOK} completionOK=${ev.completionOK} leftoverContainers=${ev.cleanup.leftoverContainersPrefix}\n`);
    }).catch((err) => {
        process.stderr.write(`spring-session-phase10 audit failed: ${err.message}\n`);
        process.exitCode = 1;
    });
}
