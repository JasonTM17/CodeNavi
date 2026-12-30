/**
 * Phase 07 latency distribution, window conservation and O1 alert model.
 *
 * Pure client-side domain rules: no I/O, no timers, no DOM, no fetch, no clock reads.
 * Every helper validates its own inputs and never mutates caller arrays/objects.
 */

export const LATENCY_STAGES = Object.freeze(['admission', 'queue', 'execute', 'finalize']);
export const LATENCY_SUBJECTS = Object.freeze(['algorithm', 'sql', 'patterns', 'system-design']);
export const LATENCY_PERCENTILE_METHOD = 'nearest-rank';
export const LATENCY_PERCENTILE_FORMULA =
    'sort ascending finite numbers; rank = clamp(ceil(p * n), 1, n) (1-indexed); value = sorted[rank - 1]; n = 0 -> null';
export const O1_FAILURE_CLASS_ORDER = Object.freeze(['SE', 'WA', 'CE', 'TLE']);
export const O1_SYSTEM_ERROR_CLASSES = Object.freeze(['SE']);
export const O1_EVALUATOR_ID = 'o1-alert-evaluator-v1';
export const O1_EVALUATION_MODE = 'single-batch-stage-p95-threshold-check';
export const WINDOW_CTA = 'received === completed + pending';

function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeInteger(value) {
    return Number.isInteger(value) && value >= 0;
}

function assertNonNegativeInteger(value, name) {
    if (!isNonNegativeInteger(value)) {
        throw new RangeError(`${name} must be a finite non-negative integer`);
    }
}

function assertFiniteNonNegative(value, name) {
    if (!isFiniteNumber(value) || value < 0) {
        throw new RangeError(`${name} must be a finite non-negative number`);
    }
}

/** Round a finite number to fixed decimals while avoiding -0. */
export function roundTo(value, digits = 2) {
    if (!isFiniteNumber(value)) return null;
    if (!Number.isInteger(digits) || digits < 0 || digits > 12) {
        throw new RangeError('digits must be an integer in [0, 12]');
    }
    const factor = 10 ** digits;
    const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
    return rounded === 0 ? 0 : rounded;
}

/**
 * Nearest-rank percentile over finite numbers. Returns null for an empty sample set.
 * Non-finite entries are ignored; the input array is never mutated.
 */
export function percentileNearestRank(values, percentile) {
    if (!isFiniteNumber(percentile) || percentile <= 0 || percentile > 1) {
        throw new RangeError('percentile must be a finite number in (0, 1]');
    }
    const sorted = (Array.isArray(values) ? values : [])
        .filter((v) => isFiniteNumber(v))
        .slice()
        .sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    const rank = Math.min(sorted.length, Math.max(1, Math.ceil(percentile * sorted.length)));
    return sorted[rank - 1];
}

/**
 * Summarize latency samples (numbers or objects with durationMs) with nearest-rank p50/p95/p99.
 * Non-finite or negative samples are excluded; errorCount is passed through for error-turn accounting.
 */
export function summarizeLatency(values, options = {}) {
    const errorCount = options.errorCount ?? 0;
    assertNonNegativeInteger(errorCount, 'errorCount');
    const samples = [];
    for (const item of Array.isArray(values) ? values : []) {
        const raw = typeof item === 'number' ? item : item?.durationMs;
        if (isFiniteNumber(raw) && raw >= 0) samples.push(raw);
    }
    if (samples.length === 0) {
        return { n: 0, min: null, max: null, p50: null, p95: null, p99: null, errorCount };
    }
    samples.sort((a, b) => a - b);
    return {
        n: samples.length,
        min: samples[0],
        max: samples[samples.length - 1],
        p50: percentileNearestRank(samples, 0.5),
        p95: percentileNearestRank(samples, 0.95),
        p99: percentileNearestRank(samples, 0.99),
        errorCount,
    };
}

/**
 * Check the window conservation equation on one snapshot:
 *   received === completed + pending  (global and per subject)
 * plus cross-sum equalities between global counters and the sum across subjects.
 */
export function checkWindowConservation(snapshot, options = {}) {
    if (!snapshot || typeof snapshot !== 'object') {
        throw new TypeError('snapshot must be an object');
    }
    const subjects = Array.isArray(options.subjects) ? [...options.subjects] : [...LATENCY_SUBJECTS];
    const global = snapshot.global;
    if (!global || typeof global !== 'object') {
        throw new TypeError('snapshot.global must be an object with received/completed/pending');
    }
    for (const key of ['received', 'completed', 'pending']) {
        assertNonNegativeInteger(global[key], `global.${key}`);
    }
    const bySubject = snapshot.bySubject;
    if (!bySubject || typeof bySubject !== 'object') {
        throw new TypeError('snapshot.bySubject must be an object keyed by subject');
    }

    const violations = [];
    const checks = {};

    const start = snapshot.windowStartMonoMs;
    const end = snapshot.windowEndMonoMs;
    const windowBoundsValid = isFiniteNumber(start) && isFiniteNumber(end) && end >= start;
    checks.windowBoundsValid = windowBoundsValid;
    if (!windowBoundsValid) violations.push('WINDOW_BOUNDS_INVALID');

    const subjectKeys = Object.keys(bySubject).sort();
    const expectedKeys = [...subjects].sort();
    const subjectSetExact =
        subjectKeys.length === expectedKeys.length && subjectKeys.every((key, index) => key === expectedKeys[index]);
    checks.subjectSetExact = subjectSetExact;
    if (!subjectSetExact) violations.push('SUBJECT_SET_MISMATCH');

    let perSubjectBalanceOk = true;
    let allSubjectFieldsValid = true;
    const subjectSums = { received: 0, completed: 0, pending: 0 };
    for (const subject of subjects) {
        const row = bySubject[subject];
        if (!row || typeof row !== 'object') {
            allSubjectFieldsValid = false;
            perSubjectBalanceOk = false;
            violations.push(`SUBJECT_MISSING:${subject}`);
            continue;
        }
        let fieldsValid = true;
        for (const key of ['received', 'completed', 'pending']) {
            const value = row[key];
            if (!isNonNegativeInteger(value)) {
                allSubjectFieldsValid = false;
                fieldsValid = false;
                violations.push(`SUBJECT_FIELD_INVALID:${subject}.${key}`);
            } else {
                subjectSums[key] += value;
            }
        }
        if (!fieldsValid) {
            perSubjectBalanceOk = false;
            continue;
        }
        const difference = row.received - (row.completed + row.pending);
        if (difference !== 0) {
            perSubjectBalanceOk = false;
            violations.push(`SUBJECT_BALANCE:${subject}:${difference}`);
        }
    }
    checks.allSubjectFieldsValid = allSubjectFieldsValid;
    checks.perSubjectBalanceOk = perSubjectBalanceOk;

    const globalDifference = global.received - (global.completed + global.pending);
    const globalBalanceOk = globalDifference === 0;
    checks.globalBalanceOk = globalBalanceOk;
    if (!globalBalanceOk) violations.push(`GLOBAL_BALANCE:${globalDifference}`);

    const receivedCrossSumOk = allSubjectFieldsValid && global.received === subjectSums.received;
    const completedCrossSumOk = allSubjectFieldsValid && global.completed === subjectSums.completed;
    const pendingCrossSumOk = allSubjectFieldsValid && global.pending === subjectSums.pending;
    checks.receivedCrossSumOk = receivedCrossSumOk;
    checks.completedCrossSumOk = completedCrossSumOk;
    checks.pendingCrossSumOk = pendingCrossSumOk;
    if (!receivedCrossSumOk) violations.push(`RECEIVED_CROSS_SUM:${subjectSums.received}!=${global.received}`);
    if (!completedCrossSumOk) violations.push(`COMPLETED_CROSS_SUM:${subjectSums.completed}!=${global.completed}`);
    if (!pendingCrossSumOk) violations.push(`PENDING_CROSS_SUM:${subjectSums.pending}!=${global.pending}`);

    return {
        ok: violations.length === 0,
        label: snapshot.id ?? snapshot.label ?? null,
        equation: WINDOW_CTA,
        checks,
        violations,
        global: { received: global.received, completed: global.completed, pending: global.pending },
        subjectSums,
        differences: {
            globalReceivedMinusCompletedPlusPending: globalDifference,
            receivedCrossSumDelta: subjectSums.received - global.received,
            completedCrossSumDelta: subjectSums.completed - global.completed,
            pendingCrossSumDelta: subjectSums.pending - global.pending,
        },
        subjectCount: subjects.length,
    };
}

/**
 * Derive the O1 threshold configuration from the committed observability SLO catalog.
 * Thresholds remain labelled with their catalog status (proposed / proposed-o1).
 */
export function buildO1ThresholdsFromCatalog(catalog) {
    if (!catalog || typeof catalog !== 'object') {
        throw new TypeError('catalog must be an object');
    }
    const rules = Array.isArray(catalog.stageAlertRules) ? catalog.stageAlertRules : [];
    if (rules.length === 0) {
        throw new RangeError('catalog.stageAlertRules must be a non-empty array');
    }
    const stages = [];
    const seenStages = new Set();
    for (const rule of rules) {
        if (!rule || typeof rule !== 'object') throw new TypeError('stageAlertRules entries must be objects');
        if (!LATENCY_STAGES.includes(rule.stage)) {
            throw new RangeError(`stageAlertRules entry has unsupported stage: ${rule.stage}`);
        }
        if (seenStages.has(rule.stage)) {
            throw new RangeError(`duplicate stageAlertRules entry for stage: ${rule.stage}`);
        }
        seenStages.add(rule.stage);
        assertFiniteNonNegative(rule.thresholdMs, `stageAlertRules[${rule.id}].thresholdMs`);
        if (rule.thresholdMs <= 0) throw new RangeError(`thresholdMs for ${rule.id} must be positive`);
        stages.push({
            alertId: rule.id,
            stage: rule.stage,
            thresholdMs: rule.thresholdMs,
            thresholdStatus: rule.thresholdStatus ?? null,
            ownerRole: rule.ownerRole ?? null,
        });
    }
    for (const stage of LATENCY_STAGES) {
        if (!seenStages.has(stage)) {
            throw new RangeError(`catalog.stageAlertRules is missing stage: ${stage}`);
        }
    }
    const slo = catalog.slo ?? {};
    const systemErrorRatioMax = slo.systemErrorRatioMax?.threshold;
    assertFiniteNonNegative(systemErrorRatioMax, 'catalog.slo.systemErrorRatioMax.threshold');
    if (systemErrorRatioMax > 1) {
        throw new RangeError('catalog.slo.systemErrorRatioMax.threshold must be in [0, 1]');
    }
    const alertEvaluation = catalog.alertEvaluation ?? {};
    if (alertEvaluation.percentileMethod !== LATENCY_PERCENTILE_METHOD) {
        throw new RangeError(`catalog.alertEvaluation.percentileMethod must be ${LATENCY_PERCENTILE_METHOD}`);
    }
    return {
        source: {
            catalogId: catalog.id ?? null,
            schemaVersion: catalog.schemaVersion ?? null,
            evidenceLabel: catalog.evidenceLabel ?? null,
            thresholdStatusNote: 'committed catalog thresholds are proposed / proposed-o1, not human-approved production SLO',
        },
        stages,
        systemErrorRatioMax,
        systemErrorRatioThresholdStatus: slo.systemErrorRatioMax?.thresholdStatus ?? null,
        lostResultsMax: slo.lostResultsMax ?? null,
        duplicateRewardsMax: slo.duplicateRewardsMax ?? null,
        windowRule: {
            windowMs: alertEvaluation.windowMs ?? null,
            consecutiveWindows: alertEvaluation.consecutiveWindows ?? null,
            minSamplesPerWindow: alertEvaluation.minSamplesPerWindow ?? null,
            percentileMethod: alertEvaluation.percentileMethod,
            insufficientDataStatus: alertEvaluation.insufficientDataStatus ?? null,
            firingStatus: alertEvaluation.firingStatus ?? 'FIRING',
            okStatus: alertEvaluation.okStatus ?? 'OK',
        },
    };
}

function normalizeTurnReport(turnReport) {
    if (!turnReport || typeof turnReport !== 'object') {
        throw new TypeError('thresholds.turnReport must be an object');
    }
    const totalTurns = turnReport.totalTurns;
    const okTurns = turnReport.okTurns;
    assertNonNegativeInteger(totalTurns, 'turnReport.totalTurns');
    assertNonNegativeInteger(okTurns, 'turnReport.okTurns');
    if (totalTurns <= 0) throw new RangeError('turnReport.totalTurns must be positive');
    const rawClasses = Array.isArray(turnReport.errorTurnsByClass) ? turnReport.errorTurnsByClass : [];
    const byClass = new Map();
    for (const entry of rawClasses) {
        if (!entry || typeof entry !== 'object') throw new TypeError('errorTurnsByClass entries must be objects');
        const cls = entry.failureClass;
        if (!O1_FAILURE_CLASS_ORDER.includes(cls)) {
            throw new RangeError(`unknown failureClass: ${cls}`);
        }
        if (byClass.has(cls)) throw new RangeError(`duplicate failureClass entry: ${cls}`);
        assertNonNegativeInteger(entry.count, `errorTurnsByClass[${cls}].count`);
        let turnIds = [];
        if (entry.turnIds !== undefined) {
            if (!Array.isArray(entry.turnIds) || entry.turnIds.some((id) => typeof id !== 'string' || id.length === 0)) {
                throw new TypeError(`errorTurnsByClass[${cls}].turnIds must be an array of non-empty strings`);
            }
            if (entry.turnIds.length !== entry.count) {
                throw new RangeError(`errorTurnsByClass[${cls}].turnIds length must equal count`);
            }
            turnIds = [...entry.turnIds];
        }
        byClass.set(cls, { failureClass: cls, count: entry.count, turnIds });
    }
    const errorTurnsByClass = O1_FAILURE_CLASS_ORDER
        .filter((cls) => byClass.has(cls) && byClass.get(cls).count > 0)
        .map((cls) => byClass.get(cls));
    const errorTurns = errorTurnsByClass.reduce((sum, entry) => sum + entry.count, 0);
    if (okTurns + errorTurns !== totalTurns) {
        throw new RangeError(`turn accounting mismatch: okTurns ${okTurns} + errorTurns ${errorTurns} !== totalTurns ${totalTurns}`);
    }
    const systemErrorTurns = errorTurnsByClass
        .filter((entry) => O1_SYSTEM_ERROR_CLASSES.includes(entry.failureClass))
        .reduce((sum, entry) => sum + entry.count, 0);
    const learnerErrorTurns = errorTurns - systemErrorTurns;
    return {
        totalTurns,
        okTurns,
        errorTurns,
        balanced: true,
        okTurnsPlusErrorTurns: okTurns + errorTurns,
        errorTurnsByClass,
        systemErrorTurns,
        learnerErrorTurns,
        errorTurnsIncludedInReport: true,
    };
}

/**
 * Evaluate O1 stage thresholds (strict p95 > thresholdMs) and the proposed
 * system-error ratio ceiling against summary rows and turn accounting.
 *
 * `metricsRows` requires exactly one row per (subject, stage in thresholds.stages).
 * `thresholds.turnReport` must balance okTurns + errorTurns === totalTurns and lists
 * error turns by failureClass. This is a single-batch threshold check, not a
 * production two-window Prometheus/Alertmanager evaluation.
 */
export function evaluateO1Alerts(metricsRows, thresholds) {
    if (!thresholds || typeof thresholds !== 'object') {
        throw new TypeError('thresholds must be an object');
    }
    const stages = Array.isArray(thresholds.stages) ? thresholds.stages : [];
    if (stages.length === 0) throw new RangeError('thresholds.stages must be a non-empty array');
    const ruleByStage = new Map();
    for (const rule of stages) {
        if (!rule || typeof rule !== 'object') throw new TypeError('thresholds.stages entries must be objects');
        if (!LATENCY_STAGES.includes(rule.stage)) {
            throw new RangeError(`unsupported stage in thresholds.stages: ${rule.stage}`);
        }
        if (ruleByStage.has(rule.stage)) throw new RangeError(`duplicate stage rule: ${rule.stage}`);
        assertFiniteNonNegative(rule.thresholdMs, `thresholds.stages[${rule.stage}].thresholdMs`);
        ruleByStage.set(rule.stage, rule);
    }
    assertFiniteNonNegative(thresholds.systemErrorRatioMax, 'thresholds.systemErrorRatioMax');
    if (thresholds.systemErrorRatioMax > 1) {
        throw new RangeError('thresholds.systemErrorRatioMax must be in [0, 1]');
    }
    if (!Array.isArray(metricsRows)) throw new TypeError('metricsRows must be an array');

    const grouped = new Map();
    for (const stage of ruleByStage.keys()) grouped.set(stage, new Map());
    for (const row of metricsRows) {
        if (!row || typeof row !== 'object') throw new TypeError('metricsRows entries must be objects');
        if (!LATENCY_SUBJECTS.includes(row.subject)) {
            throw new RangeError(`metric row has unsupported subject: ${row.subject}`);
        }
        if (!ruleByStage.has(row.stage)) {
            throw new RangeError(`metric row has stage outside thresholds: ${row.stage}`);
        }
        assertFiniteNonNegative(row.p95Ms, `metricsRows[${row.subject}/${row.stage}].p95Ms`);
        const stageRows = grouped.get(row.stage);
        if (stageRows.has(row.subject)) {
            throw new RangeError(`duplicate metric row for ${row.subject}/${row.stage}`);
        }
        stageRows.set(row.subject, row);
    }

    const firingStatus = thresholds.windowRule?.firingStatus ?? 'FIRING';
    const okStatus = thresholds.windowRule?.okStatus ?? 'OK';
    const stageRuleResults = [];
    let stageFiringCount = 0;
    for (const rule of stages) {
        const stageRows = grouped.get(rule.stage);
        const subjectP95Ms = {};
        const exceededRows = [];
        let maxP95Ms = 0;
        for (const subject of LATENCY_SUBJECTS) {
            const row = stageRows.get(subject);
            if (!row) {
                throw new RangeError(`missing metric row for ${subject}/${rule.stage}`);
            }
            const p95Ms = row.p95Ms;
            subjectP95Ms[subject] = p95Ms;
            if (p95Ms > maxP95Ms) maxP95Ms = p95Ms;
            if (p95Ms > rule.thresholdMs) {
                exceededRows.push({
                    subject,
                    p95Ms,
                    thresholdMs: rule.thresholdMs,
                    deltaMs: roundTo(p95Ms - rule.thresholdMs, 3),
                });
            }
        }
        const firing = exceededRows.length > 0;
        if (firing) stageFiringCount += 1;
        stageRuleResults.push({
            alertId: rule.alertId ?? null,
            stage: rule.stage,
            thresholdMs: rule.thresholdMs,
            thresholdStatus: rule.thresholdStatus ?? null,
            ownerRole: rule.ownerRole ?? null,
            operator: 'p95Ms > thresholdMs',
            maxP95Ms,
            subjectP95Ms,
            exceededRows,
            firing,
            status: firing ? firingStatus : okStatus,
        });
    }

    const turnAccounting = normalizeTurnReport(thresholds.turnReport);
    const ratioRaw = turnAccounting.systemErrorTurns / turnAccounting.totalTurns;
    const errorTolerance = 1e-12;
    const errorFiring = ratioRaw > thresholds.systemErrorRatioMax + errorTolerance;
    const systemErrorRatio = {
        metric: 'systemErrorTurns / totalTurns',
        systemErrorTurns: turnAccounting.systemErrorTurns,
        totalTurns: turnAccounting.totalTurns,
        learnerErrorTurns: turnAccounting.learnerErrorTurns,
        ratio: roundTo(ratioRaw, 6),
        thresholdMax: thresholds.systemErrorRatioMax,
        thresholdStatus: thresholds.systemErrorRatioThresholdStatus ?? null,
        operator: 'ratio > thresholdMax',
        firing: errorFiring,
        status: errorFiring ? firingStatus : okStatus,
    };

    const totalFiringAlerts = stageFiringCount + (errorFiring ? 1 : 0);
    return {
        evaluator: O1_EVALUATOR_ID,
        evaluationMode: O1_EVALUATION_MODE,
        percentileMethod: thresholds.windowRule?.percentileMethod ?? LATENCY_PERCENTILE_METHOD,
        windowRuleConfig: thresholds.windowRule ?? null,
        thresholdSource: thresholds.source ?? null,
        subjectOrder: [...LATENCY_SUBJECTS],
        stageRuleResults,
        stageRulesEvaluated: stageRuleResults.length,
        stageFiringCount,
        stageOkCount: stageRuleResults.length - stageFiringCount,
        systemErrorRatio,
        turnAccounting,
        totalFiringAlerts,
        anyFiring: totalFiringAlerts > 0,
    };
}
