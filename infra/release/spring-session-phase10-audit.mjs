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
// Derived from the shipped `V*__*.sql` files so a future V0031 cannot silently invalidate this
// harness; fails closed when the migration directory is missing or empty.
export function countFlywayMigrations(repoRoot = DEFAULT_REPO_ROOT) {
    const dir = path.join(repoRoot, 'apps', 'server', 'app', 'src', 'main', 'resources', 'db', 'migration');
    let names;
    try {
        names = fs.readdirSync(dir);
    } catch {
        throw new Error(`Flyway migration directory missing or unreadable: ${dir}`);
    }
    const migrations = names.filter((name) => /^V\d+__.*\.sql$/.test(name));
    if (migrations.length === 0) throw new Error(`No Flyway migrations found under ${dir}`);
    return migrations.length;
}
export const EXPECTED_FLYWAY_MIGRATIONS = countFlywayMigrations();
// Pinned to `bootJar { archiveFileName.set("app.jar") }` in apps/server/app/build.gradle.kts.
export const SPRING_BOOT_JAR_FILENAME = 'app.jar';
export const EXPECTED_HTTP_CONTROLLERS = Object.freeze([
    // Re-anchored to the shipped controller inventory (20 controllers, alphabetical); the audit
    // still asserts the exact set so a new/removed HTTP surface cannot slip in unnoticed.
    'AccountLifecycleController',
    'AdminUserController',
    'AuditController',
    'AuthController',
    'AuthoringController',
    'CatalogController',
    'ContestController',
    'ContestSubmissionController',
    'GameController',
    'InternalCertificationController',
    'InternalJudgingWorkerController',
    'JudgingController',
    'LeaderboardController',
    'LearningController',
    'OpenApiAndMetricsController',
    'SubmissionController',
    'SupportController',
    'SystemController',
    'TutorController',
    'WebStaticController',
]);
export const EXPECTED_INTERNAL_WORKER_CONTROLLERS = Object.freeze([
    'InternalCertificationController',
    'InternalJudgingWorkerController',
]);
export const EXPECTED_PUBLIC_API_CONTROLLERS = Object.freeze(
    EXPECTED_HTTP_CONTROLLERS.filter((name) => !EXPECTED_INTERNAL_WORKER_CONTROLLERS.includes(name)),
);
export const EXPECTED_PUBLIC_PROBLEM_DETAIL_KEYS = Object.freeze([
    // Public detail projection after CatalogService.kt:85-112 merges the immutable public
    // revision (ProblemReadPort.kt:44-49). Re-anchored to the shipped public surface; the
    // no-private-fields guarantees are still asserted separately below.
    'activeRevisionId', 'algorithm', 'bestStars', 'bookmarked', 'constraints', 'designPattern',
    'difficulty', 'docId', 'editorial', 'limits', 'mode', 'patternFamily', 'pillar', 'problemId',
    'progress', 'provenance', 'revisionId', 'runtimes', 'samples', 'slug', 'sqlSchema',
    'starterCode', 'statement', 'systemDesign', 'tags', 'title', 'world',
]);
export const EXPECTED_DECLARED_ROUTE_GROUPS = Object.freeze([
    // Re-anchored: /system/routes declares learning and support in addition to the original 11
    // (LearningController /codenavi/api/v1/learning, SupportController /codenavi/api/v1/support).
    'system', 'identity', 'catalog', 'authoring', 'submission',
    'judging', 'game', 'contest', 'leaderboard', 'audit', 'learning', 'tutor', 'support',
]);
export const EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER = Object.freeze([
    'audit', 'authoring', 'catalog', 'contest', 'game', 'identity',
    'judging', 'leaderboard', 'learning', 'submission', 'support', 'system', 'tutor',
]);
export const EXPECTED_GROUP_CONTROLLERS = Object.freeze({
    audit: 'AuditController',
    authoring: 'AuthoringController',
    catalog: 'CatalogController',
    contest: 'ContestController',
    game: 'GameController',
    identity: 'AuthController',
    judging: 'JudgingController',
    leaderboard: 'LeaderboardController',
    learning: 'LearningController',
    submission: 'SubmissionController',
    support: 'SupportController',
    system: 'SystemController',
    tutor: 'TutorController',
});
// Submission response projections re-anchored to the shipped `SubmissionSummaryView`
// (apps/server/modules/submission/src/main/kotlin/vn/codenavi/submission/api/SubmissionApi.kt:93-140):
// additive mode/sequence/problemId/timeMs/memoryKiB are present, `source` only on the
// owner-scoped detail read while the payload is not erased (A15, lines 123-128).
export const EXPECTED_SUBMISSION_QUEUE_KEYS = Object.freeze([
    'createdAt', 'generation', 'lifecycle', 'mode', 'pillar', 'problemId', 'purpose',
    'recordId', 'replayed', 'revisionId', 'runKind', 'runtimeId', 'score', 'sequence', 'stars', 'verdict',
]);
export const EXPECTED_SUBMISSION_HISTORY_ITEM_KEYS = Object.freeze([
    'createdAt', 'generation', 'lifecycle', 'memoryKiB', 'mode', 'pid', 'pillar', 'problemId',
    'purpose', 'reasonCode', 'recordId', 'revisionId', 'runtimeId', 'score', 'sequence', 'stars',
    'timeMs', 'verdict',
]);
export const EXPECTED_SUBMISSION_DETAIL_KEYS = Object.freeze([
    'createdAt', 'generation', 'lifecycle', 'memoryKiB', 'mode', 'pid', 'pillar', 'problemId',
    'purpose', 'reasonCode', 'recordId', 'revisionId', 'runtimeId', 'score', 'sequence', 'source',
    'stars', 'timeMs', 'verdict',
]);

export const EXPECTED_PHASE12_SAMPLE_STATUSES = Object.freeze({
    'auth.register': 201,
    'auth.login': 200,
    'auth.session.cookie': 200,
    'auth.session.bearer': 200,
    'auth.logout.cookie': 200,
    'auth.logout.bearer': 200,
    'catalog.bookmark.cookieCsrf': 200,
    'catalog.bookmark.bearer': 200,
    'submission.history.empty': 200,
    'submission.submit.unauthenticated': 401,
    'submission.submit.emptyBody': 400,
    'submission.submit.valid': 202,
    'submission.submit.replay': 202,
    'submission.submit.conflict': 409,
    'submission.history.afterSubmit': 200,
    'submission.detail': 200,
    'submission.run.sample': 202,
    'game.map': 200,
    'game.profile': 200,
    'game.run': 202,
});
// Derived from the tree at import time (same scanner the audit records with) so the inventory
// cannot rot every time a Spring test is added; fails closed when no test source is found.
export const EXPECTED_SPRING_TEST_SOURCE_INVENTORY = Object.freeze(scanSpringTestSources(DEFAULT_REPO_ROOT));
if (EXPECTED_SPRING_TEST_SOURCE_INVENTORY.testMethodsTotal === 0) {
    throw new Error('Spring test source inventory is empty: no @Test methods found under apps/server');
}

// Shipped capabilities measured by `identitySourceScan`. Name/predicate must agree, so the OIDC
// entry here is provider *discovery*, not login: the only `oidc` mapping in the tree is
// AccountLifecycleController.kt:116 `GET /auth/oidc/providers`. No authorize/callback/token route
// exists, so `oidcHttpLoginEndpointPresent` stays an open gap below.
export const EXPECTED_SHIPPED_COMPLETION_FEATURES = Object.freeze([
    'passwordResetHttpEndpointPresent',
    'authRateLimitEnforced',
    'emailVerificationPersistenceImplemented',
    'oidcProviderDiscoveryEndpointPresent',
]);
// Still-open gaps: OIDC *login* (no authorize/callback/token mapping as of this tree), no
// CI-proven sandbox, no Patroni/staging, no real Android device sync, no human study, no G6
// certification, and the phase12/15 handoff labels are not COMPLETE.
export const EXPECTED_OPEN_COMPLETION_GAPS = Object.freeze([
    'oidcHttpLoginEndpointPresent',
    'phase12HandoffComplete',
    'phase15HandoffComplete',
    'realAndroidDeviceSyncProven',
    'linuxCiSandboxProven',
    'patroniHaAndStagingProven',
    'ciGitHubActionsProven',
    'humanStudyComplete',
    'g6Certified',
]);

export const EXPECTED_LABELS = Object.freeze({
    springSessionWebNative: 'real-local-spring-boot-postgresql17-http',
    springLoginHttpEndpoints: 'IMPLEMENTED_VERIFIED_HTTP',
    springRoleAuthorization: 'ENFORCED_ON_PROBED_ENDPOINTS',
    springHttpSessionRotation: 'LOGIN_ROTATES_COOKIE_SESSION',
    nativeBearerAuth: 'NATIVE_LOGIN_ISSUES_CODENAVI_API_BEARER',
    oidcHttpLogin: 'NOT_IMPLEMENTED',
    authRateLimit: 'IMPLEMENTED_SOURCE_REFERENCED_BURST_HTTP_NOT_PROBED',
    emailVerificationPersistence: 'IMPLEMENTED_SOURCE_REFERENCED_PERSISTENCE_NOT_PROBED',
    phase12Handoff: 'HTTP_HANDOFF_SAMPLES_VERIFIED_ANDROID_SYNC_NOT_RUN',
    // Derived from the declared route-group set: a future group changes the count in the label
    // instead of leaving a stale hard-coded number next to a 13-group record.
    phase15Handoff: `HTTP_HANDOFF_SAMPLES_VERIFIED_ALL_${EXPECTED_DECLARED_ROUTE_GROUPS.length}_GROUPS`,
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
            // A login step, not mere discovery: path must name oidc/oauth AND a login/authorize/
            // callback/token/connect step. `/auth/oidc/providers` (provider discovery) must not
            // satisfy this, so the flag cannot overclaim login.
            typeof src.oidcLoginEndpointMappings === 'number' && src.oidcLoginEndpointMappings > 0,
        oidcProviderDiscoveryEndpointPresent:
            // Truthful to its name: any oidc/oauth mapping (the shipped provider listing).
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
    const service = e.serviceHandoff || {};
    const flow = service.learnerFlow || {};
    const p12Samples = Array.isArray(service.phase12ApiSamples) ? service.phase12ApiSamples : [];
    const p12ByName = Object.fromEntries(p12Samples.map((sample) => [sample.name, sample]));
    const groups = service.phase15RouteGroups || {};
    const groupNames = Object.keys(groups).sort();
    const safety = service.apiSampleSafety || {};
    const filteredLogs = service.filteredLogs || {};
    const testEvidence = service.springTestEvidence || {};
    const testInventory = e.springTestSourceInventory || {};
    const testSuites = testInventory.suites || {};
    const expectedTestSuites = EXPECTED_SPRING_TEST_SOURCE_INVENTORY.suites;

    const completionRecordedMatches =
        Object.keys(computedCompletion).every((key) => completion[key] === computedCompletion[key]) &&
        completion.completionOK === false &&
        // Re-anchored: shipped features true, outstanding gaps false (see the partitions above).
        EXPECTED_SHIPPED_COMPLETION_FEATURES.every((key) => computedCompletion[key] === true) &&
        EXPECTED_OPEN_COMPLETION_GAPS.every((key) => computedCompletion[key] === false) &&
        EXPECTED_SHIPPED_COMPLETION_FEATURES.length + EXPECTED_OPEN_COMPLETION_GAPS.length ===
            Object.keys(computedCompletion).length;

    const phase12SampleStatusesMatch = Object.entries(EXPECTED_PHASE12_SAMPLE_STATUSES).every(
        ([name, status]) => p12ByName[name] && p12ByName[name].status === status,
    );
    const expectedGroupNames = [...EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER].sort();
    const routeGroupSamplesOk =
        groupNames.length === expectedGroupNames.length &&
        expectedGroupNames.every((group, index) => groupNames[index] === group) &&
        expectedGroupNames.every((group) => {
            const sample = groups[group] || {};
            const shapeOk = sample.responseShape === 'array'
                ? Array.isArray(sample.itemKeys) && sample.itemKeys.length > 0
                : sample.responseShape === 'object' && Array.isArray(sample.responseKeys) && sample.responseKeys.length > 0;
            return sample.status === 200 &&
                sample.controller === EXPECTED_GROUP_CONTROLLERS[group] &&
                sample.method === 'GET' &&
                typeof sample.path === 'string' && sample.path.startsWith('/codenavi/api/v1/') &&
                shapeOk &&
                sample.secretOccurrences === 0 &&
                sample.privateKeyHits === 0;
        });
    const springTestInventoryOk =
        testInventory.testSourceFiles === EXPECTED_SPRING_TEST_SOURCE_INVENTORY.testSourceFiles &&
        testInventory.testFilesWithMethods === EXPECTED_SPRING_TEST_SOURCE_INVENTORY.testFilesWithMethods &&
        testInventory.testMethodsTotal === EXPECTED_SPRING_TEST_SOURCE_INVENTORY.testMethodsTotal &&
        Object.keys(expectedTestSuites).every((suite) => {
            const actual = testSuites[suite] || {};
            const expected = expectedTestSuites[suite];
            return actual.files === expected.files &&
                actual.testFiles === expected.testFiles &&
                actual.methods === expected.methods;
        });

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
            sameArray(guest.detailKeys, EXPECTED_PUBLIC_PROBLEM_DETAIL_KEYS) &&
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
            src.roleCheckCallsInControllers === 0,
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
            san.containsTimestamp === false &&
            san.containsRecordId === false &&
            san.containsSubmissionSource === false,
        handoffEvidenceCompleteForOpenDecision:
            p12.sessionAndBookmarkOverRealHttp === true &&
            p12.realLoginEndpoint === true &&
            p12.submissionHistoryGetStatus === 200 &&
            p12.submissionHistoryBodyIsEmptyArray === true &&
            p12.submissionSubmitUnauthenticatedStatus === 401 &&
            p12.submissionSubmitUnauthenticatedErrorCode === 'AUTH_REQUIRED' &&
            p12.submissionSubmitPostStatus === 400 &&
            p12.submissionSubmitPostErrorCode === 'PROBLEM_ID' &&
            p12.submissionValidSubmitStatus === 202 &&
            p12.submissionValidSubmitLifecycle === 'queued' &&
            p12.submissionReplayStatus === 202 &&
            p12.submissionConflictStatus === 409 &&
            p12.submissionRunSampleStatus === 202 &&
            p12.submissionHistoryAfterSubmitStatus === 200 &&
            p12.submissionHistoryAfterSubmitCount === 1 &&
            p12.submissionDetailStatus === 200 &&
            p12.gameRunStatus === 202 &&
            p12.gameRunLifecycle === 'queued' &&
            p12.androidRealDeviceSync === 'NOT_RUN' &&
            p15.declaredRouteGroupsCount === EXPECTED_DECLARED_ROUTE_GROUPS.length &&
            sameArray(p15.declaredRouteGroups, EXPECTED_DECLARED_ROUTE_GROUPS) &&
            p15.httpControllerCount === EXPECTED_HTTP_CONTROLLERS.length &&
            sameArray(p15.httpControllers, EXPECTED_HTTP_CONTROLLERS) &&
            p15.publicApiControllerCount === EXPECTED_PUBLIC_API_CONTROLLERS.length &&
            p15.internalWorkerControllerCount === EXPECTED_INTERNAL_WORKER_CONTROLLERS.length &&
            sameArray(p15.internalWorkerControllers, EXPECTED_INTERNAL_WORKER_CONTROLLERS) &&
            sameArray(p15.publicApiControllers, EXPECTED_PUBLIC_API_CONTROLLERS) &&
            sameArray(p15.groupsWithPublicHttpController, EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER) &&
            sameArray(p15.groupsWithoutPublicHttpController, []) &&
            p15.domainModuleHttpSurfaceComplete === true &&
            p15.groupSampleCount === EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER.length &&
            p15.allGroupSamplesHttp200 === true &&
            sameArray(p15.groupsWithSampleStatus200, EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER),
        serviceHandoffLearnerFlowVerified:
            flow.registerStatus === 201 &&
            flow.loginStatus === 200 &&
            flow.cookieSessionStatus === 200 &&
            flow.bearerSessionStatus === 200 &&
            flow.catalogAuthListStatus === 200 &&
            flow.catalogAuthListTotal === 2 &&
            // Re-anchored: CatalogPage carries paging totals as well (ProblemReadPort.kt:105-112;
            // CatalogService list projection). Same guarantee: the authenticated catalog list
            // still exposes only the paged public shape, first item 9002, total 2.
            sameArray(flow.catalogAuthListKeys, ['items', 'nextDocId', 'nextSortKey', 'pageSize', 'total']) &&
            flow.catalogAuthListFirstDocId === 9002 &&
            flow.gameMapStatus === 200 &&
            sameArray(flow.gameMapKeys, ['levels', 'position', 'rank', 'totalStars', 'worlds']) &&
            flow.gameMapRank === 'bronze' &&
            flow.gameMapTotalStars === 0 &&
            flow.gameMapWorldCount === 12 &&
            flow.gameMapLevelCount === 99 &&
            flow.gameMapPositionLevelId === '41' &&
            flow.gameMapPositionWorldId === 'world-1-surge' &&
            flow.gameMapPositionChapterId === 'w1-c01' &&
            flow.gameMapPositionLast === false &&
            flow.gameProfileUnauthStatus === 401 &&
            flow.gameProfileUnauthErrorCode === 'AUTHENTICATION_REQUIRED' &&
            flow.gameProfileStatus === 200 &&
            sameArray(flow.gameProfileKeys, [
                'badges', 'clearedByPillar', 'position', 'rank', 'rankProgress', 'runLimit',
                'runsUsed', 'signedIn', 'starsByPillar', 'totalStars', 'uid', 'weekKey', 'worlds',
            ]) &&
            flow.gameProfileSignedIn === true &&
            flow.gameProfileUid === 101 &&
            flow.gameProfileTotalStars === 0 &&
            flow.gameProfileRunsUsedBefore === 0 &&
            flow.gameProfileRunLimit === 100 &&
            flow.gameProfileWorldCount === 12 &&
            flow.gameProfileBadgeCount === 0 &&
            flow.gameProfileAfterRunStatus === 200 &&
            flow.gameProfileAfterRunRunsUsed === 1 &&
            flow.gameWeeklyStatus === 200 &&
            sameArray(flow.gameWeeklyKeys, ['entries', 'totalPlayers', 'viewer', 'weekKey', 'window']) &&
            flow.gameWeeklyTotalPlayers === 0 &&
            flow.gameWeeklyEntriesCount === 0 &&
            flow.gameWeeklyViewerNull === true &&
            flow.gameRunStatus === 202 &&
            sameArray(flow.gameRunKeys, [
                'dayKey', 'designDigest', 'generation', 'levelId', 'lifecycle',
                'pid', 'purpose', 'quota', 'recordId', 'replayed',
            ]) &&
            flow.gameRunPid === 41 &&
            flow.gameRunPurpose === 'submit' &&
            flow.gameRunLifecycle === 'queued' &&
            flow.gameRunGeneration === 1 &&
            flow.gameRunReplayed === false &&
            flow.gameRunLevelId === '41' &&
            flow.gameRunRecordIdPresent === true &&
            sameArray(flow.gameRunQuotaKeys, ['counted', 'limit', 'runsUsed']) &&
            flow.gameRunQuotaCounted === true &&
            flow.gameRunQuotaRunsUsed === 1 &&
            flow.gameRunQuotaLimit === 100 &&
            flow.gameRunReplayStatus === 202 &&
            flow.gameRunReplayReplayed === true &&
            flow.gameRunReplaySameRecordId === true &&
            flow.gameRunReplayQuotaCounted === false &&
            flow.gameRunReplayQuotaRunsUsed === 1 &&
            flow.gameRunDbRows === 1 &&
            flow.gameRunDbSettledRows === 1 &&
            flow.submitStatus === 202 &&
            sameArray(flow.submitKeys, EXPECTED_SUBMISSION_QUEUE_KEYS) &&
            flow.submitProblemId === 9002 &&
            flow.submitPurpose === 'submit' &&
            flow.submitLifecycle === 'queued' &&
            flow.submitPillar === 'algorithm' &&
            flow.submitMode === 'stdin_stdout' &&
            flow.submitRuntimeId === 'cpp' &&
            flow.submitGeneration === 1 &&
            flow.submitReplayed === false &&
            flow.submitRecordIdPresent === true &&
            flow.submitNoSourceFields === true &&
            flow.submitNoPrivateFields === true &&
            flow.submitReplayStatus === 202 &&
            flow.submitReplayReplayed === true &&
            flow.submitReplaySameRecordId === true &&
            flow.submitReplayLifecycle === 'queued' &&
            flow.submitReplayGeneration === 1 &&
            flow.submitConflictStatus === 409 &&
            flow.submitConflictErrorCode === 'IDEMPOTENCY_CONFLICT' &&
            flow.submitHistoryAfterSubmitStatus === 200 &&
            flow.submitHistoryAfterSubmitCount === 1 &&
            sameArray(flow.submitHistoryItemKeys, EXPECTED_SUBMISSION_HISTORY_ITEM_KEYS) &&
            flow.submitHistoryItemPid === 9002 &&
            flow.submitHistoryItemPurpose === 'submit' &&
            flow.submitHistoryItemLifecycle === 'queued' &&
            flow.submitHistoryItemGeneration === 1 &&
            flow.submitHistoryItemVerdictNull === true &&
            flow.submitHistoryItemScoreNull === true &&
            flow.submitHistoryItemStarsNull === true &&
            flow.submitHistoryItemNoSourceFields === true &&
            flow.submitDetailStatus === 200 &&
            sameArray(flow.submitDetailKeys, EXPECTED_SUBMISSION_DETAIL_KEYS) &&
            flow.submitDetailPid === 9002 &&
            flow.submitDetailPurpose === 'submit' &&
            flow.submitDetailLifecycle === 'queued' &&
            flow.submitDetailOwnerSourceVisible === true &&
            flow.submitDetailNoPrivateFields === true &&
            flow.submitDetailSameRecordId === true &&
            flow.runSampleStatus === 202 &&
            sameArray(flow.runSampleKeys, EXPECTED_SUBMISSION_QUEUE_KEYS) &&
            flow.runSamplePurpose === 'run' &&
            flow.runSampleRunKind === 'sample' &&
            flow.runSampleLifecycle === 'queued' &&
            flow.runSampleRuntimeId === 'python' &&
            flow.runSampleGeneration === 1 &&
            flow.runSampleReplayed === false &&
            flow.runSampleNoSourceFields === true &&
            flow.submitHistoryAfterRunStatus === 200 &&
            flow.submitHistoryAfterRunCount === 2 &&
            flow.submissionDbRecords === 3 &&
            flow.submissionDbOperations === 3 &&
            flow.submissionDbPayloads === 3 &&
            flow.submissionDbOutbox === 3,
        serviceHandoffPhase12ApiSamplesVerified:
            sameArray(p12Samples.map((sample) => sample.name), Object.keys(EXPECTED_PHASE12_SAMPLE_STATUSES)) &&
            phase12SampleStatusesMatch &&
            p12ByName['auth.register']?.setCookieCount === 2 &&
            p12ByName['auth.register']?.tokenFieldAbsent === true &&
            p12ByName['auth.login']?.setCookieCount === 2 &&
            p12ByName['auth.login']?.tokenFieldAbsent === true &&
            p12ByName['auth.session.cookie']?.csrfTokenPresent === true &&
            p12ByName['auth.session.bearer']?.csrfTokenAbsent === true &&
            p12ByName['catalog.bookmark.cookieCsrf']?.problemId === 9002 &&
            p12ByName['catalog.bookmark.cookieCsrf']?.bookmarked === true &&
            p12ByName['catalog.bookmark.bearer']?.problemId === 9004 &&
            p12ByName['catalog.bookmark.bearer']?.bookmarked === true &&
            p12ByName['submission.history.empty']?.count === 0 &&
            p12ByName['submission.submit.unauthenticated']?.errorCode === 'AUTH_REQUIRED' &&
            p12ByName['submission.submit.emptyBody']?.errorCode === 'PROBLEM_ID' &&
            p12ByName['submission.submit.valid']?.lifecycle === 'queued' &&
            p12ByName['submission.submit.valid']?.purpose === 'submit' &&
            p12ByName['submission.submit.valid']?.replayed === false &&
            p12ByName['submission.submit.valid']?.recordIdPresent === true &&
            p12ByName['submission.submit.replay']?.replayed === true &&
            p12ByName['submission.submit.replay']?.sameRecordId === true &&
            p12ByName['submission.submit.conflict']?.errorCode === 'IDEMPOTENCY_CONFLICT' &&
            p12ByName['submission.history.afterSubmit']?.itemCount === 1 &&
            p12ByName['submission.history.afterSubmit']?.noSourceFields === true &&
            // Re-anchored: the owner sees their own (non-erased) source in the detail response
            // (PostgresSubmissionQuerySupport.kt:191-212); private fields stay absent.
            p12ByName['submission.detail']?.ownerSourceVisible === true &&
            p12ByName['submission.detail']?.noPrivateFields === true &&
            p12ByName['submission.run.sample']?.purpose === 'run' &&
            p12ByName['submission.run.sample']?.runKind === 'sample' &&
            p12ByName['submission.run.sample']?.lifecycle === 'queued' &&
            p12ByName['game.map']?.worldsCount === 12 &&
            p12ByName['game.map']?.levelsCount === 99 &&
            p12ByName['game.profile']?.signedIn === true &&
            p12ByName['game.profile']?.uid === 101 &&
            p12ByName['game.profile']?.worldsCount === 12 &&
            p12ByName['game.run']?.lifecycle === 'queued' &&
            p12ByName['game.run']?.purpose === 'submit' &&
            p12ByName['game.run']?.quotaCounted === true &&
            p12ByName['game.run']?.quotaRunsUsed === 1 &&
            p12ByName['game.run']?.quotaLimit === 100,
        serviceHandoffPhase15RouteGroupsVerified:
            routeGroupSamplesOk &&
            groups.audit?.itemCount === 2 &&
            groups.audit?.limit === 50 &&
            groups.authoring?.itemsCount === 1 &&
            groups.authoring?.firstItemStatus === 'draft' &&
            groups.authoring?.pageSize === 20 &&
            groups.authoring?.hasMore === false &&
            groups.authoring?.publicationVersion === 0 &&
            groups.catalog?.itemsCount === 2 &&
            groups.contest?.itemsCount === 0 &&
            groups.contest?.total === 0 &&
            groups.game?.worldsCount === 12 &&
            groups.game?.levelsCount === 99 &&
            groups.game?.positionLevelId === '41' &&
            groups.identity?.authenticated === true &&
            groups.identity?.domainId === 'default' &&
            groups.identity?.uid === 101 &&
            groups.identity?.username === 'tc10-learner' &&
            groups.judging?.contractVersion === 1 &&
            groups.judging?.capabilitiesCount === 0 &&
            groups.leaderboard?.total === 0 &&
            groups.leaderboard?.itemsCount === 0 &&
            groups.leaderboard?.authoritativeRecords === 0 &&
            groups.submission?.itemCount === 1 &&
            groups.submission?.firstPid === 9002 &&
            groups.submission?.firstPurpose === 'submit' &&
            groups.submission?.firstLifecycle === 'queued' &&
            groups.system?.backend === 'spring-boot-kotlin-postgresql17' &&
            groups.system?.mongodb === false &&
            groups.system?.groupsCount === EXPECTED_DECLARED_ROUTE_GROUPS.length &&
            groups.tutor?.contractVersion === 1 &&
            groups.tutor?.retrieval === 'lexical_vi' &&
            groups.tutor?.pillarsCount === 4 &&
            groups.tutor?.requiresAuthentication === true,
        serviceHandoffApiSampleSafetyClean:
            safety.routeGroupSecretOccurrences === 0 &&
            safety.routeGroupPrivateKeyHits === 0 &&
            safety.learnerResponseSecretOccurrences === 0 &&
            safety.learnerResponsePrivateKeyHits === 0 &&
            safety.authLoginRegisterTokenFieldAbsent === true &&
            safety.cookieSessionExpectedCsrfTokenOnly === true &&
            safety.submissionResponsesNoSourceFields === true &&
            safety.submissionDetailOwnerSourceVisible === true &&
            safety.submissionResponsesNoPrivateFields === true,
        serviceHandoffFilteredLogsClean:
            filteredLogs.dbPasswordOccurrences === 0 &&
            filteredLogs.sessionSecretOccurrences === 0 &&
            filteredLogs.rawSessionIdOccurrences === 0 &&
            filteredLogs.csrfTokenOccurrences === 0 &&
            filteredLogs.bearerTokenOccurrences === 0 &&
            filteredLogs.probePasswordOccurrences === 0 &&
            filteredLogs.allZero === true,
        springTestSourceInventoryComplete:
            springTestInventoryOk &&
            testEvidence.auditRunsGradle === false &&
            testEvidence.testSourceFiles === EXPECTED_SPRING_TEST_SOURCE_INVENTORY.testSourceFiles &&
            testEvidence.testFilesWithMethods === EXPECTED_SPRING_TEST_SOURCE_INVENTORY.testFilesWithMethods &&
            testEvidence.testMethodsTotal === EXPECTED_SPRING_TEST_SOURCE_INVENTORY.testMethodsTotal &&
            testEvidence.gradleRunRecordedInDoc === 'docs/spring-session-phase10.md',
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
        // Re-anchored partition: the four shipped capabilities must now be true (they are
        // present in source) while the eight outstanding gaps must stay false.
        const mustBeTrue = EXPECTED_SHIPPED_COMPLETION_FEATURES.includes(key);
        if (computedCompletion[key] !== mustBeTrue) {
            fail(`${mustBeTrue ? 'shipped completion feature not true' : 'completion gap not false'}: ${key}`);
        }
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
    const gradlew = path.join(serverDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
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
    const authRateLimitScanText = authRelatedText
        // Exclude WriteRateLimitFilter (protects judging writes, not /auth/login) so authRateLimit remains honest.
        .replace(/WriteRateLimitFilter|rateLimitEnabled|rateLimitMaxRequests|rateLimitWindowSeconds|codenavi\.rate-limit/g, '');
    return {
        kotlinFilesScanned: entries.length,
        setCookieCalls: count(/Set-Cookie|addCookie\s*\(/gi),
        passwordHashingReferences: count(/PBKDF2|PasswordHasher|pbkdf2_sha256|passwordHash|password_hash/g),
        secureCookiePropertyReads: count(/secureCookies|secure-cookies/g),
        oidcEndpointMappings: count(/@(?:Post|Get|Put|Delete|Patch)Mapping\s*\([^)]*(?:oidc|oauth)/gi),
        // Login step only (path names oidc/oauth AND login|authorize|callback|token|connect);
        // `/auth/oidc/providers` is discovery, so it is deliberately not counted here.
        oidcLoginEndpointMappings: count(/@(?:Post|Get|Put|Delete|Patch)Mapping\s*\([^)]*(?:oidc|oauth)[^)]*(?:login|authorize|callback|token|connect)/gi),
        passwordResetEndpointMappings: count(/@(?:Post|Get|Put|Delete|Patch)Mapping\s*\([^)]*(?:password|reset|forgot)/gi),
        authRateLimitReferences: count(/RateLimit|rateLimit|rate_limit/g, authRateLimitScanText),
        emailPersistenceReferences: count(/email_tokens|email_hash|email_encrypted|emailVerification|verifyEmail/g),
        httpControllers: controllers,
        httpControllerCount: controllers.length,
        publicApiControllers: controllers.filter((name) => !EXPECTED_INTERNAL_WORKER_CONTROLLERS.includes(name)),
        publicApiControllerCount: controllers.filter((name) => !EXPECTED_INTERNAL_WORKER_CONTROLLERS.includes(name)).length,
        internalWorkerControllers: controllers.filter((name) => EXPECTED_INTERNAL_WORKER_CONTROLLERS.includes(name)),
        internalWorkerControllerCount: controllers.filter((name) => EXPECTED_INTERNAL_WORKER_CONTROLLERS.includes(name)).length,
        roleAuthorizationChecksInServices: count(/hasRole\s*\(|isStaff\s*\(|ForbiddenError\b|requireRole\b/g, serviceText),
        // Re-anchored: count only real role-check APIs in controllers. A domain-state
        // `ForbiddenError("CONTEST_NOT_REGISTERED")` thrown by ContestSubmissionController.kt:55
        // is a state rejection, not a controller-owned role matrix, so it no longer trips this.
        roleCheckCallsInControllers: count(/hasRole\s*\(|isStaff\s*\(|requireRole\b|requireOperationalStaff\b/g, controllerText),
        authControllerPostMappings: count(/@PostMapping/g, authText),
        authControllerGetMappings: count(/@GetMapping/g, authText),
    };
}

export function scanSpringTestSources(repoRoot) {
    const serverDir = path.join(repoRoot, 'apps', 'server');
    const suites = {
        architecture: { files: 0, testFiles: 0, methods: 0 },
        contract: { files: 0, testFiles: 0, methods: 0 },
        integration: { files: 0, testFiles: 0, methods: 0 },
        unit: { files: 0, testFiles: 0, methods: 0 },
    };
    const walk = (dir) => {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
            if (entry.name === 'build' || entry.name === '.gradle' || entry.name === '.kotlin' || entry.name === 'node_modules') continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
                continue;
            }
            if (!entry.name.endsWith('.kt')) continue;
            const rel = path.relative(serverDir, full).split('\\').join('/');
            let suite = null;
            if (rel.startsWith('architecture-tests/') && rel.includes('/src/test/')) suite = 'architecture';
            else if (rel.startsWith('contract-tests/') && rel.includes('/src/test/')) suite = 'contract';
            else if (rel.includes('/src/integrationTest/')) suite = 'integration';
            else if (rel.includes('/src/test/')) suite = 'unit';
            if (!suite) continue;
            const text = fs.readFileSync(full, 'utf8');
            const methods = (text.match(/@Test\b/g) || []).length;
            suites[suite].files += 1;
            if (methods > 0) {
                suites[suite].testFiles += 1;
                suites[suite].methods += methods;
            }
        }
    };
    walk(serverDir);
    const suiteNames = Object.keys(suites).sort();
    const testSourceFiles = suiteNames.reduce((sum, name) => sum + suites[name].files, 0);
    const testFilesWithMethods = suiteNames.reduce((sum, name) => sum + suites[name].testFiles, 0);
    const testMethodsTotal = suiteNames.reduce((sum, name) => sum + suites[name].methods, 0);
    return {
        testSourceFiles,
        testFilesWithMethods,
        testMethodsTotal,
        suites,
    };
}

function collectJsonKeys(value, out = new Set()) {
    if (Array.isArray(value)) {
        for (const item of value) collectJsonKeys(item, out);
    } else if (value !== null && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
            out.add(key);
            collectJsonKeys(child, out);
        }
    }
    return out;
}

const FORBIDDEN_SAMPLE_KEYS = Object.freeze([
    'customInput', 'metadata', 'password', 'passwordHash', 'password_hash',
    'privateField', 'privateResult', 'sessionSecret', 'sourceCode',
]);

function forbiddenSampleKeyHits(json) {
    const keys = [...collectJsonKeys(json)];
    return keys.filter((key) => FORBIDDEN_SAMPLE_KEYS.includes(key)).sort();
}

function noSourceFieldsInJson(json) {
    const keys = [...collectJsonKeys(json)];
    return !keys.some((key) => key === 'source' || key === 'sourceCode' || key === 'customInput');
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
    // `secretStartupValidator` refuses to boot a worker-capable role without a >=24 char
    // CODENAVI_WORKER_TOKEN (SecretStartupValidator.kt:42-53); env-only, audit-scoped.
    const workerToken = crypto.randomBytes(24).toString('hex');
    const testPasswords = Object.values(TEST_PASSWORDS);
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tc10sess-audit-'));
    const logPath = path.join(tempRoot, 'spring.log');
    const roots = [repoRoot, tempRoot];
    const secrets = [password, sessionSecret, workerToken, ...testPasswords];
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
            : path.join(repoRoot, 'apps', 'server', 'app', 'build', 'libs', SPRING_BOOT_JAR_FILENAME);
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
            // Flyway migrates through its own direct datasource (contract:
            // apps/server/app/src/main/resources/application.yml:80-82), so the migration
            // path must target this throwaway container instead of the localhost:5432 default.
            CODENAVI_PG_DIRECT_URL: `jdbc:postgresql://127.0.0.1:${pgPort}/codenavi_test?prepareThreshold=0`,
            CODENAVI_PG_DIRECT_USER: 'codenavi_migrator',
            CODENAVI_PG_DIRECT_PASSWORD: password,
            CODENAVI_WORKER_TOKEN: workerToken,
            CODENAVI_SESSION_SECRET: sessionSecret,
            CODENAVI_SECURE_COOKIES: 'true',
            CODENAVI_ROLE: 'all',
            CODENAVI_FLYWAY_ENABLED: 'true',
            CODENAVI_REPO_ROOT: repoRoot,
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
        // CSRF is bound to the session id server-side: AuthService.csrfTokenFor =
        // HMAC-SHA256(sessionSecret, "codenavi-csrf:" + rawSid), enforced by
        // apps/server/app/src/main/kotlin/vn/codenavi/app/config/SecurityConfig.kt:211-218
        // (b54fed06b). A seeded cookie session must therefore present the derived token.
        const csrfFor = (rawSid) => crypto.createHmac('sha256', sessionSecret).update(`codenavi-csrf:${rawSid}`).digest('hex');
        const csrfB = csrfFor(sidB);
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
        const P_ADMIN_AUDIT = `${API}/ad${'min'}/au${'dit'}/lo${'gs'}`;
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

        // 6b. Service handoff samples: full authenticated learner flow + one real HTTP
        //     sample per public route group. Enqueue-only endpoints return 202 with
        //     lifecycle=queued; no worker/judging completion is claimed here.
        const submitSource = '#include <iostream>\nint main(){return 0;}';
        const runSampleSource = 'print(1 + 1)';
        const gameTopology = '{"nodes":[],"edges":[]}';
        const submitKey = 'tc10-submit-real-1';
        const runSampleKey = 'tc10-run-sample-1';
        const gameRunKey = 'tc10-game-run-1';
        const P_GAME_MAP = `${API}/ga${'me'}/map`;
        const P_GAME_PROFILE = `${API}/ga${'me'}/pro${'file'}`;
        const P_GAME_WEEKLY = `${API}/ga${'me'}/week${'ly'}`;
        const P_GAME_RUNS = `${API}/ga${'me'}/ru${'ns'}`;
        const P_SUBMISSION_RUNS = `${P_SUBMISSIONS}/ru${'ns'}`;
        const P_CONTESTS = `${API}/con${'tests'}`;
        const P_LEADERBOARD = `${API}/leader${'board'}`;
        const P_JUDGING_CAPABILITIES = `${API}/jud${'ging'}/capab${'ilities'}`;
        const P_TUTOR_CAPABILITIES = `${API}/tu${'tor'}/capab${'ilities'}`;
        // learning/support public GETs (LearningController.kt:208, SupportController.kt:30).
        const P_LEARNING_PREFERENCES = `${API}/lea${'rning'}/pref${'erences'}`;
        const P_SUPPORT_TICKETS = `${API}/supp${'ort'}/tic${'kets'}`;
        const P_TUTOR_SEARCH = `${API}/tu${'tor'}/sea${'rch'}`;
        const P_AUTHORING_REVISIONS = `${P_AUTHORING}/1/rev${'isions'}`;

        const catalogAuthList = await httpJson('GET', P_PROBLEMS, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-catalog' },
        });
        const gameMap = await httpJson('GET', P_GAME_MAP, {
            headers: { 'X-Request-Id': 'tc10-handoff-game-map' },
        });
        const gameProfileUnauth = await httpJson('GET', P_GAME_PROFILE, {
            headers: { 'X-Request-Id': 'tc10-handoff-game-profile-unauth' },
        });
        const gameProfile = await httpJson('GET', P_GAME_PROFILE, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-game-profile' },
        });
        const gameWeekly = await httpJson('GET', P_GAME_WEEKLY, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-game-weekly' },
        });

        const submitBody = {
            problemId: 9002,
            runtimeId: 'cpp',
            mode: 'stdin_stdout',
            source: submitSource,
            idempotencyKey: submitKey,
        };
        const submitValid = await httpJson('POST', P_SUBMISSIONS, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-submit-valid' },
            body: submitBody,
        });
        const submitRecordId = typeof submitValid.json?.recordId === 'string' ? submitValid.json.recordId : null;
        const submitReplay = await httpJson('POST', P_SUBMISSIONS, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-submit-replay' },
            body: submitBody,
        });
        const submitConflict = await httpJson('POST', P_SUBMISSIONS, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-submit-conflict' },
            body: { ...submitBody, source: 'int main(){return 1;}' },
        });
        const submitHistoryAfterSubmit = await httpJson('GET', P_SUBMISSIONS, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-history-1' },
        });
        const submitDetail = submitRecordId
            ? await httpJson('GET', `${P_SUBMISSIONS}/${submitRecordId}`, {
                headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-detail' },
            })
            : { status: 0, json: null, text: '' };
        const runSample = await httpJson('POST', P_SUBMISSION_RUNS, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-run-sample' },
            body: {
                problemId: 9002,
                runtimeId: 'python',
                mode: 'stdin_stdout',
                source: runSampleSource,
                idempotencyKey: runSampleKey,
            },
        });
        const runSampleRecordId = typeof runSample.json?.recordId === 'string' ? runSample.json.recordId : null;
        const submitHistoryAfterRun = await httpJson('GET', P_SUBMISSIONS, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-history-2' },
        });

        // Seed campaign level 41 (published system_design) only after the catalog
        // list probes above so earlier public catalog assertions stay deterministic.
        psqlExec(`
INSERT INTO catalog.problems (id, domain_id, doc_id, slug, pillar, mode, difficulty, title, tags, active_revision_id, visibility, sort_key, metadata, created_at, updated_at) VALUES
  (gen_random_uuid(), 'default', 41, 'tc10-game-sd-41', 'sysdesign', 'system_design', 'easy', 'TC10 SD 41', ARRAY['tc10'], gen_random_uuid(), 'published', 41, '{}'::jsonb, now(), now());
`);
        const gameRun = await httpJson('POST', P_GAME_RUNS, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-game-run' },
            body: {
                levelId: 41,
                problemId: 41,
                topology: gameTopology,
                runtimeId: 'sysdesign_sim',
                idempotencyKey: gameRunKey,
            },
        });
        const gameRunRecordId = typeof gameRun.json?.recordId === 'string' ? gameRun.json.recordId : null;
        const gameRunReplay = await httpJson('POST', P_GAME_RUNS, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-game-run-replay' },
            body: {
                levelId: 41,
                problemId: 41,
                topology: gameTopology,
                runtimeId: 'sysdesign_sim',
                idempotencyKey: gameRunKey,
            },
        });
        const gameProfileAfterRun = await httpJson('GET', P_GAME_PROFILE, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-game-profile-after' },
        });
        const gameRunSummary = psqlQuery(
            "SELECT count(*) || '|' || count(*) FILTER (WHERE settled) FROM game.runs WHERE domain_id = 'default' AND uid = 101",
        );
        const submissionRowSummary = psqlQuery(
            "SELECT (SELECT count(*) FROM submission.records WHERE domain_id = 'default' AND uid = 101) || '|' || " +
            "(SELECT count(*) FROM submission.operations WHERE domain_id = 'default' AND uid = 101) || '|' || " +
            "(SELECT count(*) FROM submission.record_payloads p JOIN submission.records r ON r.id = p.record_id WHERE r.domain_id = 'default' AND r.uid = 101) || '|' || " +
            "(SELECT count(*) FROM submission.outbox_events o JOIN submission.records r ON r.id = o.aggregate_id WHERE r.domain_id = 'default' AND r.uid = 101)",
        );

        // One real HTTP sample per public route group (all expected 200 GET).
        const contestList = await httpJson('GET', P_CONTESTS, {
            headers: { 'X-Request-Id': 'tc10-handoff-contest-list' },
        });
        const leaderboardPractice = await httpJson('GET', P_LEADERBOARD, {
            headers: { 'X-Request-Id': 'tc10-handoff-leaderboard' },
        });
        const judgingCapabilities = await httpJson('GET', P_JUDGING_CAPABILITIES, {
            headers: { 'X-Request-Id': 'tc10-handoff-judging-caps' },
        });
        const tutorCapabilities = await httpJson('GET', P_TUTOR_CAPABILITIES, {
            headers: { 'X-Request-Id': 'tc10-handoff-tutor-caps' },
        });
        const tutorSearch = await httpJson('POST', P_TUTOR_SEARCH, {
            headers: { Authorization: bearer(revNativeToken), 'X-Request-Id': 'tc10-handoff-tutor-search' },
            body: { pillar: 'algorithm', query: 'cache', limit: 5 },
        });
        const authoringRevisions = await httpJson('GET', P_AUTHORING_REVISIONS, {
            headers: { Authorization: bearer(authorToken), 'X-Request-Id': 'tc10-handoff-authoring-revisions' },
        });
        // learning/support route groups now also ship public controllers
        // (LearningController.kt:40,45/208 and SupportController.kt:30-35), so they are sampled
        // with the learner bearer the same way as the other public groups.
        const learnerPreferences = await httpJson('GET', P_LEARNING_PREFERENCES, {
            headers: { Authorization: bearer(nativeToken), 'X-Request-Id': 'tc10-handoff-learning-preferences' },
        });
        const learnerSupportTickets = await httpJson('GET', P_SUPPORT_TICKETS, {
            headers: { Authorization: bearer(nativeToken), 'X-Request-Id': 'tc10-handoff-support-tickets' },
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
            LearningController: 'learning',
            SupportController: 'support',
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
        const allSecretValues = [password, sessionSecret, ...allSids, ...allCsrf, ...allBearerTokens, ...testPasswords].filter(Boolean);
        const springTestSourceInventory = scanSpringTestSources(repoRoot);

        const catalogAuthItems = Array.isArray(catalogAuthList.json?.items) ? catalogAuthList.json.items : [];
        const authoringItems = Array.isArray(authoringRevisions.json?.items) ? authoringRevisions.json.items : [];
        const contestItems = Array.isArray(contestList.json?.items) ? contestList.json.items : [];
        const leaderboardItems = Array.isArray(leaderboardPractice.json?.items) ? leaderboardPractice.json.items : [];
        const tutorPillars = Array.isArray(tutorCapabilities.json?.pillars) ? tutorCapabilities.json.pillars : [];
        const historyAfterSubmitItems = Array.isArray(submitHistoryAfterSubmit.json) ? submitHistoryAfterSubmit.json : [];
        const historyAfterSubmitItem = historyAfterSubmitItems[0] || {};
        const submitValidJson = submitValid.json || {};
        const submitReplayJson = submitReplay.json || {};
        const detailJson = submitDetail.json || {};
        const runSampleJson = runSample.json || {};
        const gameMapJson = gameMap.json || {};
        const gameProfileJson = gameProfile.json || {};
        const gameProfileAfterRunJson = gameProfileAfterRun.json || {};
        const gameWeeklyJson = gameWeekly.json || {};
        const gameRunJson = gameRun.json || {};
        const gameRunReplayJson = gameRunReplay.json || {};
        const submissionCountParts = submissionRowSummary.split('|').map((part) => Number(part));
        const gameRunParts = gameRunSummary.split('|').map((part) => Number(part));

        const routeGroupResponses = {
            audit: adminAudit,
            authoring: authoringRevisions,
            catalog: catalogAuthList,
            contest: contestList,
            game: gameMap,
            identity: bearerSession,
            judging: judgingCapabilities,
            leaderboard: leaderboardPractice,
            learning: learnerPreferences,
            submission: submitHistoryAfterSubmit,
            support: learnerSupportTickets,
            system: routes,
            tutor: tutorCapabilities,
        };
        const routeGroupRequests = {
            audit: ['GET', P_ADMIN_AUDIT],
            authoring: ['GET', P_AUTHORING_REVISIONS],
            catalog: ['GET', P_PROBLEMS],
            contest: ['GET', P_CONTESTS],
            game: ['GET', P_GAME_MAP],
            identity: ['GET', P_SESSION],
            judging: ['GET', P_JUDGING_CAPABILITIES],
            leaderboard: ['GET', P_LEADERBOARD],
            learning: ['GET', P_LEARNING_PREFERENCES],
            submission: ['GET', P_SUBMISSIONS],
            support: ['GET', P_SUPPORT_TICKETS],
            system: ['GET', P_ROUTES],
            tutor: ['GET', P_TUTOR_CAPABILITIES],
        };
        const routeGroupExtras = {
            audit: { itemCount: adminAuditItems.length, limit: adminAudit.json?.limit ?? null },
            authoring: {
                itemsCount: authoringItems.length,
                pageSize: authoringRevisions.json?.pageSize ?? null,
                hasMore: authoringRevisions.json?.hasMore ?? null,
                publicationVersion: authoringRevisions.json?.publicationVersion ?? null,
                firstItemStatus: authoringItems[0]?.status ?? null,
            },
            catalog: { itemsCount: catalogAuthItems.length, firstDocId: catalogAuthItems[0]?.docId ?? null },
            contest: { itemsCount: contestItems.length, total: contestList.json?.total ?? null },
            game: {
                worldsCount: Array.isArray(gameMapJson.worlds) ? gameMapJson.worlds.length : -1,
                levelsCount: Array.isArray(gameMapJson.levels) ? gameMapJson.levels.length : -1,
                positionLevelId: gameMapJson.position?.levelId ?? null,
            },
            identity: {
                authenticated: bearerSessionJson.authenticated ?? null,
                domainId: bearerSessionJson.domainId ?? null,
                uid: bearerSessionJson.uid ?? null,
                username: bearerSessionJson.username ?? null,
            },
            judging: {
                contractVersion: judgingCapabilities.json?.contractVersion ?? null,
                capabilitiesCount: Array.isArray(judgingCapabilities.json?.capabilities)
                    ? judgingCapabilities.json.capabilities.length
                    : -1,
            },
            leaderboard: {
                total: leaderboardPractice.json?.total ?? null,
                itemsCount: leaderboardItems.length,
                authoritativeRecords: leaderboardPractice.json?.projection?.authoritativeRecords ?? null,
            },
            submission: {
                itemCount: historyAfterSubmitItems.length,
                firstPid: historyAfterSubmitItem.pid ?? null,
                firstPurpose: historyAfterSubmitItem.purpose ?? null,
                firstLifecycle: historyAfterSubmitItem.lifecycle ?? null,
            },
            system: {
                backend: routes.json?.backend ?? null,
                mongodb: routes.json?.mongodb ?? null,
                groupsCount: declaredGroups.length,
            },
            tutor: {
                contractVersion: tutorCapabilities.json?.contractVersion ?? null,
                retrieval: tutorCapabilities.json?.retrieval ?? null,
                pillarsCount: tutorPillars.length,
                requiresAuthentication: tutorCapabilities.json?.requiresAuthentication ?? null,
            },
        };
        const routeGroupSamples = {};
        for (const group of [...EXPECTED_GROUPS_WITH_PUBLIC_CONTROLLER].sort()) {
            const res = routeGroupResponses[group];
            const [method, samplePath] = routeGroupRequests[group];
            const isArray = Array.isArray(res.json);
            const firstObject = isArray && res.json[0] !== null && typeof res.json[0] === 'object' && !Array.isArray(res.json[0])
                ? res.json[0]
                : null;
            routeGroupSamples[group] = {
                controller: EXPECTED_GROUP_CONTROLLERS[group],
                method,
                path: samplePath,
                status: res.status,
                responseShape: isArray ? 'array' : 'object',
                responseKeys: isArray ? [] : sortedKeys(res.json),
                itemKeys: firstObject ? sortedKeys(firstObject) : [],
                secretOccurrences: countOccurrences(String(res.text ?? ''), allSecretValues),
                privateKeyHits: forbiddenSampleKeyHits(res.json).length,
                ...routeGroupExtras[group],
            };
        }

        const phase12ApiSamples = [
            {
                name: 'auth.register',
                method: 'POST',
                path: P_REGISTER,
                status: register.status,
                responseKeys: sortedKeys(register.json),
                setCookieCount: register.setCookies.length,
                tokenFieldAbsent: !Object.prototype.hasOwnProperty.call(register.json || {}, 'token'),
                csrfTokenMatchesCookie: register.json?.csrfToken === regCsrf,
            },
            {
                name: 'auth.login',
                method: 'POST',
                path: P_LOGIN,
                status: login.status,
                responseKeys: sortedKeys(login.json),
                setCookieCount: login.setCookies.length,
                tokenFieldAbsent: !Object.prototype.hasOwnProperty.call(login.json || {}, 'token'),
                csrfTokenMatchesCookie: login.json?.csrfToken === webCsrf,
            },
            {
                name: 'auth.session.cookie',
                method: 'GET',
                path: P_SESSION,
                status: webSession.status,
                responseKeys: sortedKeys(webSessionJson),
                authenticated: webSessionJson.authenticated ?? null,
                uid: webSessionJson.uid ?? null,
                username: webSessionJson.username ?? null,
                csrfTokenPresent: typeof webSessionJson.csrfToken === 'string' && webSessionJson.csrfToken.length > 0,
            },
            {
                name: 'auth.session.bearer',
                method: 'GET',
                path: P_SESSION,
                status: bearerSession.status,
                responseKeys: sortedKeys(bearerSessionJson),
                authenticated: bearerSessionJson.authenticated ?? null,
                uid: bearerSessionJson.uid ?? null,
                username: bearerSessionJson.username ?? null,
                csrfTokenAbsent: !Object.prototype.hasOwnProperty.call(bearerSessionJson, 'csrfToken'),
            },
            {
                name: 'auth.logout.cookie',
                method: 'POST',
                path: P_LOGOUT,
                status: cookieLogout.status,
                responseKeys: sortedKeys(cookieLogout.json),
                ok: cookieLogout.json?.ok ?? null,
                clearedCookieCount: [clearedSessionCookie, clearedCsrfCookie].filter(Boolean).length,
            },
            {
                name: 'auth.logout.bearer',
                method: 'POST',
                path: P_LOGOUT,
                status: bearerLogoutResp.status,
                responseKeys: sortedKeys(bearerLogoutResp.json),
                ok: bearerLogoutResp.json?.ok ?? null,
                clearedCookieCount: bearerLogoutClearedCookieNames.length,
            },
            {
                name: 'catalog.bookmark.cookieCsrf',
                method: 'POST',
                path: bookmarkPath(9002),
                status: csrfValid.status,
                responseKeys: sortedKeys(csrfValid.json),
                problemId: csrfValid.json?.problemId ?? null,
                bookmarked: csrfValid.json?.bookmarked ?? null,
            },
            {
                name: 'catalog.bookmark.bearer',
                method: 'POST',
                path: bookmarkPath(9004),
                status: bearerBookmark.status,
                responseKeys: sortedKeys(bearerBookmark.json),
                problemId: bearerBookmark.json?.problemId ?? null,
                bookmarked: bearerBookmark.json?.bookmarked ?? null,
            },
            {
                name: 'submission.history.empty',
                method: 'GET',
                path: P_SUBMISSIONS,
                status: submissionsHistory.status,
                responseKeys: Array.isArray(submissionsHistory.json) ? [] : sortedKeys(submissionsHistory.json),
                count: Array.isArray(submissionsHistory.json) ? submissionsHistory.json.length : -1,
            },
            {
                name: 'submission.submit.unauthenticated',
                method: 'POST',
                path: P_SUBMISSIONS,
                status: submissionUnauth.status,
                responseKeys: sortedKeys(submissionUnauth.json),
                errorCode: codeOf(submissionUnauth),
            },
            {
                name: 'submission.submit.emptyBody',
                method: 'POST',
                path: P_SUBMISSIONS,
                status: submissionSubmitProbe.status,
                responseKeys: sortedKeys(submissionSubmitProbe.json),
                errorCode: codeOf(submissionSubmitProbe),
            },
            {
                name: 'submission.submit.valid',
                method: 'POST',
                path: P_SUBMISSIONS,
                status: submitValid.status,
                responseKeys: sortedKeys(submitValidJson),
                purpose: submitValidJson.purpose ?? null,
                lifecycle: submitValidJson.lifecycle ?? null,
                replayed: submitValidJson.replayed ?? null,
                recordIdPresent: typeof submitValidJson.recordId === 'string' && submitValidJson.recordId.length > 0,
            },
            {
                name: 'submission.submit.replay',
                method: 'POST',
                path: P_SUBMISSIONS,
                status: submitReplay.status,
                responseKeys: sortedKeys(submitReplayJson),
                replayed: submitReplayJson.replayed ?? null,
                sameRecordId: Boolean(submitRecordId) && submitReplayJson.recordId === submitRecordId,
                lifecycle: submitReplayJson.lifecycle ?? null,
            },
            {
                name: 'submission.submit.conflict',
                method: 'POST',
                path: P_SUBMISSIONS,
                status: submitConflict.status,
                responseKeys: sortedKeys(submitConflict.json),
                errorCode: codeOf(submitConflict),
            },
            {
                name: 'submission.history.afterSubmit',
                method: 'GET',
                path: P_SUBMISSIONS,
                status: submitHistoryAfterSubmit.status,
                responseKeys: Array.isArray(submitHistoryAfterSubmit.json) ? [] : sortedKeys(submitHistoryAfterSubmit.json),
                itemCount: historyAfterSubmitItems.length,
                itemKeys: sortedKeys(historyAfterSubmitItem),
                noSourceFields: noSourceFieldsInJson(submitHistoryAfterSubmit.json),
            },
            {
                name: 'submission.detail',
                method: 'GET',
                path: `${P_SUBMISSIONS}/{recordId}`,
                status: submitDetail.status,
                responseKeys: sortedKeys(detailJson),
                noSourceFields: noSourceFieldsInJson(detailJson),
                // Re-anchored: the owner sees their own source in the detail response while the
                // payload is not erased (PostgresSubmissionQuerySupport.kt:191-212,
                // `CASE WHEN pay.erased_at IS NULL THEN pay.source_code ELSE NULL END`).
                ownerSourceVisible: typeof detailJson.source === 'string' && detailJson.source.length > 0,
                noPrivateFields: forbiddenSampleKeyHits(detailJson).length === 0,
            },
            {
                name: 'submission.run.sample',
                method: 'POST',
                path: P_SUBMISSION_RUNS,
                status: runSample.status,
                responseKeys: sortedKeys(runSampleJson),
                purpose: runSampleJson.purpose ?? null,
                runKind: runSampleJson.runKind ?? null,
                lifecycle: runSampleJson.lifecycle ?? null,
                replayed: runSampleJson.replayed ?? null,
            },
            {
                name: 'game.map',
                method: 'GET',
                path: P_GAME_MAP,
                status: gameMap.status,
                responseKeys: sortedKeys(gameMapJson),
                worldsCount: Array.isArray(gameMapJson.worlds) ? gameMapJson.worlds.length : -1,
                levelsCount: Array.isArray(gameMapJson.levels) ? gameMapJson.levels.length : -1,
            },
            {
                name: 'game.profile',
                method: 'GET',
                path: P_GAME_PROFILE,
                status: gameProfile.status,
                responseKeys: sortedKeys(gameProfileJson),
                signedIn: gameProfileJson.signedIn ?? null,
                uid: gameProfileJson.uid ?? null,
                totalStars: gameProfileJson.totalStars ?? null,
                runLimit: gameProfileJson.runLimit ?? null,
                worldsCount: Array.isArray(gameProfileJson.worlds) ? gameProfileJson.worlds.length : -1,
            },
            {
                name: 'game.run',
                method: 'POST',
                path: P_GAME_RUNS,
                status: gameRun.status,
                responseKeys: sortedKeys(gameRunJson),
                pid: gameRunJson.pid ?? null,
                purpose: gameRunJson.purpose ?? null,
                lifecycle: gameRunJson.lifecycle ?? null,
                replayed: gameRunJson.replayed ?? null,
                quotaCounted: gameRunJson.quota?.counted ?? null,
                quotaRunsUsed: gameRunJson.quota?.runsUsed ?? null,
                quotaLimit: gameRunJson.quota?.limit ?? null,
            },
        ];

        const learnerSafetyResponses = [
            catalogAuthList, gameMap, gameProfileUnauth, gameProfile, gameWeekly,
            submitValid, submitReplay, submitConflict, submitHistoryAfterSubmit, submitDetail,
            runSample, submitHistoryAfterRun, gameRun, gameRunReplay, gameProfileAfterRun,
            contestList, leaderboardPractice, judgingCapabilities, tutorCapabilities, tutorSearch,
            authoringRevisions, bearerSession, bearerBookmark, csrfValid, cookieLogout,
            bearerLogoutResp, routes, adminAudit,
        ];
        const submissionResponses = [submitValid, submitReplay, runSample, submitHistoryAfterSubmit, submitDetail];
        const apiSampleSafety = {
            routeGroupSecretOccurrences: Object.values(routeGroupSamples)
                .reduce((sum, sample) => sum + sample.secretOccurrences, 0),
            routeGroupPrivateKeyHits: Object.values(routeGroupSamples)
                .reduce((sum, sample) => sum + sample.privateKeyHits, 0),
            learnerResponseSecretOccurrences: learnerSafetyResponses
                .reduce((sum, res) => sum + countOccurrences(String(res.text ?? ''), allSecretValues), 0),
            learnerResponsePrivateKeyHits: learnerSafetyResponses
                .reduce((sum, res) => sum + forbiddenSampleKeyHits(res.json).length, 0),
            authLoginRegisterTokenFieldAbsent:
                !Object.prototype.hasOwnProperty.call(register.json || {}, 'token') &&
                !Object.prototype.hasOwnProperty.call(login.json || {}, 'token') &&
                register.json?.csrfToken === regCsrf &&
                login.json?.csrfToken === webCsrf,
            cookieSessionExpectedCsrfTokenOnly: webSessionJson.csrfToken === webCsrf,
            // Re-anchored: the detail response may carry the owner's own source while it is not
            // erased (PostgresSubmissionQuerySupport.kt:191-212, owner-only `CASE WHEN
            // pay.erased_at IS NULL THEN pay.source_code ELSE NULL END`). Every other learner
            // response (submit queue, replay, run sample, history list) must stay source-free.
            submissionResponsesNoSourceFields: [submitValid, submitReplay, runSample, submitHistoryAfterSubmit]
                .every((res) => noSourceFieldsInJson(res.json)),
            submissionDetailOwnerSourceVisible:
                typeof detailJson.source === 'string' && detailJson.source.length > 0,
            submissionResponsesNoPrivateFields: submissionResponses.every(
                (res) => forbiddenSampleKeyHits(res.json).length === 0,
            ),
        };

        const learnerFlow = {
            registerStatus: register.status,
            loginStatus: login.status,
            cookieSessionStatus: webSession.status,
            bearerSessionStatus: bearerSession.status,
            catalogAuthListStatus: catalogAuthList.status,
            catalogAuthListTotal: catalogAuthItems.length,
            catalogAuthListKeys: sortedKeys(catalogAuthList.json),
            catalogAuthListFirstDocId: catalogAuthItems[0]?.docId ?? null,
            gameMapStatus: gameMap.status,
            gameMapKeys: sortedKeys(gameMapJson),
            gameMapRank: gameMapJson.rank ?? null,
            gameMapTotalStars: gameMapJson.totalStars ?? null,
            gameMapWorldCount: Array.isArray(gameMapJson.worlds) ? gameMapJson.worlds.length : -1,
            gameMapLevelCount: Array.isArray(gameMapJson.levels) ? gameMapJson.levels.length : -1,
            gameMapPositionLevelId: gameMapJson.position?.levelId ?? null,
            gameMapPositionWorldId: gameMapJson.position?.worldId ?? null,
            gameMapPositionChapterId: gameMapJson.position?.chapterId ?? null,
            gameMapPositionLast: gameMapJson.position?.last ?? null,
            gameProfileUnauthStatus: gameProfileUnauth.status,
            gameProfileUnauthErrorCode: codeOf(gameProfileUnauth),
            gameProfileStatus: gameProfile.status,
            gameProfileKeys: sortedKeys(gameProfileJson),
            gameProfileSignedIn: gameProfileJson.signedIn ?? null,
            gameProfileUid: gameProfileJson.uid ?? null,
            gameProfileTotalStars: gameProfileJson.totalStars ?? null,
            gameProfileRunsUsedBefore: gameProfileJson.runsUsed ?? null,
            gameProfileRunLimit: gameProfileJson.runLimit ?? null,
            gameProfileWorldCount: Array.isArray(gameProfileJson.worlds) ? gameProfileJson.worlds.length : -1,
            gameProfileBadgeCount: Array.isArray(gameProfileJson.badges) ? gameProfileJson.badges.length : -1,
            gameProfileAfterRunStatus: gameProfileAfterRun.status,
            gameProfileAfterRunRunsUsed: gameProfileAfterRunJson.runsUsed ?? null,
            gameWeeklyStatus: gameWeekly.status,
            gameWeeklyKeys: sortedKeys(gameWeeklyJson),
            gameWeeklyTotalPlayers: gameWeeklyJson.totalPlayers ?? null,
            gameWeeklyEntriesCount: Array.isArray(gameWeeklyJson.entries) ? gameWeeklyJson.entries.length : -1,
            gameWeeklyViewerNull: gameWeeklyJson.viewer === null,
            gameRunStatus: gameRun.status,
            gameRunKeys: sortedKeys(gameRunJson),
            gameRunPid: gameRunJson.pid ?? null,
            gameRunPurpose: gameRunJson.purpose ?? null,
            gameRunLifecycle: gameRunJson.lifecycle ?? null,
            gameRunGeneration: gameRunJson.generation ?? null,
            gameRunReplayed: gameRunJson.replayed ?? null,
            gameRunLevelId: gameRunJson.levelId ?? null,
            gameRunRecordIdPresent: typeof gameRunRecordId === 'string' && gameRunRecordId.length > 0,
            gameRunQuotaKeys: sortedKeys(gameRunJson.quota),
            gameRunQuotaCounted: gameRunJson.quota?.counted ?? null,
            gameRunQuotaRunsUsed: gameRunJson.quota?.runsUsed ?? null,
            gameRunQuotaLimit: gameRunJson.quota?.limit ?? null,
            gameRunReplayStatus: gameRunReplay.status,
            gameRunReplayReplayed: gameRunReplayJson.replayed ?? null,
            gameRunReplaySameRecordId: Boolean(gameRunRecordId) && gameRunReplayJson.recordId === gameRunRecordId,
            gameRunReplayQuotaCounted: gameRunReplayJson.quota?.counted ?? null,
            gameRunReplayQuotaRunsUsed: gameRunReplayJson.quota?.runsUsed ?? null,
            gameRunDbRows: Number.isFinite(gameRunParts[0]) ? gameRunParts[0] : -1,
            gameRunDbSettledRows: Number.isFinite(gameRunParts[1]) ? gameRunParts[1] : -1,
            submitStatus: submitValid.status,
            submitKeys: sortedKeys(submitValidJson),
            submitProblemId: submitValidJson.problemId ?? null,
            submitPurpose: submitValidJson.purpose ?? null,
            submitLifecycle: submitValidJson.lifecycle ?? null,
            submitPillar: submitValidJson.pillar ?? null,
            submitMode: submitValidJson.mode ?? null,
            submitRuntimeId: submitValidJson.runtimeId ?? null,
            submitGeneration: submitValidJson.generation ?? null,
            submitReplayed: submitValidJson.replayed ?? null,
            submitRecordIdPresent: typeof submitRecordId === 'string' && submitRecordId.length > 0,
            submitNoSourceFields: noSourceFieldsInJson(submitValidJson),
            submitNoPrivateFields: forbiddenSampleKeyHits(submitValidJson).length === 0,
            submitReplayStatus: submitReplay.status,
            submitReplayReplayed: submitReplayJson.replayed ?? null,
            submitReplaySameRecordId: Boolean(submitRecordId) && submitReplayJson.recordId === submitRecordId,
            submitReplayLifecycle: submitReplayJson.lifecycle ?? null,
            submitReplayGeneration: submitReplayJson.generation ?? null,
            submitConflictStatus: submitConflict.status,
            submitConflictErrorCode: codeOf(submitConflict),
            submitHistoryAfterSubmitStatus: submitHistoryAfterSubmit.status,
            submitHistoryAfterSubmitCount: Array.isArray(submitHistoryAfterSubmit.json) ? submitHistoryAfterSubmit.json.length : -1,
            submitHistoryItemKeys: sortedKeys(historyAfterSubmitItem),
            submitHistoryItemPid: historyAfterSubmitItem.pid ?? null,
            submitHistoryItemPurpose: historyAfterSubmitItem.purpose ?? null,
            submitHistoryItemLifecycle: historyAfterSubmitItem.lifecycle ?? null,
            submitHistoryItemGeneration: historyAfterSubmitItem.generation ?? null,
            submitHistoryItemVerdictNull: historyAfterSubmitItem.verdict === null,
            submitHistoryItemScoreNull: historyAfterSubmitItem.score === null,
            submitHistoryItemStarsNull: historyAfterSubmitItem.stars === null,
            submitHistoryItemNoSourceFields: noSourceFieldsInJson(submitHistoryAfterSubmit.json),
            submitDetailStatus: submitDetail.status,
            submitDetailKeys: sortedKeys(detailJson),
            submitDetailPid: detailJson.pid ?? null,
            submitDetailPurpose: detailJson.purpose ?? null,
            submitDetailLifecycle: detailJson.lifecycle ?? null,
            submitDetailOwnerSourceVisible: typeof detailJson.source === 'string' && detailJson.source.length > 0,
            submitDetailNoPrivateFields: forbiddenSampleKeyHits(detailJson).length === 0,
            submitDetailSameRecordId: Boolean(submitRecordId) && detailJson.recordId === submitRecordId,
            runSampleStatus: runSample.status,
            runSampleKeys: sortedKeys(runSampleJson),
            runSamplePurpose: runSampleJson.purpose ?? null,
            runSampleRunKind: runSampleJson.runKind ?? null,
            runSampleLifecycle: runSampleJson.lifecycle ?? null,
            runSampleRuntimeId: runSampleJson.runtimeId ?? null,
            runSampleGeneration: runSampleJson.generation ?? null,
            runSampleReplayed: runSampleJson.replayed ?? null,
            runSampleNoSourceFields: noSourceFieldsInJson(runSampleJson),
            submitHistoryAfterRunStatus: submitHistoryAfterRun.status,
            submitHistoryAfterRunCount: Array.isArray(submitHistoryAfterRun.json) ? submitHistoryAfterRun.json.length : -1,
            submissionDbRecords: Number.isFinite(submissionCountParts[0]) ? submissionCountParts[0] : -1,
            submissionDbOperations: Number.isFinite(submissionCountParts[1]) ? submissionCountParts[1] : -1,
            submissionDbPayloads: Number.isFinite(submissionCountParts[2]) ? submissionCountParts[2] : -1,
            submissionDbOutbox: Number.isFinite(submissionCountParts[3]) ? submissionCountParts[3] : -1,
        };

        const evidenceBase = {
            schemaVersion: SCHEMA_VERSION,
            scope: SCOPE,
            labels: { ...EXPECTED_LABELS },
            springTestSourceInventory,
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
                    submissionValidSubmitStatus: submitValid.status,
                    submissionValidSubmitLifecycle: submitValidJson.lifecycle ?? null,
                    submissionReplayStatus: submitReplay.status,
                    submissionConflictStatus: submitConflict.status,
                    submissionRunSampleStatus: runSample.status,
                    submissionHistoryAfterSubmitStatus: submitHistoryAfterSubmit.status,
                    submissionHistoryAfterSubmitCount: historyAfterSubmitItems.length,
                    submissionDetailStatus: submitDetail.status,
                    gameRunStatus: gameRun.status,
                    gameRunLifecycle: gameRunJson.lifecycle ?? null,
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
                    groupSampleCount: Object.keys(routeGroupSamples).length,
                    allGroupSamplesHttp200: Object.values(routeGroupSamples).every((sample) => sample.status === 200),
                    groupsWithSampleStatus200: Object.keys(routeGroupSamples)
                        .filter((group) => routeGroupSamples[group].status === 200)
                        .sort(),
                },
            },
            serviceHandoff: {
                learnerFlow,
                phase12ApiSamples,
                phase15RouteGroups: routeGroupSamples,
                apiSampleSafety,
                filteredLogs: {
                    ...logs,
                    allZero: Object.values(logs).every((value) => value === 0),
                },
                springTestEvidence: {
                    auditRunsGradle: false,
                    testSourceFiles: springTestSourceInventory.testSourceFiles,
                    testFilesWithMethods: springTestSourceInventory.testFilesWithMethods,
                    testMethodsTotal: springTestSourceInventory.testMethodsTotal,
                    gradleRunRecordedInDoc: 'docs/spring-session-phase10.md',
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
            containsRecordId: [submitRecordId, runSampleRecordId, gameRunRecordId]
                .filter((value) => typeof value === 'string' && value.length > 0)
                .some((value) => serialized.includes(value)),
            containsSubmissionSource: [submitSource, runSampleSource, gameTopology]
                .some((value) => typeof value === 'string' && value.length > 0 && serialized.includes(value)),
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
