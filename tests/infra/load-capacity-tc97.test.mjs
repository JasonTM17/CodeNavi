import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
    CAPACITY_MODEL_LABEL,
    DEFAULT_CAPACITY_OPTIONS,
    DEFAULT_TARGET_PROFILE,
    O1_LIMITS,
    PILLARS,
    PRIORITY_VALUES,
    evaluateExportRoutingPolicy,
    evaluateO1,
    evaluatePoolSizing,
    mulberry32,
    runCapacityScenario,
    runOverloadScenario,
    runRejudgeStormScenario,
    runWorkerDegradationScenario,
    simulateExportIsolation,
    validateCapacityResult,
} from '../../infra/release/capacity-model.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const evidenceDir = path.join(repoRoot, 'plans', '261226-1624-codenavi-judge-roadmap', 'reports');

const readUtf8Lf = (absPath) => fs.readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');

// Shared scenario cache so each expensive simulation runs once per process (still <10s total).
const scenarios = {
    50: runCapacityScenario({ loadPct: 50, seed: 97050 }),
    100: runCapacityScenario({ loadPct: 100, seed: 97100 }),
    150: runCapacityScenario({ loadPct: 150, seed: 97150 }),
};
const degradation = runWorkerDegradationScenario();
const rejudgeCap30 = runRejudgeStormScenario({ rejudgeCapPct: 30 });
const rejudgeNoRejudgeBaseline = runRejudgeStormScenario({ rejudgeJobsPerMin: 0 });

test('TC-97 contract & target profile provenance: enum [1,5,10,50], assumed-target-profile labelled honestly', () => {
    const schema = JSON.parse(readUtf8Lf(path.join(repoRoot, 'packages/contracts/judging/job-v1.schema.json')));
    assert.deepEqual(schema.$defs.priority.enum, [1, 5, 10, 50]);
    assert.deepEqual(PRIORITY_VALUES, [1, 5, 10, 50]);
    assert.deepEqual(schema.$defs.pillar.enum, ['algorithm', 'sql', 'system_design', 'design_pattern']);

    const schedulerGo = readUtf8Lf(path.join(repoRoot, 'workers/go-runner/internal/runner/scheduler.go'));
    assert.ok(schedulerGo.includes('pickFairLocked'), 'go-runner local scheduler uses mode-weighted round-robin buckets (documented in model)');

    // Verify performance-capacity.md existence checks exactly as briefed.
    const rootPerf = path.join(repoRoot, 'reports', 'performance-capacity.md');
    const planPerf = path.join(evidenceDir, 'performance-capacity.md');
    assert.equal(fs.existsSync(rootPerf), false, 'reports/performance-capacity.md absent in working tree');
    if (fs.existsSync(planPerf)) {
        const text = readUtf8Lf(planPerf);
        assert.ok(text.includes('0 PASS'), 'local performance-capacity.md states 0 PASS O1');
        assert.ok(text.includes('đề xuất'), '400ms/750ms marked proposed in source report');
        assert.ok(text.includes('giả định'), 'arrival/service numbers marked assumptions in source report');
    }
    assert.equal(DEFAULT_TARGET_PROFILE.label, 'assumed-target-profile');
    assert.equal(DEFAULT_TARGET_PROFILE.contestBurstReferenceReqPerMin, 2000);
    assert.equal(O1_LIMITS.readP95Ms, 400);
    assert.equal(O1_LIMITS.submitConfirmP95Ms, 750);

    const sumMix = (mix) => PILLARS.reduce((a, p) => a + mix[p], 0);
    assert.ok(Math.abs(sumMix(DEFAULT_TARGET_PROFILE.mix) - 1) < 1e-12);
    assert.ok(Math.abs(sumMix(DEFAULT_TARGET_PROFILE.mixesReference.normalStudyHour) - 1) < 1e-12);
    assert.ok(Math.abs(sumMix(DEFAULT_TARGET_PROFILE.mixesReference.contestPeak) - 1) < 1e-12);
    assert.throws(() => runCapacityScenario({ mixOverride: { algorithm: 0.5, sql: 0.2, patterns: 0.1, sysdesign: 0.1 } }), /mix must sum to 1/);
});

test('TC-97 PRNG and model determinism: identical seed yields byte-identical JSON; normal mix also valid', () => {
    const r1 = mulberry32(42);
    const r2 = mulberry32(42);
    for (let i = 0; i < 50; i++) assert.equal(r1(), r2());

    const a = runCapacityScenario({ loadPct: 100, seed: 777 });
    const b = runCapacityScenario({ loadPct: 100, seed: 777 });
    assert.equal(JSON.stringify(a), JSON.stringify(b), 'same seed must produce identical JSON');
    const c = runCapacityScenario({ loadPct: 100, seed: 778 });
    assert.notEqual(JSON.stringify(a), JSON.stringify(c), 'different seed must produce different sample');

    const normal = runCapacityScenario({ loadPct: 100, seed: 97101, normalStudyMix: true });
    assert.equal(normal.validation.status, 'PASS', JSON.stringify(normal.validation.errors));
    assert.ok(normal.o1.met, `normal study mix also meets O1: ${JSON.stringify(normal.o1)}`);
});

test('TC-97 load curve 50% / 100% / 150%: warmup split, throughput, p95 split, rejection rate, cost, saturation, drain', () => {
    for (const pct of [50, 100, 150]) {
        const r = scenarios[pct];
        assert.equal(r.modelLabel, CAPACITY_MODEL_LABEL);
        assert.equal(r.targetProfileLabel, 'assumed-target-profile');
        assert.equal(r.validation.status, 'PASS', `load ${pct}% validation: ${r.validation.errors.join('; ')}`);
        assert.equal(r.lostAcceptedJobs, 0);
        assert.equal(r.unfinishedAcceptedJobsAtEnd, 0);
        assert.equal(r.duplicateSettlements, 0);
        assert.equal(r.scoreAwards, r.settledLearnerJobs);
        assert.ok(r.scoreAwards <= r.settledJobs);
        assert.equal(r.successCount, r.completedJobs, 'successCount counts completed jobs only');
        assert.equal(r.warmupCohortAccounted, r.warmupArrivedCount);
        assert.ok(r.steadyApiReadSampleCount > 1000 && r.steadySubmitSampleCount > 1000);
        assert.equal(r.completedJobs, r.warmupCompletedByPhaseCount + r.steadyStateCompletedCount + r.recoveryCompletedCount + r.drainCompletedCount);
        assert.equal(r.totalArrived, r.acceptedCount + r.rejectedOverLimit);
        assert.ok(Number.isFinite(r.costPerJob) && r.costPerJob > 0);
        assert.ok(Number.isFinite(r.judgeWaitP95Ms) && Number.isFinite(r.judgeEndToEndP95Ms));
        assert.ok(r.judgeEndToEndP95Ms >= r.judgeWaitP95Ms);
        assert.ok(Number.isFinite(r.backlogDrainTimeMs) && r.backlogDrainTimeMs >= 0);
        for (const p of PILLARS) {
            assert.ok(r.perPillar[p].completed > 0, `${p} must be served`);
            assert.ok(r.perPillar[p].throughputCompletedPerMin > 0);
        }
    }

    const r50 = scenarios[50];
    assert.equal(r50.rejectedOverLimit, 0);
    assert.equal(r50.saturationReached, false);
    assert.equal(r50.o1.met, true);

    const r100 = scenarios[100];
    assert.equal(r100.rejectedOverLimit, 0);
    assert.equal(r100.saturationReached, false);
    assert.equal(r100.readP95Ms <= 400, r100.o1.readMet);
    assert.equal(r100.submitConfirmP95Ms <= 750, r100.o1.submitMet);
    assert.equal(r100.o1.readMet, true);
    assert.equal(r100.o1.submitMet, true);
    assert.equal(r100.o1.met, true);

    const r150 = scenarios[150];
    assert.equal(r150.saturationReached, true, '150% must reach measured model saturation');
    assert.ok(r150.rejectedOverLimit > 0, 'limiter must reject overload arrivals at 150%');
    assert.ok(r150.rejectionRatePct > 0 && r150.rejectionRatePct < 100);
    assert.ok(Math.abs(r150.rejectionRatePct - (r150.rejectedOverLimit / r150.totalArrived) * 100) < 0.01);
    assert.ok(r150.backlogDrainTimeMs > 0, '150% overload must build backlog that drains in finite >0 time');
});

test('TC-97 negative controls: O1 never hardcoded; 2x API service breaks readMet; rejection-as-success rejected by validator', () => {
    assert.equal(evaluateO1({ readP95Ms: 400, submitConfirmP95Ms: 750 }).met, true);
    assert.equal(evaluateO1({ readP95Ms: 400.001, submitConfirmP95Ms: 100 }).readMet, false);
    assert.equal(evaluateO1({ readP95Ms: 100, submitConfirmP95Ms: 750.001 }).submitMet, false);

    const doubledApi = runCapacityScenario({ loadPct: 100, seed: 97100, apiServiceMultiplier: 2 });
    assert.ok(doubledApi.readP95Ms > 400, `2x API service time must exceed 400ms p95, got ${doubledApi.readP95Ms}`);
    assert.equal(doubledApi.o1.readMet, false);
    assert.equal(doubledApi.o1.met, false);

    const badAccounting = runCapacityScenario({
        loadPct: 150,
        seed: 97150,
        countRejectionAsSuccess: true,
    });
    assert.ok(badAccounting.rejectedOverLimit > 0);
    assert.ok(badAccounting.successCount > badAccounting.completedJobs);
    const checked = validateCapacityResult(badAccounting);
    assert.equal(checked.status, 'FAIL');
    assert.ok(checked.errors.some((e) => e.includes('successCount')));
    assert.equal(badAccounting.validation.status, 'FAIL');

    const tamperedLost = { ...scenarios[150], lostAcceptedJobs: 2 };
    assert.equal(validateCapacityResult(tamperedLost).status, 'FAIL');
    const tamperedDup = { ...scenarios[150], duplicateSettlements: 1 };
    assert.equal(validateCapacityResult(tamperedDup).status, 'FAIL');
});

test('TC-97 overload 150% + burst 200% for 60s: 0 lost accepted, 0 duplicate settlements, reject != success', () => {
    const burst = runOverloadScenario({
        loadPct: 150,
        seed: 97152,
        burst: { enabled: true, loadPct: 200, durationMs: 60_000 },
    });
    assert.equal(burst.validation.status, 'PASS', burst.validation.errors.join('; '));
    assert.ok(burst.rejectedOverLimit > 0);
    assert.equal(burst.lostAcceptedJobs, 0);
    assert.equal(burst.unfinishedAcceptedJobsAtEnd, 0);
    assert.equal(burst.duplicateSettlements, 0);
    assert.equal(burst.successCount, burst.completedJobs);
    assert.equal(burst.scoreAwards, burst.settledLearnerJobs);
});

test('TC-97 worker pool degradation: SQL slots 14 -> 7 (50%) for 4 min at virtual minute 3, restore and drain', () => {
    assert.equal(degradation.sqlSlotsBefore, 14);
    assert.equal(degradation.sqlSlotsDuring, 7);
    assert.equal(degradation.sqlReductionPct, 50);
    assert.equal(degradation.degradationWindow[0], 180_000);
    assert.equal(degradation.degradationWindow[1], 420_000);
    assert.equal(degradation.validation.status, 'PASS', degradation.validation.errors.join('; '));
    assert.equal(degradation.lostAcceptedJobs, 0);
    assert.equal(degradation.unfinishedAcceptedJobsAtEnd, 0);
    assert.equal(degradation.duplicateSettlements, 0);
    assert.equal(degradation.successCount, degradation.completedJobs);
    assert.equal(degradation.scoreAwards, degradation.settledLearnerJobs);
    assert.ok(degradation.otherPillarsCompletedDuringDegradation > 0);
    assert.equal(degradation.otherPillarsRejectedDuringDegradation, 0);
    assert.ok(degradation.throughputDuringDegradation.sql < degradation.throughputBeforeDegradation.sql);
    assert.ok(degradation.throughputChangePct.sql < 0);
    assert.ok(Number.isFinite(degradation.sqlBacklogDrainTimeMs) && degradation.sqlBacklogDrainTimeMs >= 0);
    if (degradation.sqlBacklogAtRestore > 2) assert.ok(degradation.sqlBacklogDrainTimeMs > 0);
});

function evaluateRejudgeCapCheck(result, capPct) {
    return {
        ok: result.rejudge.rejudgeSlotMsRatio <= capPct / 100 && result.rejudge.foregroundProgressContinues,
        ratio: result.rejudge.rejudgeSlotMsRatio,
        foregroundProgressContinues: result.rejudge.foregroundProgressContinues,
    };
}

test('TC-97 anti-starvation rejudge priority 50 <= 30% slot-ms (OJ-DRILL-04) + uncapped negative control', () => {
    assert.ok(rejudgeCap30.rejudge.rejudgeSlotMsRatio <= 0.30, `ratio=${rejudgeCap30.rejudge.rejudgeSlotMsRatio}`);
    assert.equal(rejudgeCap30.rejudge.foregroundProgressContinues, true);
    assert.ok(rejudgeCap30.rejudge.foregroundThroughputPerMin > 0);
    assert.equal(rejudgeCap30.lostAcceptedJobs, 0);
    assert.equal(rejudgeCap30.unfinishedAcceptedJobsAtEnd, 0);
    assert.equal(rejudgeCap30.validation.status, 'PASS');
    assert.equal(evaluateRejudgeCapCheck(rejudgeCap30, 30).ok, true);
    // Foreground is not starved relative to a run with no background rejudge offered at all.
    assert.ok(
        rejudgeCap30.rejudge.foregroundThroughputPerMin >= rejudgeNoRejudgeBaseline.rejudge.foregroundThroughputPerMin * 0.9,
        `foreground throughput ${rejudgeCap30.rejudge.foregroundThroughputPerMin} vs baseline ${rejudgeNoRejudgeBaseline.rejudge.foregroundThroughputPerMin}`,
    );

    // Negative control: cap disabled (100%) must exceed 30% under background storm and fail the cap check.
    const uncapped = runRejudgeStormScenario({ rejudgeCapPct: 100 });
    assert.ok(uncapped.rejudge.rejudgeSlotMsRatio > 0.30, `uncapped ratio must exceed 0.30, got ${uncapped.rejudge.rejudgeSlotMsRatio}`);
    assert.equal(evaluateRejudgeCapCheck(uncapped, 30).ok, false);
});

test('TC-97 export isolation on Async Read Replica <=60s (OJ-DRILL-03) + HikariCP/PgBouncer static pool sizing', () => {
    const exp = simulateExportIsolation();
    assert.equal(exp.policy.allowed, true);
    assert.equal(exp.policy.route, 'async-read-replica');
    assert.ok(exp.exportTimeoutMs <= 60_000 && exp.exportCompletedWithinTimeout);
    assert.equal(exp.primaryReadWithinO1, true);
    assert.ok(exp.primaryReadP95DeltaMs < 10);

    assert.equal(evaluateExportRoutingPolicy({ target: 'primary', timeoutMs: 60_000, hotStandbyFeedback: false }).allowed, false);
    assert.equal(evaluateExportRoutingPolicy({ target: 'async-read-replica', timeoutMs: 60_001, hotStandbyFeedback: false }).allowed, false);
    assert.equal(evaluateExportRoutingPolicy({ target: 'async-read-replica', timeoutMs: 0, hotStandbyFeedback: false }).allowed, false);
    assert.equal(evaluateExportRoutingPolicy({ target: 'async-read-replica', timeoutMs: 60_000, transactional: true, hotStandbyFeedback: false }).allowed, false);
    assert.equal(evaluateExportRoutingPolicy({ target: 'async-read-replica', timeoutMs: 60_000, hotStandbyFeedback: true }).allowed, false);

    const baselinePools = evaluatePoolSizing({});
    assert.equal(baselinePools.evidenceClass, 'static-pool-model-not-measured');
    assert.equal(baselinePools.totalServerConnections, 25 * 2 + 4); // 54 <= 300 - 3 - 10 = 287
    assert.equal(baselinePools.pass, true);
    assert.equal(baselinePools.directHikariWithoutPgBouncer.totalServerConnections, (16 * 4 + 8 * 6) + 4); // 116

    const biggerFarm = evaluatePoolSizing({ apiInstances: 12, workerInstances: 20 }); // direct Hikari > budget, PgBouncer still bounded
    assert.equal(biggerFarm.pass, true);
    assert.equal(biggerFarm.directHikariWithoutPgBouncer.withinBudget, false);

    const oversubscribedPgbouncer = evaluatePoolSizing({ pgbouncerPoolSize: 80, pgbouncerInstances: 4 }); // 324 > 287
    assert.equal(oversubscribedPgbouncer.totalServerConnections, 324);
    assert.equal(oversubscribedPgbouncer.serverConnectionsWithinBudget, false);
    assert.equal(oversubscribedPgbouncer.pass, false);

    const clientOverflow = evaluatePoolSizing({ hikariApiMax: 100, apiInstances: 10 }); // 1000+ > max_client_conn 500
    assert.equal(clientOverflow.clientConnectionsWithinPgBouncer, false);
    assert.equal(clientOverflow.pass, false);
});

test('TC-97 model execution speed & deterministic machine-readable evidence file (simulated-capacity-model)', () => {
    // Real CPU micro-benchmark of the local model ONLY (not a distributed benchmark).
    const startWall = performance.now();
    const warm = runCapacityScenario({ loadPct: 100, seed: 97009 });
    const wallMsForOneFullRun = performance.now() - startWall;
    assert.ok(wallMsForOneFullRun < 5_000, `one full 17min+ virtual simulation should run in <5s real CPU, took ${wallMsForOneFullRun.toFixed(1)}ms`);
    assert.ok(warm.virtualClockMs.simulatedSpanMs > 1_020_000);

    const evidence = {
        evidenceClass: CAPACITY_MODEL_LABEL,
        targetProfile: DEFAULT_TARGET_PROFILE,
        defaultResourceConfig: DEFAULT_CAPACITY_OPTIONS,
        levels: Object.fromEntries([50, 100, 150].map((pct) => [String(pct), scenarios[pct]])),
        burst150Plus200: (() => {
            const r = runOverloadScenario({ loadPct: 150, seed: 97152, burst: { enabled: true, loadPct: 200, durationMs: 60_000 } });
            return {
                rejectedOverLimit: r.rejectedOverLimit,
                rejectionRatePct: r.rejectionRatePct,
                lostAcceptedJobs: r.lostAcceptedJobs,
                unfinishedAcceptedJobsAtEnd: r.unfinishedAcceptedJobsAtEnd,
                duplicateSettlements: r.duplicateSettlements,
                successCount: r.successCount,
                completedJobs: r.completedJobs,
                scoreAwards: r.scoreAwards,
                settledLearnerJobs: r.settledLearnerJobs,
                validation: r.validation,
            };
        })(),
        degradation,
        antiStarvation: {
            cap30: rejudgeCap30.rejudge,
            uncappedNegativeControl: runRejudgeStormScenario({ rejudgeCapPct: 100 }).rejudge,
            noRejudgeBaselineForegroundThroughputPerMin: rejudgeNoRejudgeBaseline.rejudge.foregroundThroughputPerMin,
        },
        exportIsolation: simulateExportIsolation(),
        poolSizingExamples: {
            adrStartingPgbouncer: evaluatePoolSizing({}),
            largerAppFleetPgbouncer: evaluatePoolSizing({ apiInstances: 12, workerInstances: 20 }),
            oversubscribedPgbouncer: evaluatePoolSizing({ pgbouncerPoolSize: 80, pgbouncerInstances: 4 }),
        },
        negativeControls: {
            doubledApiService: (() => {
                const n = runCapacityScenario({ loadPct: 100, seed: 97100, apiServiceMultiplier: 2 });
                return { readP95Ms: n.readP95Ms, submitConfirmP95Ms: n.submitConfirmP95Ms, o1: n.o1 };
            })(),
            countRejectionAsSuccessDetected: validateCapacityResult(
                runCapacityScenario({ loadPct: 150, seed: 97150, countRejectionAsSuccess: true }),
            ),
        },
        notRunScope: [
            'HTTP load 2.000+ req/min against running Spring/Node API + real PostgreSQL: NOT_RUN',
            'Production-like staging p95 400ms/750ms: NOT_RUN (simulated model only)',
            'WAL zstd write throughput, autovacuum dead tuples on records/tasks (fillfactor 80/75), real SKIP LOCKED vs pg_advisory_xact_lock contention: NOT_RUN',
        ],
    };
    fs.mkdirSync(evidenceDir, { recursive: true });
    const evidencePath = path.join(evidenceDir, 'phase-97-tc97-model-evidence.json');
    const serialized = JSON.stringify(evidence, null, 2) + '\n';
    fs.writeFileSync(evidencePath, serialized, 'utf8');
    assert.equal(fs.readFileSync(evidencePath, 'utf8'), serialized);
});
