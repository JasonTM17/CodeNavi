/**
 * Phase 16 live Spring worker handoff slice verification.
 *
 * Validates the committed canonical evidence, exercises tamper rejection in the invariant
 * evaluator, then runs a fresh isolated live audit (own local PostgreSQL 17 container, own
 * Spring Boot process on an ephemeral loopback port, real HTTP probes) and requires it to
 * reproduce the committed canonical evidence. Never reads plans/ or .git; always cleans up.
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
    EXPECTED_FLYWAY_MIGRATIONS,
    EXPECTED_LABELS,
    canonicalJson,
    evaluateEvidenceInvariants,
    runAudit,
} from '../../infra/release/spring-worker-handoff-phase16-audit.mjs';

const repoRoot = DEFAULT_REPO_ROOT;
const evidencePath = path.join(repoRoot, 'infra', 'release', EVIDENCE_FILENAME);

function readCommitted() {
    assert.ok(fs.existsSync(evidencePath), `committed evidence missing: ${EVIDENCE_FILENAME}`);
    const raw = fs.readFileSync(evidencePath, 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(raw, canonicalJson(parsed), 'committed evidence must be canonical JSON (sorted keys, 2-space indent, LF, trailing newline)');
    return parsed;
}

test('committed spring worker handoff phase 16 evidence is canonical, honest and all invariants hold', () => {
    const evidence = readCommitted();
    assert.equal(evidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(evidence.invariantsOK, true);
    assert.equal(evidence.completionOK, false);
    assert.equal(evidence.phase16LastItemComplete, false);
    for (const [key, value] of Object.entries(EXPECTED_LABELS)) {
        assert.equal(evidence.labels[key], value, `label ${key}`);
    }
    // Re-anchored: derived from the tree the audit boots (countFlywayMigrations), not a literal.
    assert.equal(evidence.spring.flywayMigrationsApplied, EXPECTED_FLYWAY_MIGRATIONS);
    assert.equal(evidence.spring.readyzStatus, 200);
    assert.equal(evidence.spring.healthzStatus, 200);
    assert.equal(evidence.spring.portNotForbidden8888, true);
    assert.equal(evidence.cleanup.leftoverContainersPrefix, 0);
    for (const value of Object.values(evidence.sanitization)) {
        assert.equal(value, false, 'sanitization/redaction checks must all be false (nothing leaked)');
    }

    const evaluation = evaluateEvidenceInvariants(evidence);
    assert.equal(evaluation.ok, true, `committed evidence invariant errors: ${evaluation.errors.join('; ')}`);
    const allTrue = Object.entries(evidence.invariants).every(([, v]) => v === true);
    assert.equal(allTrue, true, 'every recorded invariant must be true');
});

test('evidence invariant evaluator rejects tampered payload, idempotency, cancel, requeue, labels and shots', () => {
    const base = readCommitted();
    assert.equal(evaluateEvidenceInvariants(base).ok, true, 'unmodified evidence must pass');

    const mutations = [
        ['claim payload dropped', (e) => { e.claimPayload.payloadMatchesSeeded = false; }],
        ['claim generation wrong', (e) => { e.claimPayload.generation = 2; }],
        ['status lease missing', (e) => { e.statusEndpoint.leaseUntilPresent = false; }],
        ['unknown task not 404', (e) => { e.statusEndpoint.unknownStatus = 200; }],
        ['timing not recorded', (e) => { e.resultAccepted.compileMs = 0; }],
        ['idempotent replay false', (e) => { e.resultIdempotency.replayIdempotent = false; }],
        ['conflict code wrong', (e) => { e.resultIdempotency.conflictCode = 'STALE_REJECTED'; }],
        ['double history on replay', (e) => { e.resultIdempotency.historyCountAfterReplay = 2; }],
        ['infra conflict accepted', (e) => { e.resultValidation.infraVerdictConflictStatus = 200; }],
        ['SE infra error not stored', (e) => { e.resultValidation.seInfraErrorCode = null; }],
        ['cancel late result accepted', (e) => { e.cancel.lateResultStatus = 200; }],
        ['requeue dead letter missed', (e) => { e.requeue.expiredDeadLettered = 0; }],
        ['old attempt accepted after requeue', (e) => { e.requeue.oldAttemptResultStatus = 200; }],
        ['worker token leaked', (e) => { e.sanitization.containsWorkerToken = true; }],
        ['leftover container', (e) => { e.cleanup.leftoverContainersPrefix = 1; }],
        ['job-v1 adapter overclaimed', (e) => { e.labels.jobV1WireEnvelopeAdapter = 'IMPLEMENTED'; }],
        ['dossier52 storage overclaimed', (e) => { e.labels.dossier52CertificationStorage = 'IMPLEMENTED'; }],
        ['completion overclaimed', (e) => { e.completionOK = true; }],
        ['phase16 item overclaimed', (e) => { e.phase16LastItemComplete = true; }],
        ['recorded invariant tampered', (e) => { e.invariants.requeueExpired = false; }],
    ];
    for (const [name, mutate] of mutations) {
        const clone = structuredClone(base);
        mutate(clone);
        const result = evaluateEvidenceInvariants(clone);
        assert.equal(result.ok, false, `tampered evidence must be rejected: ${name}`);
    }
});

test('fresh live Spring+PostgreSQL17 worker handoff audit reproduces committed canonical evidence', { timeout: 240000 }, async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc16h-test-'));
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
