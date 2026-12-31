/**
 * Phase 02 offline security evidence test.
 *
 * Re-runs the live audit once (real createApp HTTP + in-process MemoryStore),
 * compares the canonical evidence byte-for-byte with the committed JSON, and
 * checks every sensitive-permission allow/deny pair, the two-instance session
 * revocation drill, S1–S6 scope boundaries, the exception register (owner,
 * expiry, kill switch with live probes) and tamper rejection.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROLE_PERMISSIONS } from '../../apps/api/src/domain/constants.ts';
import {
    AUDIT_DATE,
    BOUNDARIES_NOT_CLAIMED,
    COMPOSE_REQUIRED_SERVICES,
    COMPOSE_SECCOMP_ALLOWLIST_REL,
    EVIDENCE_REL,
    EXCEPTION_EXPIRY,
    NOT_RUN_BOUNDARIES,
    REQUIRED_EXCEPTION_IDS,
    SCHEMA_VERSION,
    SCOPE_LABEL,
    SECRET_CATALOG_NAMES,
    THREAT_MODEL_BOUNDARIES,
    canonicalJson,
    evaluateComposeTopology,
    evaluateSecurityEvidence,
    runAudit,
} from '../../infra/release/security-phase02-audit.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const evidencePath = path.join(rootDir, ...EVIDENCE_REL.split('/'));
const docPath = path.join(rootDir, 'docs', 'security-phase02.md');
let liveEvidence = null;
let committedText = '';
let committed = null;

before(async () => {
    liveEvidence = await runAudit({ rootDir });
    committedText = fs.readFileSync(evidencePath, 'utf8').replace(/\r\n/g, '\n');
    committed = JSON.parse(committedText);
}, { timeout: 90000 });

const EXPECTED_PERMISSION_RESULTS = {
    view: { allowStatus: 200, denyStatus: 403, denyCode: 'PERMISSION_DENIED' },
    viewProblem: { allowStatus: 200, denyStatus: 403, denyCode: 'PERMISSION_DENIED' },
    viewHidden: { allowStatus: 200, denyStatus: 404, denyCode: 'PROBLEM_NOT_FOUND' },
    submit: { allowStatus: 202, denyStatus: 401, denyCode: 'AUTHENTICATION_REQUIRED' },
    author: { allowStatus: 201, denyStatus: 403, denyCode: 'PERMISSION_DENIED' },
    publish: { allowStatus: 200, denyStatus: 403, denyCode: 'PERMISSION_DENIED' },
    rejudge: { allowStatus: 200, denyStatus: 403, denyCode: 'PERMISSION_DENIED' },
    readRecordCode: { allowStatus: 200, denyStatus: 404, denyCode: 'RECORD_NOT_FOUND' },
    readProblemData: { allowStatus: 200, denyStatus: 403, denyCode: 'PERMISSION_DENIED' },
};

function sumDelta(delta) {
    return Object.values(delta || {}).reduce((sum, value) => sum + value, 0);
}

test('canonical evidence matches the live audit byte-for-byte and is sanitized', () => {
    assert.equal(committedText.includes('\r'), false, 'evidence JSON is LF only');
    assert.equal(committedText.endsWith('\n'), true, 'evidence JSON ends with LF');
    assert.deepStrictEqual(liveEvidence, committed, 'fresh live audit equals committed canonical evidence');
    assert.equal(canonicalJson(liveEvidence), committedText, 'committed bytes equal canonical serialization');

    assert.equal(committed.schemaVersion, SCHEMA_VERSION);
    assert.equal(committed.auditDate, AUDIT_DATE);
    assert.equal(committed.scope.label, SCOPE_LABEL);
    assert.deepStrictEqual(committed.scope.boundariesNotClaimed, [...BOUNDARIES_NOT_CLAIMED]);
    assert.deepStrictEqual(committed.rolePermissions, JSON.parse(JSON.stringify(ROLE_PERMISSIONS)));

    // Sanitization: no host path, loopback/port literal, ISO timestamp, cookie, token or synthetic password.
    assert.equal(/[A-Za-z]:\\/.test(committedText), false, 'no Windows host path');
    assert.equal(/(?:^|[^A-Za-z])Users[\\/]/.test(committedText), false, 'no home directory path');
    assert.equal(committedText.includes('127.0.0.1'), false, 'no loopback literal');
    assert.equal(/:8888\b/.test(committedText), false, 'no forbidden port 8888');
    assert.equal(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(committedText), false, 'no ISO timestamp');
    for (const syntheticSecret of [
        'phase02-audit-session-secret',
        'phase02-audit-revocation-secret',
        'phase02 audit bootstrap admin password',
        'phase02-audit-metrics-token',
        'phase02 password for',
        'phase02 drill learner password',
        'codenavi_sid=',
        'X-CodeNavi-CSRF',
    ]) {
        assert.equal(committedText.includes(syntheticSecret), false, `evidence must not contain ${syntheticSecret}`);
    }
    assert.equal(committed.threatModel.secretCatalog.nameOnly, true);
    assert.equal(committed.threatModel.secretCatalog.count, 12);
    assert.deepStrictEqual(committed.threatModel.secretCatalog.names, [...SECRET_CATALOG_NAMES]);

    // Evaluation is derived from fields, not from copied summary claims.
    const reEvaluated = evaluateSecurityEvidence(committed);
    assert.deepStrictEqual(reEvaluated.summary, committed.summary);
    for (const [groupId, group] of Object.entries(committed.groups)) {
        assert.equal(reEvaluated.groups[groupId].status, group.status);
        assert.deepStrictEqual(reEvaluated.groups[groupId].checks, group.checks);
        assert.deepStrictEqual(group.notRun, [...NOT_RUN_BOUNDARIES[groupId]]);
    }
});

test('every sensitive permission has a real allow and deny case with zero denied side effects', () => {
    const expectedKeys = Object.keys(ROLE_PERMISSIONS.learner).sort();
    assert.deepStrictEqual(Object.keys(committed.permissionCases).sort(), expectedKeys);
    assert.deepStrictEqual(expectedKeys, Object.keys(EXPECTED_PERMISSION_RESULTS).sort());
    assert.equal(committed.summary.permissionsTotal, expectedKeys.length);
    assert.equal(committed.summary.permissionsComplete, expectedKeys.length);
    assert.equal(committed.summary.allSensitivePermissionsHaveAllowAndDeny, true);

    for (const [permission, expected] of Object.entries(EXPECTED_PERMISSION_RESULTS)) {
        const entry = committed.permissionCases[permission];
        assert.equal(entry.allow.status, expected.allowStatus, `${permission}: allow status`);
        assert.equal(entry.allow.errorCode, null, `${permission}: allow must not return an error code`);
        assert.equal(entry.allow.expectationMet, true, `${permission}: allow observation must match the route success`);
        assert.equal(entry.deny.status, expected.denyStatus, `${permission}: deny status`);
        assert.equal(entry.deny.errorCode, expected.denyCode, `${permission}: deny public error code`);
        assert.equal(sumDelta(entry.deny.delta), 0, `${permission}: deny creates no rows`);
        assert.equal(entry.deny.secretLeaked, false, `${permission}: deny leaks no private marker`);
        assert.equal(entry.deny.stateUnchanged, true, `${permission}: deny leaves state unchanged`);
    }

    // The two marker-bearing allow cases really returned the private data they are allowed to return.
    assert.equal(committed.permissionCases.readRecordCode.allow.expectationMet, true);
    assert.equal(committed.permissionCases.readProblemData.allow.expectationMet, true);
    assert.equal(committed.probeResults.hiddenTestcaseNotPublic, true);
    assert.equal(committed.probeResults.publicCatalogExcludesHidden, true);
});

test('revocation drill rejects revoked sessions, missing CSRF and role downgrade with zero writes', () => {
    const drill = committed.revocationDrill;
    assert.equal(drill.controlWrite.status, 202);
    assert.equal(drill.controlWrite.delta.records, 1);
    assert.equal(drill.controlWrite.delta.tasks, 1);
    assert.equal(drill.controlWrite.delta.operations, 1);

    assert.equal(drill.missingCsrf.status, 403);
    assert.equal(drill.missingCsrf.errorCode, 'CSRF');
    assert.equal(sumDelta(drill.missingCsrf.delta), 0);

    assert.equal(drill.passwordChange.status, 200);
    assert.equal(drill.passwordChange.sessionsRemaining, 0);
    assert.equal(drill.revokedTabBWrite.status, 401);
    assert.equal(drill.revokedTabBWrite.errorCode, 'AUTHENTICATION_REQUIRED');
    assert.equal(sumDelta(drill.revokedTabBWrite.delta), 0);
    assert.equal(drill.revokedTabAWrite.status, 401);
    assert.equal(drill.revokedTabAWrite.errorCode, 'AUTHENTICATION_REQUIRED');
    assert.equal(sumDelta(drill.revokedTabAWrite.delta), 0);
    assert.equal(drill.revokedTabBSession.userIsNull, true);

    assert.equal(drill.suspension.status, 200);
    assert.equal(drill.suspension.sessionsRemaining, 0);
    assert.equal(drill.suspension.revokedWriteStatus, 401);
    assert.equal(drill.suspension.revokedWriteErrorCode, 'AUTHENTICATION_REQUIRED');
    assert.equal(sumDelta(drill.suspension.revokedWriteDelta), 0);
    assert.equal(drill.suspension.userIsNull, true);

    assert.equal(drill.roleDowngrade.authoringStatus, 201);
    assert.equal(drill.roleDowngrade.authoringDelta.problems, 1);
    assert.equal(drill.roleDowngrade.authoringDelta.revisions, 1);
    assert.equal(drill.roleDowngrade.sessionRowsRemainingPositive, true);
    assert.equal(drill.roleDowngrade.downgradedStatus, 403);
    assert.equal(drill.roleDowngrade.errorCode, 'PERMISSION_DENIED');
    assert.equal(sumDelta(drill.roleDowngrade.delta), 0);
    assert.equal(committed.summary.revocationDrillPassed, true);

    for (const key of ['csrfFailClosed', 'cookieFlagsOk', 'sessionRotationObserved']) {
        assert.equal(committed.probeResults[key], true, `${key} probe must pass`);
    }
});

test('S1-S6 checks expose offline passes, documented exception and honest partial/NOT_RUN boundaries', () => {
    assert.equal(committed.groups.S1.status, 'PASS_OFFLINE_HTTP_MEMORY_STORE');
    assert.equal(committed.groups.S2.status, 'PASS_OFFLINE_HTTP_MEMORY_STORE');
    assert.equal(committed.groups.S3.status, 'PASS_OFFLINE_WITH_DOCUMENTED_CSP_EXCEPTION');
    assert.equal(committed.groups.S4.status, 'PARTIAL_OFFLINE_FAIL_CLOSED_CERTIFICATION_NOT_RUN');
    assert.equal(committed.groups.S5.status, 'PARTIAL_OFFLINE_PRIVACY_GAPS_AND_SCANS_NOT_RUN');
    assert.equal(committed.groups.S6.status, 'PARTIAL_OFFLINE_THREAT_MODEL_AND_EXCEPTIONS_STAGING_DRILL_NOT_RUN');
    for (const groupId of ['S4', 'S5', 'S6']) {
        assert.match(committed.groups[groupId].status, /PARTIAL|NOT_RUN|EXTERNAL/);
        assert.ok(committed.groups[groupId].notRun.length > 0);
    }
    assert.equal(committed.summary.s1OfflinePass, true);
    assert.equal(committed.summary.s2OfflinePass, true);
    assert.equal(committed.summary.s3OfflineWithException, true);
    assert.equal(committed.summary.s4PartialFailClosedOffline, true);
    assert.equal(committed.summary.s5PartialOffline, true);
    assert.equal(committed.summary.s6PartialOffline, true);
    assert.equal(committed.summary.boundariesNotClaimedCount, BOUNDARIES_NOT_CLAIMED.length);
    assert.equal(committed.summary.notRunBoundariesCount, Object.values(NOT_RUN_BOUNDARIES).flat().length);

    for (const [probe, value] of Object.entries(committed.probeResults)) {
        assert.equal(value, true, `probe ${probe} must be true`);
    }

    // Measured controls, not hardcoded claims.
    assert.deepStrictEqual(committed.controls.defaultRosterCapabilities.keys, ['system_design:sysdesign_sim']);
    assert.equal(committed.controls.defaultRosterCapabilities.algorithmPresent, false);
    assert.equal(committed.controls.defaultRosterCapabilities.patternPresent, false);
    assert.equal(committed.controls.defaultRosterCapabilities.sqlPresent, false);
    assert.equal(committed.controls.noCapabilityAdmission.submitStatus, 503);
    assert.equal(committed.controls.noCapabilityAdmission.submitErrorCode, 'CAPABILITY_UNAVAILABLE');
    assert.equal(sumDelta(committed.controls.noCapabilityAdmission.submitDelta), 0);
    assert.equal(committed.controls.noCapabilityAdmission.readyStrictStatus, 503);
    assert.equal(committed.controls.noCapabilityAdmission.readyStrictErrorCode, 'CAPABILITIES_EMPTY');
    assert.match(committed.controls.runtimeConfig.sqlCertificateErrorCode, /^SQL_/);
    assert.equal(committed.controls.runtimeConfig.productionSqlConfigured, false);
    assert.equal(committed.controls.devLocalGuard.devOutboxStatus, 404);
    assert.equal(committed.controls.devLocalGuard.devRoleStatus, 404);
    assert.equal(committed.controls.metrics.mainAppNoTokenStatus, 404);
    assert.equal(committed.controls.metrics.mainAppNoTokenErrorCode, 'ROUTE_NOT_FOUND');
    assert.equal(committed.controls.metrics.noRosterNoTokenStatus, 401);
    assert.equal(committed.controls.metrics.noRosterWrongTokenStatus, 401);
    assert.equal(committed.controls.metrics.noRosterRightTokenStatus, 200);
    assert.equal(committed.controls.metrics.noRosterRightTokenHasMetric, true);
    assert.equal(committed.controls.providers.oidcProviderCount, 0);
    assert.equal(committed.controls.providers.oidcUnknownStatus, 404);
    assert.equal(committed.controls.providers.oidcUnknownErrorCode, 'OIDC_PROVIDER_UNKNOWN');
    assert.equal(committed.controls.providers.passwordResetTokensCreated, 0);
    assert.equal(committed.controls.providers.emailVerifyDeliverable, false);
    assert.equal(committed.controls.providers.emailVerifyTokensCreated, 0);

    // CSP exception is real and bounded: strict script/frame, documented style/font exception.
    assert.equal(committed.controls.csp.uniqueCspHeaderCount, 1);
    assert.equal(committed.controls.csp.allStatusesMatched, true);
    assert.equal(committed.controls.csp.scriptSrcSelfOnly, true);
    assert.equal(committed.controls.csp.scriptSrcNoUnsafeInline, true);
    assert.equal(committed.controls.csp.scriptSrcNoUnsafeEval, true);
    assert.equal(committed.controls.csp.frameAncestorsNone, true);
    assert.equal(committed.controls.csp.objectSrcNone, true);
    assert.equal(committed.controls.csp.styleSrcHasUnsafeInline, true);
    assert.equal(committed.controls.csp.styleSrcHasGoogleFonts, true);
    assert.equal(committed.controls.csp.fontSrcHasGoogleFonts, true);

    // Source/config derived evidence: the retired privileged sandbox must stay gone and the
    // shipped judge topology must carry the controls the probe now verifies.
    const compose = committed.sourceAudit.compose;
    assert.equal(compose.judgeProfileLeastPrivilegeOptIn, true);
    assert.equal(compose.webNoPrivilegedNoDockerSocket, true);
    assert.deepStrictEqual(compose.privilegedServices, []);
    assert.deepStrictEqual(compose.dockerSocketServices, []);
    assert.equal(compose.legacySandboxPresent, false);
    assert.equal(compose.blockCount, compose.serviceNames.length);
    assert.equal(compose.structureCheck.ok, true);
    assert.deepStrictEqual(compose.structureCheck.issues, []);
    for (const service of COMPOSE_REQUIRED_SERVICES) {
        assert.ok(compose.serviceNames.includes(service), `compose evidence missing ${service}`);
    }
    assert.equal(compose.goRunnerHasJudgeProfile, true);
    assert.equal(compose.goRunnerSeccompAllowlistReferenced, true);
    assert.equal(compose.goRunnerReadOnly, true);
    assert.equal(compose.goRunnerCapDropAll, true);
    assert.equal(compose.goRunnerNoNewPrivileges, true);
    assert.equal(compose.goRunnerCgroupPrivate, true);
    assert.equal(compose.sqlWorkerHasJudgeProfile, true);
    assert.equal(compose.sqlWorkerSandboxNetwork, true);
    assert.equal(compose.sqlSandboxNetworkInternal, true);
    assert.equal(compose.sqlSandboxInternalOnly, true);
    assert.equal(compose.judgeSeccompAllowlistPresent, true);
    assert.equal(compose.seccompAllowlist.valid, true);
    assert.deepStrictEqual(compose.seccompAllowlist.issues, []);
    assert.ok(compose.seccompAllowlist.syscallRuleCount >= 4, 'allowlist keeps explicit allow/deny rules');
    for (const sandbox of [compose.sqlSandboxPg, compose.sqlSandboxMysql]) {
        assert.equal(sandbox.capDropAll, true);
        assert.equal(sandbox.readOnly, true);
        assert.equal(sandbox.noNewPrivileges, true);
        assert.equal(sandbox.tmpfsNoexec, true);
        assert.equal(sandbox.notPublished, true);
        assert.equal(sandbox.internalNetworkOnly, true);
        assert.ok(sandbox.tmpfsEntryCount > 0);
    }
    assert.equal(committed.sourceAudit.ci.leastPrivilegeNoSecrets, true);
    assert.equal(committed.sourceAudit.ci.secretReferenceCount, 0);
    assert.equal(committed.sourceAudit.ci.unpinnedUsesReferenceCount, 0);
    assert.equal(committed.sourceAudit.ci.noDeployWorkflow, true);
    assert.equal(committed.sourceAudit.nodeLock.allResolvedHaveIntegrity, true);
    assert.equal(committed.sourceAudit.pythonLock.ciInstallUsesRequireHashes, true);
    assert.equal(committed.sourceAudit.pythonLock.allPinsHaveSha256Hash, true);
    assert.equal(committed.sourceAudit.imageLock.allDigestPinned, true);
    // 13 lock entries = 11 distinct images: PgBouncer joined the lock and the two
    // SQL-sandbox keys reuse the already-locked postgres/mysql values.
    assert.equal(committed.sourceAudit.imageLock.imageCount, 13);

    assert.equal(committed.threatModel.boundaries.length, 4);
    assert.deepStrictEqual(committed.threatModel.boundaries.map((item) => item.id), THREAT_MODEL_BOUNDARIES.map((item) => item.id));
    assert.equal(committed.threatModel.docEvidence.docPresent, true);
    assert.equal(committed.threatModel.docEvidence.boundaryDocsPresent, true);
    assert.equal(committed.threatModel.docEvidence.secretNameDocsPresent, true);
    assert.equal(committed.threatModel.docEvidence.drillChecklistDocsPresent, true);
});

test('every exception has an owner, a live expiry and a verified kill switch', () => {
    const register = committed.exceptionRegister;
    assert.deepStrictEqual(register.map((item) => item.id).sort(), [...REQUIRED_EXCEPTION_IDS].sort());
    assert.equal(committed.summary.exceptionsTotal, REQUIRED_EXCEPTION_IDS.length);
    assert.equal(committed.summary.exceptionsWithVerifiedKillSwitchCount, REQUIRED_EXCEPTION_IDS.length);
    assert.equal(committed.summary.allExceptionsHaveOwnerExpiryKillSwitch, true);
    assert.equal(committed.probeResults.exceptionRegisterAllVerified, true);

    for (const entry of register) {
        assert.ok(entry.owner && entry.owner.trim().length > 0, `${entry.id}: owner required`);
        assert.equal(entry.expiresOn, EXCEPTION_EXPIRY, `${entry.id}: fixed expiry`);
        assert.ok(entry.expiresOn > committed.auditDate, `${entry.id}: expiry must be after audit date`);
        assert.ok(entry.killSwitch && entry.killSwitch.mechanism.trim().length > 0, `${entry.id}: kill switch mechanism required`);
        assert.ok(['RUNTIME_LIVE_PROBE', 'CONFIG_ONLY', 'PARTIAL'].includes(entry.killSwitch.kind), `${entry.id}: kill switch kind`);
        assert.ok(Array.isArray(entry.killSwitch.probeIds) && entry.killSwitch.probeIds.length > 0, `${entry.id}: probes required`);
        assert.equal(entry.killSwitch.verified, true, `${entry.id}: kill switch verified`);
        for (const probeId of entry.killSwitch.probeIds) {
            assert.equal(committed.probeResults[probeId], true, `${entry.id}: probe ${probeId} must pass`);
        }
        assert.ok(typeof entry.limitation === 'string' && entry.limitation.length > 0, `${entry.id}: limitation documented`);
    }
    const byId = Object.fromEntries(register.map((entry) => [entry.id, entry]));
    assert.equal(byId['F2'].killSwitch.kind, 'CONFIG_ONLY');
    assert.equal(byId['P-01/P-02'].killSwitch.kind, 'PARTIAL');
    assert.match(byId['P-01/P-02'].limitation, /does not delete|Partial/);
    assert.equal(byId['OPS-001'].killSwitch.kind, 'CONFIG_ONLY');
    assert.equal(byId['SUPPLY-001'].killSwitch.kind, 'CONFIG_ONLY');
    assert.equal(byId['JUDGE-001'].killSwitch.kind, 'RUNTIME_LIVE_PROBE');
    assert.equal(byId['SQL-001'].killSwitch.kind, 'RUNTIME_LIVE_PROBE');
    assert.equal(byId['AUTH-008'].killSwitch.kind, 'RUNTIME_LIVE_PROBE');
});

test('tampered permission, revocation, exception and group evidence is rejected', () => {
    const base = structuredClone(committed);

    // Permission tampering: a deny becoming an allow, a denied write, a leak, or a missing permission.
    const denyAllowed = structuredClone(base);
    denyAllowed.permissionCases.submit.deny.status = 202;
    assert.equal(evaluateSecurityEvidence(denyAllowed).summary.allSensitivePermissionsHaveAllowAndDeny, false);
    assert.deepEqual(evaluateSecurityEvidence(denyAllowed).permissions.failing, ['submit']);

    const denyWrote = structuredClone(base);
    denyWrote.permissionCases.rejudge.deny.delta.records = 1;
    assert.equal(evaluateSecurityEvidence(denyWrote).summary.allSensitivePermissionsHaveAllowAndDeny, false);

    const denyLeaked = structuredClone(base);
    denyLeaked.permissionCases.readRecordCode.deny.secretLeaked = true;
    assert.equal(evaluateSecurityEvidence(denyLeaked).summary.allSensitivePermissionsHaveAllowAndDeny, false);

    const allowBroken = structuredClone(base);
    allowBroken.permissionCases.publish.allow.expectationMet = false;
    assert.equal(evaluateSecurityEvidence(allowBroken).summary.allSensitivePermissionsHaveAllowAndDeny, false);

    const missingPermission = structuredClone(base);
    delete missingPermission.permissionCases.readProblemData;
    const missingVerdict = evaluateSecurityEvidence(missingPermission);
    assert.equal(missingVerdict.summary.allSensitivePermissionsHaveAllowAndDeny, false);
    assert.deepEqual(missingVerdict.permissions.missing, ['readProblemData']);

    // Revocation tampering: a revoked write succeeds, leaves rows, or session remains.
    const revokedWrite = structuredClone(base);
    revokedWrite.revocationDrill.revokedTabBWrite.delta.records = 1;
    assert.equal(evaluateSecurityEvidence(revokedWrite).summary.revocationDrillPassed, false);

    const sessionAlive = structuredClone(base);
    sessionAlive.revocationDrill.passwordChange.sessionsRemaining = 1;
    assert.equal(evaluateSecurityEvidence(sessionAlive).summary.revocationDrillPassed, false);

    const csrfBypass = structuredClone(base);
    csrfBypass.revocationDrill.missingCsrf.status = 202;
    assert.equal(evaluateSecurityEvidence(csrfBypass).summary.revocationDrillPassed, false);

    const downgradeAllowed = structuredClone(base);
    downgradeAllowed.revocationDrill.roleDowngrade.downgradedStatus = 201;
    assert.equal(evaluateSecurityEvidence(downgradeAllowed).summary.revocationDrillPassed, false);

    // Exception register tampering: missing owner/expiry/mechanism, expired, failing probe, missing entry.
    for (const mutate of [
        (draft) => { draft.exceptionRegister[0].owner = ''; },
        (draft) => { draft.exceptionRegister[0].expiresOn = '2026-12-27'; },
        (draft) => { draft.exceptionRegister[0].expiresOn = 'next-year'; },
        (draft) => { draft.exceptionRegister[0].killSwitch.mechanism = '   '; },
        (draft) => { draft.exceptionRegister[0].killSwitch.probeIds = []; },
        (draft) => { draft.exceptionRegister[0].killSwitch.verified = false; },
        (draft) => { draft.probeResults.noCapabilityAdmissionDenied = false; },
        (draft) => { draft.exceptionRegister = draft.exceptionRegister.filter((entry) => entry.id !== 'SQL-001'); },
    ]) {
        const draft = structuredClone(base);
        mutate(draft);
        const verdict = evaluateSecurityEvidence(draft);
        assert.equal(verdict.summary.allExceptionsHaveOwnerExpiryKillSwitch, false);
        assert.ok(verdict.exceptions.issues.length > 0);
    }

    // Group checks: breaking a probe must fail the matching group, never keep PASS.
    const brokenCsp = structuredClone(base);
    brokenCsp.probeResults.cspStrictScriptAndFrame = false;
    const cspVerdict = evaluateSecurityEvidence(brokenCsp);
    assert.equal(cspVerdict.groups.S3.status, 'FAIL');
    assert.equal(cspVerdict.summary.s3OfflineWithException, false);

    const brokenJudge = structuredClone(base);
    brokenJudge.probeResults.noCapabilityAdmissionDenied = false;
    const judgeVerdict = evaluateSecurityEvidence(brokenJudge);
    assert.equal(judgeVerdict.groups.S4.status, 'FAIL');
    assert.equal(judgeVerdict.summary.s4PartialFailClosedOffline, false);

    const brokenDoc = structuredClone(base);
    brokenDoc.probeResults.threatModelDocBoundariesPresent = false;
    assert.equal(evaluateSecurityEvidence(brokenDoc).groups.S6.status, 'FAIL');

    const brokenSupply = structuredClone(base);
    brokenSupply.probeResults.nodeLockIntegrityComplete = false;
    assert.equal(evaluateSecurityEvidence(brokenSupply).groups.S5.status, 'FAIL');
});

test('compose topology probe fails closed on privileged, docker socket, legacy sandbox, missing controls and empty input', () => {
    const composeText = fs.readFileSync(path.join(rootDir, 'infra', 'docker', 'compose.yaml'), 'utf8').replace(/\r\n/g, '\n');
    const seccompProfile = JSON.parse(fs.readFileSync(path.join(rootDir, ...COMPOSE_SECCOMP_ALLOWLIST_REL.split('/')), 'utf8'));

    const baseline = evaluateComposeTopology(composeText, { seccompProfile });
    assert.equal(baseline.judgeProfileLeastPrivilegeOptIn, true, 'shipped compose satisfies the re-baselined probe');
    assert.equal(baseline.structureCheck.ok, true);
    assert.deepStrictEqual(baseline.structureCheck.issues, []);

    const withPrivileged = composeText.replace('  go-runner:\n', '  go-runner:\n    privileged: true\n');
    const privilegedVerdict = evaluateComposeTopology(withPrivileged, { seccompProfile });
    assert.deepStrictEqual(privilegedVerdict.privilegedServices, ['go-runner']);
    assert.equal(privilegedVerdict.judgeProfileLeastPrivilegeOptIn, false);

    const withDockerSocket = composeText.replace('  go-runner:\n', '  go-runner:\n    volumes: [/var/run/docker.sock:/var/run/docker.sock]\n');
    const socketVerdict = evaluateComposeTopology(withDockerSocket, { seccompProfile });
    assert.deepStrictEqual(socketVerdict.dockerSocketServices, ['go-runner']);
    assert.equal(socketVerdict.judgeProfileLeastPrivilegeOptIn, false);

    const retiredSandboxBack = composeText.replace('  gateway:\n', '  sandbox:\n    profiles: [judge]\n\n  gateway:\n');
    const sandboxVerdict = evaluateComposeTopology(retiredSandboxBack, { seccompProfile });
    assert.equal(sandboxVerdict.legacySandboxPresent, true);
    assert.equal(sandboxVerdict.judgeProfileLeastPrivilegeOptIn, false);

    const withoutGoRunnerHardening = composeText.replace('    cgroup: private\n    read_only: true\n', '    cgroup: private\n');
    const hardeningVerdict = evaluateComposeTopology(withoutGoRunnerHardening, { seccompProfile });
    assert.equal(hardeningVerdict.goRunnerReadOnly, false);
    assert.equal(hardeningVerdict.judgeProfileLeastPrivilegeOptIn, false);
    assert.ok(hardeningVerdict.structureCheck.issues.includes('compose-control-not-located:goRunnerReadOnly'));

    const truncated = evaluateComposeTopology('services:\n  gateway:\n    image: x\n', { seccompProfile });
    assert.equal(truncated.judgeProfileLeastPrivilegeOptIn, false);
    assert.ok(truncated.structureCheck.issues.includes('compose-service-missing:go-runner'));
    assert.ok(truncated.structureCheck.issues.includes('compose-service-missing:sql-sandbox-pg'));

    const empty = evaluateComposeTopology('', { seccompProfile });
    assert.equal(empty.judgeProfileLeastPrivilegeOptIn, false);
    assert.ok(empty.structureCheck.issues.includes('compose-services-not-parsed'));

    const withoutSeccomp = evaluateComposeTopology(composeText, { seccompProfile: null });
    assert.equal(withoutSeccomp.judgeSeccompAllowlistPresent, false);
    assert.equal(withoutSeccomp.judgeProfileLeastPrivilegeOptIn, false);
    assert.ok(withoutSeccomp.structureCheck.issues.includes('compose-control-not-located:seccompAllowlistValid'));

    const permissiveSeccomp = structuredClone(seccompProfile);
    permissiveSeccomp.defaultAction = 'SCMP_ACT_ALLOW';
    const permissiveVerdict = evaluateComposeTopology(composeText, { seccompProfile: permissiveSeccomp });
    assert.equal(permissiveVerdict.judgeSeccompAllowlistPresent, false);
    assert.equal(permissiveVerdict.judgeProfileLeastPrivilegeOptIn, false);
    assert.ok(permissiveVerdict.seccompAllowlist.issues.includes('seccomp-default-action-not-errno'));
});

test('docs/security-phase02.md stays in sync with canonical evidence ids and boundaries', () => {
    const doc = fs.readFileSync(docPath, 'utf8');
    for (const boundary of THREAT_MODEL_BOUNDARIES) assert.ok(doc.includes(boundary.id), `doc missing boundary ${boundary.id}`);
    for (const secretName of SECRET_CATALOG_NAMES) assert.ok(doc.includes(secretName), `doc missing secret name ${secretName}`);
    for (const id of REQUIRED_EXCEPTION_IDS) assert.ok(doc.includes(id), `doc missing exception ${id}`);
    for (const boundary of BOUNDARIES_NOT_CLAIMED) assert.ok(doc.includes(boundary), `doc missing scope boundary ${boundary}`);
    assert.ok(doc.includes('phase02-revocation-drill'));
    assert.ok(doc.includes('phase02-key-rotation-drill'));
    assert.ok(doc.includes('infra/release/security-phase02-audit.mjs'));
    assert.ok(doc.includes('infra/release/security-phase02-evidence-v1.json'));
    assert.ok(doc.includes('tests/infra/security-phase02.test.mjs'));
});
