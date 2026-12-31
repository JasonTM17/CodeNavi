/**
 * Phase 47 live Spring queue + PostgreSQL 17 + Go worker probe verification.
 *
 * Validates the committed canonical evidence, exercises tamper rejection in the
 * invariant evaluator, then runs a fresh isolated live audit (own local
 * PostgreSQL 17 container, own Spring Boot process on an ephemeral loopback
 * port, real Go internal/springclient + internal/tc47probe) and requires it to
 * reproduce the committed canonical evidence. Never reads plans/ or .git;
 * always cleans up its own container, process and temp files.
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
} from '../../infra/release/spring-queue-phase47-audit.mjs';

const repoRoot = DEFAULT_REPO_ROOT;
const evidencePath = path.join(repoRoot, 'infra', 'release', EVIDENCE_FILENAME);

function readCommitted() {
    assert.ok(fs.existsSync(evidencePath), `committed evidence missing: ${EVIDENCE_FILENAME}`);
    const raw = fs.readFileSync(evidencePath, 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(raw, canonicalJson(parsed), 'committed evidence must be canonical JSON (sorted keys, 2-space indent, LF, trailing newline)');
    return parsed;
}

test('committed spring queue phase 47 evidence is canonical and all invariants hold', () => {
    const evidence = readCommitted();
    assert.equal(evidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(evidence.invariantsOK, true);
    for (const [key, value] of Object.entries(EXPECTED_LABELS)) {
        assert.equal(evidence.labels[key], value, `label ${key}`);
    }
    // Re-anchored: the audit derives the applied migration count from the tree it boots
    // (countFlywayMigrations), so pinning a literal here would rot on the next migration.
    assert.equal(evidence.spring.flywayMigrationsApplied, EXPECTED_FLYWAY_MIGRATIONS);
    assert.equal(evidence.spring.readyzStatus, 200);
    assert.equal(evidence.spring.healthzStatus, 200);
    assert.equal(evidence.spring.portNotForbidden8888, true);
    assert.equal(evidence.cleanup.leftoverContainersPrefix, 0);
    assert.equal(evidence.goProbe.liveTestPassed, true);
    assert.equal(evidence.goProbe.race, true);

    const evaluation = evaluateEvidenceInvariants(evidence);
    assert.equal(evaluation.ok, true, `committed evidence invariant errors: ${evaluation.errors.join('; ')}`);
    const allTrue = Object.entries(evidence.invariants).every(([, v]) => v === true);
    assert.equal(allTrue, true, 'every recorded invariant must be true');
});

test('evidence invariant evaluator rejects tampered slot, memory, lease, boundary, cleanup and probe values', () => {
    const base = readCommitted();
    assert.equal(evaluateEvidenceInvariants(base).ok, true, 'unmodified evidence must pass');

    const mutations = [
        ['slot limit exceeded', (e) => { e.slotGating.peakInUse = 2; }],
        ['claim while no slot', (e) => { e.slotGating.claimsWhileBusy = 1; }],
        ['duplicate concurrent claim', (e) => { e.concurrency.duplicateClaims = 1; }],
        ['memory budget bypassed', (e) => { e.memoryBudget.claimsWhileMemoryBudgetFull = 1; }],
        ['memory peak over limit', (e) => { e.memoryBudget.peakReservedBytes = e.memoryBudget.hostMemoryLimitBytes + 1; }],
        ['memory released twice', (e) => { e.memoryBudget.releaseExactlyOnce = false; }],
        ['lease auto requeue lost', (e) => { e.leaseExpiry.autoRequeue = false; }],
        ['cleanup timeout not quarantined', (e) => { e.cleanupPolicy.hangSlotQuarantined = false; }],
        ['deadline error not observed', (e) => { e.schedulerPolicy.deadlineJobExpired = false; }],
        ['production host RAM label overclaimed', (e) => { e.labels.productionHostRamEnforcement = 'ENFORCED'; }],
        ['external sandbox label overclaimed', (e) => { e.labels.linuxGoJudgeSandbox = 'PASS'; }],
        ['forbidden port claimed safe', (e) => { e.spring.portNotForbidden8888 = false; }],
        ['leftover container', (e) => { e.cleanup.leftoverContainersPrefix = 1; }],
        ['go probe skipped', (e) => { e.goProbe.skipEvents = 1; }],
        ['recorded invariant tampered', (e) => { e.invariants.slotGatedClaiming = false; }],
        ['invariantsOK false', (e) => { e.invariantsOK = false; }],
    ];
    for (const [name, mutate] of mutations) {
        const clone = structuredClone(base);
        mutate(clone);
        const result = evaluateEvidenceInvariants(clone);
        assert.equal(result.ok, false, `tampered evidence must be rejected: ${name}`);
    }
});

test('fresh live Spring+PostgreSQL17+Go probe reproduces the committed canonical evidence', { timeout: 120000 }, async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc47q-test-'));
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
