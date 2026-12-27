/**
 * Phase 17 / TC-17 and Phase 18 / TC-18 pure model tests.
 *
 * Always runs without Docker, without reading `.git` or `plans/`, 0 skipped.
 * Cross-checks the tracked evidence snapshot `infra/release/cutover-audit-evidence-v1.json`
 * (recorded on real PostgreSQL 17.12 with writer-process model) plus the pure Phase 18 gate model.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
    GATE_MODES,
    REQUIRED_ROLLBACK_EVIDENCE_FLAGS,
    ROLLBACK_WINDOW_MS,
    RAMP_STAGES,
    SCORE_DISCREPANCY_THRESHOLD,
    canonicalJsonStringify,
    computePayloadSha256,
    countLeaseOverlaps,
    createInitialGateState,
    evaluateCurrentRepoDossier,
    evaluateGateTransition,
    evaluateRollbackWindow,
    runCutoverFencingAudit,
    runTc18ModelScenario,
} from '../../infra/release/cutover-fencing-audit.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const EVIDENCE_PATH = resolve(ROOT, 'infra', 'release', 'cutover-audit-evidence-v1.json');
const GATE_MODEL_SOURCE = readFileSync(resolve(ROOT, 'infra', 'release', 'cutover', 'cutover-gate-model.mjs'), 'utf8');

const evidence = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8'));

const WRITERS = ['node', 'spring'];

function honestCurrentFacts(overrides = {}) {
    return {
        simulatedElapsedMs: ROLLBACK_WINDOW_MS * 2,
        lockedCandidateIdentity: { matchesPhase17: false },
        androidSignedPackageVerified: false,
        versionCodeAndShaAndDigestLocked: false,
        phase14AndroidDossierComplete: false,
        phase17Accepted: false,
        phase99SignedOff: false,
        springStagingHttpLiveTested: false,
        nodeStagingHttpLiveTested: false,
        androidWebSpringWorkersM01M16: false,
        patroniKill9FailoverRpoZero: false,
        amcheckCleanOnHa: false,
        pgBackRestWalArchiveGreen: false,
        pgBackRestPitrAndTombstoneReplay: false,
        syncStandbyRpoZero: false,
        pgBouncerVerified: false,
        springVnVnMinus1RollbackTested: false,
        contentSeed99CampaignGitVerified: false,
        flywayV0001ToV0013ExpandVerified: false,
        webSmokeBeforeAndroidLive: false,
        zeroMongoDbProductionVerified: false,
        ownerSignOffApproved: false,
        onCallPersonnelConfirmed: false,
        stopDecisionHumanNamed: false,
        sevenDayRealObservationComplete: false,
        rollbackWindowApprovedExpired: false,
        costSloPostReleaseChecked: false,
        androidPublicRolloutApproved: false,
        ...overrides,
    };
}

function reachPilotRampState() {
    let s = createInitialGateState();
    const must = (action, payload) => {
        const r = evaluateGateTransition(s, action, payload);
        assert.equal(r.decision, 'APPLIED', `setup transition ${action} failed: ${r.reasonCode}`);
        s = r.state;
        return r;
    };
    must('ADVANCE_MODE', { targetMode: GATE_MODES.SHADOW_READ, identityMatchesLocked: true, cutoverIdentitySignOff: true });
    must('ADVANCE_MODE', {
        targetMode: GATE_MODES.WRITE_CUTOVER,
        amcheckOk: true,
        pgBackRestWalGreen: true,
        syncStandbySync: true,
        contentSeed99AndCampaignLoaded: true,
        flywayExpandCompatible: true,
        smokeWebOk: true,
        activeSideLocked: true,
    });
    must('ADVANCE_MODE', { targetMode: GATE_MODES.RAMP_UP, rollbackPathTested: true, metricsObserved: true });
    must('STEP_UP_RAMP', { scoreDiscrepancy: 0, observedFullSessionAtStage: true });
    return s;
}

// ---------------------------------------------------------------------------
// Module purity + evidence snapshot integrity
// ---------------------------------------------------------------------------

test('gate model module is pure (no fs, child_process, net or timer side effects on import)', () => {
    assert.doesNotMatch(GATE_MODEL_SOURCE, /node:(?:fs|child_process|net|http)/);
    assert.equal(typeof runCutoverFencingAudit, 'function');
    assert.equal(typeof evaluateGateTransition, 'function');
    assert.equal(typeof evaluateRollbackWindow, 'function');
    assert.equal(typeof computePayloadSha256, 'function');
});

test('tracked evidence snapshot payloadSha256 matches canonical LF JSON and detects tampering', () => {
    assert.equal(typeof evidence.payloadSha256, 'string');
    assert.match(evidence.payloadSha256, /^[0-9a-f]{64}$/);
    assert.equal(computePayloadSha256(evidence), evidence.payloadSha256);

    // Canonicalization normalizes CRLF inside strings and key order.
    const a = { b: 'x\r\ny', a: [1, 2] };
    const b = { a: [1, 2], b: 'x\ny' };
    assert.equal(canonicalJsonStringify(a), canonicalJsonStringify(b));
    assert.equal(computePayloadSha256(a), computePayloadSha256(b));

    const tampered = JSON.parse(JSON.stringify(evidence));
    tampered.tc17.sqlVerification.hai_ben_ghi_cung_luc = 1;
    assert.notEqual(computePayloadSha256(tampered), evidence.payloadSha256);
});

test('evidence honesty labels: writer-process model on real PG17, NOT_RUN live staging/HA/7d, human sign-off pending', () => {
    assert.equal(evidence.evidenceLabel, 'writerProcessesModelOnRealPostgres17');
    assert.equal(evidence.writerProcessesModelOnRealPostgres17, true);
    for (const [k, v] of Object.entries(evidence.notRun)) {
        assert.equal(v, 'NOT_RUN', `notRun.${k} must be NOT_RUN`);
    }
    assert.equal(evidence.humanSignOff, 'pending');
    assert.equal(evidence.ownerSignOff, 'pending');
    assert.equal(evidence.stopDecisionRole, 'simulatedHumanDecisionRole');
    assert.equal(evidence.real7DayObservation, 'NOT_RUN');
    assert.equal(evidence.observationWindow7d, 'NOT_RUN');
    assert.ok(evidence.postgres.serverVersion.startsWith('17.'));
    assert.equal(evidence.postgres.loopbackOnly, true);
    assert.equal(evidence.postgres.port8888Used, false);
});

test('evidence TC-17: zero simultaneous writers, zero lost, zero duplicated after both directions', () => {
    const s = evidence.tc17.sqlVerification;
    assert.equal(s.hai_ben_ghi_cung_luc, 0);
    assert.equal(s.overlapLeaseIntervalsSql, 0);
    assert.equal(s.overlapSameAttemptDifferentWriter, 0);
    assert.equal(s.resultsOutsideValidLeaseInterval, 0);
    assert.equal(s.lostAcceptedCount, 0);
    assert.equal(s.duplicateRowsCount, 0);
    assert.equal(s.missingInResultsNode, 0);
    assert.equal(s.missingInResultsSpring, 0);
    assert.equal(s.resultsNodeCount, s.resultsNodeDistinctAttemptId);
    assert.equal(s.resultsSpringCount, s.resultsSpringDistinctAttemptId);
    assert.equal(s.resultsNodeCount, s.acceptedEnqueuesDistinctCount);
    assert.equal(s.resultsSpringCount, s.acceptedEnqueuesDistinctCount);
    assert.equal(s.crossStoreSymmetricDifference, 0);
    assert.ok(s.acceptedEnqueuesDistinctCount > 200, 'load phase produced substantial accepted jobs');
    assert.ok(evidence.writerProcesses.distinctBusinessWriteBackendPids >= 4, `expected multiple backend sessions, got ${evidence.writerProcesses.distinctBusinessWriteBackendPids}`);
    assert.equal(countLeaseOverlaps(evidence.tc17.leases), 0, 'independent pure-JS lease interval overlap check');
});

test('evidence TC-17: monotonic epochs across forward and reverse directions and separate queues/stores', () => {
    assert.equal(evidence.tc17.epochsStrictlyIncreasing, true);
    const epochs = evidence.tc17.leases.map((l) => l.epoch);
    assert.deepEqual(epochs, [1, 2, 3]);
    assert.deepEqual(evidence.tc17.leases.map((l) => l.writer), ['node', 'spring', 'node']);
    assert.equal(evidence.tc17.twoQueuesAndStoresIsolated, true);
    assert.equal(evidence.tc17.sqlVerification.queueNodeWrongEpoch, 0);
    assert.equal(evidence.tc17.sqlVerification.queueSpringWrongEpoch, 0);
});

test('evidence TC-17: both cut directions follow exact 6-step order before opening new writer', () => {
    assert.deepEqual(evidence.tc17.directions.map((d) => d.direction), ['node->spring', 'spring->node']);
    for (const [idx, d] of evidence.tc17.directions.entries()) {
        assert.deepEqual(d.stepOrder.map((s) => s.order), [1, 2, 3, 4, 5, 6]);
        assert.match(d.stepOrder[0].name, /Ghi điểm cắt/);
        assert.match(d.stepOrder[1].name, /Ngừng cấp lease/);
        assert.match(d.stepOrder[2].name, /Khóa chủ ghi cũ/);
        assert.match(d.stepOrder[3].name, /Tăng epoch/);
        assert.match(d.stepOrder[4].name, /Đối soát delta/);
        assert.match(d.stepOrder[5].name, /Mở hàng đợi/);
        assert.equal(d.epochAfter, d.epochBefore + 1);
        assert.equal(d.epochCasUpdateRowcount, 1);
        assert.equal(d.stateAfterStep6.state, 'NORMAL');
        const expectedWriter = idx === 0 ? 'spring' : 'node';
        assert.equal(d.stateAfterStep6.activeWriter, expectedWriter);
        assert.equal(d.stateAfterStep6.epoch, d.epochAfter);
    }
});

test('evidence TC-17: slow in-flight job at cut point drained once before handover while coordinator blocked on row lock', () => {
    for (const d of evidence.tc17.directions) {
        const inf = d.inFlightAtCut;
        assert.ok(inf.pgStatActivitySleepingBackendsConfirmed >= 1, 'pg_stat_activity observed active pg_sleep backend at cut');
        assert.ok(inf.step2UpdateLockWaitMs >= 900, `lease-stop UPDATE waited on in-flight row lock (${inf.step2UpdateLockWaitMs}ms)`);
        assert.equal(inf.committedBeforeHandover, true);
        assert.equal(inf.slowWriteClientStatus, 'COMMITTED');
    }
});

test('evidence TC-17: idempotent delta reconciliation twice with non-zero initial delta and zero second-pass delta', () => {
    for (const d of evidence.tc17.directions) {
        const r = d.reconciliation;
        assert.ok(r.deltaBeforeReconcile > 0, `${d.direction} had real unreplicated delta to reconcile`);
        assert.equal(r.copiedRun1, r.deltaBeforeReconcile);
        assert.equal(r.deltaAfterRun1, 0);
        assert.equal(r.copiedRun2, 0);
        assert.equal(r.deltaAfterReconcile, 0);
        assert.equal(r.deltaAfterWatermarkAfter, 0);
        assert.equal(r.runs, 2);
    }
});

test('evidence TC-17: late stale-epoch writes and rogue direct SQL inserts rejected by PostgreSQL locks/triggers', () => {
    let totalLateRejected = 0;
    for (const d of evidence.tc17.directions) {
        const f = d.freezeAndLateRejections;
        assert.ok(f.lateWriteAttempts >= 20);
        assert.equal(f.lateRejectedCount, f.lateWriteAttempts);
        totalLateRejected += f.lateRejectedCount;
        assert.equal(f.lateRowsCommittedSource + f.lateRowsCommittedTarget, 0);
        assert.equal(f.rogueDirectBusinessInsertAttempts, 8);
        assert.equal(f.rogueDirectBusinessCommitted, 0);
        assert.equal(f.freezeProbeRejected, f.freezeProbeAttempts);
        assert.equal(f.burstAcceptedCount, 100);
        assert.equal(f.burstConcurrentAttempts, 100);
        assert.ok(f.burstFreezeRejections > 0, 'burst clients observed real freeze rejections during cutover');
    }
    assert.ok(evidence.tc17.sqlVerification.fenceRejectionsFencedWriteCount >= totalLateRejected);
});

// ---------------------------------------------------------------------------
// Phase 18 gate model (pure)
// ---------------------------------------------------------------------------

test('TC-18 pre-cutover: identity mismatch returns scope to Phase 17 and keeps Node sole writer', () => {
    let s = createInitialGateState();
    const mismatch = evaluateGateTransition(s, 'ADVANCE_MODE', { targetMode: GATE_MODES.SHADOW_READ, identityMatchesLocked: false });
    assert.equal(mismatch.decision, 'NO_GO_RETURN_TO_PHASE_17');
    assert.equal(mismatch.reasonCode, 'IDENTITY_MISMATCH_RETURN_TO_PHASE_17');
    assert.equal(mismatch.state.phase17ReturnedCount, 1);
    assert.equal(mismatch.state.activeWriter, 'node');
    assert.equal(mismatch.state.mode, GATE_MODES.PRE_CUTOVER);

    const noSign = evaluateGateTransition(s, 'ADVANCE_MODE', { targetMode: GATE_MODES.SHADOW_READ, identityMatchesLocked: true, cutoverIdentitySignOff: false });
    assert.equal(noSign.decision, 'REJECTED');
    assert.equal(noSign.reasonCode, 'PRE_CUTOVER_SIGN_OFF_MISSING');
});

test('TC-18 read cutover separates read and write: side-effect requests blocked on shared source, Node remains writer', () => {
    let s = createInitialGateState();
    s = evaluateGateTransition(s, 'ADVANCE_MODE', { targetMode: GATE_MODES.SHADOW_READ, identityMatchesLocked: true, cutoverIdentitySignOff: true }).state;

    const clean = evaluateGateTransition(s, 'READ_REQUEST', { readOnly: true, writesSession: false, writesAudit: false, writesDurableCache: false, writesStats: false });
    assert.equal(clean.decision, 'SHADOW_READ_FORWARDED');
    assert.equal(clean.state.readForwardedCount, 1);
    assert.equal(clean.state.activeWriter, 'node');

    const sideEffectPayloads = [
        { readOnly: true, writesSession: true, writesAudit: false, writesDurableCache: false, writesStats: false },
        { readOnly: true, writesSession: false, writesAudit: true, writesDurableCache: false, writesStats: false },
        { readOnly: true, writesSession: false, writesAudit: false, writesDurableCache: true, writesStats: false },
        { readOnly: true, writesSession: false, writesAudit: false, writesDurableCache: false, writesStats: true },
        { readOnly: false, writesSession: false, writesAudit: false, writesDurableCache: false, writesStats: false },
    ];
    for (const p of sideEffectPayloads) {
        const r = evaluateGateTransition(s, 'READ_REQUEST', p);
        assert.equal(r.decision, 'BLOCKED_SIDE_EFFECT');
        assert.equal(r.reasonCode, 'SIDE_EFFECT_REQUEST_BLOCKED_FROM_SHARED_SOURCE');
        assert.equal(r.state.activeWriter, 'node');
        s = r.state;
    }
    assert.equal(s.sideEffectBlockedCount, 5);
    assert.equal(s.activeWriter, 'node');

    // Plan rule on read-stage error: "Nếu sai thì rút nhóm thử".
    const withdraw = evaluateGateTransition(s, 'WITHDRAW_TRIAL_GROUP', { scoreDiscrepancy: 3 });
    assert.equal(withdraw.decision, 'WITHDRAW_TRIAL_GROUP');
    assert.equal(withdraw.reasonCode, 'TRIAL_GROUP_WITHDRAWN_PER_PLAN');
    assert.equal(withdraw.state.trialGroupWithdrawals, 1);
});

test('TC-18 write cutover requires HA amcheck, pgBackRest WAL green, Sync Standby, seed and web smoke plus writer lock', () => {
    let s = createInitialGateState();
    s = evaluateGateTransition(s, 'ADVANCE_MODE', { targetMode: GATE_MODES.SHADOW_READ, identityMatchesLocked: true, cutoverIdentitySignOff: true }).state;
    const fullFlags = {
        targetMode: GATE_MODES.WRITE_CUTOVER,
        amcheckOk: true,
        pgBackRestWalGreen: true,
        syncStandbySync: true,
        contentSeed99AndCampaignLoaded: true,
        flywayExpandCompatible: true,
        smokeWebOk: true,
        activeSideLocked: true,
    };
    const flagKeys = ['amcheckOk', 'pgBackRestWalGreen', 'syncStandbySync', 'contentSeed99AndCampaignLoaded', 'flywayExpandCompatible', 'smokeWebOk'];
    for (const key of flagKeys) {
        const r = evaluateGateTransition(s, 'ADVANCE_MODE', { ...fullFlags, [key]: false });
        assert.equal(r.decision, 'NO_GO');
        assert.equal(r.reasonCode, 'PRECONDITION_EVIDENCE_MISSING');
        assert.equal(r.state.mode, GATE_MODES.SHADOW_READ);
        assert.equal(r.state.activeWriter, 'node');
    }
    const unlocked = evaluateGateTransition(s, 'ADVANCE_MODE', { ...fullFlags, activeSideLocked: false });
    assert.equal(unlocked.decision, 'REJECTED');
    assert.equal(unlocked.reasonCode, 'WRITER_LOCK_REQUIRED_BEFORE_SWITCH');
    assert.equal(unlocked.state.activeWriter, 'node');
    assert.equal(unlocked.state.writerSwitchCount, 0);

    const ok = evaluateGateTransition(s, 'ADVANCE_MODE', fullFlags);
    assert.equal(ok.decision, 'APPLIED');
    assert.equal(ok.state.activeWriter, 'spring');
});

test('TC-18 ramp expansion requires tested rollback path, observed metrics and full session per rung', () => {
    let s = createInitialGateState();
    s = evaluateGateTransition(s, 'ADVANCE_MODE', { targetMode: GATE_MODES.SHADOW_READ, identityMatchesLocked: true, cutoverIdentitySignOff: true }).state;
    s = evaluateGateTransition(s, 'ADVANCE_MODE', {
        targetMode: GATE_MODES.WRITE_CUTOVER,
        amcheckOk: true,
        pgBackRestWalGreen: true,
        syncStandbySync: true,
        contentSeed99AndCampaignLoaded: true,
        flywayExpandCompatible: true,
        smokeWebOk: true,
        activeSideLocked: true,
    }).state;

    for (const payload of [{ rollbackPathTested: false, metricsObserved: true }, { rollbackPathTested: true, metricsObserved: false }]) {
        const r = evaluateGateTransition(s, 'ADVANCE_MODE', { targetMode: GATE_MODES.RAMP_UP, ...payload });
        assert.equal(r.decision, 'NO_GO');
        assert.equal(r.reasonCode, 'ROLLBACK_PATH_OR_METRICS_NOT_PROVEN');
        assert.equal(r.state.mode, GATE_MODES.WRITE_CUTOVER);
    }

    s = evaluateGateTransition(s, 'ADVANCE_MODE', { targetMode: GATE_MODES.RAMP_UP, rollbackPathTested: true, metricsObserved: true }).state;
    assert.equal(s.mode, GATE_MODES.RAMP_UP);
    assert.equal(RAMP_STAGES[0].ratioSource, 'illustrative-model-not-plan-number');
    const insufficientObservation = evaluateGateTransition(s, 'STEP_UP_RAMP', { scoreDiscrepancy: 0, observedFullSessionAtStage: false });
    assert.equal(insufficientObservation.decision, 'REJECTED');
    assert.equal(insufficientObservation.reasonCode, 'STAGE_OBSERVATION_INCOMPLETE');
    assert.equal(insufficientObservation.state.trafficRatioPercent, s.trafficRatioPercent);
});

test('TC-18 core: score discrepancy before step-up stops ramp immediately and reconciles without changing writer', () => {
    const s0 = reachPilotRampState();
    assert.equal(s0.rampStageIndex, 1);
    const ratioBefore = s0.trafficRatioPercent;
    const stepsBefore = s0.executedRampSteps.length;

    const out = evaluateGateTransition(s0, 'STEP_UP_RAMP', { scoreDiscrepancy: 0.5, observedFullSessionAtStage: true });
    assert.equal(out.decision, 'STOP_RAMP_AND_RECONCILE');
    assert.equal(out.reasonCode, 'SCORE_DISCREPANCY_BEFORE_STEP_UP');
    assert.equal(out.state.rampHalted, true);
    assert.equal(out.state.reconciling, true);
    assert.equal(out.state.reconciled, false);
    assert.equal(out.state.trafficRatioPercent, ratioBefore, 'stays on previous rung ratio');
    assert.equal(out.state.rampStageIndex, s0.rampStageIndex, 'stays on previous ramp index');
    assert.equal(out.state.executedRampSteps.length, stepsBefore, 'no new ramp step executed');
    assert.equal(out.state.activeWriter, s0.activeWriter, 'active writer unchanged');
    assert.equal(out.state.activeSideLocked, false);

    // 10 further ramp-up attempts are all rejected with the stable code.
    let s = out.state;
    for (let i = 0; i < 10; i += 1) {
        const r = evaluateGateTransition(s, 'STEP_UP_RAMP', { scoreDiscrepancy: 0, observedFullSessionAtStage: true });
        assert.equal(r.decision, 'REJECTED');
        assert.equal(r.reasonCode, 'RAMP_HALTED_PENDING_RECONCILIATION');
        assert.equal(r.state.trafficRatioPercent, ratioBefore);
        s = r.state;
    }
    assert.equal(s.rampRequestsRejected, 10);

    // Auto writer switches while active side is not locked are rejected with zero additional switches.
    const writerSwitchCountBefore = s.writerSwitchCount;
    for (const target of WRITERS) {
        const sw = evaluateGateTransition(s, 'SWITCH_ACTIVE_WRITER', { targetWriter: target, activeSideLocked: false });
        assert.equal(sw.decision, 'REJECTED');
        assert.equal(sw.reasonCode, 'WRITER_LOCK_REQUIRED_BEFORE_SWITCH');
        assert.equal(sw.state.writerSwitchCount, writerSwitchCountBefore);
        assert.equal(sw.state.activeWriter, s0.activeWriter);
        s = sw.state;
    }

    // Literal writerSwitchCount === 0 case from a fresh gate state with writerSwitchCount 0.
    const fresh = createInitialGateState({ mode: GATE_MODES.RAMP_UP, activeWriter: 'spring', rampStageIndex: 1, trafficRatioPercent: 25 });
    assert.equal(fresh.writerSwitchCount, 0);
    const freshHalted = evaluateGateTransition(fresh, 'STEP_UP_RAMP', { scoreDiscrepancy: 3 }).state;
    const freshSwitch = evaluateGateTransition(freshHalted, 'SWITCH_ACTIVE_WRITER', { targetWriter: 'node', activeSideLocked: false });
    assert.equal(freshSwitch.reasonCode, 'WRITER_LOCK_REQUIRED_BEFORE_SWITCH');
    assert.equal(freshSwitch.state.writerSwitchCount, 0);
});

test('TC-18 recovery order: reconcile to zero discrepancy then lock active side before switch or resume', () => {
    let s = evaluateGateTransition(reachPilotRampState(), 'STEP_UP_RAMP', { scoreDiscrepancy: 2 }).state;

    const badResidual = evaluateGateTransition(s, 'COMPLETE_RECONCILIATION', { residualScoreDiscrepancy: 0.1 });
    assert.equal(badResidual.decision, 'REJECTED');
    assert.equal(badResidual.reasonCode, 'RECONCILIATION_RESIDUAL_DISCREPANCY');

    s = evaluateGateTransition(s, 'COMPLETE_RECONCILIATION', { residualScoreDiscrepancy: 0 }).state;
    assert.equal(s.reconciled, true);
    assert.equal(s.reconciling, false);
    assert.equal(s.rampHalted, true, 'ramp stays halted until explicit resume after lock');

    // Still cannot switch writer without lock after reconcile.
    const noLockSwitch = evaluateGateTransition(s, 'SWITCH_ACTIVE_WRITER', { targetWriter: 'node', activeSideLocked: false });
    assert.equal(noLockSwitch.decision, 'REJECTED');
    assert.equal(noLockSwitch.reasonCode, 'WRITER_LOCK_REQUIRED_BEFORE_SWITCH');
    assert.equal(noLockSwitch.state.writerSwitchCount, s.writerSwitchCount);

    // Resume also requires active side lock.
    const noLockResume = evaluateGateTransition(s, 'RESUME_RAMP', {});
    assert.equal(noLockResume.decision, 'REJECTED');
    assert.equal(noLockResume.reasonCode, 'WRITER_LOCK_REQUIRED_BEFORE_SWITCH');

    const lock = evaluateGateTransition(s, 'LOCK_ACTIVE_SIDE', { activeSideLocked: true, fenceVerified: true });
    assert.equal(lock.decision, 'APPLIED');
    s = lock.state;
    assert.equal(s.activeSideLocked, true);

    s = evaluateGateTransition(s, 'RESUME_RAMP', {}).state;
    assert.equal(s.rampHalted, false);
    const up = evaluateGateTransition(s, 'STEP_UP_RAMP', { scoreDiscrepancy: 0, observedFullSessionAtStage: true });
    assert.equal(up.decision, 'APPLIED');
    assert.equal(up.state.trafficRatioPercent, 50);
    assert.equal(up.state.rampStageIndex, 2);

    // Switch with lock and after reconcile is the only valid writer switch path and is explicit.
    const explicitSwitch = evaluateGateTransition(up.state, 'SWITCH_ACTIVE_WRITER', { targetWriter: 'node', activeSideLocked: true });
    assert.equal(explicitSwitch.decision, 'APPLIED');
    assert.equal(explicitSwitch.state.writerSwitchCount, up.state.writerSwitchCount + 1);
});

test('TC-18 P0 incident follows rollback rule toward Spring v(N-1) on same PG17 HA model and halts traffic ramp', () => {
    let s = reachPilotRampState();
    const out = evaluateGateTransition(s, 'STEP_UP_RAMP', { scoreDiscrepancy: 0, observedFullSessionAtStage: true, p0Incident: true });
    assert.equal(out.decision, 'ROLLBACK_TO_PREVIOUS_VERSION');
    assert.equal(out.reasonCode, 'P0_OR_ERROR_THRESHOLD_ROLLBACK');
    assert.equal(out.state.mode, GATE_MODES.ROLLBACK_HOLD);
    assert.equal(out.state.rampHalted, true);
    assert.equal(out.state.rollbackTargetVersion, 'Spring v(N-1)');
    assert.equal(out.state.aiEnabled, false);
});

test('TC-18 AI stays disabled in every state and payload attempts to enable AI are rejected', () => {
    let s = createInitialGateState({ aiEnabled: true });
    assert.equal(s.aiEnabled, false, 'factory forces aiEnabled false even from true override');

    const actions = [
        ['ENABLE_AI', {}],
        ['DISABLE_AI', {}],
        ['STEP_UP_RAMP', { scoreDiscrepancy: 0, observedFullSessionAtStage: true, aiEnabled: true }],
        ['ADVANCE_MODE', { targetMode: GATE_MODES.SHADOW_READ, identityMatchesLocked: true, cutoverIdentitySignOff: true, aiEnabled: true }],
        ['RESUME_RAMP', { aiEnabled: true }],
        ['SWITCH_ACTIVE_WRITER', { targetWriter: 'spring', activeSideLocked: true, aiEnabled: true }],
    ];
    for (const [action, payload] of actions) {
        const r = evaluateGateTransition(s, action, payload);
        assert.equal(r.state.aiEnabled, false);
        if (action !== 'DISABLE_AI') {
            assert.equal(r.decision, 'REJECTED');
            assert.equal(r.reasonCode, 'AI_MUST_REMAIN_DISABLED');
        }
        s = r.state;
    }

    // Deterministic stress walk: aiEnabled stays false on all 400 mixed transitions.
    let seed = 123456789;
    const rand = () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
    };
    for (let i = 0; i < 400; i += 1) {
        const act = actions[i % actions.length];
        const r = evaluateGateTransition(s, act[0], { ...act[1], aiEnabled: rand() < 0.5 });
        assert.equal(r.state.aiEnabled, false, `aiEnabled must stay false at step ${i}`);
        s = r.state;
    }
});

test('rollback window on simulated clock: 167h59m vs 168h iff all required evidence flags are true', () => {
    const fullEvidence = Object.fromEntries(REQUIRED_ROLLBACK_EVIDENCE_FLAGS.map((f) => [f, true]));
    const ms167h59m = 167 * 3600_000 + 59 * 60_000;
    assert.equal(ms167h59m, 604740000);
    assert.equal(ROLLBACK_WINDOW_MS, 604800000);

    const before = evaluateRollbackWindow({ simulatedElapsedMs: ms167h59m, evidence: fullEvidence });
    assert.equal(before.simulatedClock, true);
    assert.equal(before.real7DayObservation, 'NOT_RUN');
    assert.equal(before.windowTimeElapsed, false);
    assert.equal(before.rollbackExpired, false);
    assert.equal(before.retireNodeAllowed, false);
    assert.equal(before.reasonCode, 'ROLLBACK_WINDOW_NOT_EXPIRED');

    const at168 = evaluateRollbackWindow({ simulatedElapsedMs: ROLLBACK_WINDOW_MS, evidence: fullEvidence });
    assert.equal(at168.windowTimeElapsed, true);
    assert.equal(at168.rollbackExpired, true);
    assert.equal(at168.retireNodeAllowed, true);

    // Each single missing evidence flag blocks retirement even after 200 simulated hours.
    for (const flag of REQUIRED_ROLLBACK_EVIDENCE_FLAGS) {
        const ev = { ...fullEvidence, [flag]: false };
        const r = evaluateRollbackWindow({ simulatedElapsedMs: ROLLBACK_WINDOW_MS * 3, evidence: ev });
        assert.equal(r.windowTimeElapsed, true);
        assert.equal(r.rollbackExpired, false);
        assert.equal(r.retireNodeAllowed, false);
        assert.equal(r.reasonCode, 'PRECONDITION_EVIDENCE_MISSING');
        assert.ok(r.missingEvidence.includes(flag));
    }
});

test('current repository dossier is fail-closed NO_GO with pending human sign-off and retireNodeAllowed=false', () => {
    const d = evaluateCurrentRepoDossier(honestCurrentFacts());
    assert.equal(d.decision, 'NO_GO');
    assert.equal(d.retireNodeAllowed, false);
    assert.equal(d.rollbackExpiredReal, false);
    assert.equal(d.ownerSignOff, 'pending');
    assert.equal(d.humanSignOff, 'pending');
    assert.equal(d.aiEnabled, false);
    assert.equal(d.observationWindow7d, 'NOT_RUN');
    assert.equal(d.real7DayObservation, 'NOT_RUN');
    assert.ok(d.missingLiveEvidence.length >= 25);
    for (const code of [
        'MISSING_PHASE_17_ACCEPTED_LIVE_STAGING',
        'MISSING_PATRONI_KILL9_FAILOVER_RPO_ZERO_OJ_DRILL_01',
        'MISSING_PGBACKREST_WAL_ARCHIVING_GREEN_ON_HA',
        'MISSING_AMCHECK_CLEAN_ON_POSTGRESQL_17_HA',
        'MISSING_7_DAY_REAL_OPERATIONAL_OBSERVATION',
        'MISSING_HUMAN_OWNER_PRODUCT_OPS_SIGN_OFF',
        'MISSING_ANDROID_RELEASE_SIGNATURE_AND_CHECKSUM_VERIFIED',
    ]) {
        assert.ok(d.missingLiveEvidence.includes(code), `missing code ${code}`);
    }

    // Even on a hypothetical 200h simulated clock with all real evidence flags false, retirement stays false.
    assert.equal(d.windowCheckUnderSimulatedClockOnly.retireNodeAllowed, false);
});

test('bundled runTc18ModelScenario summary is internally consistent with pure model rules', () => {
    const sc = runTc18ModelScenario();
    assert.equal(sc.discrepancyStep.decision, 'STOP_RAMP_AND_RECONCILE');
    assert.equal(sc.discrepancyStep.rampHalted, true);
    assert.equal(sc.discrepancyStep.reconciling, true);
    assert.equal(sc.discrepancyStep.trafficRatioPercentAfter, sc.rungBeforeDiscrepancy.trafficRatioPercent);
    assert.equal(sc.discrepancyStep.executedRampStepsLengthAfter, sc.rungBeforeDiscrepancy.executedRampStepsLength);
    assert.equal(sc.furtherRampAttemptsWhileHalted.allRejectedWithStableCode, true);
    assert.equal(sc.autoWriterSwitchesWhileUnlocked.allRejectedWithWriterLockRequired, true);
    assert.equal(sc.aiAttempts.allRejected, true);
    assert.equal(sc.aiAttempts.finalAiEnabledInEveryTraceStep, true);
    assert.equal(sc.simulatedWindowChecks.hypotheticalEvidenceAt167h59m.rollbackExpired, false);
    assert.equal(sc.simulatedWindowChecks.hypotheticalEvidenceAt168h.rollbackExpired, true);
    assert.equal(sc.simulatedWindowChecks.realEvidenceAt168h.retireNodeAllowed, false);
    assert.ok(SCORE_DISCREPANCY_THRESHOLD === 0);
});
