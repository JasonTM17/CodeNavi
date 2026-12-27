/**
 * Phase 18 / TC-18 pure traffic-cutover gate model (offline, deterministic, no I/O).
 *
 * Honesty contract:
 * - Importing this module performs zero filesystem, process, network or Docker work.
 * - This is a MODEL of the Phase 18 gate state machine, not evidence of live staging traffic
 *   switching, real Spring HTTP traffic, Patroni HA failover, pgBackRest WAL archiving on HA,
 *   or a real 7-day operational observation window.
 * - Human decision roles are simulated policy roles: ownerSignOff stays 'pending' and
 *   humanSignOff stays 'pending' unless a caller inspects a hypothetical model fixture.
 * - `aiEnabled` is forced to false on every transition regardless of input payload.
 * - Plan numbers vs illustrative model numbers: plan.md specifies rollout groups
 *   (Nhóm nội bộ -> một lớp thử -> nhóm rộng hơn -> toàn bộ) and Android channels, and does
 *   NOT state numeric traffic percentages. Numeric ratios below are illustrative model
 *   values explicitly labelled illustrative.
 */

export const SCORE_DISCREPANCY_THRESHOLD = 0;
export const ROLLBACK_WINDOW_HOURS = 168;
export const ROLLBACK_WINDOW_MS = ROLLBACK_WINDOW_HOURS * 3600 * 1000;

export const GATE_MODES = Object.freeze({
    PRE_CUTOVER: 'PRE_CUTOVER',
    SHADOW_READ: 'SHADOW_READ',
    WRITE_CUTOVER: 'WRITE_CUTOVER',
    RAMP_UP: 'RAMP_UP',
    ROLLBACK_HOLD: 'ROLLBACK_HOLD',
    HOLD_FOR_ROLLBACK_WINDOW: 'HOLD_FOR_ROLLBACK_WINDOW',
    ROLLBACK_EXPIRED: 'ROLLBACK_EXPIRED',
});

export const RAMP_STAGES = Object.freeze([
    Object.freeze({
        id: 'internal',
        planGroupLabel: 'Nhóm nội bộ',
        androidChannelLabel: 'kênh nội bộ',
        illustrativeTrafficPercent: 5,
        ratioSource: 'illustrative-model-not-plan-number',
    }),
    Object.freeze({
        id: 'pilot_class',
        planGroupLabel: 'Một lớp thử',
        androidChannelLabel: 'lớp thử',
        illustrativeTrafficPercent: 25,
        ratioSource: 'illustrative-model-not-plan-number',
    }),
    Object.freeze({
        id: 'wider_group',
        planGroupLabel: 'Nhóm rộng hơn',
        androidChannelLabel: 'nhóm rộng',
        illustrativeTrafficPercent: 50,
        ratioSource: 'illustrative-model-not-plan-number',
    }),
    Object.freeze({
        id: 'public',
        planGroupLabel: 'Toàn bộ (công khai sau duyệt)',
        androidChannelLabel: 'công khai sau duyệt',
        illustrativeTrafficPercent: 100,
        ratioSource: 'illustrative-model-not-plan-number',
    }),
]);

export const REQUIRED_ROLLBACK_EVIDENCE_FLAGS = Object.freeze([
    'real7DayObservationComplete',
    'pgBackRestWalArchiveGreen',
    'patroniSyncStandbyRpoZero',
    'amcheckCleanOnHa',
    'springRollbackCompatibilityTested',
    'phase17Accepted',
    'phase14AndroidDossierComplete',
    'ownerSignOffApproved',
]);

const VALID_WRITERS = new Set(['node', 'spring']);

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

export function createInitialGateState(overrides = {}) {
    return {
        mode: GATE_MODES.PRE_CUTOVER,
        activeWriter: 'node',
        activeSideLocked: false,
        writerSwitchCount: 0,
        writerSwitchAttemptsBlocked: 0,
        rampStageIndex: 0,
        trafficRatioPercent: 0,
        executedRampSteps: [],
        rampHalted: false,
        reconciling: false,
        reconciled: true,
        scoreDiscrepancyThreshold: SCORE_DISCREPANCY_THRESHOLD,
        discrepancyHalts: 0,
        rampRequestsRejected: 0,
        sideEffectBlockedCount: 0,
        readForwardedCount: 0,
        trialGroupWithdrawals: 0,
        rollbackCount: 0,
        rollbackTargetVersion: null,
        phase17ReturnedCount: 0,
        aiEnabled: false,
        aiEnableAttemptsBlocked: 0,
        simulatedClock: true,
        real7DayObservation: 'NOT_RUN',
        observationWindow7d: 'NOT_RUN',
        ownerSignOff: 'pending',
        humanSignOff: 'pending',
        stopDecisionRole: 'simulatedHumanDecisionRole',
        ...clone(overrides),
        aiEnabled: false,
    };
}

function reject(state, reasonCode, extra = {}) {
    const next = clone(state);
    next.aiEnabled = false;
    Object.assign(next, extra);
    return { state: next, decision: 'REJECTED', reasonCode, action: extra.lastAction ?? null };
}

function apply(state, reasonCode, patch, decision = 'APPLIED') {
    const next = clone(state);
    next.aiEnabled = false;
    Object.assign(next, patch);
    return { state: next, decision, reasonCode };
}

/**
 * Pure gate transition. Never mutates `state`.
 * Actions:
 * - ADVANCE_MODE { targetMode, ...evidenceFlags, aiEnabled? }
 * - STEP_UP_RAMP { scoreDiscrepancy?, observedFullSessionAtStage?, errorRateBreach?, p0Incident? }
 * - RESUME_RAMP {}
 * - COMPLETE_RECONCILIATION { residualScoreDiscrepancy }
 * - LOCK_ACTIVE_SIDE { activeSideLocked, fenceVerified }
 * - SWITCH_ACTIVE_WRITER { targetWriter, activeSideLocked? }
 * - READ_REQUEST { readOnly, writesSession?, writesAudit?, writesDurableCache?, writesStats? }
 * - WITHDRAW_TRIAL_GROUP { scoreDiscrepancy?, errorRateBreach? } (plan rule: "Nếu sai thì rút nhóm thử")
 * - ENABLE_AI / DISABLE_AI
 */
export function evaluateGateTransition(state, action, payload = {}) {
    const input = payload && typeof payload === 'object' ? payload : {};

    // AI gate: aiEnabled is hard-pinned false; explicit attempts to enable AI are rejected.
    if (input.aiEnabled === true || action === 'ENABLE_AI') {
        const next = clone(state);
        next.aiEnabled = false;
        next.aiEnableAttemptsBlocked = (Number(state.aiEnableAttemptsBlocked) || 0) + 1;
        return {
            state: next,
            decision: 'REJECTED',
            reasonCode: 'AI_MUST_REMAIN_DISABLED',
            action,
        };
    }

    if (action === 'DISABLE_AI') {
        return apply(state, 'AI_KEPT_DISABLED', { aiEnabled: false });
    }

    if (action === 'READ_REQUEST') {
        const sideEffects = [
            input.readOnly !== true,
            input.writesSession !== false,
            input.writesAudit !== false,
            input.writesDurableCache !== false,
            input.writesStats !== false,
        ];
        const hasSideEffect = sideEffects.some(Boolean);
        if (hasSideEffect) {
            return apply(
                state,
                'SIDE_EFFECT_REQUEST_BLOCKED_FROM_SHARED_SOURCE',
                { sideEffectBlockedCount: state.sideEffectBlockedCount + 1 },
                'BLOCKED_SIDE_EFFECT',
            );
        }
        return apply(
            state,
            'READ_ONLY_CONFIRMED_SHADOW_FORWARD_NODE_REMAINS_WRITER',
            { readForwardedCount: state.readForwardedCount + 1, activeWriter: state.activeWriter },
            'SHADOW_READ_FORWARDED',
        );
    }

    if (action === 'WITHDRAW_TRIAL_GROUP') {
        const disc = Math.abs(Number(input.scoreDiscrepancy ?? 0));
        const bad = input.errorRateBreach === true || (Number.isFinite(disc) && disc > state.scoreDiscrepancyThreshold);
        if (!bad) {
            return reject(state, 'NO_DISCREPANCY_TO_WITHDRAW');
        }
        // Plan Phase 18 "Chuyển đọc": "Nếu sai thì rút nhóm thử".
        const next = clone(state);
        next.aiEnabled = false;
        next.mode = state.mode === GATE_MODES.SHADOW_READ ? GATE_MODES.PRE_CUTOVER : GATE_MODES.RAMP_UP;
        next.trafficRatioPercent = 0;
        next.trialGroupWithdrawals += 1;
        return {
            state: next,
            decision: 'WITHDRAW_TRIAL_GROUP',
            reasonCode: 'TRIAL_GROUP_WITHDRAWN_PER_PLAN',
            action,
        };
    }

    if (action === 'COMPLETE_RECONCILIATION') {
        if (!state.reconciling) return reject(state, 'NOT_IN_RECONCILIATION');
        const residual = Number(input.residualScoreDiscrepancy);
        if (!Number.isFinite(residual) || Math.abs(residual) > state.scoreDiscrepancyThreshold) {
            return reject(state, 'RECONCILIATION_RESIDUAL_DISCREPANCY');
        }
        return apply(state, 'RECONCILIATION_COMPLETED_ZERO_DISCREPANCY', {
            reconciled: true,
            reconciling: false,
        });
    }

    if (action === 'LOCK_ACTIVE_SIDE') {
        if (input.activeSideLocked !== true || input.fenceVerified !== true) {
            return reject(state, 'WRITER_LOCK_REQUIRED_BEFORE_SWITCH');
        }
        return apply(state, 'ACTIVE_SIDE_LOCKED_AND_FENCED', { activeSideLocked: true });
    }

    if (action === 'SWITCH_ACTIVE_WRITER') {
        if (state.activeSideLocked !== true || input.activeSideLocked === false) {
            return apply(
                state,
                'WRITER_LOCK_REQUIRED_BEFORE_SWITCH',
                { writerSwitchAttemptsBlocked: state.writerSwitchAttemptsBlocked + 1 },
                'REJECTED',
            );
        }
        if (state.reconciling || !state.reconciled) {
            return apply(
                state,
                'RECONCILIATION_NOT_COMPLETE',
                { writerSwitchAttemptsBlocked: state.writerSwitchAttemptsBlocked + 1 },
                'REJECTED',
            );
        }
        const target = input.targetWriter;
        if (!VALID_WRITERS.has(target) || target === state.activeWriter) {
            return apply(
                state,
                'INVALID_WRITER_TARGET',
                { writerSwitchAttemptsBlocked: state.writerSwitchAttemptsBlocked + 1 },
                'REJECTED',
            );
        }
        return apply(state, 'WRITER_SWITCH_AFTER_LOCK_AND_RECONCILE', {
            activeWriter: target,
            writerSwitchCount: state.writerSwitchCount + 1,
            activeSideLocked: true,
        });
    }

    if (action === 'STEP_UP_RAMP') {
        if (state.mode !== GATE_MODES.RAMP_UP) {
            return reject(state, 'NOT_IN_RAMP_UP_MODE');
        }
        if (state.rampHalted || state.reconciling) {
            return apply(
                state,
                'RAMP_HALTED_PENDING_RECONCILIATION',
                { rampRequestsRejected: state.rampRequestsRejected + 1 },
                'REJECTED',
            );
        }
        const rawDisc = input.scoreDiscrepancy === undefined ? 0 : Number(input.scoreDiscrepancy);
        const disc = Number.isFinite(rawDisc) ? Math.abs(rawDisc) : Infinity;
        if (disc > state.scoreDiscrepancyThreshold) {
            return apply(
                state,
                'SCORE_DISCREPANCY_BEFORE_STEP_UP',
                {
                    rampHalted: true,
                    reconciling: true,
                    reconciled: false,
                    activeSideLocked: false,
                    discrepancyHalts: state.discrepancyHalts + 1,
                },
                'STOP_RAMP_AND_RECONCILE',
            );
        }
        if (input.p0Incident === true || input.errorRateBreach === true) {
            return apply(
                state,
                'P0_OR_ERROR_THRESHOLD_ROLLBACK',
                {
                    mode: GATE_MODES.ROLLBACK_HOLD,
                    rampHalted: true,
                    rollbackCount: state.rollbackCount + 1,
                    rollbackTargetVersion: 'Spring v(N-1)',
                    trafficRatioPercent: 0,
                    activeSideLocked: false,
                },
                'ROLLBACK_TO_PREVIOUS_VERSION',
            );
        }
        if (input.observedFullSessionAtStage !== true) {
            return apply(
                state,
                'STAGE_OBSERVATION_INCOMPLETE',
                { rampRequestsRejected: state.rampRequestsRejected + 1 },
                'REJECTED',
            );
        }
        if (state.rampStageIndex >= RAMP_STAGES.length - 1) {
            return apply(state, 'ENTERED_7D_OBSERVATION_WINDOW', {
                mode: GATE_MODES.HOLD_FOR_ROLLBACK_WINDOW,
                activeSideLocked: false,
            });
        }
        const nextIndex = state.rampStageIndex + 1;
        const nextStage = RAMP_STAGES[nextIndex];
        const stepEntry = {
            stageId: nextStage.id,
            planGroupLabel: nextStage.planGroupLabel,
            trafficRatioPercent: nextStage.illustrativeTrafficPercent,
            ratioSource: nextStage.ratioSource,
            scoreDiscrepancyAtCheck: 0,
        };
        return apply(state, 'RAMP_STEP_UP_AFTER_CLEAN_CHECK', {
            rampStageIndex: nextIndex,
            trafficRatioPercent: nextStage.illustrativeTrafficPercent,
            executedRampSteps: [...state.executedRampSteps, stepEntry],
        });
    }

    if (action === 'RESUME_RAMP') {
        if (state.reconciling || !state.reconciled) {
            return reject(state, 'RECONCILIATION_NOT_COMPLETE');
        }
        if (!state.activeSideLocked) {
            return reject(state, 'WRITER_LOCK_REQUIRED_BEFORE_SWITCH');
        }
        if (!state.rampHalted) return reject(state, 'RAMP_NOT_HALTED');
        return apply(state, 'RAMP_RESUMED_AFTER_RECONCILE_AND_LOCK', { rampHalted: false });
    }

    if (action === 'ADVANCE_MODE') {
        const target = input.targetMode;
        if (target === GATE_MODES.SHADOW_READ) {
            if (state.mode !== GATE_MODES.PRE_CUTOVER) return reject(state, 'INVALID_MODE_TRANSITION');
            if (input.identityMatchesLocked !== true) {
                return {
                    state: apply(state, 'IDENTITY_MISMATCH_RETURN_TO_PHASE_17', {
                        phase17ReturnedCount: state.phase17ReturnedCount + 1,
                    }).state,
                    decision: 'NO_GO_RETURN_TO_PHASE_17',
                    reasonCode: 'IDENTITY_MISMATCH_RETURN_TO_PHASE_17',
                    action,
                };
            }
            if (input.cutoverIdentitySignOff !== true) {
                return reject(state, 'PRE_CUTOVER_SIGN_OFF_MISSING');
            }
            return apply(state, 'ENTERED_SHADOW_READ_NODE_ONLY_WRITER', {
                mode: GATE_MODES.SHADOW_READ,
                activeWriter: 'node',
            });
        }
        if (target === GATE_MODES.WRITE_CUTOVER) {
            if (state.mode !== GATE_MODES.SHADOW_READ) return reject(state, 'INVALID_MODE_TRANSITION');
            const required = [
                ['amcheckOk', 'MISSING_AMCHECK_ON_HA'],
                ['pgBackRestWalGreen', 'MISSING_PGBACKREST_WAL_GREEN'],
                ['syncStandbySync', 'MISSING_SYNC_STANDBY_RPO_ZERO'],
                ['contentSeed99AndCampaignLoaded', 'MISSING_CONTENT_SEED_FROM_GIT'],
                ['flywayExpandCompatible', 'MISSING_FLYWAY_EXPAND_COMPAT'],
                ['smokeWebOk', 'MISSING_WEB_SMOKE_BEFORE_ANDROID'],
            ];
            const missing = required.filter(([key]) => input[key] !== true).map(([, code]) => code);
            if (missing.length > 0) {
                return {
                    state: clone(state),
                    decision: 'NO_GO',
                    reasonCode: 'PRECONDITION_EVIDENCE_MISSING',
                    missingEvidence: missing,
                    action,
                };
            }
            if (input.activeSideLocked !== true) {
                return apply(
                    state,
                    'WRITER_LOCK_REQUIRED_BEFORE_SWITCH',
                    { writerSwitchAttemptsBlocked: state.writerSwitchAttemptsBlocked + 1 },
                    'REJECTED',
                );
            }
            return apply(state, 'ENTERED_WRITE_CUTOVER_AFTER_LOCK_AND_HA_GATES', {
                mode: GATE_MODES.WRITE_CUTOVER,
                activeWriter: 'spring',
                writerSwitchCount: state.writerSwitchCount + 1,
                activeSideLocked: true,
            });
        }
        if (target === GATE_MODES.RAMP_UP) {
            if (state.mode !== GATE_MODES.WRITE_CUTOVER) return reject(state, 'INVALID_MODE_TRANSITION');
            if (input.rollbackPathTested !== true || input.metricsObserved !== true) {
                return {
                    state: clone(state),
                    decision: 'NO_GO',
                    reasonCode: 'ROLLBACK_PATH_OR_METRICS_NOT_PROVEN',
                    missingEvidence: [
                        ...(input.rollbackPathTested === true ? [] : ['MISSING_TESTED_ROLLBACK_PATH']),
                        ...(input.metricsObserved === true ? [] : ['MISSING_PER_STEP_ERROR_LATENCY_DISCREPANCY_METRICS']),
                    ],
                    action,
                };
            }
            const first = RAMP_STAGES[0];
            return apply(state, 'ENTERED_RAMP_UP_FIRST_GROUP', {
                mode: GATE_MODES.RAMP_UP,
                rampStageIndex: 0,
                trafficRatioPercent: first.illustrativeTrafficPercent,
                rampHalted: false,
                executedRampSteps: [
                    {
                        stageId: first.id,
                        planGroupLabel: first.planGroupLabel,
                        trafficRatioPercent: first.illustrativeTrafficPercent,
                        ratioSource: first.ratioSource,
                        scoreDiscrepancyAtCheck: 0,
                    },
                ],
            });
        }
        return reject(state, 'UNSUPPORTED_TARGET_MODE');
    }

    return reject(state, 'UNKNOWN_GATE_ACTION');
}

export function evaluateRollbackWindow({ simulatedElapsedMs = 0, evidence = {} } = {}) {
    const ms = Number(simulatedElapsedMs);
    const safeMs = Number.isFinite(ms) && ms >= 0 ? ms : 0;
    const windowTimeElapsed = safeMs >= ROLLBACK_WINDOW_MS;
    const missingEvidence = REQUIRED_ROLLBACK_EVIDENCE_FLAGS.filter((flag) => evidence?.[flag] !== true);
    const rollbackExpired = windowTimeElapsed && missingEvidence.length === 0;
    const retireNodeAllowed = rollbackExpired;
    const reasonCode = !windowTimeElapsed
        ? 'ROLLBACK_WINDOW_NOT_EXPIRED'
        : missingEvidence.length > 0
          ? 'PRECONDITION_EVIDENCE_MISSING'
          : 'ROLLBACK_WINDOW_EXPIRED_AND_EVIDENCE_COMPLETE';
    return {
        simulatedClock: true,
        clockBasis: 'injected simulatedElapsedMs (NOT wall-clock observation)',
        real7DayObservation: 'NOT_RUN',
        observationWindow7d: 'NOT_RUN',
        simulatedElapsedMs: safeMs,
        simulatedElapsedHours: safeMs / 3600000,
        rollbackWindowMs: ROLLBACK_WINDOW_MS,
        windowTimeElapsed,
        rollbackExpired,
        retireNodeAllowed,
        reasonCode,
        missingEvidence,
    };
}

/**
 * Honest dossier evaluation for the repository's real current state.
 * `facts` carries only real observed facts; live-only items stay false / 'NOT_RUN' / 'pending'.
 */
export function evaluateCurrentRepoDossier(facts = {}) {
    const missingLiveEvidence = [];
    const pushMissing = (cond, code) => {
        if (!cond) missingLiveEvidence.push(code);
    };

    pushMissing(facts.lockedCandidateIdentity?.matchesPhase17 === true, 'MISSING_LOCKED_CANDIDATE_IDENTITY_MATCH_WITH_17');
    pushMissing(facts.androidSignedPackageVerified === true, 'MISSING_ANDROID_RELEASE_SIGNATURE_AND_CHECKSUM_VERIFIED');
    pushMissing(facts.versionCodeAndShaAndDigestLocked === true, 'MISSING_VERSIONCODE_SHA_DIGEST_CHECKSUM_LOCK');
    pushMissing(facts.phase14AndroidDossierComplete === true, 'MISSING_PHASE_14_ANDROID_DOSSIER_COMPLETE');
    pushMissing(facts.phase17Accepted === true, 'MISSING_PHASE_17_ACCEPTED_LIVE_STAGING');
    pushMissing(facts.phase99SignedOff === true, 'MISSING_PHASE_99_SIGNED_REHEARSAL_APPROVAL');
    pushMissing(facts.springStagingHttpLiveTested === true, 'MISSING_SPRING_STAGING_HTTP_LIVE_REHEARSAL');
    pushMissing(facts.nodeStagingHttpLiveTested === true, 'MISSING_NODE_STAGING_HTTP_LIVE_REHEARSAL');
    pushMissing(facts.androidWebSpringWorkersM01M16 === true, 'MISSING_M01_M16_ON_ANDROID_WEB_SPRING_REAL_WORKERS');
    pushMissing(facts.patroniKill9FailoverRpoZero === true, 'MISSING_PATRONI_KILL9_FAILOVER_RPO_ZERO_OJ_DRILL_01');
    pushMissing(facts.amcheckCleanOnHa === true, 'MISSING_AMCHECK_CLEAN_ON_POSTGRESQL_17_HA');
    pushMissing(facts.pgBackRestWalArchiveGreen === true, 'MISSING_PGBACKREST_WAL_ARCHIVING_GREEN_ON_HA');
    pushMissing(facts.pgBackRestPitrAndTombstoneReplay === true, 'MISSING_PGBACKREST_PITR_TOMBSTONE_REPLAY_DRILL');
    pushMissing(facts.syncStandbyRpoZero === true, 'MISSING_SYNC_STANDBY_RPO_ZERO_STATUS');
    pushMissing(facts.pgBouncerVerified === true, 'MISSING_PGBOUNCER_TRANSACTION_POOL_VERIFIED');
    pushMissing(facts.springVnVnMinus1RollbackTested === true, 'MISSING_SPRING_VN_VN_MINUS_1_ROLLBACK_DRILL_ON_HA');
    pushMissing(facts.contentSeed99CampaignGitVerified === true, 'MISSING_99_PROBLEMS_12_CAMPAIGNS_GIT_CONTENT_SEED_RUNS');
    pushMissing(facts.flywayV0001ToV0013ExpandVerified === true, 'MISSING_FLYWAY_V0001_V0013_EXPAND_COMPAT_VERIFIED');
    pushMissing(facts.webSmokeBeforeAndroidLive === true, 'MISSING_WEB_LOGIN_SUBMIT_CANCEL_GRADE_D6_SMOKE_LIVE');
    pushMissing(facts.zeroMongoDbProductionVerified === true, 'MISSING_ZERO_MONGODB_PRODUCTION_EVIDENCE');
    pushMissing(facts.ownerSignOffApproved === true, 'MISSING_HUMAN_OWNER_PRODUCT_OPS_SIGN_OFF');
    pushMissing(facts.onCallPersonnelConfirmed === true, 'MISSING_ON_CALL_PERSONNEL_CONFIRMATION');
    pushMissing(facts.stopDecisionHumanNamed === true, 'MISSING_HUMAN_STOP_DECISION_MAKER_SIGN_OFF');
    pushMissing(facts.sevenDayRealObservationComplete === true, 'MISSING_7_DAY_REAL_OPERATIONAL_OBSERVATION');
    pushMissing(facts.rollbackWindowApprovedExpired === true, 'MISSING_APPROVED_ROLLBACK_WINDOW_EXPIRY');
    pushMissing(facts.costSloPostReleaseChecked === true, 'MISSING_POST_RELEASE_COST_SLO_LEGACY_ERROR_CHECKS');
    pushMissing(facts.androidPublicRolloutApproved === true, 'MISSING_ANDROID_PUBLIC_RELEASE_CHANNEL_APPROVAL');

    const windowEval = evaluateRollbackWindow({
        simulatedElapsedMs: Number(facts.simulatedElapsedMs ?? ROLLBACK_WINDOW_MS * 2),
        evidence: {
            real7DayObservationComplete: facts.sevenDayRealObservationComplete === true,
            pgBackRestWalArchiveGreen: facts.pgBackRestWalArchiveGreen === true,
            patroniSyncStandbyRpoZero: facts.patroniSyncStandbyRpoZero ?? facts.syncStandbyRpoZero === true,
            amcheckCleanOnHa: facts.amcheckCleanOnHa === true,
            springRollbackCompatibilityTested: facts.springVnVnMinus1RollbackTested === true,
            phase17Accepted: facts.phase17Accepted === true,
            phase14AndroidDossierComplete: facts.phase14AndroidDossierComplete === true,
            ownerSignOffApproved: facts.ownerSignOffApproved === true,
        },
    });

    return {
        decision: missingLiveEvidence.length === 0 ? 'ELIGIBLE_FOR_HUMAN_REVIEW_ONLY' : 'NO_GO',
        retireNodeAllowed: false,
        rollbackExpiredReal: false,
        windowCheckUnderSimulatedClockOnly: windowEval,
        mode: GATE_MODES.PRE_CUTOVER,
        ownerSignOff: 'pending',
        humanSignOff: 'pending',
        stopDecisionRole: 'simulatedHumanDecisionRole',
        aiEnabled: false,
        observationWindow7d: 'NOT_RUN',
        real7DayObservation: 'NOT_RUN',
        evidenceLabel: 'current-repo-real-facts-fail-closed',
        missingLiveEvidence,
        notRun: {
            springStagingHttp: 'NOT_RUN',
            nodeStagingHttp: 'NOT_RUN',
            patroniFailoverKill9: 'NOT_RUN',
            pgBackRestHaWalAndPitr: 'NOT_RUN',
            amcheckOnHa: 'NOT_RUN',
            pgBouncer: 'NOT_RUN',
            sevenDayRealObservation: 'NOT_RUN',
            androidLiveCutoverAndChannels: 'NOT_RUN',
        },
    };
}

/**
 * Independent pure-JS overlap counter for lease intervals [grantedAtMs, revokedAtMs).
 * Used to cross-check the SQL interval-overlap query on writer_lease_history.
 */
export function countLeaseOverlaps(leases = []) {
    let overlaps = 0;
    const openEnd = Number.POSITIVE_INFINITY;
    for (let i = 0; i < leases.length; i += 1) {
        for (let j = i + 1; j < leases.length; j += 1) {
            const a = leases[i];
            const b = leases[j];
            if (a.writer === b.writer) continue;
            const aStart = Number(a.grantedAtMs);
            const aEnd = a.revokedAtMs === null || a.revokedAtMs === undefined ? openEnd : Number(a.revokedAtMs);
            const bStart = Number(b.grantedAtMs);
            const bEnd = b.revokedAtMs === null || b.revokedAtMs === undefined ? openEnd : Number(b.revokedAtMs);
            if (aStart < bEnd && bStart < aEnd) overlaps += 1;
        }
    }
    return overlaps;
}
