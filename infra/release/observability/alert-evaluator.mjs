/**
 * Phase 96 alert evaluator (deterministic virtual timeline + real-timer probe),
 * runbook ownership lookup and source-free receipt diagnosis.
 *
 * Pure Node stdlib. Never reads plans/, .git or .env. Never mutates caller records.
 */

import { performance } from 'node:perf_hooks';
import { percentile95, percentileNearestRank } from '../observability-slo.mjs';
import {
    PIPELINE_STAGES,
    STAGE_LABELS_VI,
    ERROR_KINDS,
    VERDICT_CLASSES,
    RECEIPT_DTO_ALLOWED_KEYS,
    SPAN_SUMMARY_ALLOWED_KEYS,
    projectReceiptDto,
    runDeterministicFiveStageTrace,
} from './pipeline-trace-model.mjs';

export { percentile95, percentileNearestRank };

/**
 * Verbatim quotes verified against plan.md at HEAD (no file read needed at runtime,
 * so clean-tree tests never read plans/). No typo sequences of U+1EDD/U+1EDF + 'I'.
 */
export const SPEC_SOURCE_ANCHORS = Object.freeze({
    o1Anchor: Object.freeze({
        file: 'plan.md (phase roadmap document, section anchor <a id="ops"> at line 2151)',
        heading: '### O1 · Ngân sách hiệu năng đề xuất',
        headingLine: 2154,
        apiRowLine: 2160,
        apiMeasureQuote: 'p95 đọc catalog/history và xác nhận Submit tại tải mục tiêu',
        apiThresholdQuote: 'Đề xuất ≤ 400 ms cho đọc và ≤ 750 ms cho xác nhận. Nếu vượt thì kiểm tra truy vấn, lock và kích thước phản hồi',
        queueRowLine: 2161,
        queueThresholdQuote: 'Đo riêng p95 chờ và p95 toàn trình theo J4, không mất task, hàng đợi trở lại mốc bình thường sau đợt tăng tải. Giới hạn nhận thêm khi quá tải',
        qualityRowLine: 2162,
        qualityThresholdQuote: 'Mất kết quả hoặc trùng thưởng phải bằng 0 trong bộ thử. Tạm dừng mở rộng khi lỗi hệ thống tăng',
        p95RuleLine: 2166,
        p95RuleQuote: 'không cộng p95 của các chặng',
    }),
    j5Anchor: Object.freeze({
        heading: '### J5 · Hiệu chỉnh công bằng giữa các ngôn ngữ',
        headingLine: 920,
        rowLine: 924,
        rowQuote: 'Báo cáo p50/p95 và số lượt, phân biệt chờ hàng đợi, compile, khởi động và chạy',
        explanation: 'J5 là hiệu chỉnh công bằng giữa các ngôn ngữ, KHÔNG phải ngân sách độ trễ hàng đợi. Điểm giao thực tế của J5 với hàng chờ là yêu cầu tách thời gian chờ hàng đợi khỏi compile/chạy; nhãn "hàng chờ tới J5" ở dòng 4784 của plan là lệch nhãn. Hàng chờ được liên kết đúng sang O1 hàng Hàng đợi (dòng 2161) và J4.',
    }),
    j4Anchor: Object.freeze({
        heading: '### J4 · Chứng nhận và phát hành có kiểm soát',
        headingLine: 932,
        stepLine: 943,
        stepQuote: 'p95 toàn trình từng cặp cũ tăng tối đa 10% so với mốc cùng tải',
    }),
    phase96WindowRule: Object.freeze({
        line: 229,
        windowQuote: 'p95 vượt mục tiêu O1 trong hai cửa sổ 5 phút liên tiếp, mỗi cửa sổ từ 100 mẫu hợp lệ',
        insufficientQuote: 'Nếu thiếu mẫu báo thiếu dữ liệu, không mặc định đạt',
        recoveryQuote: 'Hai cửa sổ đủ mẫu trở lại trong ngưỡng',
        oldestJobLine: 230,
        oldestJobQuote: 'Tuổi job lâu nhất tăng qua ba lần lấy mẫu liên tiếp khi số hoàn thành thấp hơn số nhận',
    }),
    phase96Spec: Object.freeze({
        phaseAnchor: '<a id="phase-96"> (line 4776)',
        tcAnchor: '<a id="tc-96"> (line 4779)',
        deepDiveLine: 4793,
        cardinalityQuote: '<= 400 series',
        bDeltaLabelLine: 4784,
        deltaQuoteNote: 'Dòng Bằng chứng 4784 ghi "liên kết p95 API tới O1 và hàng chờ tới J5" — lệch với nội dung J5 thật; xem j5Anchor.',
    }),
    o2Ownership: Object.freeze({
        heading: '### O2 · Giám sát và ứng phó (line 2168)',
        workerSignalLine: 2180,
        workerActionQuote: 'Vận hành kiểm tra heartbeat, slot và image. Tạm dừng nhận đúng loại bài',
        securitySignalLine: 2181,
        releaseSignalLine: 2183,
        releaseActionQuote: 'Người phát hành dừng tăng lưu lượng, đối chiếu phiên bản trước',
        ownershipTransitionAnchor: '<a id="ownership-transition"> (line 2394)',
        jGroupOwnershipLine: 2403,
    }),
});

export const WINDOW_ALERT_CONFIG = Object.freeze({
    windowMs: 300_000,
    consecutiveWindows: 2,
    minSamplesPerWindow: 100,
    recoveryWindows: 2,
    percentile: 0.95,
    arrivalIntervalMs: 2_000,
    arrivalPhaseMs: 1_000,
});

/** Thresholds aligned with observability-slo-v1.json (4 alert rules + observational display). */
export const STAGE_SLO_RULES = Object.freeze([
    Object.freeze({
        alertId: 'TC96_ADMISSION_SLOW',
        stage: 'admission',
        thresholdMs: 750,
        thresholdStatus: 'proposed-o1',
        participatesInAlerting: true,
        ownerRole: 'api-owner',
        metricRefs: Object.freeze(['codenavi_pipeline_stage_duration_seconds', 'codenavi_http_o1_request_duration_seconds']),
    }),
    Object.freeze({
        alertId: 'TC96_QUEUE_SLOW',
        stage: 'queue',
        thresholdMs: 5_000,
        thresholdStatus: 'proposed',
        participatesInAlerting: true,
        ownerRole: 'judge-scheduler-owner',
        metricRefs: Object.freeze(['codenavi_pipeline_stage_duration_seconds', 'codenavi_judge_queue_age_seconds']),
    }),
    Object.freeze({
        alertId: 'TC96_EXECUTE_SLOW',
        stage: 'execute',
        thresholdMs: 2_000,
        thresholdStatus: 'proposed',
        participatesInAlerting: true,
        ownerRole: 'sandbox-executor-owner',
        metricRefs: Object.freeze(['codenavi_pipeline_stage_duration_seconds', 'codenavi_judge_phase_duration_seconds']),
    }),
    Object.freeze({
        alertId: 'TC96_FINALIZE_SLOW',
        stage: 'finalize',
        thresholdMs: 600,
        thresholdStatus: 'proposed',
        participatesInAlerting: true,
        ownerRole: 'settlement-owner',
        metricRefs: Object.freeze(['codenavi_pipeline_stage_duration_seconds', 'codenavi_outbox_lag_seconds']),
    }),
]);

export const DISPLAY_OBSERVATIONAL_SPEC = Object.freeze({
    stage: 'display',
    participatesInAlerting: false,
    observationalThresholdMs: 400,
    thresholdStatus: 'proposed-o1',
    ownerRole: 'api-owner',
    metricRefs: Object.freeze(['codenavi_pipeline_stage_duration_seconds', 'codenavi_projection_lag_seconds', 'codenavi_leaderboard_update_seconds']),
});

export const BASELINE_STAGE_DURATIONS_MS = Object.freeze({
    admission: 30,
    queue: 120,
    execute: 320,
    finalize: 45,
    display: 25,
});

/**
 * Attribution rule: alerts are computed from thresholded per-stage local monotonic
 * durations ONLY (each span measured by its own stage on its own monotonic clock).
 * Queue metric measures coordinator enqueue->dequeue wait BEFORE execution handoff,
 * so a slow execution span is never relabelled as admission/queue/finalize delay.
 */
export const ATTRIBUTION_RULE = Object.freeze({
    method: 'per-stage-local-monotonic-duration-p95',
    noCrossStageBlame: true,
    description: 'Mỗi rule chỉ đọc mẫu duration monotonic cục bộ của chính chặng đó (không đọc duration toàn trình hay khoảng chờ do chặng khác gây ra). Queue chỉ đo chờ enqueue->dequeue trên đồng hồ monotonic của coordinator; execute chỉ đo xử lý trong worker. Chỉ kết luận chặng gốc khi p95 của chính chặng vượt ngưỡng trong 2 cửa sổ 5 phút liên tiếp đủ mẫu; nếu nhiều chặng cùng vượt trong trace đơn lẻ, runbook ưu tiên chặng có tỉ số duration/ngưỡng cao nhất hoặc chặng mang errorKind hạ tầng.',
});

/** Evaluate a single rule over an array of windows (pure, deterministic). */
export function evaluateRuleOnWindows(rule, windows, config = WINDOW_ALERT_CONFIG) {
    const minSamples = config.minSamplesPerWindow;
    const required = config.consecutiveWindows;
    const slices = windows.slice(-required);
    if (slices.length < required) {
        return {
            alertId: rule.alertId,
            stage: rule.stage,
            status: 'INSUFFICIENT_DATA',
            firing: false,
            reasonCode: 'MISSING_WINDOWS',
        };
    }
    const summaries = slices.map((win) => {
        const samples = (win.samples ?? []).filter((s) => Number.isFinite(s.durationMs) && s.durationMs >= 0);
        const totalArrivals = win.totalArrivals ?? samples.length;
        const p95Ms = samples.length ? percentile95(samples.map((s) => s.durationMs)) : null;
        if (samples.length < minSamples || totalArrivals < minSamples) {
            return {
                windowStartMs: win.windowStartMs,
                windowEndMs: win.windowEndMs,
                status: 'INSUFFICIENT_DATA',
                sampleCount: samples.length,
                totalArrivals,
                p95Ms,
            };
        }
        const breached = p95Ms > rule.thresholdMs;
        return {
            windowStartMs: win.windowStartMs,
            windowEndMs: win.windowEndMs,
            status: breached ? 'BREACH' : 'OK',
            sampleCount: samples.length,
            totalArrivals,
            p95Ms,
            representative: samples.reduce((best, s) => (s.durationMs > best.durationMs ? s : best), samples[0]),
        };
    });
    if (summaries.some((s) => s.status === 'INSUFFICIENT_DATA')) {
        return {
            alertId: rule.alertId,
            stage: rule.stage,
            ownerRole: rule.ownerRole,
            thresholdMs: rule.thresholdMs,
            status: 'INSUFFICIENT_DATA',
            firing: false,
            reasonCode: 'INSUFFICIENT_DATA_WINDOW',
            windows: summaries.map(({ representative: _r, ...w }) => w),
        };
    }
    const firing = summaries.every((s) => s.status === 'BREACH');
    const rep = firing ? summaries[summaries.length - 1].representative : null;
    return {
        alertId: rule.alertId,
        stage: rule.stage,
        ownerRole: rule.ownerRole,
        thresholdMs: rule.thresholdMs,
        status: firing ? 'FIRING' : 'OK',
        firing,
        reasonCode: firing ? 'CONSECUTIVE_WINDOWS_BREACHED' : 'NOT_ALL_WINDOWS_BREACHED',
        p95MsPerWindow: summaries.map((s) => Number(s.p95Ms.toFixed(3))),
        windows: summaries.map(({ representative: _r, ...w }) => w),
        representativeSample: rep
            ? { durationMs: rep.durationMs, traceId: rep.traceId, submissionRef: rep.submissionRef, receiptId: rep.receiptId }
            : null,
    };
}

/**
 * Event-driven deterministic virtual timeline of tumbling 5-minute windows.
 * Each stage's duration is simulated on its own host monotonic clock (base + extra
 * delay when fault is active), and wall clocks carry host skew offsets (+30s / -45s)
 * that never enter any duration or alert computation.
 *
 * Fault interval: [faultOnsetMs, faultClearMs) (faultClearMs = Infinity keeps fault on).
 */
export function simulateStageDelayScenario(options = {}) {
    const {
        injectedStage = null,
        injectedDelayMs = 0,
        faultOnsetMs = 600_000,
        faultClearMs = Number.POSITIVE_INFINITY,
        maxWindows = 10,
        windowConfig = WINDOW_ALERT_CONFIG,
        baseDurationsMs = BASELINE_STAGE_DURATIONS_MS,
        wallOffsetsMs = { admission: 30_000, queue: -45_000, execute: 30_000, finalize: -45_000, display: 30_000 },
        seedPrefix = 'p96-virtual',
        insufficientWindowIndices = [],
    } = options;

    const canonicalInjected = injectedStage === null ? null : (PIPELINE_STAGES.includes(injectedStage) ? injectedStage : (injectedStage === 'execution' ? 'execute' : injectedStage === 'finalization' ? 'finalize' : injectedStage));
    if (canonicalInjected !== null && !PIPELINE_STAGES.includes(canonicalInjected)) {
        throw new RangeError(`unknown injectedStage: ${injectedStage}`);
    }

    const { windowMs, arrivalIntervalMs, arrivalPhaseMs } = windowConfig;
    const arrivalsPerWindow = Math.floor(windowMs / arrivalIntervalMs);
    const windowsByStage = Object.fromEntries(PIPELINE_STAGES.map((s) => [s, []]));
    const insufficientSet = new Set(insufficientWindowIndices);

    for (let w = 0; w < maxWindows; w += 1) {
        const windowStartMs = w * windowMs;
        const windowEndMs = windowStartMs + windowMs;
        const perStage = Object.fromEntries(PIPELINE_STAGES.map((s) => [s, []]));
        const sampleCount = insufficientSet.has(w) ? Math.min(99, windowConfig.minSamplesPerWindow - 1) : arrivalsPerWindow;

        for (let i = 0; i < sampleCount; i += 1) {
            const globalArrivalIdx = w * arrivalsPerWindow + i;
            // Spread forced small sample counts deterministically inside the window.
            const arrivalMs = sampleCount === arrivalsPerWindow
                ? globalArrivalIdx * arrivalIntervalMs + arrivalPhaseMs
                : windowStartMs + Math.floor(((i + 1) * windowMs) / (sampleCount + 1));
            const faultActiveForTrace = arrivalMs >= faultOnsetMs && arrivalMs < faultClearMs;
            for (const stage of PIPELINE_STAGES) {
                const isInjected = canonicalInjected === stage && faultActiveForTrace;
                const jitter = ((globalArrivalIdx % 7) - 3); // -3..+3 ms deterministic jitter
                const extraJitter = isInjected ? ((i % 5) - 2) : 0;
                const durationMs = Math.max(0, (baseDurationsMs[stage] ?? BASELINE_STAGE_DURATIONS_MS[stage]) + jitter + (isInjected ? injectedDelayMs + extraJitter : 0));
                const hostMonoOrigin = (stage === 'queue' ? 200_000 : (PIPELINE_STAGES.indexOf(stage) + 1) * 1_000_000);
                const localMonoStart = hostMonoOrigin + (globalArrivalIdx * 7);
                const localMonoEnd = localMonoStart + durationMs;
                perStage[stage].push({
                    durationMs: Number(durationMs.toFixed(3)),
                    localMonotonicDurationMs: Number((localMonoEnd - localMonoStart).toFixed(3)),
                    traceId: shaTraceId(`${seedPrefix}:${globalArrivalIdx}`),
                    receiptId: `rcpt_${shaTraceId(`${seedPrefix}:r:${globalArrivalIdx}`).slice(0, 20)}`,
                    submissionRef: `subref_${shaTraceId(`${seedPrefix}:s:${globalArrivalIdx}`).slice(0, 24)}`,
                    arrivalMs,
                    wallArrivalIsoInformationalOnly: new Date(Date.UTC(2026, 11, 28) + arrivalMs + (wallOffsetsMs[stage] ?? 0)).toISOString(),
                });
            }
        }
        for (const stage of PIPELINE_STAGES) {
            windowsByStage[stage].push({ windowStartMs, windowEndMs, totalArrivals: arrivalsPerWindow, samples: perStage[stage] });
        }
    }

    // Event-driven state machine over window-end evaluation ticks (2x5min rule + 2-window recovery).
    const ruleStates = STAGE_SLO_RULES.map((rule) => ({
        rule,
        status: 'OK',
        firing: false,
        breachStreak: 0,
        okStreak: 0,
        firstBreachWindowStartMs: null,
        firedEvents: [],
        resolvedEvents: [],
    }));
    const timelineEvents = [];
    let insufficientObservedCount = 0;
    let falseOkOnInsufficient = 0;

    for (let w = 0; w < maxWindows; w += 1) {
        const evalAtMs = (w + 1) * windowMs;
        for (const st of ruleStates) {
            const currentWindow = windowsByStage[st.rule.stage][w];
            const one = evaluateRuleOnWindows(st.rule, [currentWindow], { ...windowConfig, consecutiveWindows: 1 });
            if (one.status === 'INSUFFICIENT_DATA') {
                insufficientObservedCount += 1;
                st.breachStreak = 0;
                st.okStreak = 0;
                if (!st.firing) st.status = 'INSUFFICIENT_DATA';
                continue;
            }
            if (insufficientSet.has(w) && one.status === 'OK') falseOkOnInsufficient += 1;
            if (one.firing) {
                if (st.breachStreak === 0) st.firstBreachWindowStartMs = currentWindow.windowStartMs;
                st.breachStreak += 1;
                st.okStreak = 0;
                if (!st.firing && st.breachStreak >= windowConfig.consecutiveWindows) {
                    st.firing = true;
                    st.status = 'FIRING';
                    const pairEval = evaluateRuleOnWindows(st.rule, [windowsByStage[st.rule.stage][w - 1], currentWindow], windowConfig);
                    const rep = pairEval.representativeSample;
                    const event = {
                        type: 'ALERT_FIRED',
                        alertId: st.rule.alertId,
                        stage: st.rule.stage,
                        ownerRole: st.rule.ownerRole,
                        thresholdMs: st.rule.thresholdMs,
                        p95MsPerWindow: pairEval.p95MsPerWindow,
                        firedAtMs: evalAtMs,
                        faultOnsetMs,
                        firstBreachWindowStartMs: st.firstBreachWindowStartMs,
                        alertLatencyFromFaultOnsetMs: evalAtMs - faultOnsetMs,
                        alertLatencyFromFirstBreachWindowStartMs: evalAtMs - st.firstBreachWindowStartMs,
                        traceId: rep.traceId,
                        receiptId: rep.receiptId,
                        submissionRef: rep.submissionRef,
                    };
                    st.firedEvents.push(event);
                    timelineEvents.push(event);
                }
            } else {
                st.breachStreak = 0;
                st.firstBreachWindowStartMs = null;
                st.okStreak += 1;
                if (st.firing && st.okStreak >= windowConfig.recoveryWindows) {
                    st.firing = false;
                    st.status = 'OK';
                    const event = {
                        type: 'ALERT_RESOLVED',
                        alertId: st.rule.alertId,
                        stage: st.rule.stage,
                        ownerRole: st.rule.ownerRole,
                        resolvedAtMs: evalAtMs,
                        faultClearMs: Number.isFinite(faultClearMs) ? faultClearMs : null,
                        clearLatencyFromFaultClearMs: Number.isFinite(faultClearMs) ? evalAtMs - faultClearMs : null,
                        recoveryRule: SPEC_SOURCE_ANCHORS.phase96WindowRule.recoveryQuote,
                    };
                    st.resolvedEvents.push(event);
                    timelineEvents.push(event);
                }
            }
        }
    }

    const rulesSummary = ruleStates.map((st) => {
        const firstTwoWindowsEval = evaluateRuleOnWindows(
            st.rule,
            windowsByStage[st.rule.stage].slice(0, windowConfig.consecutiveWindows),
            windowConfig,
        );
        const stageP95Baseline = percentile95(windowsByStage[st.rule.stage][0].samples.map((s) => s.durationMs));
        return {
            ruleId: st.rule.alertId,
            stage: st.rule.stage,
            ownerRole: st.rule.ownerRole,
            thresholdMs: st.rule.thresholdMs,
            finalStatus: st.status,
            everFired: st.firedEvents.length > 0,
            firedCount: st.firedEvents.length,
            resolvedCount: st.resolvedEvents.length,
            firedEvents: st.firedEvents,
            resolvedEvents: st.resolvedEvents,
            baselineWindowP95Ms: Number(stageP95Baseline.toFixed(3)),
            firstTwoWindowsStatus: firstTwoWindowsEval.status,
            firedWindowP95Ms: st.firedEvents[0]?.p95MsPerWindow ?? null,
        };
    });

    const totalFiringEvents = timelineEvents.filter((e) => e.type === 'ALERT_FIRED');
    const firingStages = [...new Set(totalFiringEvents.map((e) => e.stage))];
    const injectedRuleResult = canonicalInjected ? (rulesSummary.find((r) => r.stage === canonicalInjected) ?? null) : null;
    const otherStageFiringEvents = canonicalInjected
        ? totalFiringEvents.filter((e) => e.stage !== canonicalInjected)
        : totalFiringEvents;
    const injectedHasAlertRule = canonicalInjected !== null && injectedRuleResult !== null;
    const correctStageAttribution = !injectedHasAlertRule
        ? totalFiringEvents.length === 0
        : injectedRuleResult.everFired && otherStageFiringEvents.length === 0;

    return {
        evidenceLabel: 'deterministic-virtual-clock',
        injectedStage: canonicalInjected,
        injectedDelayMs,
        faultOnsetMs,
        faultClearMs: Number.isFinite(faultClearMs) ? faultClearMs : null,
        windowMs,
        minSamplesPerWindow: windowConfig.minSamplesPerWindow,
        consecutiveWindows: windowConfig.consecutiveWindows,
        recoveryWindows: windowConfig.recoveryWindows,
        samplesPerFullWindow: arrivalsPerWindow,
        attributionRule: ATTRIBUTION_RULE.method,
        wallOffsetsMs,
        rules: rulesSummary,
        timelineEvents,
        firingEventCount: totalFiringEvents.length,
        firingStages,
        correctStageAttribution,
        otherStageFalsePositiveCount: otherStageFiringEvents.length,
        alertLatencyFromFaultOnsetMs: totalFiringEvents[0]?.alertLatencyFromFaultOnsetMs ?? null,
        alertLatencyFromFirstBreachWindowStartMs: totalFiringEvents[0]?.alertLatencyFromFirstBreachWindowStartMs ?? null,
        resolved: Boolean(injectedRuleResult && injectedRuleResult.resolvedCount > 0),
        clearLatencyFromFaultClearMs: injectedRuleResult?.resolvedEvents[0]?.clearLatencyFromFaultClearMs ?? null,
        insufficientWindowsObserved: insufficientObservedCount,
        falseOkOnInsufficientWindows: falseOkOnInsufficient,
        insufficientDataRuleHolds: falseOkOnInsufficient === 0 && (insufficientSet.size === 0 || insufficientObservedCount > 0),
    };
}

function shaTraceId(text) {
    // Deterministic 32-hex trace id without importing crypto in evaluator hot loop.
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    let h3 = 0x9e3779b9;
    let h4 = 0x85ebca6b;
    for (let i = 0; i < text.length; i += 1) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
        h3 = Math.imul(h3 ^ (c * 31), 0xc2b2ae35) >>> 0;
        h4 = Math.imul(h4 ^ (c + i * 17), 0x27d4eb2f) >>> 0;
    }
    const block = `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}${h3.toString(16).padStart(8, '0')}${h4.toString(16).padStart(8, '0')}`;
    return block.repeat(2).slice(0, 32);
}

function medianOfValues(values) {
    const sorted = [...values].sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Real wall-clock timer probe: the alert fires only after at least one full window
 * budget of real slow samples and clears once the fault is removed. Explicitly
 * labelled scaled-real-timer-probe; NOT the production 5-minute windows. Uses
 * sequential real async work, never an event-loop busy-wait.
 *
 * Host calibration (root cause of a real flake): the healthy sampling interval is the
 * platform timer floor, not the requested `baselineSleepMs` (measured ~15.6 ms per
 * sample on Windows). A fixed 25 ms trigger therefore sat only ~9 ms above the
 * *healthy* p95, and nearest-rank p95 of a 13-sample window is its max, so one late
 * timer callback turned a healthy window into a BREACH: the alert fired a window
 * early and, worse, never read as OK again after the fault was removed. The probe
 * now measures the healthy p95 on the host itself (median of `calibrationWindows`
 * real windows) and then:
 *   - keeps the trigger at >= minThresholdMs (never weaker than the original 25 ms)
 *     and >= 2x the measured healthy p95;
 *   - drives the fault latency to >= 3x the measured healthy p95;
 *   - widens the probe window so a fault window still carries >= 2 samples
 *     (window >= 2.5x fault latency) and the fault lasts >= 4 such windows.
 * Firing still requires the real 2-consecutive-window p95 breach rule on real
 * measured samples, and it can start only after `calibrationWindows` fully healthy
 * baseline windows, so it can never fire before one full window budget after onset.
 * Missing samples never pass: they stay INSUFFICIENT_DATA.
 */
export async function runRealTimerAlertProbe(options = {}) {
    const {
        targetStage = 'execute',
        windowMs = 200,
        tickMinSamples = 2,
        consecutiveWindows = 2,
        minThresholdMs = 25,
        calibrationWindows = 3,
        thresholdMarginFactor = 2,
        faultMarginFactor = 3,
        samplesPerWindowFloor = 2.5,
        baselineSleepMs = 3,
        minFaultSleepMs = 50,
        faultDurationWindows = 4,
        minFaultDurationMs = 900,
        overallTimeoutMs = 10_000,
    } = options;

    const startMono = performance.now();
    const samples = [];
    let windows = [];
    let gridStartRelMs = 0;
    let effectiveWindowMs = windowMs;
    let thresholdMs = minThresholdMs;
    let faultSleepMs = minFaultSleepMs;
    let faultDurationMs = minFaultDurationMs;
    let baselineP95Ms = null;
    let baselineWindowsHealthyFlag = false;
    let calibrationP95s = [];
    let onsetBoundaryMs = null;
    let faultClearRelMs = null;
    let firedAtMono = null;
    let firingWindowP95Ms = null;
    let firedStages = null;
    let resolvedAtMono = null;
    let firing = false;
    let stopProducer = false;

    const nowRel = () => performance.now() - startMono;
    const faultActive = () => onsetBoundaryMs !== null && faultClearRelMs === null;

    const producer = (async () => {
        while (!stopProducer) {
            const rel = nowRel();
            if (faultActive() && rel - onsetBoundaryMs >= faultDurationMs) {
                faultClearRelMs = nowRel();
            }
            const m0 = performance.now();
            await new Promise((r) => setTimeout(r, faultActive() ? faultSleepMs : baselineSleepMs));
            const elapsedMs = performance.now() - m0;
            const completedAtMs = nowRel();
            samples.push({ durationMs: elapsedMs, completedAtMs, stage: targetStage });
            if (faultClearRelMs !== null && resolvedAtMono !== null && completedAtMs - resolvedAtMono > 300) break;
            if (completedAtMs > overallTimeoutMs - 500) break;
        }
    })();

    const evaluatorTimer = setInterval(() => {
        const rel = nowRel() - gridStartRelMs;
        // Tumbling windows [k*W, (k+1)*W) on the current grid, evaluated once per completed window.
        const completedWindows = Math.floor(rel / effectiveWindowMs);
        while (windows.length < completedWindows) {
            const wIdx = windows.length;
            const wStart = wIdx * effectiveWindowMs;
            const wEnd = wStart + effectiveWindowMs;
            const winSamples = samples.filter((s) => {
                const sampleRel = s.completedAtMs - gridStartRelMs;
                return sampleRel >= wStart && sampleRel < wEnd;
            });
            windows.push({ windowStartMs: wStart, windowEndMs: wEnd, samples: winSamples });
        }
        const latest = windows.length - 1;
        if (latest < 0 || windows[latest].evaluated) return;
        // Only evaluate once window has actually ended and samples are populated.
        windows[latest].evaluated = true;

        if (onsetBoundaryMs === null) {
            // Calibration phase: measure the healthy p95 on this host from real windows.
            // The trigger is derived from the median healthy window p95 (robust to one
            // spiky window) and the last calibrating window must sit under that trigger,
            // otherwise the probe waits for a calmer window (bounded by
            // calibrationWindows * 3) and reports the failure honestly.
            const eligible = windows.filter((w) => w.samples.length >= tickMinSamples);
            if (eligible.length < calibrationWindows) return;
            const chosen = eligible.slice(-calibrationWindows);
            calibrationP95s = chosen.map((w) => percentile95(w.samples.map((s) => s.durationMs)));
            const medianHealthyP95Ms = Number(medianOfValues(calibrationP95s).toFixed(3));
            // Never under-read the noise still present at the end of calibration: the
            // trigger must clear the worst of the last calibration window as well.
            const calibrationP95Ms = Number(Math.max(medianHealthyP95Ms, calibrationP95s[calibrationP95s.length - 1]).toFixed(3));
            const candidateThresholdMs = Math.max(minThresholdMs, Math.ceil(calibrationP95Ms * thresholdMarginFactor));
            const baselineWindowsHealthy = calibrationP95s.every((p95) => p95 <= candidateThresholdMs);
            const calibrationExhausted = eligible.length >= calibrationWindows * 3;
            if (!baselineWindowsHealthy && !calibrationExhausted) return;
            baselineP95Ms = calibrationP95Ms;
            thresholdMs = candidateThresholdMs;
            faultSleepMs = Math.max(minFaultSleepMs, Math.ceil(baselineP95Ms * faultMarginFactor));
            effectiveWindowMs = Math.max(windowMs, Math.ceil(faultSleepMs * samplesPerWindowFloor));
            faultDurationMs = Math.max(minFaultDurationMs, effectiveWindowMs * faultDurationWindows);
            baselineWindowsHealthyFlag = baselineWindowsHealthy;
            // The fault grid starts on the next full calibration-window boundary; the
            // calibration windows themselves stay baseline and are re-derived here.
            onsetBoundaryMs = windows.length * windowMs;
            gridStartRelMs = onsetBoundaryMs;
            windows = [];
            return;
        }

        const rule = STAGE_SLO_RULES.find((r) => r.stage === targetStage) ?? STAGE_SLO_RULES[2];
        const scaledRule = { ...rule, thresholdMs };
        const history = windows.map((w) => ({ windowStartMs: w.windowStartMs, windowEndMs: w.windowEndMs, samples: w.samples }));
        const evalRes = evaluateRuleOnWindows(scaledRule, history, {
            ...WINDOW_ALERT_CONFIG,
            minSamplesPerWindow: tickMinSamples,
            consecutiveWindows,
        });
        if (!firing && evalRes.firing) {
            firing = true;
            firedAtMono = nowRel();
            firingWindowP95Ms = Math.min(...evalRes.p95MsPerWindow);
            const breachStages = new Set(history.slice(-2).flatMap((w) => w.samples.map((s) => s.stage)));
            firedStages = [...breachStages];
        } else if (firing && faultClearRelMs !== null && evalRes.status === 'OK') {
            const lastTwoOk = history.slice(-2).length === 2 && history.slice(-2).every((w) => {
                const r = evaluateRuleOnWindows(scaledRule, [w], { ...WINDOW_ALERT_CONFIG, minSamplesPerWindow: tickMinSamples, consecutiveWindows: 1 });
                return r.status === 'OK';
            });
            if (lastTwoOk) {
                resolvedAtMono = nowRel();
                stopProducer = true;
            }
        }
    }, 20);

    try {
        const deadline = performance.now() + overallTimeoutMs;
        while (performance.now() < deadline && resolvedAtMono === null) {
            await new Promise((r) => setTimeout(r, 40));
        }
    } finally {
        stopProducer = true;
        clearInterval(evaluatorTimer);
        await producer.catch(() => {});
    }

    const faultOnsetRelMs = onsetBoundaryMs;
    const signalSeparatedFromHealthyNoise = firingWindowP95Ms !== null
        && baselineP95Ms !== null
        && firingWindowP95Ms >= baselineP95Ms * 2
        && firingWindowP95Ms >= thresholdMs;
    return {
        evidenceLabel: 'scaled-real-timer-probe',
        targetStage,
        windowMs: effectiveWindowMs,
        calibrationWindowMs: windowMs,
        thresholdMs,
        minThresholdMs,
        calibratedThresholdAboveFloor: thresholdMs > minThresholdMs,
        baselineP95Ms,
        baselineCalibrationWindowCount: calibrationP95s.length,
        baselineCalibratedHealthy: baselineWindowsHealthyFlag,
        minSamplesPerWindow: tickMinSamples,
        consecutiveWindows,
        faultSleepMs,
        faultDurationMs,
        firingWindowP95Ms,
        signalSeparatedFromHealthyNoise,
        fired: firedAtMono !== null,
        firedStage: firedStages !== null && firedStages.length === 1 ? firedStages[0] : null,
        firedStages,
        resolved: resolvedAtMono !== null,
        alertLatencyMs: firedAtMono !== null && faultOnsetRelMs !== null ? Number((firedAtMono - faultOnsetRelMs).toFixed(3)) : null,
        clearLatencyMs: resolvedAtMono !== null && faultClearRelMs !== null ? Number((resolvedAtMono - faultClearRelMs).toFixed(3)) : null,
        firedAfterMinWindowBudget: firedAtMono !== null && faultOnsetRelMs !== null ? (firedAtMono - faultOnsetRelMs) >= effectiveWindowMs - 5 : false,
        firedWithinGenerousBound: firedAtMono !== null && faultOnsetRelMs !== null ? (firedAtMono - faultOnsetRelMs) < (effectiveWindowMs * (consecutiveWindows + 4) + 1500) : false,
        sampleCount: samples.length,
    };
}

// ---------------------------------------------------------------------------
// On-call runbook: stage + errorKind -> responsible owner, thresholds, steps.
// ---------------------------------------------------------------------------

export const RUNBOOK_STAGE_TABLE = Object.freeze({
    admission: Object.freeze({
        stage: 'admission',
        labelVi: STAGE_LABELS_VI.admission,
        alertRuleId: 'TC96_ADMISSION_SLOW',
        ownerRole: 'api-owner',
        ownerTeamVi: 'Nhóm API / Web edge',
        thresholdMs: 750,
        thresholdStatus: 'proposed-o1',
        objectiveLinks: Object.freeze(['O1 API (xác nhận Submit <= 750 ms, đề xuất, dòng 2160)', 'O1 tách thời gian chờ chấm']),
        diagnosticSteps: Object.freeze([
            'Mở receipt DTO theo receiptId lấy traceId và spanSummaries durationMs (monotonic cục bộ), không mở mã nguồn học viên.',
            'Đối chiếu p95 admission với ngưỡng 750 ms (đề xuất neo vào O1 xác nhận Submit) và kiểm tách thời gian chờ hàng đợi ra khỏi API.',
            'Kiểm truy vấn chậm pg_stat_statements, lock wait, HikariCP pending/timeout và kích thước phản hồi theo plan.md dòng 2160 và O2.',
            'Nếu là lỗi xác thực/quyền (validation_rejected) xử lý quyền truy cập theo bảng O2; nếu quá tải thì giới hạn nhận thêm theo O1 Hàng đợi.',
        ]),
        planCitation: 'plan.md O1 dòng 2160, O2 dòng 2178-2183, #ownership-transition (dòng 2394)',
    }),
    queue: Object.freeze({
        stage: 'queue',
        labelVi: STAGE_LABELS_VI.queue,
        alertRuleId: 'TC96_QUEUE_SLOW',
        ownerRole: 'judge-scheduler-owner',
        ownerTeamVi: 'Điều phối hàng đợi / Judge scheduler',
        thresholdMs: 5_000,
        thresholdStatus: 'proposed',
        objectiveLinks: Object.freeze(['O1 Hàng đợi (dòng 2161, chưa duyệt số ms)', 'J4 bước 4 p95 toàn trình tăng <= 10% (dòng 943)', 'Liên hệ tách chờ hàng đợi của J5 (dòng 924 — J5 là fairness ngôn ngữ)']),
        diagnosticSteps: Object.freeze([
            'Từ receipt DTO xác nhận queue.durationMs (đo trên đồng hồ monotonic của coordinator giữa enqueue và dequeue) chiếm ưu thế.',
            'Kiểm heartbeat worker, số slot rỗng/bận, lease hết hạn và image runtime theo O2 dòng 2180 ("Vận hành kiểm tra heartbeat, slot và image").',
            'Theo dõi tuổi task lâu nhất (plan dòng 230) và tốc độ tiêu thụ so với tốc độ nhận; giới hạn nhận thêm/rejudge khi quá tải, không mất task đã nhận.',
            'Đối chiếu p95 chờ tách khỏi compile/run theo O1 Hàng đợi và J4 (mốc tăng tối đa 10% trên cùng tải).',
        ]),
        planCitation: 'plan.md O1 Hàng đợi dòng 2161, J4 bước 4 dòng 943, tín hiệu tuổi job dòng 230, O2 dòng 2180',
    }),
    execute: Object.freeze({
        stage: 'execute',
        labelVi: STAGE_LABELS_VI.execute,
        alertRuleId: 'TC96_EXECUTE_SLOW',
        ownerRole: 'sandbox-executor-owner',
        ownerTeamVi: 'Hạ tầng sandbox / Judge executor',
        thresholdMs: 2_000,
        thresholdStatus: 'proposed',
        objectiveLinks: Object.freeze(['O1 Chất lượng (tách lỗi hệ thống SE khỏi WA/CE/TLE, dòng 2162)', 'O2 bổ sung phase compile/run/check (dòng 2175)', 'J5 tách compile/khởi động/chạy khỏi chờ (dòng 924)']),
        diagnosticSteps: Object.freeze([
            'Đọc span execute trong receipt DTO và errorKind (timeout, resource_exhausted, sandbox_error, upstream_unavailable) — không đọc code học viên.',
            'Đối chiếu phase duration compile/run/check trên codenavi_judge_phase_duration_seconds và tỉ lệ SE tách khỏi WA/CE/TLE (O1 Chất lượng).',
            'Kiểm sức khỏe go-judge/sandbox, CPU/RAM host chấm, image runtime và giới hạn tài nguyên; lỗi SE/CANCELLED hạ tầng chuyển owner sandbox ngay.',
            'Nếu lỗi SE tăng thì tạm dừng mở rộng runtime/môn bị ảnh hưởng và chuyển về cấu hình đã chứng nhận (J5 quyết định dòng 930).',
        ]),
        planCitation: 'plan.md O1 Chất lượng dòng 2162, O2 bước 2 dòng 2175, J5 dòng 924-930',
    }),
    finalize: Object.freeze({
        stage: 'finalize',
        labelVi: STAGE_LABELS_VI.finalize,
        alertRuleId: 'TC96_FINALIZE_SLOW',
        ownerRole: 'settlement-owner',
        ownerTeamVi: 'Chốt kết quả / Settlement & DB on-call',
        thresholdMs: 600,
        thresholdStatus: 'proposed',
        objectiveLinks: Object.freeze(['O1 Chất lượng: mất kết quả hoặc trùng thưởng = 0 (dòng 2162)', 'O2 điểm lệch/kết quả lặp: API tạm ngừng ghi phần thưởng (dòng 2182)']),
        diagnosticSteps: Object.freeze([
            'Xác nhận trên receipt DTO chậm nằm ở finalize.durationMs chứ không phải execute hay queue.',
            'Kiểm mất lease (lease_lost), cleanup_unconfirmed tăng và outbox_lag_seconds trên metric đã giới hạn nhãn.',
            'Kiểm giao dịch chốt ngắn, lease hash/generation và số lượt mất kết quả / trùng thưởng (phải bằng 0).',
            'Nếu điểm lệch hoặc kết quả lặp: tạm ngừng ghi phần thưởng, đối chiếu lịch sử và phát lại dữ liệu thử theo O2 dòng 2182.',
        ]),
        planCitation: 'plan.md O1 Chất lượng dòng 2162, O2 bảng ứng phó dòng 2182, TC-96 finalize owner',
    }),
    display: Object.freeze({
        stage: 'display',
        labelVi: STAGE_LABELS_VI.display,
        alertRuleId: null,
        ownerRole: 'api-owner',
        ownerTeamVi: 'Nhóm API / Projection read',
        thresholdMs: 400,
        thresholdStatus: 'proposed-o1 (observational — không tạo alert thứ 5)',
        objectiveLinks: Object.freeze(['O1 API đọc <= 400 ms (đề xuất, dòng 2160)', 'O2 bước 3 phân biệt GET nhanh nhưng projection cập nhật muộn (dòng 2176)']),
        diagnosticSteps: Object.freeze([
            'Kiểm display duration và projection_lag_seconds trong receipt DTO (không có alert thứ 5 theo TC-96).',
            'Nếu GET vẫn nhanh nhưng điểm hiển thị chậm: điều tra consumer và việc phát lại sự kiện trước khi tăng API replica (O2 dòng 2176).',
            'Kiểm projection read trên leaderboard/weekly và lag từ lúc chốt tới lúc projection đọc được.',
        ]),
        planCitation: 'plan.md O2 bước 3 dòng 2176, O1 API dòng 2160, observability-slo-v1.json display stage',
    }),
});

export const RUNBOOK_ERROR_KIND_TABLE = Object.freeze({
    sandbox_error: Object.freeze({ verdictClass: 'SE', category: 'infrastructure', defaultStage: 'execute', ownerRole: 'sandbox-executor-owner' }),
    upstream_unavailable: Object.freeze({ verdictClass: 'SE', category: 'infrastructure', defaultStage: 'execute', ownerRole: 'sandbox-executor-owner' }),
    resource_exhausted: Object.freeze({ verdictClass: 'SE', category: 'infrastructure', defaultStage: 'execute', ownerRole: 'sandbox-executor-owner' }),
    timeout: Object.freeze({ verdictClass: 'SE', category: 'infrastructure', defaultStage: 'execute', ownerRole: 'sandbox-executor-owner' }),
    cancelled: Object.freeze({ verdictClass: 'CANCELLED', category: 'cancelled', defaultStage: 'queue', ownerRoleByStage: Object.freeze({ admission: 'api-owner', queue: 'judge-scheduler-owner', execute: 'sandbox-executor-owner', finalize: 'settlement-owner', display: 'api-owner' }) }),
    validation_rejected: Object.freeze({ verdictClass: 'CE', category: 'learner_rejected', defaultStage: 'admission', ownerRole: 'api-owner' }),
});

const CODE_FIELD_ACCESS_RE = /source|code|sql|script|payload|program|stdin|stdout/i;

function lookupTraceRecord(traceStore, receiptId) {
    if (!traceStore) return null;
    if (typeof traceStore.getReceipt === 'function') return traceStore.getReceipt(receiptId) ?? null;
    if (traceStore instanceof Map) return traceStore.get(receiptId) ?? null;
    if (traceStore.receipts instanceof Map) return traceStore.receipts.get(receiptId) ?? null;
    if (Object.hasOwn(traceStore, receiptId)) return traceStore[receiptId];
    return null;
}

function wrapWithAccessTracker(value, tracker, seen = new WeakMap()) {
    if (!value || typeof value !== 'object') return value;
    if (seen.has(value)) return seen.get(value);
    const proxy = new Proxy(value, {
        get(target, prop, receiver) {
            if (typeof prop === 'string') {
                tracker.accessedFields.push(prop);
                if (CODE_FIELD_ACCESS_RE.test(prop) && prop !== 'durationMethod') {
                    tracker.codeFieldsRead.push(prop);
                }
            }
            return wrapWithAccessTracker(Reflect.get(target, prop, receiver), tracker, seen);
        },
    });
    seen.set(value, proxy);
    return proxy;
}

function dtoKeysAreAllowlisted(dto) {
    if (!dto || typeof dto !== 'object') return false;
    if (!Object.keys(dto).every((k) => RECEIPT_DTO_ALLOWED_KEYS.includes(k))) return false;
    if (!dto.spanSummaries.every((s) => Object.keys(s).every((k) => SPAN_SUMMARY_ALLOWED_KEYS.includes(k)))) return false;
    return true;
}

function thresholdRuleForStage(stage) {
    if (stage === 'display') return DISPLAY_OBSERVATIONAL_SPEC;
    return STAGE_SLO_RULES.find((r) => r.stage === stage) ?? DISPLAY_OBSERVATIONAL_SPEC;
}

/**
 * Resolve on-call diagnosis from receiptId + traceStore using ONLY a source-free
 * receipt DTO projection. Tracks every code-like field read through a Proxy and
 * proves codeFieldsRead is [].
 */
export function resolveReceiptDiagnosis(receiptId, traceStore) {
    const tracker = { accessedFields: [], codeFieldsRead: [] };
    const rawRecord = lookupTraceRecord(traceStore, receiptId);
    if (!rawRecord) {
        return {
            found: false,
            receiptId,
            reasonCode: 'RECEIPT_NOT_FOUND',
            codeFieldsRead: [],
            accessedFieldCount: 0,
        };
    }

    const dto = projectReceiptDto(rawRecord);
    const keysAllowlisted = dtoKeysAreAllowlisted(dto);
    const dtoHasSourceCode = 'sourceCode' in dto || 'code' in dto || 'source' in dto;
    const proxied = wrapWithAccessTracker(dto, tracker);

    const spanSummaries = proxied.spanSummaries.map((s) => ({
        stage: s.stage,
        durationMs: Number(s.durationMs),
        errorKind: s.errorKind || 'none',
    }));

    const candidates = spanSummaries.map((s, idx) => {
        const rule = thresholdRuleForStage(s.stage);
        return {
            ...s,
            idx,
            thresholdMs: rule.thresholdMs,
            ratio: rule.thresholdMs > 0 ? s.durationMs / rule.thresholdMs : 0,
            hasErrorKind: s.errorKind !== 'none',
            overThreshold: s.durationMs > rule.thresholdMs,
        };
    });

    // Deterministic root-stage selection from local monotonic durations and errorKind:
    // 1) Prefer stages carrying a non-none infra/cancel errorKind (for SE/CANCELLED faults).
    // 2) Then highest duration/threshold ratio among candidates (stage dominance relative to SLO).
    const errored = candidates.filter((c) => c.hasErrorKind);
    const breached = candidates.filter((c) => c.overThreshold);
    const pool = errored.length > 0 ? errored : (breached.length > 0 ? breached : candidates);
    const chosen = pool.slice().sort((a, b) => (b.ratio - a.ratio) || (b.durationMs - a.durationMs) || (a.idx - b.idx))[0];
    const chosenStage = chosen?.stage ?? 'admission';
    const runbook = RUNBOOK_STAGE_TABLE[chosenStage];
    const baseThresholdMs = chosenStage === 'display' ? DISPLAY_OBSERVATIONAL_SPEC.observationalThresholdMs : thresholdRuleForStage(chosenStage).thresholdMs;
    const errorKindEntry = RUNBOOK_ERROR_KIND_TABLE[chosen.errorKind];

    return {
        found: true,
        receiptId: proxied.receiptId,
        traceId: proxied.traceId,
        submissionRef: proxied.submissionRef,
        slowStage: chosenStage,
        briefStageAlias: chosenStage === 'execute' ? 'execution' : chosenStage === 'finalize' ? 'finalization' : chosenStage,
        slowStageLabelVi: runbook.labelVi,
        durationMs: Number(chosen.durationMs.toFixed(3)),
        thresholdMs: baseThresholdMs,
        thresholdStatus: runbook.thresholdStatus,
        thresholdExceeded: chosen.overThreshold,
        durationRatioToThreshold: Number(chosen.ratio.toFixed(4)),
        totalDurationMs: proxied.totalDurationMs,
        errorKind: chosen.errorKind,
        verdictClass: proxied.verdictClass,
        ownerRole: runbook.ownerRole,
        ownerTeamVi: runbook.ownerTeamVi,
        errorKindOwnerCrossCheck: errorKindEntry
            ? (errorKindEntry.ownerRoleByStage ? errorKindEntry.ownerRoleByStage[chosenStage] : errorKindEntry.ownerRole)
            : runbook.ownerRole,
        alertRuleId: runbook.alertRuleId,
        runbookSteps: runbook.diagnosticSteps,
        diagnosticSteps: runbook.diagnosticSteps,
        objectiveLinks: runbook.objectiveLinks,
        planCitation: runbook.planCitation,
        dtoKeysAllowlisted: keysAllowlisted,
        sourceCodeInDto: dtoHasSourceCode,
        codeFieldsRead: [...tracker.codeFieldsRead],
        accessedFieldCount: tracker.accessedFields.length,
    };
}

/**
 * Build deterministic ground-truth fault traces (source-free in trace spans; test
 * wraps with a fake sourceCode field to verify projection strips it).
 */
export const RUNBOOK_FAULT_FIXTURES = Object.freeze([
    Object.freeze({
        faultType: 'SLOW_ADMISSION',
        briefLabel: 'admission (+900 ms)',
        injectedStage: 'admission',
        groundTruthStage: 'admission',
        groundTruthOwnerRole: 'api-owner',
        options: Object.freeze({ injectedDelayMs: Object.freeze({ admission: 900 }) }),
    }),
    Object.freeze({
        faultType: 'SLOW_QUEUE',
        briefLabel: 'queue (+8000 ms)',
        injectedStage: 'queue',
        groundTruthStage: 'queue',
        groundTruthOwnerRole: 'judge-scheduler-owner',
        options: Object.freeze({ injectedDelayMs: Object.freeze({ queue: 8_000 }) }),
    }),
    Object.freeze({
        faultType: 'SLOW_EXECUTE',
        briefLabel: 'execution / execute (+4000 ms)',
        injectedStage: 'execute',
        groundTruthStage: 'execute',
        groundTruthOwnerRole: 'sandbox-executor-owner',
        options: Object.freeze({ injectedDelayMs: Object.freeze({ execute: 4_000 }) }),
    }),
    Object.freeze({
        faultType: 'SLOW_FINALIZE',
        briefLabel: 'finalization / finalize (+900 ms)',
        injectedStage: 'finalize',
        groundTruthStage: 'finalize',
        groundTruthOwnerRole: 'settlement-owner',
        options: Object.freeze({ injectedDelayMs: Object.freeze({ finalize: 900 }) }),
    }),
    Object.freeze({
        faultType: 'SE_SANDBOX_ERROR',
        briefLabel: 'infra error SE (sandbox_error at execute)',
        injectedStage: 'execute',
        groundTruthStage: 'execute',
        groundTruthOwnerRole: 'sandbox-executor-owner',
        options: Object.freeze({ injectedDelayMs: Object.freeze({ execute: 2_400 }), errorKinds: Object.freeze({ execute: 'sandbox_error' }) }),
    }),
    Object.freeze({
        faultType: 'CANCELLED_QUEUE',
        briefLabel: 'CANCELLED at queue',
        injectedStage: 'queue',
        groundTruthStage: 'queue',
        groundTruthOwnerRole: 'judge-scheduler-owner',
        options: Object.freeze({ errorKinds: Object.freeze({ queue: 'cancelled' }) }),
    }),
    Object.freeze({
        faultType: 'CANCELLED_ADMISSION',
        briefLabel: 'CANCELLED at admission',
        injectedStage: 'admission',
        groundTruthStage: 'admission',
        groundTruthOwnerRole: 'api-owner',
        options: Object.freeze({ errorKinds: Object.freeze({ admission: 'cancelled' }) }),
    }),
]);

export function buildFaultTraceStore(fixtures = RUNBOOK_FAULT_FIXTURES) {
    const traceStore = new Map();
    const groundTruthByReceipt = new Map();
    fixtures.forEach((fixture, index) => {
        const trace = runDeterministicFiveStageTrace({
            seed: `runbook-${fixture.faultType}`,
            ...fixture.options,
        });
        const lastNonDisplay = trace.hops.slice(0, 4).reduce((best, h) => (h.durationMs > best.durationMs ? h : best), trace.hops[0]);
        const traceVerdictClass = trace.hops.find((h) => h.verdictClass === 'SE' || h.verdictClass === 'CANCELLED')?.verdictClass ?? (lastNonDisplay.stage === fixture.injectedStage && fixture.injectedStage ? 'AC' : 'AC');
        const record = {
            receiptId: trace.receiptId,
            traceId: trace.traceId,
            submissionRef: trace.submissionRef,
            pillar: ['algorithm', 'sql', 'system_design', 'design_pattern'][index % 4],
            spans: trace.hops,
            verdictClass: traceVerdictClass,
            // Source-bearing fields present on internal record to prove projection strips them:
            sourceCode: 'CANARY_SECRET_CODE_9f3a\npublic class Secret {}',
            code: 'function secret() { return 1; }',
            userId: 'learner-id-999999',
        };
        traceStore.set(trace.receiptId, record);
        groundTruthByReceipt.set(trace.receiptId, fixture);
    });
    return { traceStore, groundTruthByReceipt };
}

export { ERROR_KINDS, VERDICT_CLASSES };
