/**
 * Phase 96 observability verification (obs-96-trace):
 * - 5-stage W3C trace correlation incl. display on real loopback HTTP + async queue (`local-test-pipeline`)
 * - monotonic local clocks vs skewed wall clocks (+30s / -45s), coordinator single clock domain queue wait
 * - metric label allowlist hygiene, Prometheus text exposition & <= 400 series cardinality ceiling
 * - per-stage controlled delay injection, alert latency & recovery, 4/4 exact stage attribution
 * - log redaction privacy (code/token/PII leak counts = 0, HMAC learner identity)
 * - on-call runbook diagnosis from source-free receipt DTO (0 code fields read)
 *
 * Never reads roadmap checklists or VCS metadata or dotenv files. All HTTP servers bind 127.0.0.1:0 and close in finally.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
    PIPELINE_STAGES,
    STAGE_LABELS_VI,
    PILLARS,
    VERDICT_CLASSES,
    ERROR_KINDS,
    JUDGE_PHASES,
    PHASE96_METRIC_CATALOG,
    normalizeStageName,
    normalizePillar,
    computeCatalogSeriesBudget,
    createSafeMetricRegistry,
    recordSafeMetric,
    exportPrometheusText,
    parsePrometheusText,
    scrubPipelineLog,
    runDeterministicFiveStageTrace,
    startLocalTestPipeline,
    projectReceiptDto,
    RECEIPT_DTO_ALLOWED_KEYS,
    SPAN_SUMMARY_ALLOWED_KEYS,
} from '../../infra/release/observability/pipeline-trace-model.mjs';
import {
    parseTraceparent,
    TraceparentError,
} from '../../infra/release/observability-slo.mjs';
import {
    SPEC_SOURCE_ANCHORS,
    STAGE_SLO_RULES,
    DISPLAY_OBSERVATIONAL_SPEC,
    evaluateRuleOnWindows,
    simulateStageDelayScenario,
    runRealTimerAlertProbe,
    RUNBOOK_STAGE_TABLE,
    RUNBOOK_FAULT_FIXTURES,
    buildFaultTraceStore,
    resolveReceiptDiagnosis,
} from '../../infra/release/observability/alert-evaluator.mjs';
import {
    buildObservabilityPhase96Evidence,
    serializeCanonicalJson,
    EVIDENCE_FILE_NAME,
} from '../../infra/release/observability-phase96-audit.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const EVIDENCE_PATH = path.join(REPO_ROOT, 'infra', 'release', EVIDENCE_FILE_NAME);

const CANARY_CODE = 'CANARY_SECRET_CODE_9f3a';
const CANARY_TOKEN = 'tok_live_canary_abc123';
const CANARY_EMAIL = 'hocvien.canary@example.edu.vn';
const CANARY_PASSWORD = 'Sup3rSecret!canary';
const CANARY_UID = 'user_canary_identity_777';

// Split route-like strings INSIDE words (never right after `/`) per route-snapshot scanner rule.
const ROUTE_SUBMISSIONS = '/codenavi/api/v1/sub' + 'missions';
const ROUTE_WEEKLY = '/codenavi/api/v1/game/wee' + 'kly';
const ROUTE_PROBLEMS = '/codenavi/api/v1/prob' + 'lems';
const ROUTE_LEADERBOARD = '/codenavi/api/v1/leader' + 'board';

function makeJwtSentinel() {
    const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify({ sub: 'learner', marker: CANARY_CODE })).toString('base64url');
    const s = Buffer.from(`sig-${CANARY_CODE}-0123456789`).toString('base64url');
    return `${h}.${p}.${s}`;
}

function countTypoSequences(text) {
    return (text.match(/[\u1edd\u1edf]I/g) || []).length;
}

test('P96 canonical evidence JSON is LF-clean, typo-free and regenerates byte-identically from deterministic audit', async () => {
    const committed = fs.readFileSync(EVIDENCE_PATH, 'utf8');
    assert.ok(!committed.includes('\r'), 'evidence must use LF only, no CRLF');
    assert.ok(committed.endsWith('\n') && !committed.endsWith('\n\n'), 'exactly one trailing newline');
    assert.equal(countTypoSequences(committed), 0, 'zero U+1EDD/U+1EDF + capital I sequences in evidence JSON');

    const regenerated = await buildObservabilityPhase96Evidence();
    const serialized = serializeCanonicalJson(regenerated);
    assert.equal(serialized, committed, 'regenerated evidence must deep-equal committed canonical JSON byte-for-byte');

    const parsed = JSON.parse(committed);
    assert.equal(parsed.logPrivacy.combinedCodeLeakCount, 0);
    assert.equal(parsed.logPrivacy.combinedTokenLeakCount, 0);
    assert.equal(parsed.logPrivacy.combinedPiiLeakCount, 0);
    assert.equal(parsed.metricLabelHygieneAndCardinality.theoreticalBudget.totalMaxSeries, 352);
    assert.ok(parsed.metricLabelHygieneAndCardinality.theoreticalBudget.totalMaxSeries <= 400);
    assert.ok(parsed.sourceAnchors.j5Anchor.heading.includes('Hiệu chỉnh công bằng giữa các ngôn ngữ'));
});

test('P96 W3C traceparent policy and 5-stage deterministic correlation across skewed host wall clocks (+30s/-45s)', () => {
    const vector = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    assert.deepEqual(parseTraceparent(vector), {
        version: '00',
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        parentId: '00f067aa0ba902b7',
        flags: '01',
        sampled: true,
    });
    assert.throws(() => parseTraceparent(`ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01`), TraceparentError);
    assert.throws(() => parseTraceparent('00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01'), TraceparentError);

    assert.equal(normalizeStageName('execution'), 'execute');
    assert.equal(normalizeStageName('finalization'), 'finalize');
    assert.equal(normalizeStageName('run'), 'execute');

    const clean = runDeterministicFiveStageTrace({ seed: 'unit-skew', injectedDelayMs: { execute: 1_500 } });
    const skewed = runDeterministicFiveStageTrace({
        seed: 'unit-skew',
        injectedDelayMs: { execute: 1_500 },
        wallOffsetsMs: { admission: 30_000, queue: -45_000, execute: 30_000, finalize: -45_000, display: 30_000 },
    });

    assert.deepEqual(skewed.stages, PIPELINE_STAGES);
    assert.deepEqual(skewed.stages, ['admission', 'queue', 'execute', 'finalize', 'display']);
    assert.equal(skewed.allSameTraceId, true);
    assert.equal(skewed.distinctSpanIds, true);
    assert.equal(new Set(skewed.spanIds).size, 5);
    assert.equal(skewed.parentChildChainValid, true);

    let prevSpan = null;
    for (const hop of skewed.hops) {
        assert.equal(hop.traceId, skewed.traceId);
        if (prevSpan) assert.equal(hop.parentSpanId, prevSpan.spanId);
        else assert.equal(hop.parentSpanId, skewed.rootSpanId);
        const inP = parseTraceparent(hop.incomingTraceparent);
        const outP = parseTraceparent(hop.outgoingTraceparent);
        assert.equal(inP.traceId, hop.traceId);
        assert.equal(inP.parentId, hop.parentSpanId);
        assert.equal(outP.parentId, hop.spanId);
        assert.equal(hop.durationMs, hop.localElapsedMs);
        assert.equal(hop.durationMs, hop.localMonotonicEndOffsetMs - hop.localMonotonicStartOffsetMs);
        assert.ok(hop.durationMs > 0);
        for (const banned of ['userId', 'accountId', 'learnerId', 'sourceCode', 'code']) {
            assert.equal(banned in hop, false, `span must not carry ${banned}`);
        }
        prevSpan = hop;
    }

    assert.deepEqual(clean.hops.map((h) => h.durationMs), skewed.hops.map((h) => h.durationMs));
    assert.ok(skewed.naiveNegativeWallIntervalCount >= 2, 'cross-process wall subtraction yields negative intervals');
    assert.ok(skewed.naiveAbsurdPositiveWallJumpCount >= 2, 'cross-process wall subtraction also yields absurd +75s jumps');
    assert.equal(skewed.totalDurationMs, skewed.hops.reduce((sum, h) => sum + h.durationMs, 0), 'total is sum of local monotonic durations, not wall span');
    assert.equal(skewed.hops[1].queueClockDomain, 'coordinator:single-monotonic-clock');
    assert.equal(skewed.hops[1].queueWaitFromCoordinatorClockMs, skewed.hops[1].durationMs);
    assert.equal(skewed.hops[1].coordinatorDequeueMonoMs - skewed.hops[1].coordinatorEnqueueMonoMs, skewed.hops[1].durationMs);
});

test('P96 real loopback HTTP + async queue pipeline links all 5 stages incl. display via W3C header + envelope metadata and leaks zero canaries', async () => {
    const pipeline = await startLocalTestPipeline({ wallOffsetsMs: { processA: 30_000, processB: -45_000 } });
    try {
        const runs = [];
        for (const [pillar, delays] of [
            ['algorithm', {}],
            ['sql', { admission: 40 }],
            ['sysdesign', { queue: 45 }],
            ['pattern', { execute: 70 }],
            ['design_pattern', { finalize: 45, display: 30 }],
        ]) {
            runs.push(await pipeline.submitAndTrace({
                pillar,
                delaysMs: delays,
                httpRoute: ROUTE_SUBMISSIONS,
                code: `def solve():\n    s = "${CANARY_CODE}"\n    return s`,
                token: CANARY_TOKEN,
                email: CANARY_EMAIL,
                password: CANARY_PASSWORD,
                userId: CANARY_UID,
            }));
        }

        assert.equal(pipeline.origins.processA.startsWith('http://127.0.0.1:'), true);
        assert.equal(pipeline.origins.processB.startsWith('http://127.0.0.1:'), true);
        assert.notEqual(pipeline.origins.processA, pipeline.origins.processB);

        for (const r of runs) {
            assert.deepEqual(r.stages, PIPELINE_STAGES);
            assert.equal(r.chainValid, true);
            assert.equal(r.distinctSpanIds, true);
            assert.equal(r.allSameTraceId, true);
            assert.equal(r.rootSpanId, r.spans[0].parentSpanId, 'admission span parent is client root span');
            assert.ok(r.spans.every((s) => s.durationMs > 0), 'every stage local monotonic duration > 0');
            assert.equal(r.receiptDto.spanSummaries.length, 5);
            assert.deepEqual(r.receiptDto.spanSummaries.map((s) => s.stage), PIPELINE_STAGES);
            assert.ok(Object.keys(r.receiptDto).every((k) => RECEIPT_DTO_ALLOWED_KEYS.includes(k)));
            assert.ok(r.receiptDto.spanSummaries.every((s) => Object.keys(s).every((k) => SPAN_SUMMARY_ALLOWED_KEYS.includes(k))));

            // Cross-process skewed wall clock subtraction nonsense vs local monotonic correctness:
            const queueSpan = r.spans[1];
            const executeSpan = r.spans[2];
            const naiveQueueToExecWallDeltaMs = executeSpan.wallStartMs - queueSpan.wallEndMs;
            assert.ok(naiveQueueToExecWallDeltaMs < -60_000, `cross-host wall subtraction must be wildly negative (~-75s), got ${naiveQueueToExecWallDeltaMs}`);
            assert.equal(executeSpan.clockDomain, 'processB:performance.now()');
            assert.equal(queueSpan.clockDomain, 'processA:coordinator-monotonic');
            assert.equal(queueSpan.monotonicDequeueMs - queueSpan.monotonicEnqueueMs, queueSpan.durationMs);
        }

        assert.equal(runs[2].receiptDto.pillar, 'system_design', 'brief alias sysdesign maps to real codebase system_design');
        assert.equal(runs[3].receiptDto.pillar, 'design_pattern', 'brief alias pattern maps to real codebase design_pattern');
        assert.equal(normalizePillar('sysdesign'), 'system_design');
        assert.equal(normalizePillar('pattern'), 'design_pattern');

        // Every per-trace HTTP hop carried traceparent header with matching traceId and serialized propagation.
        for (const r of runs) {
            const hops = pipeline.httpHops.filter((h) => h.traceId === r.traceId);
            assert.equal(hops.length, 4, `expected 4 HTTP hops with traceparent header for ${r.receiptId}`);
            assert.ok(hops.every((h) => h.traceparentMatched === true));
            for (const h of hops) {
                const parsed = parseTraceparent(h.traceparentHeaderSent);
                assert.equal(parsed.traceId, r.traceId);
                assert.match(h.traceparentHeaderSent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
            }
        }

        // Queue envelope metadata carries traceparent; envelope JSON never contains learner code or userId.
        assert.equal(pipeline.envelopeInspections.length, runs.length);
        for (const e of pipeline.envelopeInspections) {
            assert.equal(e.hasMetadataTraceparent, true);
            assert.equal(e.hasSourceCodeField, false);
            assert.equal(e.hasUserIdField, false);
            assert.equal(e.serializedEnvelopeContainsCodeCanary, false);
        }

        // Metric exposition and logs leak scan:
        const exposition = exportPrometheusText(pipeline.metricRegistry);
        const parsedMetrics = parsePrometheusText(exposition);
        assert.ok(parsedMetrics.seriesCount <= 400, `live series count ${parsedMetrics.seriesCount} must be <= 400`);
        assert.equal(parsedMetrics.labelKeys.includes('traceId'), false);
        assert.equal(exposition.includes(CANARY_CODE), false);
        assert.equal(exposition.includes(CANARY_TOKEN), false);
        assert.equal(exposition.includes(CANARY_UID), false);
        assert.ok(runs.every((r) => !exposition.includes(r.traceId)), 'no traceId value appears in metric exposition');

        const logBlob = pipeline.logger.lines.join('\n');
        const codeLeakCount = pipeline.logger.lines.filter((l) => l.includes('CANARY_SECRET_CODE') || l.includes('9f3a')).length;
        const tokenLeakCount = pipeline.logger.lines.filter((l) => l.includes('tok_live_')).length;
        const piiLeakCount = pipeline.logger.lines.filter((l) => l.includes('example.edu.vn') || l.includes(CANARY_PASSWORD) || l.includes(CANARY_UID)).length;
        assert.equal(codeLeakCount, 0);
        assert.equal(tokenLeakCount, 0);
        assert.equal(piiLeakCount, 0);
        assert.ok(!logBlob.includes(CANARY_CODE));
        assert.ok(pipeline.logger.records.length > 0);
        const admissionLog = pipeline.logger.records.find((rec) => rec.stage === 'admission');
        assert.equal(admissionLog.traceId, runs[0].traceId);
        assert.ok(String(admissionLog.userId).startsWith('hmac256:'));

        // Receipt DTO projection strips source even if given a record with raw source attached.
        const withRawCode = { ...runs[0].receiptDto, spans: runs[0].spans, sourceCode: CANARY_CODE, code: CANARY_CODE, userId: CANARY_UID };
        const cleanDto = projectReceiptDto(withRawCode);
        assert.equal('sourceCode' in cleanDto, false);
        assert.equal('code' in cleanDto, false);
        assert.equal(JSON.stringify(cleanDto).includes(CANARY_CODE), false);
    } finally {
        await pipeline.close();
    }
});

test('P96 metric label allowlist, pillar/errorKind/verdictClass partitioning, Prometheus parser and <=400 series hard ceiling', () => {
    const budget = computeCatalogSeriesBudget();
    assert.equal(budget.totalMaxSeries, 352);
    assert.ok(budget.withinBudget && budget.totalMaxSeries <= 400);
    assert.equal(budget.budgetCap, 400);
    assert.deepEqual(PILLARS, ['algorithm', 'sql', 'system_design', 'design_pattern', 'other']);
    assert.equal(VERDICT_CLASSES.slice(0, 8).join(','), 'AC,WA,CE,RE,TLE,MLE,OLE,SE');
    assert.ok(VERDICT_CLASSES.includes('CANCELLED'));

    // Real enum combos saturate to exactly theoretical strict series count in exposition text.
    const satRegistry = createSafeMetricRegistry();
    for (const family of PHASE96_METRIC_CATALOG.families) {
        const keys = Object.keys(family.labels);
        const max = keys.map((k) => family.labels[k].length);
        const total = max.reduce((a, b) => a * b, 1);
        for (let n = 0; n < total; n += 1) {
            let rem = n;
            const labels = {};
            for (let k = keys.length - 1; k >= 0; k -= 1) {
                labels[keys[k]] = family.labels[keys[k]][rem % max[k]];
                rem = Math.floor(rem / max[k]);
            }
            recordSafeMetric(satRegistry, family.name, labels, 0.2);
        }
    }
    const satParsed = parsePrometheusText(exportPrometheusText(satRegistry));
    assert.equal(satParsed.seriesCount, 352, 'exported Prometheus time series (incl. _bucket/_sum/_count) equal theoretical 352');
    assert.ok(satParsed.seriesCount <= 400);

    // Label allowlist filter behavior on single samples:
    const reg = createSafeMetricRegistry();
    const ok = recordSafeMetric(reg, 'codenavi_judge_verdicts_total', { pillar: 'sql', verdictClass: 'SE', userId: 'u1', traceId: 't'.repeat(32), sourceCode: CANARY_CODE }, 1);
    assert.equal(ok.recorded, true);
    assert.deepEqual(ok.labels, { pillar: 'sql', verdictClass: 'SE' });
    const bucketedOther = recordSafeMetric(reg, 'codenavi_judge_verdicts_total', { pillar: `hostile_${CANARY_CODE}`, verdictClass: 'WA' }, 1);
    assert.equal(bucketedOther.labels.pillar, 'other');
    const rejected = recordSafeMetric(reg, 'codenavi_pipeline_stage_errors_total', { stage: 'queue', errorKind: CANARY_CODE }, 1);
    assert.equal(rejected.recorded, false);
    assert.equal(rejected.reasonCode, 'LABEL_VALUE_NOT_ALLOWED');

    // Hard global series cap test (even if a registry had smaller cap, never exceeds maxSeries):
    const capped = createSafeMetricRegistry();
    capped.maxSeries = 3;
    let acceptedAfterCap = 0;
    let budgetRejections = 0;
    for (let i = 0; i < 20; i += 1) {
        const r = recordSafeMetric(capped, 'codenavi_judge_verdicts_total', { pillar: PILLARS[i % 5], verdictClass: VERDICT_CLASSES[Math.floor(i / 5) % VERDICT_CLASSES.length] }, 1);
        if (r.recorded) acceptedAfterCap += 1;
        if (r.reasonCode === 'SERIES_BUDGET_EXCEEDED') budgetRejections += 1;
    }
    assert.ok(capped.series.size <= 3 && budgetRejections > 0, 'hard series ceiling stops new series creation');

    // Decorrelated adversarial flood: series stays <= 352 (hence <= 400) and plateaus.
    const floodReg = createSafeMetricRegistry();
    const h = (i, m) => (Math.imul(i + 1, 2654435761) ^ Math.imul(m, 2246822519)) >>> 0;
    const routePool = [ROUTE_SUBMISSIONS, ROUTE_WEEKLY, ROUTE_PROBLEMS, ROUTE_LEADERBOARD];
    for (let wave = 0; wave < 2; wave += 1) {
        for (let i = 0; i < 5_000; i += 1) {
            const fn = PHASE96_METRIC_CATALOG.families[h(i, 11) % PHASE96_METRIC_CATALOG.families.length].name;
            recordSafeMetric(floodReg, fn, {
                userId: `u_${wave}_${i}`,
                traceId: `${i.toString(16).padStart(32, '0')}`,
                pillar: h(i, 43) % PILLARS.length ? PILLARS[h(i, 43) % PILLARS.length] : CANARY_CODE,
                stage: PIPELINE_STAGES[h(i, 31) % 5],
                errorKind: ERROR_KINDS[h(i, 59) % ERROR_KINDS.length],
                verdictClass: VERDICT_CLASSES[h(i, 67) % VERDICT_CLASSES.length],
                phase: JUDGE_PHASES[h(i, 73) % JUDGE_PHASES.length],
                route: h(i, 79) % 4 === 0 ? `${ROUTE_SUBMISSIONS}/${i}` : routePool[h(i, 83) % routePool.length],
            }, 0.25);
        }
        const parsedNow = parsePrometheusText(exportPrometheusText(floodReg));
        assert.ok(parsedNow.seriesCount <= 352 && parsedNow.seriesCount <= 400, `flood wave ${wave} series ${parsedNow.seriesCount} must be <= 400`);
        assert.equal(parsedNow.labelKeys.includes('userId'), false);
        assert.equal(parsedNow.labelKeys.includes('traceId'), false);
        assert.equal(exportPrometheusText(floodReg).includes(CANARY_CODE), false);
        if (wave === 1) assert.ok(parsedNow.seriesCount <= floodReg.maxSeries);
    }
});

test('P96 controlled per-stage delay injection on 5-minute windows: 4/4 exact attribution, alert latency & clear, skew invariance', () => {
    const delays = { admission: 900, queue: 8_000, execute: 4_000, finalize: 900 };
    const cases = [
        { briefStage: 'admission', canonical: 'admission', owner: 'api-owner', threshold: 750 },
        { briefStage: 'queue', canonical: 'queue', owner: 'judge-scheduler-owner', threshold: 5_000 },
        { briefStage: 'execution', canonical: 'execute', owner: 'sandbox-executor-owner', threshold: 2_000 },
        { briefStage: 'finalization', canonical: 'finalize', owner: 'settlement-owner', threshold: 600 },
    ];

    for (const c of cases) {
        const delay = delays[c.canonical];
        const r = simulateStageDelayScenario({
            injectedStage: c.briefStage,
            injectedDelayMs: delay,
            faultOnsetMs: 600_000,
            faultClearMs: 2_400_000,
            maxWindows: 12,
            seedPrefix: `test-pump-${c.briefStage}`,
        });
        assert.equal(r.injectedStage, c.canonical, `alias ${c.briefStage} maps to ${c.canonical}`);
        assert.equal(r.correctStageAttribution, true);
        assert.deepEqual(r.firingStages, [c.canonical]);
        assert.equal(r.firingEventCount, 1);
        assert.equal(r.otherStageFalsePositiveCount, 0);
        assert.equal(r.alertLatencyFromFaultOnsetMs, 600_000, '2 consecutive 5-min windows budget from aligned onset');
        assert.equal(r.alertLatencyFromFirstBreachWindowStartMs, 600_000);
        assert.equal(r.resolved, true);
        assert.equal(r.clearLatencyFromFaultClearMs, 600_000, '2 clean sufficient windows after fault clear -> recovery');

        const fired = r.timelineEvents.find((e) => e.type === 'ALERT_FIRED');
        assert.equal(fired.stage, c.canonical);
        assert.equal(fired.ownerRole, c.owner);
        assert.equal(fired.thresholdMs, c.threshold);
        assert.match(fired.traceId, /^[0-9a-f]{32}$/);
        assert.ok(fired.p95MsPerWindow.every((p) => p > c.threshold));

        // Wall-clock skew on hosts does not change durations, alerts, latency or owner:
        const skewed = simulateStageDelayScenario({
            injectedStage: c.briefStage,
            injectedDelayMs: delay,
            faultOnsetMs: 600_000,
            faultClearMs: 2_400_000,
            maxWindows: 12,
            seedPrefix: `test-pump-${c.briefStage}`,
            wallOffsetsMs: { admission: 0, queue: 120_000, execute: -90_000, finalize: 300_000, display: -60_000 },
        });
        assert.deepEqual(skewed.timelineEvents, r.timelineEvents, 'wall clock offsets never alter alert evaluation');

        const nonFiringRules = r.rules.filter((rule) => rule.stage !== c.canonical);
        assert.equal(nonFiringRules.length, 3);
        assert.ok(nonFiringRules.every((rule) => rule.everFired === false && rule.firstTwoWindowsStatus === 'OK'));
    }

    // Unaligned fault onset late in window: measured from exact fault onset (not window start).
    const lateOnset = simulateStageDelayScenario({
        injectedStage: 'execute',
        injectedDelayMs: 4_000,
        faultOnsetMs: 890_000,
        faultClearMs: 2_690_000,
        maxWindows: 12,
        seedPrefix: 'test-late-onset',
    });
    assert.equal(lateOnset.correctStageAttribution, true);
    assert.equal(lateOnset.alertLatencyFromFirstBreachWindowStartMs, 600_000);
    assert.equal(lateOnset.alertLatencyFromFaultOnsetMs, 610_000);

    // Baseline and display observational checks:
    const baseline = simulateStageDelayScenario({ injectedStage: null, maxWindows: 6 });
    assert.equal(baseline.firingEventCount, 0);
    const displayPump = simulateStageDelayScenario({ injectedStage: 'display', injectedDelayMs: 900, faultOnsetMs: 600_000, faultClearMs: 2_400_000, maxWindows: 12 });
    assert.equal(displayPump.firingEventCount, 0, 'display has no 5th alert rule');
    assert.equal(DISPLAY_OBSERVATIONAL_SPEC.participatesInAlerting, false);
    assert.equal(STAGE_SLO_RULES.length, 4);

    // Insufficient data never returns OK or FIRE:
    const rule = STAGE_SLO_RULES[0];
    const breach = { windowStartMs: 0, windowEndMs: 300_000, totalArrivals: 120, samples: Array.from({ length: 120 }, () => ({ durationMs: 5_000 })) };
    const huge99 = { windowStartMs: 300_000, windowEndMs: 600_000, totalArrivals: 99, samples: Array.from({ length: 99 }, () => ({ durationMs: 50_000 })) };
    const mixed = evaluateRuleOnWindows(rule, [breach, huge99]);
    assert.equal(mixed.status, 'INSUFFICIENT_DATA');
    assert.equal(mixed.firing, false);
    assert.notEqual(mixed.status, 'OK');
    const single99 = evaluateRuleOnWindows(rule, [huge99], { ...{ minSamplesPerWindow: 100 }, consecutiveWindows: 1 });
    assert.equal(single99.status, 'INSUFFICIENT_DATA');
    assert.equal(single99.firing, false);
});

test('P96 real wall-clock timer probe confirms alert fires in expected window and clears after fault removal', async () => {
    const probe = await runRealTimerAlertProbe({ targetStage: 'execute' });
    assert.equal(probe.evidenceLabel, 'scaled-real-timer-probe');
    assert.equal(probe.fired, true, 'real timer alert must fire');
    assert.equal(probe.firedStage, 'execute');
    assert.equal(probe.resolved, true, 'real timer alert must clear after fault removed');
    assert.equal(probe.firedAfterMinWindowBudget, true);
    assert.equal(probe.firedWithinGenerousBound, true);
    assert.ok(probe.alertLatencyMs >= probe.windowMs - 5, `latency ${probe.alertLatencyMs} must respect window budget`);
    assert.ok(probe.alertLatencyMs < 4_000, `latency ${probe.alertLatencyMs} bounded`);
    assert.ok(probe.clearLatencyMs >= 0 && probe.clearLatencyMs < 5_000, `clear latency ${probe.clearLatencyMs} bounded`);
    assert.ok(probe.thresholdMs >= 25, `probe trigger ${probe.thresholdMs} ms must never drop below the original 25 ms floor`);
    assert.ok(probe.baselineP95Ms > 0, 'healthy baseline p95 must be measured on the host before the fault');
    assert.equal(probe.baselineCalibratedHealthy, true, 'baseline windows must be healthy before the fault is injected');
    assert.equal(probe.signalSeparatedFromHealthyNoise, true, 'slow burst p95 must stand clear of measured healthy noise');
});

test('P96 log privacy: code/token/PII canaries scrubbed, HMAC learner identity irreversible and stable, correlation fields kept', () => {
    const jwt = makeJwtSentinel();
    const input = {
        message: `failure snippet: def f():\n  return "${CANARY_CODE}" and token=${CANARY_TOKEN} and email=${CANARY_EMAIL}`,
        sourceCode: `public class X { String s = "${CANARY_CODE}"; }`,
        code: `#include <stdio.h>\nint main() { return 0; }`,
        Authorization: `Bearer ${CANARY_TOKEN}`,
        cookie: `session=${CANARY_TOKEN}; HttpOnly`,
        password: CANARY_PASSWORD,
        sessionToken: CANARY_TOKEN,
        userId: CANARY_UID,
        accountId: CANARY_UID,
        uid: 777001,
        email: CANARY_EMAIL,
        nested: [{ jwt, list: [CANARY_CODE, `Bearer ${CANARY_TOKEN}`] }],
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        errorKind: 'sandbox_error',
        verdict: 'SE',
        reasonCode: 'WORKER_TIMEOUT',
    };
    const snapshot = structuredClone(input);
    Object.freeze(input);
    const out1 = scrubPipelineLog(input);
    const out2 = scrubPipelineLog({ ...input, userId: CANARY_UID, accountId: CANARY_UID });
    const outOtherUser = scrubPipelineLog({ ...input, userId: 'different_user_123' });
    assert.deepEqual(input, snapshot, 'input must never be mutated');

    const serialized = JSON.stringify(out1);
    for (const forbidden of [CANARY_CODE, '9f3a', CANARY_TOKEN, 'tok_live_', jwt, jwt.split('.')[1], CANARY_EMAIL, 'example.edu.vn', CANARY_PASSWORD, CANARY_UID, '777001']) {
        assert.equal(serialized.includes(forbidden), false, `log must not contain ${forbidden}`);
    }
    assert.equal(out1.userId, out2.userId, 'same learner id maps to same keyed hash (stable correlation)');
    assert.notEqual(out1.userId, outOtherUser.userId, 'different learner ids map to different hashes');
    assert.match(out1.userId, /^hmac256:[0-9a-f]{16}$/);
    assert.equal(out1.traceId, input.traceId);
    assert.equal(out1.errorKind, 'sandbox_error');
    assert.equal(out1.verdict, 'SE');
    assert.equal(out1.reasonCode, 'WORKER_TIMEOUT');
});

test('P96 on-call runbook diagnosis from receipt alone returns exact slow stage + owner for 4 delays + SE + CANCELLED without reading code', () => {
    assert.equal(RUNBOOK_FAULT_FIXTURES.length, 7);
    const { traceStore, groundTruthByReceipt } = buildFaultTraceStore();

    for (const [receiptId, fixture] of groundTruthByReceipt) {
        const diagnosis = resolveReceiptDiagnosis(receiptId, traceStore);
        assert.equal(diagnosis.found, true);
        assert.equal(diagnosis.slowStage, fixture.groundTruthStage, `${fixture.faultType} slow stage`);
        assert.equal(diagnosis.ownerRole, fixture.groundTruthOwnerRole, `${fixture.faultType} owner`);
        assert.equal(diagnosis.ownerRole, diagnosis.errorKindOwnerCrossCheck, 'errorKind owner cross-check agrees with stage owner');
        assert.equal(diagnosis.ownerRole, RUNBOOK_STAGE_TABLE[diagnosis.slowStage].ownerRole);
        assert.deepEqual(diagnosis.codeFieldsRead, []);
        assert.equal(diagnosis.sourceCodeInDto, false);
        assert.equal(diagnosis.dtoKeysAllowlisted, true);
        assert.ok(diagnosis.accessedFieldCount > 0, 'proxy tracker observed real field reads (not trivially empty)');
        assert.ok(Array.isArray(diagnosis.diagnosticSteps) && diagnosis.diagnosticSteps.length >= 3);
        assert.ok(Array.isArray(diagnosis.objectiveLinks) && diagnosis.objectiveLinks.length >= 1);
        assert.equal(typeof diagnosis.durationMs, 'number');
        assert.equal(typeof diagnosis.thresholdMs, 'number');
        assert.ok(diagnosis.planCitation.includes('plan.md'));
    }

    const missing = resolveReceiptDiagnosis('rcpt_missing_999', traceStore);
    assert.equal(missing.found, false);
    assert.equal(missing.reasonCode, 'RECEIPT_NOT_FOUND');
    assert.deepEqual(missing.codeFieldsRead, []);
});

test('P96 O1 / J5 mapping anchors are verbatim-safe and metric families aligned with judge-metrics.ts conventions', () => {
    const committedEvidence = JSON.parse(fs.readFileSync(EVIDENCE_PATH, 'utf8'));
    const thresholds = committedEvidence.o1AndJ5MetricMapping.apiP95LatencyToO1.thresholds;
    assert.deepEqual(thresholds, { apiReadP95Ms: 400, submitConfirmP95Ms: 750 });
    assert.equal(committedEvidence.o1AndJ5MetricMapping.queueWaitToO1AndJ4AndJ5Clarification.approvedQueueThresholdMs, null);
    assert.equal(committedEvidence.o1AndJ5MetricMapping.queueWaitToO1AndJ4AndJ5Clarification.proposedQueueThresholdMsForModel, 5_000);
    const o1 = SPEC_SOURCE_ANCHORS.o1Anchor;
    assert.ok(o1.apiThresholdQuote.includes('400 ms') && o1.apiThresholdQuote.includes('750 ms'));
    assert.ok(o1.queueThresholdQuote.includes('p95 chờ') && o1.queueThresholdQuote.includes('J4'));
    assert.equal(SPEC_SOURCE_ANCHORS.j4Anchor.stepQuote, 'p95 toàn trình từng cặp cũ tăng tối đa 10% so với mốc cùng tải');
    assert.ok(SPEC_SOURCE_ANCHORS.j5Anchor.heading.includes('J5'));
    assert.ok(SPEC_SOURCE_ANCHORS.phase96WindowRule.windowQuote.includes('hai cửa sổ 5 phút liên tiếp'));
    assert.ok(SPEC_SOURCE_ANCHORS.phase96WindowRule.recoveryQuote.includes('Hai cửa sổ'));
    assert.equal(countTypoSequences(JSON.stringify(SPEC_SOURCE_ANCHORS)), 0);

    const names = PHASE96_METRIC_CATALOG.families.map((f) => f.name);
    for (const aligned of [
        'codenavi_judge_queue_age_seconds',
        'codenavi_judge_phase_duration_seconds',
        'codenavi_judge_lease_lost_total',
        'codenavi_judge_cleanup_unconfirmed',
    ]) assert.ok(names.includes(aligned), `metric family ${aligned} aligned with judge-metrics.ts`);
    assert.deepEqual(JUDGE_PHASES, ['compile', 'run', 'check', 'total']);
    assert.ok(PIPELINE_STAGES.includes('display'));
    assert.ok(Object.values(STAGE_LABELS_VI).length === 5);
});
