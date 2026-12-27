import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { runTutorOpsPhase93Audit, EVIDENCE_REL } from '../../infra/release/tutor-ops-phase93-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Phase 93: ledger caps/reserve-before-call/reconcile/telemetry, approved-digest cap, duplicate dedup, and real HTTP Run/Submit with AI disabled', { timeout: 90000 }, async () => {
    const live = await runTutorOpsPhase93Audit();
    const committed = JSON.parse(readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8'));
    assert.deepEqual(live.summary, committed.summary, 'deterministic summary matches committed evidence');

    const s = live.summary;
    assert.equal(s.pythonStdlibUnittestSuites.failures, 0);
    assert.equal(s.pythonStdlibUnittestSuites.errors, 0);
    assert.equal(s.pythonStdlibUnittestSuites.skipped, 0);
    assert.ok(s.pythonStdlibUnittestSuites.testsRun >= 35);

    for (const [k, v] of Object.entries(s.capsPerUserDayTurn)) {
        if (typeof v === 'boolean') assert.equal(v, true, `caps invariant ${k}`);
    }
    assert.equal(s.capsPerUserDayTurn.dailyBudgetExhaustedCode, 'DAILY_BUDGET_EXHAUSTED');
    assert.equal(s.capsPerUserDayTurn.perTurnOverCapCode, 'TURN_LIMIT_EXCEEDED');
    assert.equal(s.capsPerUserDayTurn.perTurnOverCapHoldZero, true);
    assert.equal(s.capsPerUserDayTurn.userDailyRateLimitCode, 'RATE_LIMITED');
    assert.equal(s.capsPerUserDayTurn.reconcileByRequestIdState, 'settled');

    // Approved cap bound to approvedConfigDigest: never exceeded, tampered budget rejected.
    const ac = s.approvedCap;
    assert.equal(ac.stressOccupiedNeverExceedsCap, true);
    assert.ok(ac.stressPerUserMaxOccupiedUsd <= ac.approvedDailyCapUsd);
    assert.equal(ac.concurrentDuplicateNonReplayGrants, 1);
    assert.equal(ac.concurrentDuplicateReservedHoldUsd, 60);
    assert.equal(ac.tamperedBudgetGateEnabled, false);
    assert.equal(ac.tamperedBudgetReason, 'CONFIGURATION_DRIFT');
    assert.equal(ac.tamperedBudgetConfigurationDrift, true);
    assert.equal(ac.realOwnerSignOff, false, 'honest simulated drill owner sign-off label');

    // Telemetry: exact tokens, sanitized error codes, 0 canary leaks; explicit happy-path auto-step finding.
    assert.equal(s.telemetry.promptTokensTotal, 260);
    assert.equal(s.telemetry.completionTokensTotal, 120);
    assert.equal(s.telemetry.nonEnumErrorKeysCount, 0);
    assert.equal(s.telemetry.secretOrRawErrorLeakCountInTelemetryJson, 0);
    assert.equal(s.telemetry.customNamedStepModelGenerateP95Exact, 100);
    assert.deepEqual(s.telemetry.executeHappyPathAutoStepKeysSorted, ['estimate', 'provider', 'request_total', 'reserve', 'settle']);
    assert.deepEqual(s.telemetry.tutorServiceAskTutorAutoStepKeysSorted, ['estimate', 'provider', 'request_total', 'reserve', 'settle']);
    assert.deepEqual(s.telemetry.estimateFailureAutoStepKeysSorted, ['estimate']);
    assert.equal(s.telemetry.executeSubStepsReserveProviderSettleAutoTimedOnHappyPath, true);

    // AI disabled still runs and submits for real via HTTP + real sysdesign_sim executor.
    const f = s.aiDisabledRealJudgeFlow;
    assert.equal(f.tutorOffGateChecksPassed, true);
    assert.equal(f.tutorProviderSpyCallsAcrossAllGates, 0);
    assert.equal(f.realHttpRunAdmissionStatus, 202);
    assert.equal(f.realHttpRunVerdict, 'AC');
    assert.equal(f.realHttpRunStarsAbsent, true);
    assert.equal(f.realHttpSubmitAdmissionStatus, 202);
    assert.equal(f.realHttpSubmitVerdict, 'AC');
    assert.equal(f.realHttpSubmitStars, 3);
    assert.equal(s.boundaries.realLlmCalled, false);
    assert.equal(s.boundaries.dockerUsed, false);
    assert.equal(s.boundaries.port8888Used, false);
});
