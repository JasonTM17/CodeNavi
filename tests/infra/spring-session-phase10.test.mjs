/**
 * Phase 10 live Spring session/web/native/domain/revocation verification.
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

test('committed spring session phase 10 evidence is canonical, invariants hold and gaps stay open', () => {
    const evidence = readCommitted();
    assert.equal(evidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(evidence.invariantsOK, true);
    assert.equal(evidence.completionOK, false, 'completion gaps must keep Phase 10 items open');
    for (const [key, value] of Object.entries(EXPECTED_LABELS)) {
        assert.equal(evidence.labels[key], value, `label ${key}`);
    }
    assert.equal(evidence.spring.flywayMigrationsApplied, 13);
    assert.equal(evidence.spring.readyzStatus, 200);
    assert.equal(evidence.spring.healthzStatus, 200);
    assert.equal(evidence.spring.portNotForbidden8888, true);
    assert.equal(evidence.spring.mongodb, false);
    assert.deepEqual(evidence.identitySourceScan.httpControllers, [...EXPECTED_HTTP_CONTROLLERS]);
    assert.equal(evidence.identitySourceScan.setCookieCalls, 0);
    assert.equal(evidence.identitySourceScan.loginEndpointMappings, 0);
    assert.equal(evidence.authSurface.loginProbeStatus, 500);
    assert.equal(evidence.authSurface.loginProbeErrorCode, 'INTERNAL_ERROR');
    assert.equal(evidence.authSurface.tokenProbeStatus, 500);
    assert.equal(evidence.authSurface.sessionSetCookiePresent, false);
    assert.equal(evidence.completion.webLoginHttpEndpointPresent, false);
    assert.equal(evidence.completion.nativeBearerLogoutRevokesSession, false);
    assert.equal(evidence.completion.roleBasedAuthorizationEnforcedOnProbedEndpoints, false);
    assert.equal(evidence.revocation.bearerLogout.nativeLogoutRevokesBearer, false);
    assert.equal(evidence.handoff.phase12.androidRealDeviceSync, 'NOT_RUN');
    assert.equal(evidence.handoff.phase15.publicApiControllerCount, 4);
    assert.equal(evidence.handoff.phase15.groupsWithoutPublicHttpController.length, 7);
    assert.equal(evidence.cleanup.leftoverContainersPrefix, 0);
    assert.equal(evidence.logs.dbPasswordOccurrences, 0);
    assert.equal(evidence.logs.sessionSecretOccurrences, 0);
    assert.equal(evidence.logs.rawSessionIdOccurrences, 0);

    const evaluation = evaluateEvidenceInvariants(evidence);
    assert.equal(evaluation.ok, true, `committed evidence invariant errors: ${evaluation.errors.join('; ')}`);
    const allTrue = Object.entries(evidence.invariants).every(([, v]) => v === true);
    assert.equal(allTrue, true, 'every recorded invariant must be true');
    const completionsFalse = Object.entries(evidence.completion)
        .filter(([key]) => key !== 'completionOK')
        .every(([, v]) => v === false);
    assert.equal(completionsFalse, true, 'every completion gap must stay false');
});

test('evidence invariant evaluator rejects tampered enforcement, gap, label, log, sanitization and cleanup values', () => {
    const base = readCommitted();
    assert.equal(evaluateEvidenceInvariants(base).ok, true, 'unmodified evidence must pass');

    const mutations = [
        ['label overclaims handoff complete', (e) => { e.labels.phase12Handoff = 'COMPLETE'; }],
        ['login endpoints not yet implemented label changed', (e) => { e.labels.springLoginHttpEndpoints = 'IMPLEMENTED'; }],
        ['flyway migration count wrong', (e) => { e.spring.flywayMigrationsApplied = 12; }],
        ['readyz status wrong', (e) => { e.spring.readyzStatus = 503; }],
        ['forbidden port claimed safe', (e) => { e.spring.portNotForbidden8888 = false; }],
        ['mongodb unexpectedly true', (e) => { e.spring.mongodb = true; }],
        ['login probe claims success', (e) => { e.authSurface.loginProbeStatus = 200; }],
        ['register probe claims success', (e) => { e.authSurface.registerProbeStatus = 200; }],
        ['rotate probe claims success', (e) => { e.authSurface.rotateProbeStatus = 200; }],
        ['cookie session issuance claimed', (e) => { e.authSurface.sessionSetCookiePresent = true; }],
        ['source set-cookie call injected', (e) => { e.identitySourceScan.setCookieCalls = 1; }],
        ['csrf missing not rejected', (e) => { e.webCookie.csrfMissingStatus = 200; }],
        ['csrf mismatch not rejected', (e) => { e.webCookie.csrfMismatchStatus = 200; }],
        ['csrf valid bookmark failed', (e) => { e.webCookie.csrfValidBookmarkStatus = 403; }],
        ['wrong audience accepted', (e) => { e.nativeBearer.wrongAudienceStatus = 200; }],
        ['bearer csrf enforcement claimed', (e) => { e.nativeBearer.bookmarkWithoutCsrfStatus = 403; }],
        ['domain B leaked domain A title', (e) => { e.domainIsolation.domainBListContainsDomainATitles = true; }],
        ['domain B list count inflated', (e) => { e.domainIsolation.domainBListTotal = 2; }],
        ['cross-domain bookmark row missing', (e) => { e.domainIsolation.bookmarkRows = e.domainIsolation.bookmarkRows.slice(0, 2); }],
        ['author bypasses draft visibility', (e) => { e.domainIsolation.authorDraftDetailStatus = 200; }],
        ['role gate claimed observed', (e) => { e.domainIsolation.roleGatedBehaviorObserved = true; }],
        ['role checks in controllers injected', (e) => { e.identitySourceScan.roleAuthorizationChecksInControllers = 1; }],
        ['cookie logout left session row', (e) => { e.revocation.cookieSessionRowAfterLogout = 1; }],
        ['per-device revocation killed other device', (e) => { e.revocation.perDevice.otherDeviceBearerRowAfter = 0; }],
        ['bearer logout claims revocation', (e) => { e.revocation.bearerLogout.nativeLogoutRevokesBearer = true; }],
        ['bearer logout session still valid false', (e) => { e.revocation.bearerLogout.sessionStillAuthenticatedAfter = false; }],
        ['server-side bearer revoke not enforced', (e) => { e.revocation.serverSideRevoke.bearerGetAfterStatus = 200; }],
        ['old rotated session accepted', (e) => { e.revocation.dbSimulatedRotation.oldBearerAfterRotationStatus = 200; }],
        ['new rotated session rejected', (e) => { e.revocation.dbSimulatedRotation.newBearerAfterRotationAuthenticated = false; }],
        ['db password leaked to log', (e) => { e.logs.dbPasswordOccurrences = 1; }],
        ['raw session id leaked to log', (e) => { e.logs.rawSessionIdOccurrences = 1; }],
        ['evidence contains secret', (e) => { e.sanitization.containsDbPassword = true; }],
        ['leftover container reported', (e) => { e.cleanup.leftoverContainersPrefix = 1; }],
        ['submission submit endpoint claimed present', (e) => { e.handoff.phase12.submissionSubmitPostStatus = 200; }],
        ['completion gap flipped true', (e) => { e.completion.webLoginHttpEndpointPresent = true; }],
        ['completionOK overclaimed', (e) => { e.completionOK = true; }],
        ['recorded invariant tampered', (e) => { e.invariants.nativeBearerAudienceEnforced = false; }],
        ['invariantsOK false', (e) => { e.invariantsOK = false; }],
    ];
    for (const [name, mutate] of mutations) {
        const clone = structuredClone(base);
        mutate(clone);
        const result = evaluateEvidenceInvariants(clone);
        assert.equal(result.ok, false, `tampered evidence must be rejected: ${name}`);
    }
});

test('fresh live Spring+PostgreSQL17 session audit reproduces the committed canonical evidence', { timeout: 120000 }, async () => {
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
