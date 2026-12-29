/**
 * Phase 04 / 52 live judge audit: TC-04 missing-image fail-closed plus real
 * local Linux container judge matrices (Algorithm subset/full, Patterns full,
 * System Design golden/engine).
 *
 * Runs the real audit against the current tree, compares canonical LF evidence
 * byte-for-byte, and exercises negative controls that prove tampering, leaked
 * host paths/secrets or false PASS claims are rejected.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    CONTAINER_PREFIX,
    EVIDENCE_FILENAME,
    SCHEMA_VERSION,
    collectInvariantFailures,
    runAudit,
    serializeCanonicalJson,
} from '../../infra/release/judge-live-phase04-audit.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const evidencePath = path.join(repoRoot, 'infra', 'release', EVIDENCE_FILENAME);
const auditSourcePath = path.join(repoRoot, 'infra', 'release', 'judge-live-phase04-audit.mjs');

test('audit module is import-safe and confines Docker work to its own prefix without destructive image actions', () => {
    const source = fs.readFileSync(auditSourcePath, 'utf8');
    assert.equal(source.includes('plans/'), false, 'audit must not reference plan artifacts');
    assert.equal(source.includes("'.env'") || source.includes('".env"'), false, 'audit must not read environment files');
    assert.equal(source.includes("'.env.") || source.includes('".env.'), false, 'audit must not read environment files');
    assert.equal(source.includes("'rmi'") || source.includes('"rmi"'), false, 'audit must never delete images');
    assert.equal(/\bimage\s+prune\b|\bsystem\s+prune\b|image',\s*'prune/.test(source), false, 'audit must never prune images');
    assert.equal(source.includes("'--pull=never'"), true, 'missing-image Docker create must disable pulls');
    assert.equal(source.includes(`${CONTAINER_PREFIX}`), true);
    assert.equal(typeof runAudit, 'function');
    assert.equal(typeof collectInvariantFailures, 'function');
});

test('committed live judge evidence is canonical LF JSON and holds the real container-backed audit', { timeout: 900_000 }, async () => {
    const raw = fs.readFileSync(evidencePath, 'utf8');
    assert.equal(raw.includes('\r\n'), false, 'canonical evidence must be LF-only');
    assert.equal(raw.endsWith('\n'), true, 'canonical evidence must end with a trailing newline');
    const committed = JSON.parse(raw);
    assert.equal(committed.schemaVersion, SCHEMA_VERSION);

    const audit = await runAudit({ root: repoRoot });
    assert.deepStrictEqual(audit, committed, 'live audit output must match committed canonical evidence');
    assert.equal(serializeCanonicalJson(audit), raw, 'canonical serialization must match committed bytes');
    assert.deepStrictEqual(collectInvariantFailures(audit), []);

    // Scope and boundaries: honest local-container scope only.
    assert.equal(audit.scope.kind, 'local-docker-desktop-linux-container-live-judge-matrices');
    assert.equal(audit.scope.productionIsolationEvidence, false);
    assert.equal(audit.scope.externalSandboxLinuxService, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(audit.boundaries.productionLinuxGoJudgeService, 'NOT_RUN');
    assert.equal(audit.boundaries.productionCgroupSeccompHostIsolation, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(audit.boundaries.g6Certification, 'NOT_RUN');
    assert.equal(audit.boundaries.sqlWorkerFullMatrix, 'NOT_RUN');
    assert.equal(audit.boundaries.springLive, 'NOT_RUN_SPRING_LIVE');
    assert.equal(audit.boundaries.githubActionsCi, 'NOT_RUN_CI');
    for (const key of ['sandbox', 'sqlWorker', 'postgres', 'mysql']) {
        assert.match(audit.images[key].imageId, /^sha256:[a-f0-9]{64}$/);
        assert.match(audit.images[key].repoDigest, /@sha256:[a-f0-9]{64}$/);
        assert.equal(audit.images[key].ref, audit.images[key].repoDigest);
    }

    // Real go-judge sandbox metadata from the disposable container.
    assert.equal(audit.sandbox.buildVersion, 'v1.14.0');
    assert.equal(audit.sandbox.cgroupType, 2);
    assert.equal(audit.sandbox.seccomp, true);
    assert.equal(audit.sandbox.fixSymlinkEscape, true);
    assert.deepEqual(audit.sandbox.controllers, ['cpu', 'cpuset', 'memory', 'pids']);

    // TC-04: missing image + missing runtime fail closed, never WA/CE/AC.
    const tc = audit.tc04;
    assert.equal(tc.missingImage.pullPolicy, 'never');
    assert.equal(tc.missingImage.inspectExitNonZero, true);
    assert.equal(tc.missingImage.createExitNonZero, true);
    assert.equal(tc.missingImage.createStdoutEmpty, true);
    assert.equal(tc.missingImage.containerCreated, false);
    assert.equal(tc.missingImage.containerExistsAfter, false);
    assert.equal(tc.missingImage.errorClass, 'no-such-image');
    assert.equal(tc.missingImage.missingStillAbsentAfterProbe, true);
    assert.equal(tc.missingImage.imageStoreUnchanged, true);
    assert.equal(tc.missingImage.judgeBlocked.admissionHttpStatus, 503);
    assert.equal(tc.missingImage.judgeBlocked.errorCode, 'CAPABILITY_UNAVAILABLE');
    assert.equal(tc.missingImage.judgeBlocked.recordHandleReturned, false);
    for (const collection of ['records', 'tasks', 'codenavi.operations', 'codenavi.admission.locks']) {
        assert.equal(tc.missingImage.judgeBlocked[collection], 0, `${collection} must stay empty`);
    }
    assert.equal(tc.missingImage.judgeBlocked.verdictProduced, false);
    assert.equal(tc.missingImage.judgeBlocked.positiveControlHttpStatus, 202);
    assert.equal(tc.missingImage.judgeBlocked.positiveControlRecords, 1);
    assert.equal(tc.missingImage.judgeBlocked.positiveControlTasks, 1);
    assert.equal(tc.missingImage.judgeBlocked.positiveControlDirectVerdict, 'AC');
    assert.equal(tc.missingImage.judgeBlocked.positiveControlDirectPassed, 1);
    assert.equal(tc.missingImage.judgeBlocked.positiveControlDirectTotal, 1);
    assert.equal(tc.missingRuntime.algorithmUnknownRuntimeVerdict, 'SE');
    assert.equal(tc.missingRuntime.algorithmUnknownRuntimeReason, 'EXECUTION_SYSTEM_ERROR');
    assert.equal(tc.missingRuntime.algorithmUnavailableVerdict, 'SE');
    assert.equal(tc.missingRuntime.algorithmUnavailableReason, 'EXECUTION_SYSTEM_ERROR');
    assert.equal(tc.missingRuntime.patternUnknownRuntimeRejected, true);
    assert.equal(tc.missingRuntime.patternUnavailableVerdict, 'SE');
    assert.equal(tc.missingRuntime.patternUnavailableReason, 'PATTERN_EXECUTION_ERROR');
    assert.equal(tc.missingRuntime.patternUnconfiguredVerdict, 'SE');
    assert.equal(tc.missingRuntime.patternUnconfiguredReason, 'SANDBOX_NOT_CONFIGURED');
    assert.equal(tc.missingRuntime.runtimeReferenceRejectedByContract.unknownRuntime, 'UNKNOWN_RUNTIME');
    assert.equal(tc.missingRuntime.runtimeReferenceRejectedByContract.unknownModePair, 'RUNTIME_MODE_MISMATCH');
    assert.equal(tc.missingRuntime.verdictsAreSeOnly, true);
    for (const verdict of [
        tc.missingRuntime.algorithmUnknownRuntimeVerdict,
        tc.missingRuntime.algorithmUnavailableVerdict,
        tc.missingRuntime.patternUnavailableVerdict,
        tc.missingRuntime.patternUnconfiguredVerdict,
    ]) {
        assert.equal(['WA', 'CE', 'AC'].includes(verdict), false, 'blocked combo must never be graded WA/CE/AC');
    }
    assert.equal(tc.missingSqlImage.available, true);
    assert.equal(tc.missingSqlImage.availableImageMatches, true);
    assert.equal(tc.missingSqlImage.missingAvailable, false);
    assert.equal(tc.missingSqlImage.reasonCode, 'CONTAINER_CONTROL_ERROR');
    assert.equal(tc.missingSqlImage.slotEntered, false);
    assert.equal(tc.missingSqlImage.slotErrorCode, 'CONTAINER_CONTROL_ERROR');
    assert.equal(tc.missingSqlImage.slotVerdict, 'SE');

    // Real judge matrices.
    const alg = audit.algorithm;
    assert.equal(alg.status, 'pass');
    assert.equal(alg.missingPairs, 0);
    assert.equal(alg.executedPairs, alg.expectedPairs);
    assert.equal(alg.referenceRuns, alg.executedPairs);
    assert.equal(alg.mutantRuns, alg.executedPairs);
    assert.equal(alg.customRunCells, 12);
    assert.equal(alg.customRunStatus, 'pass');
    assert.equal(alg.resourcesStatus, 'pass');
    assert.deepEqual(alg.resourcesTested, ['case-reset', 'cpu-timeout', 'egress', 'environment', 'exception', 'memory', 'output', 'wall-timeout']);
    assert.equal(alg.cancellationStatus, 'pass');
    assert.equal(alg.cancellationAcknowledged, true);
    assert.deepEqual(alg.runtimesSorted, ['cpp', 'java', 'javascript', 'python']);
    assert.deepEqual(alg.modesSorted, ['class_sequence', 'function', 'stdin_stdout']);
    if (alg.fullMatrix) {
        assert.equal(alg.selectedProblems, 32);
        assert.equal(alg.expectedPairs, 128);
    } else {
        assert.equal(alg.fullMatrix, false);
        assert.equal(alg.selectedProblems, 3);
        assert.equal(alg.expectedPairs, 12);
        assert.equal(alg.referenceRunsByRuntime.cpp, 3);
        assert.equal(alg.referenceRunsByRuntime.java, 3);
        assert.equal(alg.notRun.length, 1);
        assert.match(alg.notRun[0], /128/);
    }

    const pat = audit.patterns;
    assert.equal(pat.status, 'pass');
    assert.equal(pat.fullMatrix, true);
    assert.equal(pat.problems, 15);
    assert.equal(pat.runtimes, 4);
    assert.equal(pat.pairs, 60);
    assert.equal(pat.referenceSubmitAC, 60);
    assert.equal(pat.referenceRunAC, 60);
    assert.equal(pat.mutantsWA, 120);
    assert.equal(pat.resourceCases, 5);
    assert.equal(pat.cancellationStatus, 'pass');
    assert.equal(pat.artifactsTrackedAfter, 0);

    const sys = audit.systemDesign;
    assert.equal(sys.status, 'pass');
    assert.equal(sys.tests, 23);
    assert.equal(sys.pass, 23);
    assert.equal(sys.fail, 0);
    assert.equal(sys.goldenLevels, 20);
    assert.equal(sys.goldenReferences, 20);
    assert.equal(sys.goldenStarters, 20);
    assert.equal(sys.goldenMutants, 68);

    // Cleanup invariants and canonical hygiene.
    assert.equal(audit.cleanup.ownedContainersCreated, 1);
    assert.equal(audit.cleanup.ownedContainersRemainingAfterCleanup, 0);
    assert.equal(audit.cleanup.ownedNetworksCreated, 0);
    assert.equal(audit.cleanup.ownedNetworksRemainingAfterCleanup, 0);
    assert.equal(audit.cleanup.port8888Used, false);
    assert.equal(audit.cleanup.tempDirsRemoved, true);
    assert.equal(audit.cleanup.foreignResourcesTouched, false);
    assert.equal(raw.includes(repoRoot), false, 'canonical evidence must not contain the host repo path');
    assert.equal(/[A-Za-z]:[\\/]/.test(raw), false, 'canonical evidence must not contain host drive paths');
    assert.equal(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw), false, 'canonical evidence must not contain timestamps');
    assert.equal(raw.includes('Bearer '), false, 'canonical evidence must not contain auth headers');
    assert.equal(/"(?:password|token|secret|leaseToken)"\s*:/i.test(raw), false, 'canonical evidence must not contain secrets');
});

test('tampered or over-claiming evidence is detected by the invariant checker', () => {
    const raw = fs.readFileSync(evidencePath, 'utf8');
    const base = JSON.parse(raw);
    assert.deepStrictEqual(collectInvariantFailures(base), []);

    const cases = [
        ['algorithm status fail', (e) => { e.algorithm.status = 'fail'; }, 'algorithm-status'],
        ['algorithm missing pairs', (e) => { e.algorithm.missingPairs = 1; }, 'algorithm-missing-pairs'],
        ['algorithm pair mismatch', (e) => { e.algorithm.executedPairs -= 1; }, 'algorithm-pairs-complete'],
        ['algorithm claims full without full counts', (e) => { e.algorithm.fullMatrix = true; }, 'algorithm-full-problems'],
        ['pattern ref submit short', (e) => { e.patterns.referenceSubmitAC = 59; }, 'patterns-ref-submit'],
        ['pattern ref run short', (e) => { e.patterns.referenceRunAC = 59; }, 'patterns-ref-run'],
        ['pattern mutant short', (e) => { e.patterns.mutantsWA = 119; }, 'patterns-mutants'],
        ['pattern leaked artifact', (e) => { e.patterns.artifactsTrackedAfter = 1; }, 'patterns-artifacts'],
        ['sysdesign failing test', (e) => { e.systemDesign.pass = 22; }, 'sysdesign-tests'],
        ['sysdesign golden mutant count', (e) => { e.systemDesign.goldenMutants = 67; }, 'sysdesign-golden-mutants'],
        ['tc04 pull allowed', (e) => { e.tc04.missingImage.pullPolicy = 'missing'; }, 'tc04-pull-never'],
        ['tc04 inspect succeeded', (e) => { e.tc04.missingImage.inspectExitNonZero = false; }, 'tc04-inspect-failed'],
        ['tc04 create succeeded', (e) => { e.tc04.missingImage.createExitNonZero = false; }, 'tc04-create-failed'],
        ['tc04 container created', (e) => { e.tc04.missingImage.containerCreated = true; }, 'tc04-no-container-created'],
        ['tc04 image mutated', (e) => { e.tc04.missingImage.imageStoreUnchanged = false; }, 'tc04-images-unchanged'],
        ['tc04 admission succeeded', (e) => { e.tc04.missingImage.judgeBlocked.admissionHttpStatus = 200; }, 'tc04-admission-503'],
        ['tc04 admission wrote record', (e) => { e.tc04.missingImage.judgeBlocked.records = 1; }, 'tc04-admission-writes-records'],
        ['tc04 produced verdict', (e) => { e.tc04.missingImage.judgeBlocked.verdictProduced = true; }, 'tc04-no-verdict-missing-image'],
        ['tc04 positive control failed', (e) => { e.tc04.missingImage.judgeBlocked.positiveControlHttpStatus = 503; }, 'tc04-positive-control-202'],
        ['tc04 positive control not AC', (e) => { e.tc04.missingImage.judgeBlocked.positiveControlDirectVerdict = 'WA'; }, 'tc04-positive-control-ac'],
        ['tc04 unknown runtime WA', (e) => { e.tc04.missingRuntime.algorithmUnknownRuntimeVerdict = 'WA'; }, 'tc04-alg-unknown-runtime-se'],
        ['tc04 unavailable CE', (e) => { e.tc04.missingRuntime.algorithmUnavailableVerdict = 'CE'; }, 'tc04-alg-unavailable-se'],
        ['tc04 pattern unavailable WA', (e) => { e.tc04.missingRuntime.patternUnavailableVerdict = 'WA'; }, 'tc04-pattern-unavailable-se'],
        ['tc04 pattern unconfigured AC', (e) => { e.tc04.missingRuntime.patternUnconfiguredVerdict = 'AC'; }, 'tc04-pattern-unconfigured-se'],
        ['tc04 verdicts not se-only', (e) => { e.tc04.missingRuntime.verdictsAreSeOnly = false; }, 'tc04-verdicts-se-only'],
        ['tc04 sql missing image available', (e) => { e.tc04.missingSqlImage.missingAvailable = true; }, 'tc04-sql-missing-available'],
        ['tc04 sql slot entered', (e) => { e.tc04.missingSqlImage.slotEntered = true; }, 'tc04-sql-slot-blocked'],
        ['cleanup container leftover', (e) => { e.cleanup.ownedContainersRemainingAfterCleanup = 1; }, 'cleanup-containers-left'],
        ['cleanup network created', (e) => { e.cleanup.ownedNetworksCreated = 1; }, 'cleanup-networks-created'],
        ['cleanup port 8888', (e) => { e.cleanup.port8888Used = true; }, 'cleanup-port-8888'],
        ['cleanup temp left', (e) => { e.cleanup.tempDirsRemoved = false; }, 'cleanup-temp-removed'],
        ['boundary overclaimed PASS', (e) => { e.boundaries.g6Certification = 'PASS'; }, 'boundary-g6Certification'],
        ['production isolation overclaimed', (e) => { e.scope.productionIsolationEvidence = true; }, 'production-isolation-must-be-false'],
        ['host drive path leaked', (e) => { e.scope.leak = 'C:\\Users\\private\\file'; }, 'no-host-drive-path'],
        ['timestamp leaked', (e) => { e.scope.leak = '2026-12-28T10:00:00Z'; }, 'no-timestamp'],
        ['bearer token leaked', (e) => { e.scope.leak = 'Bearer abc'; }, 'no-bearer'],
        ['password field leaked', (e) => { e.scope.password = 'x'; }, 'no-secrets'],
        ['wrong schema version', (e) => { e.schemaVersion = 'v2'; }, 'schema-version'],
        ['sandbox version drift', (e) => { e.sandbox.buildVersion = 'v1.13.0'; }, 'sandbox-version'],
        ['sandbox seccomp off', (e) => { e.sandbox.seccomp = false; }, 'sandbox-seccomp'],
    ];
    for (const [label, mutate, expected] of cases) {
        const copy = structuredClone(base);
        mutate(copy);
        const failures = collectInvariantFailures(copy);
        assert.ok(failures.includes(expected), `${label}: expected failure ${expected}, got ${JSON.stringify(failures)}`);
    }
});
