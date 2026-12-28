/**
 * Phase 07 latency distribution, window conservation, TC-07 slow-worker recovery,
 * deterministic O1 alert report and p50/p95/p99 chart verification.
 *
 * Never reads roadmap plan files or VCS metadata; writes no files into the repo.
 * All loopback HTTP servers bind 127.0.0.1 port 0 and are closed by runAudit finally.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
    LATENCY_STAGES,
    LATENCY_SUBJECTS,
    LATENCY_PERCENTILE_METHOD,
    percentileNearestRank,
    summarizeLatency,
    checkWindowConservation,
    buildO1ThresholdsFromCatalog,
    evaluateO1Alerts,
    roundTo,
} from '../../apps/web/src/domain/latency-window-model.mjs';

import {
    EVIDENCE_FILENAME,
    SVG_FILENAME,
    SCHEMA_VERSION,
    MEASURED_SCOPE_LABEL,
    LIVE_ALERT_LABEL,
    DETERMINISTIC_FIXTURE_LABEL,
    WORKER_IDS,
    SLOW_WORKER_ID,
    DEFAULT_SLOW_DELAY_MS,
    NOT_RUN_BOUNDARIES,
    canonicalJson,
    buildEvidenceDocument,
    buildLatencyChartSvg,
    parseLatencyChartBars,
    runAudit,
} from '../../infra/release/perf-latency-phase07-audit.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const releaseDir = path.join(root, 'infra', 'release');
const evidencePath = path.join(releaseDir, EVIDENCE_FILENAME);
const svgPath = path.join(releaseDir, SVG_FILENAME);
const sloCatalogPath = path.join(root, 'packages', 'contracts', 'operations', 'observability-slo-v1.json');

function makeFixtureThresholds() {
    const fixtureCatalog = {
        id: 'fixture-slo',
        schemaVersion: '1.0.0',
        evidenceLabel: 'fixture-model',
        slo: {
            systemErrorRatioMax: { threshold: 0.05, thresholdStatus: 'proposed' },
            lostResultsMax: 0,
            duplicateRewardsMax: 0,
        },
        alertEvaluation: {
            windowMs: 300000,
            consecutiveWindows: 2,
            minSamplesPerWindow: 100,
            percentileMethod: 'nearest-rank',
            insufficientDataStatus: 'INSUFFICIENT_DATA',
            firingStatus: 'FIRING',
            okStatus: 'OK',
        },
        stageAlertRules: [
            { id: 'R_ADMISSION', stage: 'admission', thresholdMs: 750, thresholdStatus: 'proposed-o1', ownerRole: 'api-owner' },
            { id: 'R_QUEUE', stage: 'queue', thresholdMs: 5000, thresholdStatus: 'proposed', ownerRole: 'judge-scheduler-owner' },
            { id: 'R_EXECUTE', stage: 'execute', thresholdMs: 2000, thresholdStatus: 'proposed', ownerRole: 'sandbox-executor-owner' },
            { id: 'R_FINALIZE', stage: 'finalize', thresholdMs: 600, thresholdStatus: 'proposed', ownerRole: 'settlement-owner' },
        ],
    };
    return buildO1ThresholdsFromCatalog(fixtureCatalog);
}

function makeRows(p95Overrides = {}) {
    const baseline = { admission: 50, queue: 200, execute: 500, finalize: 80 };
    const rows = [];
    for (const subject of LATENCY_SUBJECTS) {
        for (const stage of LATENCY_STAGES) {
            const p95Ms = p95Overrides[stage] ?? baseline[stage];
            const p50Ms = Math.max(1, Math.floor(p95Ms / 2));
            const p99Ms = p95Ms + Math.max(10, Math.ceil(p95Ms / 5));
            rows.push({
                subject,
                stage,
                n: 100,
                minMs: 1,
                maxMs: p99Ms,
                p50Ms,
                p95Ms,
                p99Ms,
                errorCount: 2,
            });
        }
    }
    return rows;
}

function assertChartMatchesObserved(svgText, observedTimings) {
    const bars = parseLatencyChartBars(svgText);
    assert.equal(bars.length, LATENCY_SUBJECTS.length * LATENCY_STAGES.length * 3, '48 phase bars expected');
    for (const subject of LATENCY_SUBJECTS) {
        for (const stage of LATENCY_STAGES) {
            const row = observedTimings.stageRows.find((entry) => entry.subject === subject && entry.stage === stage);
            assert.ok(row, `missing observed row for ${subject}/${stage}`);
            const expected = [
                ['p50', row.p50Ms],
                ['p95', row.p95Ms],
                ['p99', row.p99Ms],
            ];
            const groupBars = [];
            for (const [metric, value] of expected) {
                const bar = bars.find((entry) => entry.subject === subject && entry.stage === stage && entry.metric === metric);
                assert.ok(bar, `missing bar ${subject}/${stage}/${metric}`);
                assert.equal(bar.valueMsText, value.toFixed(2), `chart value text mismatch for ${subject}/${stage}/${metric}`);
                assert.equal(bar.valueMs, Number(value.toFixed(2)));
                assert.ok(Number.isFinite(bar.height) && bar.height > 0, `bar height must be positive for ${subject}/${stage}/${metric}`);
                assert.ok(Number.isFinite(bar.x) && Number.isFinite(bar.y));
                groupBars.push(bar);
            }
            const p50Bar = groupBars.find((bar) => bar.metric === 'p50');
            const p95Bar = groupBars.find((bar) => bar.metric === 'p95');
            const p99Bar = groupBars.find((bar) => bar.metric === 'p99');
            assert.ok(p50Bar.height <= p95Bar.height + 0.011, 'p50 bar must not exceed p95 bar height');
            assert.ok(p95Bar.height <= p99Bar.height + 0.011, 'p95 bar must not exceed p99 bar height');
            assert.ok(p50Bar.x < p95Bar.x && p95Bar.x < p99Bar.x, 'bars must be laid out p50, p95, p99 left to right');
        }
    }
}

function assertObservedTimingsWellFormed(observed) {
    assert.equal(observed.scopeLabel, MEASURED_SCOPE_LABEL);
    assert.ok(Number.isFinite(observed.auditWallMs) && observed.auditWallMs > 0);
    assert.equal(observed.stageRows.length, LATENCY_SUBJECTS.length * LATENCY_STAGES.length);
    for (const subject of LATENCY_SUBJECTS) {
        for (const stage of LATENCY_STAGES) {
            const rows = observed.stageRows.filter((row) => row.subject === subject && row.stage === stage);
            assert.equal(rows.length, 1, `exactly one row for ${subject}/${stage}`);
            const row = rows[0];
            assert.equal(row.n, 48);
            for (const key of ['minMs', 'maxMs', 'p50Ms', 'p95Ms', 'p99Ms']) {
                assert.ok(Number.isFinite(row[key]) && row[key] > 0, `${key} must be finite positive for ${subject}/${stage}`);
            }
            assert.ok(row.minMs <= row.p50Ms && row.p50Ms <= row.p95Ms && row.p95Ms <= row.p99Ms, 'ordered percentiles');
            assert.ok(row.p99Ms <= row.maxMs);
            assert.ok(Number.isInteger(row.errorCount) && row.errorCount >= 0);
        }
    }
    const errorSum = observed.stageRows
        .filter((row) => row.stage === 'admission')
        .reduce((sum, row) => sum + row.errorCount, 0);
    assert.equal(errorSum, 4, 'all four error turns stay included in every stage sample');

    const workerTimings = observed.tc07.workerPhaseExecuteMs;
    for (const workerId of WORKER_IDS) {
        for (const phase of ['before', 'duringSlow', 'afterRecovery']) {
            const entry = workerTimings[workerId][phase];
            assert.ok(entry.n > 0 && Number.isFinite(entry.medianMs) && entry.medianMs > 0);
        }
    }
    assert.equal(workerTimings[SLOW_WORKER_ID].before.n, 20);
    assert.equal(workerTimings[SLOW_WORKER_ID].duringSlow.n, 12);
    assert.equal(workerTimings[SLOW_WORKER_ID].afterRecovery.n, 32);
    assert.ok(workerTimings[SLOW_WORKER_ID].afterRecovery.medianMs < workerTimings[SLOW_WORKER_ID].duringSlow.medianMs,
        'w-b post-recovery execute median must return below during-slow median');
    assert.ok(workerTimings[SLOW_WORKER_ID].duringSlow.medianMs >= 250,
        'during-slow median must reflect the ~400 ms injected delay');
    assert.equal(observed.tc07.slowAppliedDelayMs, DEFAULT_SLOW_DELAY_MS);
    assert.equal(observed.tc07.midFlightStatusQuery.httpStatus, 200);
    assert.ok(['queued', 'running'].includes(observed.tc07.midFlightStatusQuery.state));

    const liveEvaluation = observed.o1LiveAlertReport.evaluation;
    assert.equal(observed.o1LiveAlertReport.label, LIVE_ALERT_LABEL);
    assert.equal(liveEvaluation.stageRuleResults.length, 4);
    for (const rule of liveEvaluation.stageRuleResults) {
        assert.ok(rule.status === 'FIRING' || rule.status === 'OK');
        assert.ok(Number.isFinite(rule.maxP95Ms) && rule.maxP95Ms > 0);
    }
    assert.equal(liveEvaluation.turnAccounting.totalTurns, 192);
    assert.equal(liveEvaluation.turnAccounting.okTurns, 188);
    assert.equal(liveEvaluation.turnAccounting.errorTurns, 4);
    assert.equal(liveEvaluation.turnAccounting.okTurns + liveEvaluation.turnAccounting.errorTurns, 192);
    assert.equal(liveEvaluation.turnAccounting.balanced, true);
    assert.equal(liveEvaluation.systemErrorRatio.systemErrorTurns, 2);
    assert.equal(liveEvaluation.systemErrorRatio.ratio, roundTo(2 / 192, 6));
    const classes = Object.fromEntries(liveEvaluation.turnAccounting.errorTurnsByClass.map((entry) => [entry.failureClass, entry]));
    assert.equal(classes.SE.count, 2);
    assert.equal(classes.WA.count, 2);
    assert.deepEqual(classes.SE.turnIds, ['pl07-007-system-design', 'pl07-066-patterns']);
    assert.deepEqual(classes.WA.turnIds, ['pl07-107-system-design', 'pl07-165-sql']);
    const windowTimings = observed.windowConservationTimings;
    assert.ok(windowTimings.midFlightEndMonoMs > 0);
    assert.ok(windowTimings.afterSlowPhaseEndMonoMs > windowTimings.midFlightEndMonoMs);
    assert.ok(windowTimings.postDrainEndMonoMs > windowTimings.afterSlowPhaseEndMonoMs);
}

test('audit, model and test sources stay pure on import and free of forbidden references', () => {
    const auditSrc = fs.readFileSync(path.join(releaseDir, 'perf-latency-phase07-audit.mjs'), 'utf8');
    const modelSrc = fs.readFileSync(path.join(root, 'apps', 'web', 'src', 'domain', 'latency-window-model.mjs'), 'utf8');
    const testSrc = fs.readFileSync(path.join(import.meta.dirname, 'perf-latency-phase07.test.mjs'), 'utf8');
    for (const src of [auditSrc, testSrc]) {
        assert.equal(src.includes('plans' + '/'), false, 'must not reference roadmap plan directory');
        assert.equal(src.includes('.' + 'git'), false, 'must not reference VCS metadata');
    }
    assert.equal(modelSrc.includes('node:'), false, 'domain model must not import Node builtins');
    assert.equal(modelSrc.includes('fetch('), false, 'domain model must not fetch');
    assert.equal(modelSrc.includes('document.'), false, 'domain model must not touch the DOM');
    assert.equal(modelSrc.includes('setTimeout'), false, 'domain model must not use timers');
});

test('nearest-rank percentiles and summary statistics handle edge cases deterministically', () => {
    assert.equal(percentileNearestRank([], 0.95), null);
    assert.equal(percentileNearestRank([7], 0.5), 7);
    assert.equal(percentileNearestRank([4, 1, 3, 2], 0.5), 2);
    assert.equal(percentileNearestRank([4, 1, 3, 2], 0.95), 4);
    assert.equal(percentileNearestRank([4, 1, 3, 2], 1), 4);
    const oneToTwenty = Array.from({ length: 20 }, (_, index) => index + 1);
    assert.equal(percentileNearestRank(oneToTwenty, 0.5), 10);
    assert.equal(percentileNearestRank(oneToTwenty, 0.95), 19);
    assert.equal(percentileNearestRank(oneToTwenty, 0.99), 20);
    assert.equal(percentileNearestRank([3, Number.NaN, 1, Number.POSITIVE_INFINITY, 2], 0.5), 2);

    const input = [3, 1, 2];
    assert.equal(percentileNearestRank(input, 0.99), 3);
    assert.deepEqual(input, [3, 1, 2], 'percentileNearestRank must not mutate input');

    for (const bad of [0, -0.1, 1.1, Number.NaN, '0.95', null]) {
        assert.throws(() => percentileNearestRank([1, 2], bad), RangeError);
    }

    const emptySummary = summarizeLatency([], { errorCount: 2 });
    assert.deepEqual(emptySummary, { n: 0, min: null, max: null, p50: null, p95: null, p99: null, errorCount: 2 });
    const summary = summarizeLatency([1, 2, 3, 4], { errorCount: 1 });
    assert.equal(summary.n, 4);
    assert.equal(summary.min, 1);
    assert.equal(summary.max, 4);
    assert.equal(summary.p50, 2);
    assert.equal(summary.p95, 4);
    assert.equal(summary.p99, 4);
    assert.equal(summary.errorCount, 1);
    const objectSummary = summarizeLatency([{ durationMs: 5 }, { durationMs: 1 }, { durationMs: -2 }, { durationMs: Number.NaN }]);
    assert.equal(objectSummary.n, 2);
    assert.equal(objectSummary.p50, 1);
    assert.equal(objectSummary.p95, 5);
    assert.throws(() => summarizeLatency([1], { errorCount: -1 }), RangeError);
});

test('window conservation accepts balanced snapshots and rejects every imbalance mutation', () => {
    const snapshot = {
        id: 'fixture',
        windowStartMonoMs: 0,
        windowEndMonoMs: 100,
        global: { received: 8, completed: 5, pending: 3 },
        bySubject: {
            algorithm: { received: 2, completed: 1, pending: 1 },
            sql: { received: 2, completed: 1, pending: 1 },
            patterns: { received: 2, completed: 2, pending: 0 },
            'system-design': { received: 2, completed: 1, pending: 1 },
        },
    };
    const ok = checkWindowConservation(snapshot);
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.violations, []);
    assert.equal(ok.checks.globalBalanceOk, true);
    assert.equal(ok.checks.perSubjectBalanceOk, true);
    assert.equal(ok.checks.receivedCrossSumOk, true);
    assert.equal(ok.checks.completedCrossSumOk, true);
    assert.equal(ok.checks.pendingCrossSumOk, true);
    assert.deepEqual(ok.subjectSums, { received: 8, completed: 5, pending: 3 });

    const mutations = [
        ['global pending drift', (s) => { s.global.pending += 1; }, 'GLOBAL_BALANCE', 'globalBalanceOk'],
        ['subject pending drift', (s) => { s.bySubject.sql.pending += 1; }, 'SUBJECT_BALANCE:sql', 'perSubjectBalanceOk'],
        ['received cross sum drift', (s) => { s.global.received += 1; s.global.pending += 1; }, 'RECEIVED_CROSS_SUM', 'receivedCrossSumOk'],
        ['completed cross sum drift', (s) => { s.global.completed += 1; s.global.pending -= 1; }, 'COMPLETED_CROSS_SUM', 'completedCrossSumOk'],
        ['missing subject', (s) => { delete s.bySubject.patterns; }, 'SUBJECT_SET_MISMATCH', 'subjectSetExact'],
        ['invalid window bounds', (s) => { s.windowEndMonoMs = -1; }, 'WINDOW_BOUNDS_INVALID', 'windowBoundsValid'],
    ];
    for (const [name, mutate, violationNeedle, checkKey] of mutations) {
        const mutated = structuredClone(snapshot);
        mutate(mutated);
        const result = checkWindowConservation(mutated);
        assert.equal(result.ok, false, `${name} must be detected`);
        assert.equal(result.checks[checkKey], false, `${name} must flip ${checkKey}`);
        assert.ok(result.violations.some((entry) => entry.includes(violationNeedle)), `${name} violation must mention ${violationNeedle}`);
    }
});

test('O1 thresholds preserve catalog labels, boundary values and strict error-turn accounting', () => {
    const thresholds = makeFixtureThresholds();
    assert.equal(thresholds.source.catalogId, 'fixture-slo');
    assert.equal(thresholds.windowRule.percentileMethod, LATENCY_PERCENTILE_METHOD);
    assert.equal(thresholds.systemErrorRatioMax, 0.05);
    assert.deepEqual(thresholds.stages.map((rule) => [rule.stage, rule.thresholdMs, rule.thresholdStatus]), [
        ['admission', 750, 'proposed-o1'],
        ['queue', 5000, 'proposed'],
        ['execute', 2000, 'proposed'],
        ['finalize', 600, 'proposed'],
    ]);

    const cleanTurns = { totalTurns: 100, okTurns: 100, errorTurnsByClass: [] };
    for (const rule of thresholds.stages) {
        for (const [delta, expectedStatus, expectedFiring] of [[-1, 'OK', false], [0, 'OK', false], [1, 'FIRING', true]]) {
            const rows = makeRows({ [rule.stage]: rule.thresholdMs + delta });
            const evaluation = evaluateO1Alerts(rows, { ...thresholds, turnReport: cleanTurns });
            const target = evaluation.stageRuleResults.find((entry) => entry.stage === rule.stage);
            assert.equal(target.maxP95Ms, rule.thresholdMs + delta);
            assert.equal(target.firing, expectedFiring, `${rule.stage} at threshold${delta >= 0 ? '+' : ''}${delta}`);
            assert.equal(target.status, expectedStatus, `${rule.stage} at threshold${delta >= 0 ? '+' : ''}${delta}`);
            assert.equal(evaluation.systemErrorRatio.firing, false);
        }
    }

    const rowsAtBaseline = makeRows();
    const atMax = evaluateO1Alerts(rowsAtBaseline, {
        ...thresholds,
        turnReport: {
            totalTurns: 100,
            okTurns: 95,
            errorTurnsByClass: [{ failureClass: 'SE', count: 5, turnIds: ['s1', 's2', 's3', 's4', 's5'] }],
        },
    });
    assert.equal(atMax.systemErrorRatio.ratio, 0.05);
    assert.equal(atMax.systemErrorRatio.firing, false);
    assert.equal(atMax.systemErrorRatio.status, 'OK');
    assert.equal(atMax.totalFiringAlerts, 0);
    assert.equal(atMax.turnAccounting.okTurns + atMax.turnAccounting.errorTurns, atMax.turnAccounting.totalTurns);

    const aboveMax = evaluateO1Alerts(rowsAtBaseline, {
        ...thresholds,
        turnReport: {
            totalTurns: 100,
            okTurns: 94,
            errorTurnsByClass: [
                { failureClass: 'SE', count: 6, turnIds: ['s1', 's2', 's3', 's4', 's5', 's6'] },
                { failureClass: 'WA', count: 0, turnIds: [] },
            ],
        },
    });
    assert.equal(aboveMax.systemErrorRatio.ratio, 0.06);
    assert.equal(aboveMax.systemErrorRatio.firing, true);
    assert.equal(aboveMax.systemErrorRatio.status, 'FIRING');
    assert.equal(aboveMax.totalFiringAlerts, 1);
    assert.equal(aboveMax.turnAccounting.errorTurnsByClass.length, 1);
    assert.equal(aboveMax.turnAccounting.errorTurnsByClass[0].failureClass, 'SE');
    assert.equal(aboveMax.turnAccounting.errorTurnsByClass[0].turnIds.length, 6);

    assert.throws(() => evaluateO1Alerts(rowsAtBaseline, {
        ...thresholds,
        turnReport: { totalTurns: 100, okTurns: 90, errorTurnsByClass: [{ failureClass: 'SE', count: 5 }] },
    }), /turn accounting mismatch/);
    assert.throws(() => evaluateO1Alerts(rowsAtBaseline, {
        ...thresholds,
        turnReport: { totalTurns: 10, okTurns: 9, errorTurnsByClass: [{ failureClass: 'XX', count: 1 }] },
    }), /unknown failureClass/);
    assert.throws(() => evaluateO1Alerts(rowsAtBaseline.filter((row) => !(row.subject === 'sql' && row.stage === 'queue')), {
        ...thresholds,
        turnReport: cleanTurns,
    }), /missing metric row/);
    assert.throws(() => evaluateO1Alerts([...rowsAtBaseline, rowsAtBaseline[0]], {
        ...thresholds,
        turnReport: cleanTurns,
    }), /duplicate metric row/);
});

test('committed canonical JSON, observed timings and SVG chart are consistent with the catalog', () => {
    assert.ok(fs.existsSync(evidencePath), `committed evidence missing: ${evidencePath}`);
    assert.ok(fs.existsSync(svgPath), `committed chart missing: ${svgPath}`);
    const rawJson = fs.readFileSync(evidencePath, 'utf8');
    const rawSvg = fs.readFileSync(svgPath, 'utf8');
    assert.equal(rawJson.includes('\r'), false, 'evidence JSON must use LF only');
    assert.ok(rawJson.endsWith('\n'), 'evidence JSON must have trailing newline');
    // git archive on Windows (core.autocrlf=true) checks out unpinned .svg files with CRLF even though the committed blob is LF.
    const svgText = rawSvg.replace(/\r\n/g, '\n');
    assert.equal(svgText.includes('\r'), false, 'SVG must use LF only after CRLF normalization');
    assert.ok(svgText.endsWith('\n'), 'SVG must have trailing newline');

    const evidence = JSON.parse(rawJson);
    assert.equal(rawJson, canonicalJson(evidence), 'evidence JSON must be canonical 2-space sorted-key LF');
    assert.equal(evidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(evidence.evidenceLabel, MEASURED_SCOPE_LABEL);
    assert.equal(evidence.deterministicFixtureLabel, DETERMINISTIC_FIXTURE_LABEL);
    assert.equal(evidence.observedAlertLabel, LIVE_ALERT_LABEL);
    assert.equal(evidence.percentileMethod, LATENCY_PERCENTILE_METHOD);
    assert.deepEqual(evidence.stages, [...LATENCY_STAGES]);
    assert.deepEqual(evidence.subjects, [...LATENCY_SUBJECTS]);
    assert.ok(evidence.observedTimings && typeof evidence.observedTimings === 'object');
    const { observedTimings, ...committedCanonical } = evidence;

    // Workload and latency distribution contract
    assert.equal(evidence.workload.turnsTotal, 192);
    assert.equal(evidence.workload.turnsPerSubject, 48);
    assert.deepEqual(evidence.workload.phaseTurnCounts, { before: 60, duringSlow: 36, afterRecovery: 96 });
    assert.deepEqual(evidence.workload.perWorkerPhaseTurnCounts, { before: 20, duringSlow: 12, afterRecovery: 32 });
    assert.deepEqual(evidence.workload.turnsPerWorkerTotal, { 'w-a': 64, 'w-b': 64, 'w-c': 64 });
    assert.equal(evidence.workload.slowWorkerId, SLOW_WORKER_ID);
    assert.equal(evidence.workload.slowDelayMs, DEFAULT_SLOW_DELAY_MS);
    assert.equal(evidence.workload.errorTurnCount, 4);
    assert.equal(evidence.workload.errorTurnFixtures.length, 4);
    assert.equal(evidence.latencyDistribution.rowCount, 16);
    assert.equal(evidence.latencyDistribution.allRowsFinitePositive, true);
    assert.equal(evidence.latencyDistribution.allRowsMonotonicPercentiles, true);
    assert.equal(evidence.latencyDistribution.errorTurnsIncludedInLatencyRows, true);
    assert.deepEqual(evidence.latencyDistribution.errorCountsBySubject, {
        algorithm: 0,
        patterns: 1,
        sql: 1,
        'system-design': 2,
    });
    assert.equal(evidence.latencyDistribution.errorCountSumPerStage, 4);

    // Window conservation: mid-flight non-zero pending and post-drain pending=0
    const wc = evidence.windowConservation;
    assert.equal(wc.equation, 'received === completed + pending');
    assert.equal(wc.snapshotCount, 3);
    assert.equal(wc.snapshots.length, 3);
    assert.deepEqual(wc.snapshots[0].global, { received: 60, completed: 24, pending: 36 });
    assert.equal(wc.snapshots[0].nonQuiescent, true);
    assert.equal(wc.snapshots[0].bySubject.algorithm.received, 15);
    assert.equal(wc.snapshots[0].bySubject.algorithm.completed, 6);
    assert.equal(wc.snapshots[0].bySubject.algorithm.pending, 9);
    assert.deepEqual(wc.snapshots[1].global, { received: 96, completed: 96, pending: 0 });
    assert.deepEqual(wc.snapshots[2].global, { received: 192, completed: 192, pending: 0 });
    assert.equal(wc.midFlightPendingGreaterThanZero, true);
    assert.equal(wc.postDrainPendingEqualsZero, true);
    assert.equal(wc.globalReceivedEqualsSubjectSum, true);
    assert.equal(wc.globalCompletedEqualsSubjectSum, true);
    assert.equal(wc.globalPendingEqualsSubjectSum, true);
    assert.equal(wc.allBalanced, true);
    for (const snapshot of wc.snapshots) {
        assert.equal(snapshot.ok, true);
        assert.equal(snapshot.checks.globalBalanceOk, true);
        assert.equal(snapshot.checks.perSubjectBalanceOk, true);
        const subjectSum = Object.values(snapshot.bySubject).reduce((sum, row) => sum + row.received, 0);
        assert.equal(subjectSum, snapshot.global.received);
        const completedSum = Object.values(snapshot.bySubject).reduce((sum, row) => sum + row.completed, 0);
        assert.equal(completedSum, snapshot.global.completed);
        const pendingSum = Object.values(snapshot.bySubject).reduce((sum, row) => sum + row.pending, 0);
        assert.equal(pendingSum, snapshot.global.pending);
        assert.equal(snapshot.global.received, snapshot.global.completed + snapshot.global.pending);
    }

    // TC-07 slow worker then recovery
    const tc07 = evidence.tc07;
    assert.deepEqual(tc07.workerIds, [...WORKER_IDS]);
    assert.deepEqual(tc07.slowWorkerHandledCounts, { before: 20, duringSlow: 12, afterRecovery: 32 });
    assert.equal(tc07.slowWorkerAllPhasesNonZero, true);
    assert.equal(tc07.allWorkerPhaseCountsNonZero, true);
    assert.equal(tc07.workerServerCountsMatchExpected, true);
    assert.deepEqual(tc07.workerServerProcessedCounts['w-b'], { before: 20, duringSlow: 12, afterRecovery: 32 });
    assert.deepEqual(tc07.statusLookup, {
        turnsSent: 192,
        traceLookupTotal: 192,
        traceLookupSucceeded: 192,
        statusHttp200Count: 192,
        terminalStatusCount: 192,
        lostTurns: 0,
        unexplainedTurns: 0,
        duplicateSettles: 0,
        uniqueTurnIdsReadable: 192,
        allTurnsQueryable: true,
        allTurnsTerminalAfterDrain: true,
        midFlightQuery: {
            turnId: 'pl07-094-patterns',
            httpStatus: 200,
            knownStatus: true,
            nonTerminalDuringSlow: true,
            acceptedNonTerminalStates: ['queued', 'running'],
            no404OrTimeout: true,
        },
    });
    assert.equal(tc07.errorTurnsSettledThroughFinalize, 4);

    // O1 alert thresholds must equal the committed SLO catalog
    const catalog = JSON.parse(fs.readFileSync(sloCatalogPath, 'utf8'));
    const expectedStageThresholds = catalog.stageAlertRules.map((rule) => ({
        alertId: rule.id,
        stage: rule.stage,
        thresholdMs: rule.thresholdMs,
        thresholdStatus: rule.thresholdStatus,
        ownerRole: rule.ownerRole,
    }));
    assert.deepEqual(evidence.o1AlertReport.thresholdsSource.stageThresholds, expectedStageThresholds);
    assert.equal(evidence.o1AlertReport.thresholdsSource.catalogId, catalog.id);
    assert.equal(evidence.o1AlertReport.thresholdsSource.systemErrorRatioMax, catalog.slo.systemErrorRatioMax.threshold);
    assert.equal(evidence.o1AlertReport.thresholdsSource.windowRule.consecutiveWindows, catalog.alertEvaluation.consecutiveWindows);
    assert.equal(evidence.o1AlertReport.thresholdsSource.windowRule.minSamplesPerWindow, catalog.alertEvaluation.minSamplesPerWindow);
    assert.equal(evidence.o1AlertReport.thresholdsSource.windowRule.percentileMethod, catalog.alertEvaluation.percentileMethod);
    assert.match(evidence.o1AlertReport.thresholdsSource.thresholdStatusNote, /proposed/);

    const liveSummary = evidence.o1AlertReport.liveEvaluationSummary;
    assert.equal(liveSummary.label, LIVE_ALERT_LABEL);
    assert.equal(liveSummary.stageRulesEvaluated, 4);
    assert.equal(liveSummary.liveStageRuleResultsInObservedTimings, true);
    assert.equal(liveSummary.errorTurnDetails.length, 4);
    assert.ok(liveSummary.errorTurnDetails.every((detail) => detail.settledThroughFinalize === true));
    assert.equal(liveSummary.turnAccounting.totalTurns, 192);
    assert.equal(liveSummary.turnAccounting.okTurns, 188);
    assert.equal(liveSummary.turnAccounting.errorTurns, 4);
    assert.equal(liveSummary.turnAccounting.okTurns + liveSummary.turnAccounting.errorTurns, 192);
    assert.equal(liveSummary.turnAccounting.balanced, true);
    assert.equal(liveSummary.systemErrorRatio.systemErrorTurns, 2);
    assert.equal(liveSummary.systemErrorRatio.ratio, roundTo(2 / 192, 6));
    assert.equal(liveSummary.systemErrorRatio.firing, false);

    const fixtures = evidence.o1AlertReport.deterministicFixtureEvaluations;
    assert.equal(fixtures.label, DETERMINISTIC_FIXTURE_LABEL);
    assert.ok(Object.values(fixtures.assertions).every(Boolean), `fixture assertions failed: ${JSON.stringify(fixtures.assertions)}`);
    assert.equal(fixtures.firingCase.totalFiringAlerts, 5);
    assert.equal(fixtures.firingCase.stageFiringCount, 4);
    assert.equal(fixtures.firingCase.systemErrorRatio.firing, true);
    assert.equal(fixtures.firingCase.turnAccounting.totalTurns, 100);
    assert.equal(fixtures.firingCase.turnAccounting.errorTurns, 8);
    assert.equal(fixtures.firingCase.turnAccounting.errorTurnsByClass.length, 2);
    assert.equal(fixtures.recoveryCase.totalFiringAlerts, 0);
    assert.equal(fixtures.recoveryCase.turnAccounting.errorTurns, 4);
    assert.equal(fixtures.recoveryCase.turnAccounting.errorTurnsByClass.length, 2);
    for (const stage of LATENCY_STAGES) {
        assert.equal(fixtures.boundaryCases[stage].minus1.anyFiring, false);
        assert.equal(fixtures.boundaryCases[stage].exact.anyFiring, false);
        assert.equal(fixtures.boundaryCases[stage].plus1.targetStageFiring, true);
    }
    assert.equal(fixtures.errorRatioBoundary.atMax.systemErrorRatioFiring, false);
    assert.equal(fixtures.errorRatioBoundary.aboveMax.systemErrorRatioFiring, true);
    assert.deepEqual(evidence.boundaries, NOT_RUN_BOUNDARIES);
    assert.equal(evidence.boundaries.productionO1SloHumanApproval, 'PENDING_HUMAN');
    assert.equal(evidence.boundaries.prometheusGrafanaAlertmanagerLive, 'NOT_RUN');

    // Observed timings and SVG consistency
    assertObservedTimingsWellFormed(observedTimings);
    assert.ok(svgText.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.match(svgText, /<title id="chart-title">[^<]+<\/title>/);
    assert.match(svgText, /<desc id="chart-desc">[^<]+<\/desc>/);
    assert.ok(svgText.includes('p50') && svgText.includes('p95') && svgText.includes('p99'));
    assert.ok(svgText.includes('legend'));
    assert.ok(svgText.includes(LIVE_ALERT_LABEL));
    assert.equal(svgText.includes('<script'), false);
    assert.equal(svgText, buildLatencyChartSvg(observedTimings, committedCanonical), 'SVG must equal builder output for committed data');
    assertChartMatchesObserved(svgText, observedTimings);
    assert.equal((svgText.match(/data-alert-rule="/g) ?? []).length, 4);
    assert.ok(svgText.includes(`data-total-turns="192"`));
    assert.ok(svgText.includes(`data-ok-turns="188"`));
    assert.ok(svgText.includes(`data-error-turns="4"`));

    // Tamper negative test: mutating a single bar value must be rejected.
    const tampered = svgText.replace(/data-value-ms="([0-9]+\.[0-9]{2})"/, 'data-value-ms="99999.99"');
    assert.notEqual(tampered, svgText);
    assert.throws(() => assertChartMatchesObserved(tampered, observedTimings), /chart value text mismatch/);
});

test('live runAudit rerun matches committed canonical, keeps observed timings valid and reproduces chart structure', { timeout: 115_000 }, async (t) => {
    const beforeEvidence = fs.readFileSync(evidencePath, 'utf8');
    const beforeSvg = fs.readFileSync(svgPath, 'utf8');
    const committed = JSON.parse(beforeEvidence);
    const { observedTimings: committedObserved, ...committedCanonical } = committed;

    const started = Date.now();
    const live = await runAudit();
    const elapsedMs = Date.now() - started;
    t.diagnostic(`live runAudit completed in ${elapsedMs}ms`);

    assert.ok(elapsedMs < 60_000, `runAudit must stay well inside test budget, took ${elapsedMs}ms`);
    assert.deepStrictEqual(live.canonical, committedCanonical);
    assertObservedTimingsWellFormed(live.observedTimings);
    assert.equal(live.observedTimings.tc07.workerPhaseExecuteMs[SLOW_WORKER_ID].afterRecovery.medianMs
        < live.observedTimings.tc07.workerPhaseExecuteMs[SLOW_WORKER_ID].duringSlow.medianMs, true);

    const liveSvgText = live.svgText.replace(/\r\n/g, '\n');
    assert.equal(liveSvgText, buildLatencyChartSvg(live.observedTimings, committedCanonical));
    assertChartMatchesObserved(liveSvgText, live.observedTimings);
    assert.equal(liveSvgText.includes(LIVE_ALERT_LABEL), true);

    const liveEvidence = buildEvidenceDocument(live);
    const liveCanonicalJson = canonicalJson(liveEvidence);
    assert.ok(liveCanonicalJson.endsWith('\n'));
    assert.equal(liveCanonicalJson.includes('\r'), false);
    const reparsed = JSON.parse(liveCanonicalJson);
    assert.equal(reparsed.schemaVersion, SCHEMA_VERSION);
    const { observedTimings: liveObservedAgain, ...liveCanonicalAgain } = reparsed;
    assert.deepStrictEqual(liveCanonicalAgain, committedCanonical);
    assertObservedTimingsWellFormed(liveObservedAgain);

    // The audit must never overwrite committed files as a side effect.
    assert.equal(fs.readFileSync(evidencePath, 'utf8'), beforeEvidence, 'committed evidence must stay untouched');
    assert.equal(fs.readFileSync(svgPath, 'utf8'), beforeSvg, 'committed SVG must stay untouched');
    assert.equal(committedObserved.stageRows.length, 16);
});
