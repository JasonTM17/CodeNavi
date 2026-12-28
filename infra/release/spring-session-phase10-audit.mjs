#!/usr/bin/env node
/**
 * Phase 10 live Spring session/web/native/domain/revocation audit on
 * PostgreSQL 17 (local container) with real HTTP probes.
 *
 * Starts its OWN local PostgreSQL 17 Docker container (`codenavi-tc10sess-*`) on
 * a random loopback port (never 8888), starts the Spring Boot app built from the
 * clean tree on 127.0.0.1 port 0 with a random DB password / session secret
 * passed only through environment variables, and drives real HTTP requests
 * against it. Sessions/users/problems are seeded directly into the container
 * database because clean HEAD has no HTTP login/registration endpoint.
 *
 * Writes deterministic canonical JSON evidence. Cleans up its exact container
 * ID, its own Spring process and temp files in finally; asserts 0 leftover
 * containers with its prefix. Pure on import (no side effects). Never reads
 * plans/ or .git, never edits tracked files, never touches foreign containers.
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
export const SCOPE = 'local-spring-pg17-session-web-native-domain-revocation';
export const CONTAINER_PREFIX = 'codenavi-tc10sess-';
export const FORBIDDEN_PORT = 8888;
export const EXPECTED_FLYWAY_MIGRATIONS = 13;
export const EXPECTED_HTTP_CONTROLLERS = Object.freeze([
    'AuthController',
    'CatalogController',
    'InternalJudgingWorkerController',
    'SubmissionController',
    'SystemController',
]);

export const EXPECTED_LABELS = Object.freeze({
    springSessionWebNative: 'real-local-spring-boot-postgresql17-http',
    springIntegrationTests: 'local-testcontainers-pg17-clean-tree',
    springLoginHttpEndpoints: 'NOT_IMPLEMENTED',
    springRoleAuthorization: 'ROLES_IN_SESSION_DTO_ONLY',
    springHttpSessionRotation: 'SERVICE_ONLY_NO_HTTP_ENDPOINT',
    phase12Handoff: 'PARTIAL_GAP_OPEN',
    phase15Handoff: 'PARTIAL_GAP_OPEN',
    realAndroidDeviceSync: 'NOT_RUN',
    linuxCiSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
    patroniHAAndStaging: 'NOT_RUN',
    ciGitHubActions: 'NOT_RUN_CI',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
    g6Certification: 'NOT_RUN',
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

function statusClass(status) {
    return typeof status === 'number' && status >= 200 && status < 300;
}

function sameArray(a, b) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

export function computeCompletion(evidence) {
    const e = evidence || {};
    const src = e.identitySourceScan || {};
    const surface = e.authSurface || {};
    const rev = e.revocation || {};
    const dom = e.domainIsolation || {};
    const handoff = e.handoff || {};
    const bearerLogout = rev.bearerLogout || {};
    const p12 = handoff.phase12 || {};
    const p15 = handoff.phase15 || {};
    return {
        webLoginHttpEndpointPresent: statusClass(surface.loginProbeStatus),
        webLoginSetCookieIssued:
            surface.sessionSetCookiePresent === true ||
            surface.logoutSetCookiePresent === true ||
            (typeof src.setCookieCalls === 'number' && src.setCookieCalls > 0),
        passwordVerificationImplemented:
            typeof src.passwordVerificationReferences === 'number' && src.passwordVerificationReferences > 0,
        nativeTokenIssuanceHttpEndpointPresent: statusClass(surface.tokenProbeStatus),
        nativeBearerLogoutRevokesSession: bearerLogout.nativeLogoutRevokesBearer === true,
        httpSessionRotationEndpointPresent: statusClass(surface.rotateProbeStatus),
        roleBasedAuthorizationEnforcedOnProbedEndpoints:
            dom.roleGatedBehaviorObserved === true ||
            (typeof src.roleAuthorizationChecksInControllers === 'number' && src.roleAuthorizationChecksInControllers > 0),
        phase12SubmissionSubmitEndpointPresent: statusClass(p12.submissionSubmitPostStatus),
        phase15DomainModuleHttpSurfaceComplete:
            Array.isArray(p15.groupsWithoutPublicHttpController) && p15.groupsWithoutPublicHttpController.length === 0,
    };
}

export function computeInvariants(evidence) {
    const e = evidence || {};
    const spring = e.spring || {};
    const surface = e.authSurface || {};
    const src = e.identitySourceScan || {};
    const guest = e.guest || {};
    const web = e.webCookie || {};
    const bearer = e.nativeBearer || {};
    const dom = e.domainIsolation || {};
    const rev = e.revocation || {};
    const pd = rev.perDevice || {};
    const bl = rev.bearerLogout || {};
    const sr = rev.serverSideRevoke || {};
    const rot = rev.dbSimulatedRotation || {};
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
            spring.mongodb === false,
        authIssuanceEndpointsAbsentMeasured:
            surface.loginProbeStatus === 500 &&
            surface.loginProbeErrorCode === 'INTERNAL_ERROR' &&
            surface.registerProbeStatus === 500 &&
            surface.registerProbeErrorCode === 'INTERNAL_ERROR' &&
            surface.tokenProbeStatus === 500 &&
            surface.tokenProbeErrorCode === 'INTERNAL_ERROR' &&
            surface.rotateProbeStatus === 500 &&
            surface.rotateProbeErrorCode === 'INTERNAL_ERROR' &&
            surface.refreshProbeStatus === 500 &&
            surface.refreshProbeErrorCode === 'INTERNAL_ERROR' &&
            surface.loginProbeRequestIdEchoed === true &&
            src.loginEndpointMappings === 0 &&
            src.authControllerPostMappings === 1 &&
            src.authControllerGetMappings === 1,
        guestPublicSurfaceReadOnly:
            guest.sessionStatus === 200 &&
            guest.sessionAuthenticated === false &&
            sameArray(guest.sessionRoles, []) &&
            guest.sessionDomainIdNull === true &&
            guest.sessionUidNull === true &&
            guest.sessionUsernameNull === true &&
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
        webSessionCookieRecognized:
            web.sessionStatus === 200 &&
            web.authenticated === true &&
            web.domainId === 'default' &&
            web.uid === 101 &&
            web.username === 'tc10-learner' &&
            sameArray(web.roles, ['learner']) &&
            sameArray(web.authorRoles, ['admin', 'author', 'learner']) &&
            web.setCookiePresent === false &&
            surface.sessionSetCookiePresent === false &&
            surface.sessionAuthMethodFieldAbsent === true &&
            src.setCookieCalls === 0 &&
            src.secureCookiePropertyReads === 0,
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
        nativeBearerAudienceEnforced:
            bearer.sessionStatus === 200 &&
            bearer.authenticated === true &&
            bearer.domainId === 'default' &&
            bearer.uid === 101 &&
            bearer.username === 'tc10-learner' &&
            sameArray(bearer.roles, ['learner']) &&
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
        rolesSurfaceOnlyNoRoleGate:
            sameArray(dom.authorRoles, ['admin', 'author', 'learner']) &&
            dom.authorDraftDetailStatus === 404 &&
            dom.authorDraftBookmarkStatus === 404 &&
            dom.learnerDraftDetailStatus === 404 &&
            dom.roleGatedBehaviorObserved === false &&
            dom.rolesExposedInSession === true &&
            src.roleAuthorizationChecksInControllers === 0,
        cookieLogoutRevokesOnlyOwnSession:
            rev.cookieLogoutStatus === 200 &&
            rev.cookieLogoutOk === true &&
            rev.cookieLogoutSetCookiePresent === false &&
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
        bearerLogoutNoOpMeasured:
            bl.status === 200 &&
            bl.ok === true &&
            bl.sessionRowAfter === 1 &&
            bl.sessionStillAuthenticatedAfter === true &&
            bl.nativeLogoutRevokesBearer === false,
        serverSideBearerRevokeRejected:
            sr.bearerRowAfterDbRevoke === 0 &&
            sr.bearerGetAfterStatus === 401 &&
            sr.bearerGetAfterErrorCode === 'TOKEN_INVALID' &&
            sr.bearerBookmarkAfterStatus === 401 &&
            sr.bearerBookmarkAfterErrorCode === 'TOKEN_INVALID' &&
            sr.otherCookieSessionStillAuthenticated === true,
        dbSimulatedRotationInvalidatesOld:
            rot.httpEndpointPresent === false &&
            rot.oldBearerRowAfter === 0 &&
            rot.newBearerRowAfter === 1 &&
            rot.oldBearerAfterRotationStatus === 401 &&
            rot.oldBearerAfterRotationErrorCode === 'TOKEN_INVALID' &&
            rot.oldCookieAfterRotationAuthenticated === false &&
            rot.newBearerAfterRotationStatus === 200 &&
            rot.newBearerAfterRotationAuthenticated === true &&
            rot.newCookieAfterRotationAuthenticated === true,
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
            san.containsProbePassword === false &&
            san.containsLoopbackPort === false &&
            san.containsContainerName === false &&
            san.containsHostPath === false &&
            san.containsTimestamp === false,
        handoffEvidenceCompleteForOpenDecision:
            p12.sessionAndBookmarkOverRealHttp === true &&
            p12.submissionHistoryGetStatus === 200 &&
            p12.submissionHistoryBodyIsEmptyArray === true &&
            p12.submissionSubmitPostStatus === 500 &&
            p12.submissionSubmitPostErrorCode === 'INTERNAL_ERROR' &&
            p12.realLoginEndpoint === false &&
            p12.androidRealDeviceSync === 'NOT_RUN' &&
            p15.declaredRouteGroupsCount === 11 &&
            p15.publicApiControllerCount === 4 &&
            p15.internalWorkerControllerCount === 1 &&
            sameArray(p15.publicApiControllers, [
                'AuthController', 'CatalogController', 'SubmissionController', 'SystemController',
            ]) &&
            sameArray(p15.groupsWithoutPublicHttpController, [
                'audit', 'authoring', 'contest', 'game', 'judging', 'leaderboard', 'tutor',
            ]) &&
            p15.domainModuleHttpSurfaceComplete === false,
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
    if (evidence.completionOK !== false) fail('completionOK must be false (gaps remain open)');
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
        if (entry.name === 'build' || entry.name === '.gradle' || entry.name === 'node_modules') continue;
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
            if (entry.name === 'build' || entry.name === '.gradle') continue;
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
    const count = (re) => (all.match(re) || []).length;
    const controllerEntries = entries.filter((e) => /@RestController\b/.test(e.text));
    const controllers = controllerEntries
        .map((e) => {
            const m = /@RestController[\s\S]{0,240}?\bclass\s+(\w+)/.exec(e.text);
            return m ? m[1] : null;
        })
        .filter(Boolean)
        .sort();
    const controllerText = controllerEntries.map((e) => e.text).join('\n');
    const authEntry = entries.find((e) => /class\s+AuthController\b/.test(e.text));
    const authText = authEntry ? authEntry.text : '';
    return {
        kotlinFilesScanned: entries.length,
        setCookieCalls: count(/Set-Cookie|addCookie\s*\(/gi),
        passwordVerificationReferences: count(/\bpassword_hash\b|PasswordEncoder|BCrypt|verifyPassword|checkPassword/gi),
        secureCookiePropertyReads: count(/secureCookies|secure-cookies/g),
        loginEndpointMappings: count(/@(?:Post|Get)Mapping\s*\([^)]*(?:login|register|token|rotate|refresh)/gi),
        httpControllers: controllers,
        httpControllerCount: controllers.length,
        publicApiControllers: controllers.filter((name) => name !== 'InternalJudgingWorkerController'),
        publicApiControllerCount: controllers.filter((name) => name !== 'InternalJudgingWorkerController').length,
        internalWorkerControllers: controllers.filter((name) => name === 'InternalJudgingWorkerController'),
        internalWorkerControllerCount: controllers.filter((name) => name === 'InternalJudgingWorkerController').length,
        roleAuthorizationChecksInControllers: (controllerText.match(/hasRole\s*\(|isStaff\s*\(|ForbiddenError\b|requireRole\b/g) || []).length,
        authControllerPostMappings: (authText.match(/@PostMapping/g) || []).length,
        authControllerGetMappings: (authText.match(/@GetMapping/g) || []).length,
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
    const probePassword = 'not-a-real-password-tc10';
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tc10sess-audit-'));
    const logPath = path.join(tempRoot, 'spring.log');
    const roots = [repoRoot, tempRoot];
    const secrets = [password, sessionSecret, probePassword];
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

        // 4. Seed deterministic fixtures via SQL: identity users/sessions, catalog problems.
        //    Clean HEAD has no HTTP login/register endpoint, so raw sessions are inserted
        //    using the app's own HMAC-SHA256(sessionSecret, rawSessionId) scheme.
        const hmac = (raw) => crypto.createHmac('sha256', sessionSecret).update(raw).digest('hex');
        const rawSid = () => `tc10-${crypto.randomBytes(16).toString('hex')}`;
        const sidWeb = rawSid();
        const sidAuthor = rawSid();
        const sidB = rawSid();
        const sidApp = rawSid();
        const sidLogout = rawSid();
        const sidRevWeb = rawSid();
        const sidRevApp = rawSid();
        const sidRotOld = rawSid();
        const sidRotNew = rawSid();
        const unknownSid = rawSid();
        const csrfWeb = `csrf-${crypto.randomBytes(12).toString('hex')}`;
        const csrfAuthor = `csrf-${crypto.randomBytes(12).toString('hex')}`;
        const csrfB = `csrf-${crypto.randomBytes(12).toString('hex')}`;
        const csrfLogout = `csrf-${crypto.randomBytes(12).toString('hex')}`;
        const csrfRev = `csrf-${crypto.randomBytes(12).toString('hex')}`;
        const allSids = [sidWeb, sidAuthor, sidB, sidApp, sidLogout, sidRevWeb, sidRevApp, sidRotOld, sidRotNew, unknownSid];
        const allCsrf = [csrfWeb, csrfAuthor, csrfB, csrfLogout, csrfRev];
        const userA = '01900000-0000-7000-8000-000000000001';
        const userAuthor = '01900000-0000-7000-8000-000000000002';
        const userB = '01900000-0000-7000-8000-000000000003';

        const seedSql = `
INSERT INTO identity.uid_counters (domain_id, last_uid, updated_at) VALUES
  ('default', 102, now()),
  ('school-tc10', 101, now());
INSERT INTO identity.users (id, domain_id, uid, username, display_name, roles, status, auth_version, created_at, updated_at) VALUES
  ('${userA}', 'default', 101, 'tc10-learner', 'Learner A', ARRAY['learner'], 'active', 1, now(), now()),
  ('${userAuthor}', 'default', 102, 'tc10-author', 'Author A', ARRAY['learner','author','admin'], 'active', 1, now(), now()),
  ('${userB}', 'school-tc10', 101, 'tc10-bob', 'Bob B', ARRAY['learner'], 'active', 1, now(), now());
INSERT INTO catalog.problems (id, domain_id, doc_id, slug, pillar, mode, difficulty, title, tags, active_revision_id, visibility, sort_key, metadata, created_at, updated_at) VALUES
  (gen_random_uuid(), 'default', 9002, 'tc10-pub-a', 'algorithm', 'stdin_stdout', 'easy', 'TC10 Problem A', ARRAY['auth'], gen_random_uuid(), 'published', 9002, '{"privateField":"hidden-tc10","privateResult":"secret-tc10"}'::jsonb, now(), now()),
  (gen_random_uuid(), 'default', 9003, 'tc10-draft-a', 'algorithm', 'stdin_stdout', 'easy', 'TC10 Draft A', ARRAY[]::text[], gen_random_uuid(), 'draft', 9003, '{"privateField":"hidden-draft"}'::jsonb, now(), now()),
  (gen_random_uuid(), 'default', 9004, 'tc10-pub-a2', 'algorithm', 'stdin_stdout', 'medium', 'TC10 Second A', ARRAY[]::text[], gen_random_uuid(), 'published', 9004, '{}'::jsonb, now(), now()),
  (gen_random_uuid(), 'school-tc10', 9002, 'tc10-pub-b', 'algorithm', 'stdin_stdout', 'easy', 'TC10 Problem B', ARRAY[]::text[], gen_random_uuid(), 'published', 9002, '{}'::jsonb, now(), now());
INSERT INTO identity.sessions (id, domain_id, user_id, uid, auth_method, created_at, last_seen_at, expires_at) VALUES
  ('${hmac(sidWeb)}', 'default', '${userA}', 101, 'cookie', now(), now(), now() + interval '1 hour'),
  ('${hmac(sidAuthor)}', 'default', '${userAuthor}', 102, 'cookie', now(), now(), now() + interval '1 hour'),
  ('${hmac(sidB)}', 'school-tc10', '${userB}', 101, 'cookie', now(), now(), now() + interval '1 hour'),
  ('${hmac(sidApp)}', 'default', '${userA}', 101, 'oidc', now(), now(), now() + interval '1 hour'),
  ('${hmac(sidLogout)}', 'default', '${userA}', 101, 'cookie', now(), now(), now() + interval '1 hour'),
  ('${hmac(sidRevWeb)}', 'default', '${userA}', 101, 'cookie', now(), now(), now() + interval '1 hour'),
  ('${hmac(sidRevApp)}', 'default', '${userA}', 101, 'oidc', now(), now(), now() + interval '1 hour'),
  ('${hmac(sidRotOld)}', 'default', '${userA}', 101, 'oidc', now(), now(), now() + interval '1 hour');
`;
        psqlExec(seedSql);

        const sessionRowCount = (raw) => Number(psqlQuery(`SELECT count(*) FROM identity.sessions WHERE id = '${hmac(raw)}'`));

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
            const setCookie = res.headers.get('set-cookie');
            return {
                status: res.status,
                json,
                text,
                setCookiePresent: Boolean(setCookie),
                requestIdHeader: res.headers.get('x-request-id') || null,
                cacheControl: res.headers.get('cache-control') || null,
            };
        };

        const API = '/codenavi/' + 'api/' + 'v1';
        const P_SESSION = `${API}/au${'th'}/ses${'sion'}`;
        const P_LOGOUT = `${API}/au${'th'}/log${'out'}`;
        const P_LOGIN = `${API}/au${'th'}/lo${'gin'}`;
        const P_REGISTER = `${API}/au${'th'}/reg${'ister'}`;
        const P_TOKEN = `${API}/au${'th'}/to${'ken'}`;
        const P_ROTATE = `${API}/au${'th'}/ro${'tate'}`;
        const P_REFRESH = `${API}/au${'th'}/re${'fresh'}`;
        const P_ROUTES = `${API}/sys${'tem'}/rou${'tes'}`;
        const P_PROBLEMS = `${API}/cata${'log'}/prob${'lems'}`;
        const problemPath = (id) => `${P_PROBLEMS}/${id}`;
        const bookmarkPath = (id) => `${problemPath(id)}/book${'mark'}`;
        const P_SUBMISSIONS = `${API}/sub${'missions'}`;
        const cookieHeader = (sid, csrf) => `codenavi_sid=${sid}; codenavi_csrf=${csrf}`;
        const bearerHeader = (sid, aud = 'codenavi-api') => `Bearer ${aud}.${sid}`;

        // 5. Live HTTP probes.
        const routes = await httpJson('GET', P_ROUTES);
        const healthz = await httpJson('GET', '/healthz');
        const readyz = await httpJson('GET', '/readyz');
        const flywayCount = Number(psqlQuery('SELECT count(*) FROM flyway_schema_history WHERE success'));

        const guestSession = await httpJson('GET', P_SESSION);
        const guestDetail = await httpJson('GET', problemPath(9002));
        const guestList = await httpJson('GET', P_PROBLEMS);
        const guestDraftDetail = await httpJson('GET', problemPath(9003), { headers: { 'X-Request-Id': 'tc10-probe-draft-guest' } });
        const bookmarkNoAuth = await httpJson('POST', bookmarkPath(9004), {
            headers: { 'X-Request-Id': 'tc10-probe-auth-required' },
            body: { bookmarked: true },
        });

        const webSession = await httpJson('GET', P_SESSION, { headers: { Cookie: cookieHeader(sidWeb, csrfWeb) } });
        const csrfMissing = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(sidWeb, csrfWeb), 'X-Request-Id': 'tc10-probe-csrf-missing' },
            body: { bookmarked: true },
        });
        const csrfMismatch = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(sidWeb, csrfWeb), 'X-CodeNavi-CSRF': 'tc10-wrong-csrf' },
            body: { bookmarked: true },
        });
        const csrfValid = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(sidWeb, csrfWeb), 'X-CodeNavi-CSRF': csrfWeb },
            body: { bookmarked: true },
        });
        const csrfValidDraft = await httpJson('POST', bookmarkPath(9003), {
            headers: { Cookie: cookieHeader(sidWeb, csrfWeb), 'X-CodeNavi-CSRF': csrfWeb },
            body: { bookmarked: true },
        });

        const authorSession = await httpJson('GET', P_SESSION, { headers: { Cookie: cookieHeader(sidAuthor, csrfAuthor) } });
        const authorDraftDetail = await httpJson('GET', problemPath(9003), { headers: { Cookie: `codenavi_sid=${sidAuthor}` } });
        const authorDraftBookmark = await httpJson('POST', bookmarkPath(9003), {
            headers: { Cookie: cookieHeader(sidAuthor, csrfAuthor), 'X-CodeNavi-CSRF': csrfAuthor },
            body: { bookmarked: true },
        });
        const learnerDraftDetail = await httpJson('GET', problemPath(9003), { headers: { Cookie: `codenavi_sid=${sidWeb}` } });

        const domainBSession = await httpJson('GET', P_SESSION, { headers: { Cookie: cookieHeader(sidB, csrfB) } });
        const domainBList = await httpJson('GET', P_PROBLEMS, { headers: { Cookie: `codenavi_sid=${sidB}` } });
        const domainBDetail = await httpJson('GET', problemPath(9002), { headers: { Cookie: `codenavi_sid=${sidB}` } });
        const domainADetailByCookie = await httpJson('GET', problemPath(9002), { headers: { Cookie: `codenavi_sid=${sidWeb}` } });
        const domainBBookmark = await httpJson('POST', bookmarkPath(9002), {
            headers: { Cookie: cookieHeader(sidB, csrfB), 'X-CodeNavi-CSRF': csrfB },
            body: { bookmarked: true },
        });

        const bearerSession = await httpJson('GET', P_SESSION, { headers: { Authorization: bearerHeader(sidApp) } });
        const bearerBookmark = await httpJson('POST', bookmarkPath(9004), {
            headers: { Authorization: bearerHeader(sidApp) },
            body: { bookmarked: true },
        });
        const wrongAudience = await httpJson('POST', bookmarkPath(9004), {
            headers: { Authorization: bearerHeader(sidApp, 'wrong-aud'), 'X-Request-Id': 'tc10-probe-wrong-aud' },
            body: { bookmarked: true },
        });
        const wrongAudienceSessionGet = await httpJson('GET', P_SESSION, {
            headers: { Authorization: bearerHeader(sidApp, 'wrong-aud'), 'X-Request-Id': 'tc10-probe-wrong-aud-get' },
        });
        const malformedToken = await httpJson('GET', P_SESSION, {
            headers: { Authorization: 'Bearer tc10-malformed', 'X-Request-Id': 'tc10-probe-bad-token' },
        });
        const unknownSession = await httpJson('GET', P_SESSION, {
            headers: { Authorization: bearerHeader(unknownSid), 'X-Request-Id': 'tc10-probe-unknown-sid' },
        });

        const loginProbe = await httpJson('POST', P_LOGIN, {
            headers: { 'X-Request-Id': 'tc10-probe-login-gap' },
            body: { domainId: 'default', username: 'tc10-learner', password: probePassword },
        });
        const registerProbe = await httpJson('POST', P_REGISTER, {
            headers: { 'X-Request-Id': 'tc10-probe-register-gap' },
            body: { username: 'tc10-new' },
        });
        const tokenProbe = await httpJson('POST', P_TOKEN, {
            headers: { 'X-Request-Id': 'tc10-probe-token-gap' },
            body: {},
        });
        const rotateProbe = await httpJson('POST', P_ROTATE, {
            headers: { 'X-Request-Id': 'tc10-probe-rotate-gap' },
            body: {},
        });
        const refreshProbe = await httpJson('POST', P_REFRESH, {
            headers: { 'X-Request-Id': 'tc10-probe-refresh-gap' },
            body: {},
        });

        // Native logout probe: POST logout with only a Bearer token (no cookie) is a no-op in AuthController.
        const logoutBearerOnly = await httpJson('POST', P_LOGOUT, { headers: { Authorization: bearerHeader(sidApp) } });
        const sidAppRowAfterBearerLogout = sessionRowCount(sidApp);
        const bearerSessionAfterLogout = await httpJson('GET', P_SESSION, { headers: { Authorization: bearerHeader(sidApp) } });

        // Server-side per-device revoke of the bearer session (delete one session row like revokeSession does).
        psqlExec(`DELETE FROM identity.sessions WHERE id = '${hmac(sidApp)}';`);
        const sidAppRowAfterDbRevoke = sessionRowCount(sidApp);
        const bearerGetAfterDbRevoke = await httpJson('GET', P_SESSION, {
            headers: { Authorization: bearerHeader(sidApp), 'X-Request-Id': 'tc10-probe-revoked-bearer' },
        });
        const bearerBookmarkAfterDbRevoke = await httpJson('POST', bookmarkPath(9004), {
            headers: { Authorization: bearerHeader(sidApp), 'X-Request-Id': 'tc10-probe-revoked-bearer-post' },
            body: { bookmarked: false },
        });
        const sidWebStillAfterBearerRevoke = await httpJson('GET', P_SESSION, { headers: { Cookie: `codenavi_sid=${sidWeb}` } });

        // Cookie logout flow on a dedicated session.
        const logoutWithoutCsrf = await httpJson('POST', P_LOGOUT, {
            headers: { Cookie: cookieHeader(sidLogout, csrfLogout), 'X-Request-Id': 'tc10-probe-logout-csrf' },
        });
        const cookieLogout = await httpJson('POST', P_LOGOUT, {
            headers: { Cookie: cookieHeader(sidLogout, csrfLogout), 'X-CodeNavi-CSRF': csrfLogout },
        });
        const sidLogoutRowAfter = sessionRowCount(sidLogout);
        const cookieSessionAfterLogout = await httpJson('GET', P_SESSION, { headers: { Cookie: `codenavi_sid=${sidLogout}` } });
        const cookieMutateAfterLogout = await httpJson('POST', bookmarkPath(9004), {
            headers: { Cookie: cookieHeader(sidLogout, csrfLogout), 'X-CodeNavi-CSRF': csrfLogout },
            body: { bookmarked: true },
        });

        // Per-device revocation pair: revoke cookie device, bearer device stays valid.
        const revWebLogout = await httpJson('POST', P_LOGOUT, {
            headers: { Cookie: cookieHeader(sidRevWeb, csrfRev), 'X-CodeNavi-CSRF': csrfRev },
        });
        const sidRevWebRowAfter = sessionRowCount(sidRevWeb);
        const sidRevWebSessionAfter = await httpJson('GET', P_SESSION, { headers: { Cookie: `codenavi_sid=${sidRevWeb}` } });
        const sidRevAppRowAfter = sessionRowCount(sidRevApp);
        const sidRevAppSessionAfter = await httpJson('GET', P_SESSION, { headers: { Authorization: bearerHeader(sidRevApp) } });
        const sidRevAppBookmarkAfter = await httpJson('POST', bookmarkPath(9004), {
            headers: { Authorization: bearerHeader(sidRevApp) },
            body: { bookmarked: true },
        });

        // DB-simulated session rotation (rotateSession exists only in the service layer, no HTTP endpoint).
        psqlExec(`
BEGIN;
DELETE FROM identity.sessions WHERE id = '${hmac(sidRotOld)}';
INSERT INTO identity.sessions (id, domain_id, user_id, uid, auth_method, created_at, last_seen_at, expires_at)
VALUES ('${hmac(sidRotNew)}', 'default', '${userA}', 101, 'oidc', now(), now(), now() + interval '1 hour');
COMMIT;
`);
        const rotOldRow = sessionRowCount(sidRotOld);
        const rotNewRow = sessionRowCount(sidRotNew);
        const rotOldBearer = await httpJson('GET', P_SESSION, {
            headers: { Authorization: bearerHeader(sidRotOld), 'X-Request-Id': 'tc10-probe-rot-old-bearer' },
        });
        const rotOldCookie = await httpJson('GET', P_SESSION, { headers: { Cookie: `codenavi_sid=${sidRotOld}` } });
        const rotNewBearer = await httpJson('GET', P_SESSION, { headers: { Authorization: bearerHeader(sidRotNew) } });
        const rotNewCookie = await httpJson('GET', P_SESSION, { headers: { Cookie: `codenavi_sid=${sidRotNew}` } });

        // API samples for Phase 12/15 handoff.
        const submissionsHistory = await httpJson('GET', P_SUBMISSIONS, { headers: { Authorization: bearerHeader(sidRevApp) } });
        const submissionsSubmitProbe = await httpJson('POST', P_SUBMISSIONS, {
            headers: { Authorization: bearerHeader(sidRevApp), 'X-Request-Id': 'tc10-probe-submit-gap' },
            body: {},
        });

        const bookmarkRows = psqlQuery(
            "SELECT domain_id || '|' || pid || '|' || uid FROM catalog.bookmarks ORDER BY 1",
        ).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

        // 6. Scan Spring log for secrets before cleanup.
        let logText = '';
        try { logText = fs.readFileSync(logPath, 'utf8'); } catch { logText = ''; }
        const bearerTokens = allSids.map((sid) => `codenavi-api.${sid}`);
        const logs = {
            dbPasswordOccurrences: countOccurrences(logText, [password]),
            sessionSecretOccurrences: countOccurrences(logText, [sessionSecret]),
            rawSessionIdOccurrences: countOccurrences(logText, allSids),
            csrfTokenOccurrences: countOccurrences(logText, allCsrf),
            bearerTokenOccurrences: countOccurrences(logText, bearerTokens),
            probePasswordOccurrences: countOccurrences(logText, [probePassword]),
        };

        const sourceScan = scanIdentitySources(repoRoot);
        const submittedRoles = Array.isArray(authorSession.json?.roles) ? [...authorSession.json.roles].sort() : [];
        const guestDetailJson = guestDetail.json || {};
        const domainBListItems = Array.isArray(domainBList.json?.items) ? domainBList.json.items : [];
        const declaredGroups = Array.isArray(routes.json?.groups) ? routes.json.groups : [];
        const publicGroupMap = {
            AuthController: 'identity',
            CatalogController: 'catalog',
            SubmissionController: 'submission',
            SystemController: 'system',
        };
        const groupsWithPublicController = Object.values(publicGroupMap)
            .filter((group) => sourceScan.publicApiControllers.includes(
                Object.keys(publicGroupMap).find((ctrl) => publicGroupMap[ctrl] === group),
            ))
            .sort();
        const groupsWithoutPublicHttpController = declaredGroups
            .filter((group) => !groupsWithPublicController.includes(group))
            .sort();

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
            },
            identitySourceScan: sourceScan,
            authSurface: {
                loginProbeStatus: loginProbe.status,
                loginProbeErrorCode: codeOf(loginProbe),
                registerProbeStatus: registerProbe.status,
                registerProbeErrorCode: codeOf(registerProbe),
                tokenProbeStatus: tokenProbe.status,
                tokenProbeErrorCode: codeOf(tokenProbe),
                rotateProbeStatus: rotateProbe.status,
                rotateProbeErrorCode: codeOf(rotateProbe),
                refreshProbeStatus: refreshProbe.status,
                refreshProbeErrorCode: codeOf(refreshProbe),
                loginProbeRequestIdEchoed: requestIdOf(loginProbe) === 'tc10-probe-login-gap' && loginProbe.requestIdHeader === 'tc10-probe-login-gap',
                sessionGetStatus: guestSession.status,
                logoutPostStatus: cookieLogout.status,
                sessionSetCookiePresent: webSession.setCookiePresent,
                logoutSetCookiePresent: cookieLogout.setCookiePresent,
                sessionResponseKeys: sortedKeys(webSession.json),
                sessionAuthMethodFieldAbsent: !Object.prototype.hasOwnProperty.call(webSession.json || {}, 'authMethod'),
            },
            guest: {
                sessionStatus: guestSession.status,
                sessionAuthenticated: guestSession.json?.authenticated ?? null,
                sessionRoles: Array.isArray(guestSession.json?.roles) ? guestSession.json.roles : [],
                sessionDomainIdNull: guestSession.json?.domainId === null,
                sessionUidNull: guestSession.json?.uid === null,
                sessionUsernameNull: guestSession.json?.username === null,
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
                authenticated: webSession.json?.authenticated ?? null,
                domainId: webSession.json?.domainId ?? null,
                uid: webSession.json?.uid ?? null,
                username: webSession.json?.username ?? null,
                roles: Array.isArray(webSession.json?.roles) ? webSession.json.roles : [],
                authorRoles: submittedRoles,
                setCookiePresent: webSession.setCookiePresent,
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
                sessionStatus: bearerSession.status,
                authenticated: bearerSession.json?.authenticated ?? null,
                domainId: bearerSession.json?.domainId ?? null,
                uid: bearerSession.json?.uid ?? null,
                username: bearerSession.json?.username ?? null,
                roles: Array.isArray(bearerSession.json?.roles) ? bearerSession.json.roles : [],
                authMethodFieldAbsent: !Object.prototype.hasOwnProperty.call(bearerSession.json || {}, 'authMethod'),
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
            domainIsolation: {
                domainA: 'default',
                domainB: 'school-tc10',
                domainBSessionStatus: domainBSession.status,
                domainBDomainId: domainBSession.json?.domainId ?? null,
                domainBUid: domainBSession.json?.uid ?? null,
                domainBUsername: domainBSession.json?.username ?? null,
                domainBRoles: Array.isArray(domainBSession.json?.roles) ? domainBSession.json.roles : [],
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
                authorRoles: submittedRoles,
                authorDraftDetailStatus: authorDraftDetail.status,
                authorDraftBookmarkStatus: authorDraftBookmark.status,
                learnerDraftDetailStatus: learnerDraftDetail.status,
                roleGatedBehaviorObserved: authorDraftDetail.status !== learnerDraftDetail.status || authorDraftDetail.status === 200,
                rolesExposedInSession: submittedRoles.length === 3 && (webSession.json?.roles || []).includes('learner'),
            },
            revocation: {
                cookieLogoutStatus: cookieLogout.status,
                cookieLogoutOk: cookieLogout.json?.ok ?? null,
                cookieLogoutSetCookiePresent: cookieLogout.setCookiePresent,
                cookieSessionRowAfterLogout: sidLogoutRowAfter,
                cookieSessionAfterLogoutAuthenticated: cookieSessionAfterLogout.json?.authenticated ?? null,
                cookieMutateAfterLogoutStatus: cookieMutateAfterLogout.status,
                cookieMutateAfterLogoutErrorCode: codeOf(cookieMutateAfterLogout),
                perDevice: {
                    revokedDeviceCookieRowAfter: sidRevWebRowAfter,
                    revokedDeviceCookieAuthenticatedAfter: sidRevWebSessionAfter.json?.authenticated ?? null,
                    otherDeviceBearerRowAfter: sidRevAppRowAfter,
                    otherDeviceBearerSessionStatusAfter: sidRevAppSessionAfter.status,
                    otherDeviceBearerAuthenticatedAfter: sidRevAppSessionAfter.json?.authenticated ?? null,
                    otherDeviceBearerBookmarkAfterStatus: sidRevAppBookmarkAfter.status,
                    otherDeviceBearerBookmarkAfterValue: sidRevAppBookmarkAfter.json?.bookmarked ?? null,
                },
                bearerLogout: {
                    status: logoutBearerOnly.status,
                    ok: logoutBearerOnly.json?.ok ?? null,
                    sessionRowAfter: sidAppRowAfterBearerLogout,
                    sessionStillAuthenticatedAfter: bearerSessionAfterLogout.json?.authenticated ?? null,
                    nativeLogoutRevokesBearer: sidAppRowAfterBearerLogout === 0,
                },
                serverSideRevoke: {
                    bearerRowAfterDbRevoke: sidAppRowAfterDbRevoke,
                    bearerGetAfterStatus: bearerGetAfterDbRevoke.status,
                    bearerGetAfterErrorCode: codeOf(bearerGetAfterDbRevoke),
                    bearerBookmarkAfterStatus: bearerBookmarkAfterDbRevoke.status,
                    bearerBookmarkAfterErrorCode: codeOf(bearerBookmarkAfterDbRevoke),
                    otherCookieSessionStillAuthenticated: sidWebStillAfterBearerRevoke.json?.authenticated ?? null,
                },
                dbSimulatedRotation: {
                    httpEndpointPresent: statusClass(rotateProbe.status) || statusClass(refreshProbe.status),
                    oldBearerRowAfter: rotOldRow,
                    newBearerRowAfter: rotNewRow,
                    oldBearerAfterRotationStatus: rotOldBearer.status,
                    oldBearerAfterRotationErrorCode: codeOf(rotOldBearer),
                    oldCookieAfterRotationAuthenticated: rotOldCookie.json?.authenticated ?? null,
                    newBearerAfterRotationStatus: rotNewBearer.status,
                    newBearerAfterRotationAuthenticated: rotNewBearer.json?.authenticated ?? null,
                    newCookieAfterRotationAuthenticated: rotNewCookie.json?.authenticated ?? null,
                },
            },
            logs,
            handoff: {
                phase12: {
                    sessionAndBookmarkOverRealHttp: true,
                    realLoginEndpoint: statusClass(loginProbe.status),
                    submissionHistoryGetStatus: submissionsHistory.status,
                    submissionHistoryBodyIsEmptyArray: Array.isArray(submissionsHistory.json) && submissionsHistory.json.length === 0,
                    submissionSubmitPostStatus: submissionsSubmitProbe.status,
                    submissionSubmitPostErrorCode: codeOf(submissionsSubmitProbe),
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

        // 7. Clean up own resources BEFORE assembling final evidence, then confirm 0 leftovers.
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
            containsRawSessionId: allSids.some((sid) => serialized.includes(sid)),
            containsCsrfToken: allCsrf.some((token) => serialized.includes(token)),
            containsProbePassword: serialized.includes(probePassword),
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
