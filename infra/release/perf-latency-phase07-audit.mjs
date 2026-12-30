#!/usr/bin/env node
/**
 * Phase 07 latency distribution audit, window conservation, TC-07 slow-worker recovery,
 * deterministic O1 alert fixtures and p50/p95/p99 vector chart.
 *
 * Primary measurements are real loopback HTTP hops on 127.0.0.1 port 0 (never 8888) with
 * one coordinator monotonic clock (process.hrtime.bigint). Canonical JSON keeps only
 * deterministic counts, equations, status booleans, threshold config and fixed fixture
 * evaluations; measured milliseconds live under observedTimings and are stripped before
 * deepStrictEqual comparisons. Never reads roadmap plan files or VCS metadata.
 *
 * Usage:
 *   node infra/release/perf-latency-phase07-audit.mjs [--out <dir>]
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

import {
    LATENCY_STAGES,
    LATENCY_SUBJECTS,
    LATENCY_PERCENTILE_METHOD,
    LATENCY_PERCENTILE_FORMULA,
    O1_FAILURE_CLASS_ORDER,
    buildO1ThresholdsFromCatalog,
    evaluateO1Alerts,
    checkWindowConservation,
    summarizeLatency,
    roundTo,
} from '../../tests/spec-models/domain/latency-window-model.mjs';
import sloCatalog from '../../packages/contracts/operations/observability-slo-v1.json' with { type: 'json' };

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'perf-latency-phase07-evidence-v1.json';
export const SVG_FILENAME = 'perf-latency-phase07-chart-v1.svg';
export const SCHEMA_VERSION = 'perf-latency-phase07-evidence-v1';
export const MEASURED_SCOPE_LABEL = 'real-http-loopback-measured';
export const LIVE_ALERT_LABEL = 'observed-sample-live-alert-state';
export const DETERMINISTIC_FIXTURE_LABEL = 'deterministic-o1-fixture-controls';
export const CLOCK_MODEL_LABEL = 'single-process-process.hrtime.bigint-monotonic';
export const WORKER_IDS = Object.freeze(['w-a', 'w-b', 'w-c']);
export const SLOW_WORKER_ID = 'w-b';
export const TURNS_PER_SUBJECT = 48;
export const TURNS_TOTAL = 192;
export const PHASE_ORDER = Object.freeze(['before', 'duringSlow', 'afterRecovery']);
export const PHASE_TURN_COUNTS = Object.freeze({ before: 60, duringSlow: 36, afterRecovery: 96 });
export const MID_FLIGHT_FIRST_COMPLETED = 24;
export const MID_FLIGHT_PENDING = 36;
export const DEFAULT_SLOW_DELAY_MS = 400;
export const AUDIT_ROUTE_PREFIX = '/perf-latency/v1';
export const WORKER_ROUTE_PREFIX = '/perf-worker/v1';

export const NOT_RUN_BOUNDARIES = Object.freeze({
    prometheusGrafanaAlertmanagerLive: 'NOT_RUN',
    productionTwoWindowO1AlertRule: 'NOT_RUN',
    productionO1SloHumanApproval: 'PENDING_HUMAN',
    stagingLoadAndCostDrill: 'NOT_RUN',
    springLiveAndGoWorkerLive: 'NOT_RUN',
    linuxExternalSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
    githubActionsCiRun: 'NOT_RUN_CI',
});

const SUBJECT_ADMISSION_COST_MS = Object.freeze({
    algorithm: 1.2,
    sql: 0.9,
    patterns: 1.1,
    'system-design': 0.8,
});
const SUBJECT_EXECUTE_COST_MS = Object.freeze({
    algorithm: 4,
    sql: 3,
    patterns: 2.5,
    'system-design': 3.5,
});
const SUBJECT_FINALIZE_COST_MS = Object.freeze({
    algorithm: 0.9,
    sql: 0.7,
    patterns: 0.8,
    'system-design': 0.6,
});

const ERROR_TURN_FIXTURES = Object.freeze([
    Object.freeze({ turnIndex: 7, failureClass: 'SE', verdictClass: 'SE', errorClass: 'timeout' }),
    Object.freeze({ turnIndex: 66, failureClass: 'SE', verdictClass: 'SE', errorClass: 'upstream_unavailable' }),
    Object.freeze({ turnIndex: 107, failureClass: 'WA', verdictClass: 'WA', errorClass: 'none' }),
    Object.freeze({ turnIndex: 165, failureClass: 'WA', verdictClass: 'WA', errorClass: 'none' }),
]);

const TERMINAL_VERDICT_CLASSES = new Set(['AC', 'SE', 'WA']);
const BAR_METRICS = Object.freeze([
    Object.freeze({ key: 'p50', field: 'p50Ms', color: '#2563eb' }),
    Object.freeze({ key: 'p95', field: 'p95Ms', color: '#059669' }),
    Object.freeze({ key: 'p99', field: 'p99Ms', color: '#d97706' }),
]);

export function canonicalValue(value) {
    if (Array.isArray(value)) return value.map(canonicalValue);
    if (value !== null && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) {
            if (value[key] !== undefined) out[key] = canonicalValue(value[key]);
        }
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return `${JSON.stringify(canonicalValue(value), null, 2)}\n`;
}

export function turnSpec(turnIndex) {
    if (!Number.isInteger(turnIndex) || turnIndex < 0 || turnIndex >= TURNS_TOTAL) {
        throw new RangeError(`turnIndex must be an integer in [0, ${TURNS_TOTAL})`);
    }
    const subject = LATENCY_SUBJECTS[turnIndex % LATENCY_SUBJECTS.length];
    const workerId = WORKER_IDS[turnIndex % WORKER_IDS.length];
    const phase = turnIndex < PHASE_TURN_COUNTS.before
        ? 'before'
        : turnIndex < PHASE_TURN_COUNTS.before + PHASE_TURN_COUNTS.duringSlow
            ? 'duringSlow'
            : 'afterRecovery';
    const fixture = ERROR_TURN_FIXTURES.find((entry) => entry.turnIndex === turnIndex) ?? null;
    const fault = fixture ? {
        failureClass: fixture.failureClass,
        verdictClass: fixture.verdictClass,
        errorClass: fixture.errorClass,
    } : null;
    return {
        turnIndex,
        turnId: `pl07-${String(turnIndex).padStart(3, '0')}-${subject}`,
        subject,
        workerId,
        phase,
        fault,
    };
}

function nowNs() {
    return process.hrtime.bigint();
}

function nsToMs(ns) {
    return Number(ns) / 1e6;
}

function busyWaitMs(ms) {
    const end = process.hrtime.bigint() + BigInt(Math.round(ms * 1e6));
    while (process.hrtime.bigint() < end) {
        // bounded real CPU work for a positive, distinguishable stage cost
    }
}

function listenLoopback(server) {
    return new Promise((resolve, reject) => {
        const onError = (error) => reject(error);
        server.once('error', onError);
        server.listen(0, '127.0.0.1', () => {
            server.off('error', onError);
            const address = server.address();
            if (!address || typeof address === 'string') {
                reject(new Error('loopback server did not expose a TCP port'));
                return;
            }
            if (address.port === 8888) {
                reject(new Error('refusing to use forbidden port 8888'));
                server.close();
                return;
            }
            resolve(address.port);
        });
    });
}

function closeServer(server) {
    return new Promise((resolve) => {
        if (!server || !server.listening) {
            resolve();
            return;
        }
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
}

function readJsonBody(req, limitBytes = 65536) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > limitBytes) {
                reject(new Error('request body too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('error', reject);
        req.on('end', () => {
            try {
                const text = Buffer.concat(chunks).toString('utf8');
                resolve(text.length ? JSON.parse(text) : {});
            } catch (error) {
                reject(error);
            }
        });
    });
}

function sendJson(res, status, payload) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        Connection: 'close',
    });
    res.end(body);
}

function httpJson(agent, port, method, requestPath, body, timeoutMs = 15_000) {
    return new Promise((resolve, reject) => {
        const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
        const headers = { Host: `127.0.0.1:${port}`, Connection: 'keep-alive' };
        if (payload) {
            headers['Content-Type'] = 'application/json';
            headers['Content-Length'] = payload.length;
        }
        const req = http.request(
            {
                host: '127.0.0.1',
                port,
                method,
                path: requestPath,
                headers,
                agent,
            },
            (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('error', reject);
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    let json = null;
                    try {
                        json = text.length ? JSON.parse(text) : null;
                    } catch {
                        json = null;
                    }
                    resolve({ status: res.statusCode ?? 0, json });
                });
            },
        );
        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error(`loopback HTTP timeout after ${timeoutMs} ms: ${method} ${requestPath}`));
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

function errorTurnAccountingFromTurns(turns) {
    const errorTurns = turns.filter((turn) => turn.failureClass !== null);
    const errorTurnsByClass = [];
    for (const failureClass of O1_FAILURE_CLASS_ORDER) {
        const matching = errorTurns.filter((turn) => turn.failureClass === failureClass);
        if (matching.length > 0) {
            errorTurnsByClass.push({
                failureClass,
                count: matching.length,
                turnIds: matching.map((turn) => turn.turnId),
            });
        }
    }
    const okTurns = turns.length - errorTurns.length;
    return {
        totalTurns: turns.length,
        okTurns,
        errorTurnsByClass,
    };
}

function buildStageRowsFromTurns(turns) {
    const rows = [];
    for (const subject of LATENCY_SUBJECTS) {
        const subjectTurns = turns
            .filter((turn) => turn.subject === subject)
            .slice()
            .sort((a, b) => a.turnIndex - b.turnIndex);
        const errorCount = subjectTurns.filter((turn) => turn.failureClass !== null).length;
        assert(subjectTurns.length === TURNS_PER_SUBJECT, `expected ${TURNS_PER_SUBJECT} turns for ${subject}`);
        for (const stage of LATENCY_STAGES) {
            const field = stage === 'admission'
                ? 'admissionMs'
                : stage === 'queue'
                    ? 'queueMs'
                    : stage === 'execute'
                        ? 'executeMs'
                        : 'finalizeMs';
            const values = subjectTurns.map((turn) => turn[field]);
            for (const value of values) {
                assert(typeof value === 'number' && Number.isFinite(value) && value > 0, `non-positive ${field} for ${subject}`);
            }
            const summary = summarizeLatency(values, { errorCount });
            const row = {
                subject,
                stage,
                n: summary.n,
                minMs: roundTo(summary.min, 2),
                maxMs: roundTo(summary.max, 2),
                p50Ms: roundTo(summary.p50, 2),
                p95Ms: roundTo(summary.p95, 2),
                p99Ms: roundTo(summary.p99, 2),
                errorCount: summary.errorCount,
            };
            assert(
                row.p50Ms > 0 && row.p95Ms > 0 && row.p99Ms > 0 && row.p50Ms <= row.p95Ms && row.p95Ms <= row.p99Ms,
                `invalid percentile ordering for ${subject}/${stage}`,
            );
            rows.push(row);
        }
    }
    return rows;
}

function buildWorkerPhaseExecuteTimings(turns) {
    const out = {};
    for (const workerId of WORKER_IDS) {
        out[workerId] = {};
        for (const phase of PHASE_ORDER) {
            const values = turns
                .filter((turn) => turn.workerId === workerId && turn.phase === phase)
                .map((turn) => turn.executeMs);
            const summary = summarizeLatency(values);
            out[workerId][phase] = {
                n: summary.n,
                minMs: roundTo(summary.min, 2),
                medianMs: roundTo(summary.p50, 2),
                maxMs: roundTo(summary.max, 2),
            };
        }
    }
    return out;
}

function deterministicWorkerPhaseCounts() {
    const counts = {};
    for (const workerId of WORKER_IDS) counts[workerId] = { before: 0, duringSlow: 0, afterRecovery: 0 };
    for (let i = 0; i < TURNS_TOTAL; i += 1) {
        const spec = turnSpec(i);
        counts[spec.workerId][spec.phase] += 1;
    }
    return counts;
}

function buildWindowSnapshot(turns, id, phase, cutoffNs) {
    const bySubject = {};
    for (const subject of LATENCY_SUBJECTS) bySubject[subject] = { received: 0, completed: 0, pending: 0 };
    for (const turn of turns) {
        if (turn.admittedMonoNs > cutoffNs) continue;
        const row = bySubject[turn.subject];
        row.received += 1;
        if (turn.status === 'completed' && turn.finalizedMonoNs !== null && turn.finalizedMonoNs <= cutoffNs) {
            row.completed += 1;
        } else {
            row.pending += 1;
        }
    }
    const global = { received: 0, completed: 0, pending: 0 };
    for (const subject of LATENCY_SUBJECTS) {
        global.received += bySubject[subject].received;
        global.completed += bySubject[subject].completed;
        global.pending += bySubject[subject].pending;
    }
    return {
        id,
        phase,
        windowStartMonoMs: 0,
        windowEndMonoMs: roundTo(nsToMs(cutoffNs), 3),
        global,
        bySubject,
    };
}

function buildFixtureRows(p95Overrides = {}) {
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

function conciseEvaluation(evaluation) {
    return {
        stageFiringCount: evaluation.stageFiringCount,
        stageOkCount: evaluation.stageOkCount,
        systemErrorRatioFiring: evaluation.systemErrorRatio.firing,
        systemErrorRatio: evaluation.systemErrorRatio.ratio,
        totalFiringAlerts: evaluation.totalFiringAlerts,
        anyFiring: evaluation.anyFiring,
        stageStatuses: evaluation.stageRuleResults.map((row) => ({
            alertId: row.alertId,
            stage: row.stage,
            thresholdMs: row.thresholdMs,
            maxP95Ms: row.maxP95Ms,
            firing: row.firing,
            status: row.status,
        })),
        turnAccounting: {
            totalTurns: evaluation.turnAccounting.totalTurns,
            okTurns: evaluation.turnAccounting.okTurns,
            errorTurns: evaluation.turnAccounting.errorTurns,
            balanced: evaluation.turnAccounting.balanced,
        },
    };
}

function buildDeterministicFixtureEvaluations(thresholds) {
    const stageThresholds = Object.fromEntries(thresholds.stages.map((rule) => [rule.stage, rule.thresholdMs]));

    const firingTurnReport = {
        totalTurns: 100,
        okTurns: 92,
        errorTurnsByClass: [
            { failureClass: 'SE', count: 6, turnIds: ['fixture-se-1', 'fixture-se-2', 'fixture-se-3', 'fixture-se-4', 'fixture-se-5', 'fixture-se-6'] },
            { failureClass: 'WA', count: 2, turnIds: ['fixture-wa-1', 'fixture-wa-2'] },
        ],
    };
    const firingOverrides = {};
    for (const stage of LATENCY_STAGES) firingOverrides[stage] = stageThresholds[stage] + 1;
    const firingEvaluation = evaluateO1Alerts(buildFixtureRows(firingOverrides), { ...thresholds, turnReport: firingTurnReport });

    const recoveryTurnReport = {
        totalTurns: 100,
        okTurns: 96,
        errorTurnsByClass: [
            { failureClass: 'SE', count: 2, turnIds: ['fixture-se-1', 'fixture-se-2'] },
            { failureClass: 'WA', count: 2, turnIds: ['fixture-wa-1', 'fixture-wa-2'] },
        ],
    };
    const recoveryEvaluation = evaluateO1Alerts(buildFixtureRows(), { ...thresholds, turnReport: recoveryTurnReport });

    const cleanTurnReport = { totalTurns: 100, okTurns: 100, errorTurnsByClass: [] };
    const boundaryCases = {};
    for (const stage of LATENCY_STAGES) {
        const thresholdMs = stageThresholds[stage];
        boundaryCases[stage] = {};
        for (const delta of [-1, 0, 1]) {
            const key = delta === -1 ? 'minus1' : delta === 0 ? 'exact' : 'plus1';
            const rows = buildFixtureRows({ [stage]: thresholdMs + delta });
            const evaluation = evaluateO1Alerts(rows, { ...thresholds, turnReport: cleanTurnReport });
            const targetRule = evaluation.stageRuleResults.find((row) => row.stage === stage);
            boundaryCases[stage][key] = {
                deltaMs: delta,
                thresholdMs,
                p95Ms: thresholdMs + delta,
                targetStageFiring: targetRule.firing,
                targetStageStatus: targetRule.status,
                totalFiringAlerts: evaluation.totalFiringAlerts,
                anyFiring: evaluation.anyFiring,
            };
        }
    }

    const ratioAtMaxRows = buildFixtureRows();
    const atMaxEvaluation = evaluateO1Alerts(ratioAtMaxRows, {
        ...thresholds,
        turnReport: {
            totalTurns: 100,
            okTurns: 95,
            errorTurnsByClass: [{ failureClass: 'SE', count: 5, turnIds: ['ratio-se-1', 'ratio-se-2', 'ratio-se-3', 'ratio-se-4', 'ratio-se-5'] }],
        },
    });
    const aboveMaxEvaluation = evaluateO1Alerts(ratioAtMaxRows, {
        ...thresholds,
        turnReport: {
            totalTurns: 100,
            okTurns: 94,
            errorTurnsByClass: [{ failureClass: 'SE', count: 6, turnIds: ['ratio-se-1', 'ratio-se-2', 'ratio-se-3', 'ratio-se-4', 'ratio-se-5', 'ratio-se-6'] }],
        },
    });

    const assertions = {
        firingCaseFiresAllStageRules: firingEvaluation.stageFiringCount === thresholds.stages.length,
        firingCaseSystemErrorFires: firingEvaluation.systemErrorRatio.firing === true,
        firingCaseTotalFiringAlerts: firingEvaluation.totalFiringAlerts === thresholds.stages.length + 1,
        firingCaseTurnsBalanced: firingEvaluation.turnAccounting.balanced === true,
        firingCaseErrorTurnsIncluded: firingEvaluation.turnAccounting.errorTurns === 8
            && firingEvaluation.turnAccounting.errorTurnsByClass.length === 2,
        recoveryCaseClearsAllAlerts: recoveryEvaluation.totalFiringAlerts === 0,
        recoveryCaseTurnsBalanced: recoveryEvaluation.turnAccounting.balanced === true,
        recoveryCaseErrorTurnsIncluded: recoveryEvaluation.turnAccounting.errorTurns === 4,
        boundaryMinus1AllOk: LATENCY_STAGES.every((stage) => boundaryCases[stage].minus1.anyFiring === false),
        boundaryExactAllOk: LATENCY_STAGES.every((stage) => boundaryCases[stage].exact.anyFiring === false),
        boundaryPlus1FiresTargetStage: LATENCY_STAGES.every((stage) => boundaryCases[stage].plus1.targetStageFiring === true),
        errorRatioAtMaxOk: atMaxEvaluation.systemErrorRatio.firing === false && atMaxEvaluation.totalFiringAlerts === 0,
        errorRatioAboveMaxFires: aboveMaxEvaluation.systemErrorRatio.firing === true && aboveMaxEvaluation.totalFiringAlerts === 1,
    };

    return {
        label: DETERMINISTIC_FIXTURE_LABEL,
        firingCase: firingEvaluation,
        recoveryCase: recoveryEvaluation,
        boundaryCases,
        errorRatioBoundary: {
            atMax: conciseEvaluation(atMaxEvaluation),
            aboveMax: conciseEvaluation(aboveMaxEvaluation),
        },
        assertions,
    };
}

function xmlEscape(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function findStageRow(stageRows, subject, stage) {
    const row = stageRows.find((entry) => entry.subject === subject && entry.stage === stage);
    if (!row) throw new Error(`missing observed stage row for ${subject}/${stage}`);
    return row;
}

export function parseLatencyChartBars(svgText) {
    const bars = [];
    const barPattern = /<rect\b([^>]*\bclass="latency-bar"[^>]*)\/>/g;
    for (const match of String(svgText).matchAll(barPattern)) {
        const attrs = {};
        const attrPattern = /([a-zA-Z0-9:-]+)="([^"]*)"/g;
        for (const attr of match[1].matchAll(attrPattern)) attrs[attr[1]] = attr[2];
        bars.push({
            subject: attrs['data-subject'],
            stage: attrs['data-stage'],
            metric: attrs['data-metric'],
            valueMsText: attrs['data-value-ms'],
            valueMs: Number(attrs['data-value-ms']),
            x: Number(attrs.x),
            y: Number(attrs.y),
            width: Number(attrs.width),
            height: Number(attrs.height),
            fill: attrs.fill,
        });
    }
    return bars;
}

/**
 * Build the piano-key vector SVG from committed observedTimings and the deterministic
 * canonical block. Every bar carries data-subject/data-stage/data-metric/data-value-ms.
 */
export function buildLatencyChartSvg(observedTimings, canonical) {
    const stageRows = observedTimings?.stageRows;
    if (!Array.isArray(stageRows) || stageRows.length !== LATENCY_SUBJECTS.length * LATENCY_STAGES.length) {
        throw new RangeError('observedTimings.stageRows must contain 4 subjects x 4 stages');
    }
    const liveEvaluation = observedTimings.o1LiveAlertReport?.evaluation;
    if (!liveEvaluation) throw new TypeError('observedTimings.o1LiveAlertReport.evaluation is required');
    const fixtureAssertions = canonical?.o1AlertReport?.deterministicFixtureEvaluations?.assertions ?? {};
    const fixtureFiring = canonical?.o1AlertReport?.deterministicFixtureEvaluations?.firingCase;
    const fixtureRecovery = canonical?.o1AlertReport?.deterministicFixtureEvaluations?.recoveryCase;

    const W = 1440;
    const H = 1240;
    const panelW = 660;
    const panelH = 372;
    const gridX0 = 48;
    const gridY0 = 118;
    const gridColGap = 24;
    const gridRowGap = 20;
    const plotLeftPad = 64;
    const plotTopPad = 68;
    const plotW = 560;
    const plotH = 224;

    const maxP99 = Math.max(
        10,
        ...stageRows.map((row) => Math.max(row.p50Ms, row.p95Ms, row.p99Ms)),
    );
    const yMax = 10 ** Math.ceil(Math.log10(maxP99));
    const logDenominator = Math.log10(1 + yMax);
    const scaleHeight = (value) => (Math.log10(1 + Math.max(0, value)) / logDenominator) * plotH;
    const fx = (value) => (Math.round(value * 100) / 100).toFixed(2);
    const yTicks = [0, 0.1, 1, 10, 100, 1000, 10000].filter((tick) => tick <= yMax);

    const out = [];
    out.push('<?xml version="1.0" encoding="UTF-8"?>');
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="chart-title chart-desc">`);
    out.push('  <title id="chart-title">Phase 07 — Phân phối độ trễ p50, p95, p99 theo môn và chặng (HTTP loopback thật)</title>');
    const desc = `Scope: ${MEASURED_SCOPE_LABEL}; percentile method: ${LATENCY_PERCENTILE_METHOD}; turns: ${TURNS_TOTAL} (48 mỗi môn, gồm cả lượt lỗi); trục Y thang log10(1 + ms); alert label: ${LIVE_ALERT_LABEL}; ngưỡng O1 đề xuất từ observability-slo-v1.json; không phải Prometheus/Alertmanager thật và không phải SLO production đã duyệt.`;
    out.push(`  <desc id="chart-desc">${xmlEscape(desc)}</desc>`);

    // Legend
    out.push('  <g id="legend" font-family="Segoe UI, Arial, sans-serif" font-size="13">');
    BAR_METRICS.forEach((metric, index) => {
        const lx = 64 + index * 110;
        out.push(`    <rect x="${lx}" y="20" width="18" height="14" fill="${metric.color}" rx="2"/>`);
        out.push(`    <text x="${lx + 24}" y="32" class="legend-label" data-metric="${metric.key}">${metric.key}</text>`);
    });
    out.push(`    <text x="${W - 64}" y="32" text-anchor="end" fill="#475569">${xmlEscape('Đơn vị: mili-giây (ms) — thang log10(1 + ms)')}</text>`);
    out.push('  </g>');

    // Subject panels
    LATENCY_SUBJECTS.forEach((subject, subjectIndex) => {
        const col = subjectIndex % 2;
        const rowIdx = Math.floor(subjectIndex / 2);
        const px = gridX0 + col * (panelW + gridColGap);
        const py = gridY0 + rowIdx * (panelH + gridRowGap);
        const plotX = px + plotLeftPad;
        const plotY = py + plotTopPad;
        const baselineY = plotY + plotH;
        const admissionRow = findStageRow(stageRows, subject, 'admission');
        out.push(`  <g class="subject-panel" data-subject="${subject}">`);
        out.push(`    <rect x="${fx(px)}" y="${fx(py)}" width="${panelW}" height="${panelH}" fill="#f8fafc" stroke="#cbd5e1" rx="8"/>`);
        out.push(`    <text x="${fx(px + 16)}" y="${fx(py + 26)}" font-family="Segoe UI, Arial, sans-serif" font-size="15" font-weight="600" fill="#0f172a">${xmlEscape(`Môn: ${subject} (n = ${admissionRow.n}, lỗi = ${admissionRow.errorCount})`)}</text>`);

        for (const tick of yTicks) {
            const tickY = baselineY - scaleHeight(tick);
            out.push(`    <line x1="${fx(plotX)}" y1="${fx(tickY)}" x2="${fx(plotX + plotW)}" y2="${fx(tickY)}" stroke="#e2e8f0" stroke-width="1"/>`);
            out.push(`    <text x="${fx(plotX - 8)}" y="${fx(tickY + 4)}" font-family="Segoe UI, Arial, sans-serif" font-size="10" text-anchor="end" fill="#64748b">${tick}</text>`);
        }
        out.push(`    <line x1="${fx(plotX)}" y1="${fx(baselineY)}" x2="${fx(plotX + plotW)}" y2="${fx(baselineY)}" stroke="#475569" stroke-width="1.5"/>`);
        out.push(`    <line x1="${fx(plotX)}" y1="${fx(plotY)}" x2="${fx(plotX)}" y2="${fx(baselineY)}" stroke="#475569" stroke-width="1.5"/>`);

        const groupWidth = plotW / LATENCY_STAGES.length;
        const barWidth = 24;
        const barGap = 6;
        const groupInner = barWidth * BAR_METRICS.length + barGap * (BAR_METRICS.length - 1);
        LATENCY_STAGES.forEach((stage, stageIndex) => {
            const stageRow = findStageRow(stageRows, subject, stage);
            const groupStart = plotX + stageIndex * groupWidth + (groupWidth - groupInner) / 2;
            BAR_METRICS.forEach((metric, metricIndex) => {
                const value = stageRow[metric.field];
                const barHeight = Math.max(1, scaleHeight(value));
                const bx = groupStart + metricIndex * (barWidth + barGap);
                const by = baselineY - barHeight;
                out.push(`    <rect class="latency-bar" data-subject="${subject}" data-stage="${stage}" data-metric="${metric.key}" data-value-ms="${value.toFixed(2)}" x="${fx(bx)}" y="${fx(by)}" width="${barWidth}" height="${fx(barHeight)}" fill="${metric.color}" rx="2"/>`);
            });
            const labelX = plotX + stageIndex * groupWidth + groupWidth / 2;
            out.push(`    <text x="${fx(labelX)}" y="${fx(baselineY + 18)}" font-family="Segoe UI, Arial, sans-serif" font-size="11" text-anchor="middle" fill="#334155">${stage}</text>`);
        });
        out.push(`    <text x="${fx(plotX + plotW / 2)}" y="${fx(baselineY + 38)}" font-family="Segoe UI, Arial, sans-serif" font-size="10" text-anchor="middle" fill="#64748b">${xmlEscape('Trục X: chặng')}</text>`);
        out.push('  </g>');
    });

    // Alert report panel
    const panelY = 936;
    const panelH2 = 272;
    out.push('  <g id="o1-alert-report" font-family="Segoe UI, Arial, sans-serif" font-size="12">');
    out.push(`    <rect x="${gridX0}" y="${panelY}" width="${W - gridX0 * 2}" height="${panelH2}" fill="#fffbeb" stroke="#f59e0b" rx="8"/>`);
    out.push(`    <text x="${gridX0 + 16}" y="${panelY + 26}" font-size="15" font-weight="600" fill="#78350f">${xmlEscape(`Biên bản cảnh báo O1 — đo thực (${LIVE_ALERT_LABEL}) và fixture xác định`)}</text>`);
    let lineY = panelY + 50;
    for (const rule of liveEvaluation.stageRuleResults) {
        const line = `${rule.alertId} | chặng ${rule.stage} | ngưỡng ${rule.thresholdMs} ms (${rule.thresholdStatus}) | p95 đo lớn nhất ${rule.maxP95Ms.toFixed(2)} ms | ${rule.status}`;
        out.push(`    <text x="${gridX0 + 16}" y="${lineY}" data-alert-rule="${rule.alertId}" data-alert-status="${rule.status}">${xmlEscape(line)}</text>`);
        lineY += 19;
    }
    const ratio = liveEvaluation.systemErrorRatio;
    out.push(`    <text x="${gridX0 + 16}" y="${lineY}" data-system-error-ratio="${ratio.ratio}">${xmlEscape(`Tỷ lệ lỗi hệ thống SE: ${ratio.systemErrorTurns}/${ratio.totalTurns} = ${(ratio.ratio * 100).toFixed(4)}% so ngưỡng ${(ratio.thresholdMax * 100).toFixed(0)}% → ${ratio.status}`)}</text>`);
    lineY += 19;
    const turns = liveEvaluation.turnAccounting;
    const classSummary = turns.errorTurnsByClass.map((entry) => `${entry.failureClass}: ${entry.count}`).join(', ') || 'không có';
    out.push(`    <text x="${gridX0 + 16}" y="${lineY}" data-total-turns="${turns.totalTurns}" data-ok-turns="${turns.okTurns}" data-error-turns="${turns.errorTurns}">${xmlEscape(`Lượt đo: tổng ${turns.totalTurns} = ${turns.okTurns} đạt + ${turns.errorTurns} lỗi (${classSummary}); ổn định = ${String(turns.balanced)}`)}</text>`);
    lineY += 19;
    const fixtureText = `Fixture xác định: firing totalFiringAlerts=${fixtureFiring?.totalFiringAlerts ?? 'n/a'} | recovery totalFiringAlerts=${fixtureRecovery?.totalFiringAlerts ?? 'n/a'} | biên −1/0/+1 OK=${String(fixtureAssertions.boundaryMinus1AllOk)}/${String(fixtureAssertions.boundaryExactAllOk)}/${String(fixtureAssertions.boundaryPlus1FiresTargetStage)}`;
    out.push(`    <text x="${gridX0 + 16}" y="${lineY}">${xmlEscape(fixtureText)}</text>`);
    lineY += 19;
    out.push(`    <text x="${gridX0 + 16}" y="${lineY}" fill="#7c2d12">${xmlEscape('Cảnh báo: ngưỡng là đề xuất trong catalog nội bộ; quy tắc production 2 cửa sổ 5 phút >= 100 mẫu mỗi cửa sổ và Prometheus/Alertmanager thật chưa chạy (NOT_RUN).')}</text>`);
    out.push('  </g>');
    out.push('</svg>');
    return `${out.join('\n')}\n`;
}

/**
 * Run the real loopback HTTP multi-stage pipeline audit.
 * Returns { canonical, observedTimings, svgText }. Closes every server/socket/timer in finally.
 */
export async function runAudit(options = {}) {
    const slowDelayMs = options.slowDelayMs ?? DEFAULT_SLOW_DELAY_MS;
    if (typeof slowDelayMs !== 'number' || !Number.isFinite(slowDelayMs) || slowDelayMs < 100 || slowDelayMs > 5000) {
        throw new RangeError('slowDelayMs must be a finite number in [100, 5000]');
    }
    const thresholds = buildO1ThresholdsFromCatalog(sloCatalog);
    const wallStart = Date.now();
    const t0Ns = nowNs();
    const agent = new http.Agent({ keepAlive: true, maxSockets: 32 });
    const delayTimers = new Set();
    let admissionServer = null;
    let workerServer = null;
    let admissionPort = 0;
    let workerPort = 0;
    let pumpTimer = null;
    let guardTimer = null;
    let guardReject = null;

    const turns = [];
    const turnsById = new Map();
    const queue = [];
    const workerBusy = new Map(WORKER_IDS.map((id) => [id, false]));
    const workerSlowDelay = new Map(WORKER_IDS.map((id) => [id, 0]));
    const workerServerProcessed = {};
    for (const workerId of WORKER_IDS) workerServerProcessed[workerId] = { before: 0, duringSlow: 0, afterRecovery: 0 };
    let dispatchPaused = true;
    let dispatchedCount = 0;
    let completedCount = 0;
    let duplicateSettles = 0;
    const waiters = [];
    const fatalErrors = [];

    const delayMs = (ms) => new Promise((resolve) => {
        const handle = setTimeout(() => {
            delayTimers.delete(handle);
            resolve();
        }, ms);
        delayTimers.add(handle);
    });

    function rejectWaiters(error) {
        while (waiters.length) {
            const waiter = waiters.shift();
            waiter.reject(error);
        }
    }

    function resolveWaiters() {
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
            if (completedCount >= waiters[i].target) {
                const [waiter] = waiters.splice(i, 1);
                waiter.resolve();
            }
        }
    }

    function waitForCompleted(target) {
        if (fatalErrors.length) return Promise.reject(fatalErrors[0]);
        if (completedCount >= target) return Promise.resolve();
        return new Promise((resolve, reject) => {
            waiters.push({ target, resolve, reject });
        });
    }

    function schedulePump(delay = 1) {
        if (pumpTimer !== null || dispatchPaused || fatalErrors.length) return;
        pumpTimer = setTimeout(() => {
            pumpTimer = null;
            pump();
        }, delay);
    }

    function pump() {
        if (dispatchPaused || fatalErrors.length) return;
        for (let i = 0; i < queue.length;) {
            const turn = queue[i];
            if (workerBusy.get(turn.workerId)) {
                i += 1;
                continue;
            }
            queue.splice(i, 1);
            workerBusy.set(turn.workerId, true);
            dispatchedCount += 1;
            turn.dequeueMonoNs = nowNs();
            turn.queueMs = nsToMs(turn.dequeueMonoNs - turn.enqueuedMonoNs);
            turn.status = 'running';
            dispatchTurn(turn);
        }
    }

    function finalizeTurn(turn, workerResult) {
        const record = turnsById.get(turn.turnId);
        if (!record) throw new Error(`finalize unknown turn ${turn.turnId}`);
        if (record.status !== 'running') throw new Error(`finalize non-running turn ${turn.turnId}`);
        const verdictClass = workerResult?.verdictClass;
        if (!TERMINAL_VERDICT_CLASSES.has(verdictClass)) {
            throw new Error(`worker returned invalid verdictClass ${verdictClass}`);
        }
        const failureClass = verdictClass === 'AC' ? null : verdictClass;
        const errorClass = typeof workerResult.errorClass === 'string' && workerResult.errorClass.length > 0
            ? workerResult.errorClass
            : 'none';
        record.status = 'completed';
        record.verdictClass = verdictClass;
        record.failureClass = failureClass;
        record.errorClass = errorClass;
        record.settleCount += 1;
        if (record.settleCount > 1) duplicateSettles += 1;
        record.finalizedMonoNs = nowNs();
    }

    async function dispatchTurn(turn) {
        try {
            const execStartNs = nowNs();
            const response = await httpJson(agent, workerPort, 'POST', `${WORKER_ROUTE_PREFIX}/execute`, {
                turnId: turn.turnId,
                workerId: turn.workerId,
                subject: turn.subject,
                phase: turn.phase,
                fault: turn.fault ? turn.fault.failureClass : null,
                errorClass: turn.fault ? turn.fault.errorClass : null,
            });
            if (response.status !== 200 || !response.json || response.json.ok !== true) {
                throw new Error(`worker execute failed for ${turn.turnId}: HTTP ${response.status}`);
            }
            if (response.json.workerId !== turn.workerId) {
                throw new Error(`worker mismatch for ${turn.turnId}`);
            }
            const execEndNs = nowNs();
            turn.executeMs = nsToMs(execEndNs - execStartNs);
            const finStartNs = nowNs();
            busyWaitMs(SUBJECT_FINALIZE_COST_MS[turn.subject]);
            finalizeTurn(turn, response.json);
            const finEndNs = nowNs();
            turn.finalizeMs = nsToMs(finEndNs - finStartNs);
            completedCount += 1;
            resolveWaiters();
        } catch (error) {
            fatalErrors.push(error);
            rejectWaiters(error);
        } finally {
            workerBusy.set(turn.workerId, false);
            if (!fatalErrors.length) schedulePump(0);
        }
    }

    const expectedWorkerCounts = deterministicWorkerPhaseCounts();

    function createAdmissionServer() {
        return http.createServer((req, res) => {
            void (async () => {
                try {
                    const urlPath = (req.url ?? '').split('?')[0];
                    if (req.method === 'POST' && urlPath === `${AUDIT_ROUTE_PREFIX}/admit`) {
                        const startNs = nowNs();
                        const body = await readJsonBody(req);
                        const turnIndex = body?.turnIndex;
                        if (!Number.isInteger(turnIndex) || turnIndex < 0 || turnIndex >= TURNS_TOTAL) {
                            sendJson(res, 400, { error: 'INVALID_TURN_INDEX' });
                            return;
                        }
                        const spec = turnSpec(turnIndex);
                        if (body.turnId !== spec.turnId || body.subject !== spec.subject || body.phase !== spec.phase) {
                            sendJson(res, 400, { error: 'TURN_SPEC_MISMATCH' });
                            return;
                        }
                        if (turnsById.has(spec.turnId)) {
                            sendJson(res, 409, { error: 'DUPLICATE_TURN', turnId: spec.turnId });
                            return;
                        }
                        busyWaitMs(SUBJECT_ADMISSION_COST_MS[spec.subject]);
                        const enqueuedMonoNs = nowNs();
                        const record = {
                            turnIndex: spec.turnIndex,
                            turnId: spec.turnId,
                            subject: spec.subject,
                            workerId: spec.workerId,
                            phase: spec.phase,
                            fault: spec.fault,
                            status: 'queued',
                            admissionMs: 0,
                            queueMs: null,
                            executeMs: null,
                            finalizeMs: null,
                            verdictClass: null,
                            failureClass: null,
                            errorClass: null,
                            settleCount: 0,
                            admittedMonoNs: enqueuedMonoNs,
                            enqueuedMonoNs,
                            dequeueMonoNs: null,
                            finalizedMonoNs: null,
                        };
                        turnsById.set(record.turnId, record);
                        turns.push(record);
                        queue.push(record);
                        schedulePump(1);
                        const admissionMs = nsToMs(nowNs() - startNs);
                        record.admissionMs = admissionMs;
                        sendJson(res, 202, {
                            accepted: true,
                            turnId: record.turnId,
                            receiptId: `rcpt-${record.turnId}`,
                            admissionMs: roundTo(admissionMs, 3),
                            enqueuedMonoOffsetMs: roundTo(nsToMs(enqueuedMonoNs - t0Ns), 3),
                        });
                        return;
                    }
                    if (req.method === 'GET' && urlPath.startsWith(`${AUDIT_ROUTE_PREFIX}/status/`)) {
                        const rawId = urlPath.slice(`${AUDIT_ROUTE_PREFIX}/status/`.length);
                        let turnId = '';
                        try {
                            turnId = decodeURIComponent(rawId);
                        } catch {
                            sendJson(res, 400, { error: 'INVALID_TURN_ID' });
                            return;
                        }
                        const record = turnsById.get(turnId);
                        if (!record) {
                            sendJson(res, 404, { error: 'TURN_NOT_FOUND', turnId });
                            return;
                        }
                        sendJson(res, 200, {
                            turnId: record.turnId,
                            status: record.status,
                            verdictClass: record.verdictClass,
                            failureClass: record.failureClass,
                            errorClass: record.errorClass,
                            settleCount: record.settleCount,
                            subject: record.subject,
                            phase: record.phase,
                            workerId: record.workerId,
                        });
                        return;
                    }
                    sendJson(res, 404, { error: 'ROUTE_NOT_FOUND' });
                } catch (error) {
                    if (!res.headersSent) sendJson(res, 500, { error: 'ADMISSION_HANDLER_ERROR', message: String(error?.message ?? error) });
                }
            })();
        });
    }

    function createWorkerServer() {
        return http.createServer((req, res) => {
            void (async () => {
                try {
                    const urlPath = (req.url ?? '').split('?')[0];
                    if (req.method === 'POST' && urlPath === `${WORKER_ROUTE_PREFIX}/execute`) {
                        const body = await readJsonBody(req);
                        const workerId = body?.workerId;
                        const phase = body?.phase;
                        const subject = body?.subject;
                        const fault = body?.fault ?? null;
                        if (!WORKER_IDS.includes(workerId) || !PHASE_ORDER.includes(phase) || !LATENCY_SUBJECTS.includes(subject)) {
                            sendJson(res, 400, { error: 'INVALID_EXECUTE_REQUEST' });
                            return;
                        }
                        if (fault !== null && fault !== 'SE' && fault !== 'WA') {
                            sendJson(res, 400, { error: 'INVALID_FAULT' });
                            return;
                        }
                        const startNs = nowNs();
                        const baseMs = SUBJECT_EXECUTE_COST_MS[subject];
                        const slowMs = workerSlowDelay.get(workerId) ?? 0;
                        await delayMs(baseMs + slowMs);
                        const executeMs = nsToMs(nowNs() - startNs);
                        workerServerProcessed[workerId][phase] += 1;
                        const verdictClass = fault === 'SE' ? 'SE' : fault === 'WA' ? 'WA' : 'AC';
                        const errorClass = fault === 'SE'
                            ? (typeof body?.errorClass === 'string' && body.errorClass !== 'none' ? body.errorClass : 'timeout')
                            : 'none';
                        sendJson(res, 200, {
                            ok: true,
                            turnId: body.turnId,
                            workerId,
                            verdictClass,
                            errorClass,
                            executeMs: roundTo(executeMs, 3),
                        });
                        return;
                    }
                    if (req.method === 'POST' && urlPath === `${WORKER_ROUTE_PREFIX}/control`) {
                        const body = await readJsonBody(req);
                        const workerId = body?.workerId;
                        const nextDelayMs = body?.delayMs;
                        if (!WORKER_IDS.includes(workerId)) {
                            sendJson(res, 400, { error: 'INVALID_WORKER_ID' });
                            return;
                        }
                        if (typeof nextDelayMs !== 'number' || !Number.isFinite(nextDelayMs) || nextDelayMs < 0 || nextDelayMs > 5000) {
                            sendJson(res, 400, { error: 'INVALID_DELAY_MS' });
                            return;
                        }
                        const previousDelayMs = workerSlowDelay.get(workerId) ?? 0;
                        workerSlowDelay.set(workerId, nextDelayMs);
                        sendJson(res, 200, { workerId, delayMs: nextDelayMs, previousDelayMs });
                        return;
                    }
                    if (req.method === 'GET' && urlPath === `${WORKER_ROUTE_PREFIX}/stats`) {
                        sendJson(res, 200, { processedByWorkerPhase: workerServerProcessed, slowDelayByWorker: Object.fromEntries(workerSlowDelay) });
                        return;
                    }
                    sendJson(res, 404, { error: 'ROUTE_NOT_FOUND' });
                } catch (error) {
                    if (!res.headersSent) sendJson(res, 500, { error: 'WORKER_HANDLER_ERROR', message: String(error?.message ?? error) });
                }
            })();
        });
    }

    async function admitTurn(turnIndex) {
        const spec = turnSpec(turnIndex);
        const response = await httpJson(agent, admissionPort, 'POST', `${AUDIT_ROUTE_PREFIX}/admit`, {
            turnIndex,
            turnId: spec.turnId,
            subject: spec.subject,
            phase: spec.phase,
        });
        if (response.status !== 202 || !response.json || response.json.accepted !== true) {
            throw new Error(`admission rejected turn ${spec.turnId}: HTTP ${response.status}`);
        }
        return response.json;
    }

    async function getStatus(turnId) {
        const startedNs = nowNs();
        const response = await httpJson(agent, admissionPort, 'GET', `${AUDIT_ROUTE_PREFIX}/status/${encodeURIComponent(turnId)}`);
        return { ...response, elapsedMs: nsToMs(nowNs() - startedNs) };
    }

    async function controlWorker(workerId, delay) {
        const startedNs = nowNs();
        const response = await httpJson(agent, workerPort, 'POST', `${WORKER_ROUTE_PREFIX}/control`, { workerId, delayMs: delay });
        if (response.status !== 200 || !response.json || response.json.delayMs !== delay) {
            throw new Error(`worker control failed for ${workerId}: HTTP ${response.status}`);
        }
        return { response: response.json, elapsedMs: nsToMs(nowNs() - startedNs) };
    }

    try {
        admissionServer = createAdmissionServer();
        workerServer = createWorkerServer();
        [admissionPort, workerPort] = await Promise.all([listenLoopback(admissionServer), listenLoopback(workerServer)]);
        assert(admissionPort !== 8888 && workerPort !== 8888, 'loopback ports must never be 8888');
        assert(admissionPort !== workerPort, 'admission and worker servers must use distinct ports');

        const guardPromise = new Promise((_, reject) => {
            guardReject = reject;
        });
        guardTimer = setTimeout(() => {
            const error = new Error('perf-latency-phase07 audit exceeded 60s guard');
            fatalErrors.push(error);
            rejectWaiters(error);
            guardReject?.(error);
        }, 60_000);
        // Avoid unhandled rejection if the guard fires after completion.
        guardPromise.catch(() => {});

        // Phase before: pause dispatcher, admit first 24 turns, drain them.
        dispatchPaused = true;
        for (let i = 0; i < MID_FLIGHT_FIRST_COMPLETED; i += 1) await admitTurn(i);
        dispatchPaused = false;
        schedulePump(1);
        await waitForCompleted(MID_FLIGHT_FIRST_COMPLETED);

        // Pause again, admit next 36 turns so the mid-flight snapshot has deterministic pending=36.
        dispatchPaused = true;
        for (let i = MID_FLIGHT_FIRST_COMPLETED; i < PHASE_TURN_COUNTS.before; i += 1) await admitTurn(i);
        const midFlightCutoffNs = nowNs();
        const midFlightSnapshot = buildWindowSnapshot(turns, 'mid-flight', 'before', midFlightCutoffNs);
        const midFlightCheck = checkWindowConservation(midFlightSnapshot);
        assert(midFlightCheck.ok, `mid-flight window conservation failed: ${midFlightCheck.violations.join('; ')}`);
        assert(midFlightSnapshot.global.received === 60 && midFlightSnapshot.global.completed === 24 && midFlightSnapshot.global.pending === 36,
            'mid-flight snapshot counts must be 60 received = 24 completed + 36 pending');
        dispatchPaused = false;
        schedulePump(1);
        await waitForCompleted(PHASE_TURN_COUNTS.before);

        // Phase duringSlow: slow ONLY w-b via HTTP control, submit 36 turns (12 for w-b).
        const appliedControl = await controlWorker(SLOW_WORKER_ID, slowDelayMs);
        assert(appliedControl.response.previousDelayMs === 0, 'slow worker previous delay must be 0');
        for (let i = PHASE_TURN_COUNTS.before; i < PHASE_TURN_COUNTS.before + PHASE_TURN_COUNTS.duringSlow; i += 1) {
            await admitTurn(i);
        }
        const midFlightQuerySpec = turnSpec(94);
        assert(midFlightQuerySpec.workerId === SLOW_WORKER_ID, 'turn 94 must be assigned to the slow worker');
        const midFlightQueryCutoffNs = nowNs();
        const midFlightStatus = await getStatus(midFlightQuerySpec.turnId);
        assert(midFlightStatus.status === 200 && midFlightStatus.json?.turnId === midFlightQuerySpec.turnId,
            'mid-flight status query must return HTTP 200 for the slow-worker turn');
        assert(midFlightStatus.json?.status === 'queued' || midFlightStatus.json?.status === 'running',
            `mid-flight status must be queued/running, saw ${midFlightStatus.json?.status}`);
        await waitForCompleted(PHASE_TURN_COUNTS.before + PHASE_TURN_COUNTS.duringSlow);
        const afterSlowCutoffNs = nowNs();
        const afterSlowSnapshot = buildWindowSnapshot(turns, 'after-slow-phase-drained', 'duringSlow', afterSlowCutoffNs);
        const afterSlowCheck = checkWindowConservation(afterSlowSnapshot);
        assert(afterSlowCheck.ok, `after-slow window conservation failed: ${afterSlowCheck.violations.join('; ')}`);
        assert(afterSlowSnapshot.global.received === 96 && afterSlowSnapshot.global.completed === 96 && afterSlowSnapshot.global.pending === 0,
            'after-slow snapshot counts must be 96 received = 96 completed + 0 pending');

        // Restore w-b and run afterRecovery phase 96 turns.
        const restoredControl = await controlWorker(SLOW_WORKER_ID, 0);
        assert(restoredControl.response.previousDelayMs === slowDelayMs, 'restored worker previous delay must equal slow delay');
        for (let i = PHASE_TURN_COUNTS.before + PHASE_TURN_COUNTS.duringSlow; i < TURNS_TOTAL; i += 1) {
            await admitTurn(i);
        }
        await waitForCompleted(TURNS_TOTAL);
        const postDrainCutoffNs = nowNs();
        const postDrainSnapshot = buildWindowSnapshot(turns, 'post-drain', 'afterRecovery', postDrainCutoffNs);
        const postDrainCheck = checkWindowConservation(postDrainSnapshot);
        assert(postDrainCheck.ok, `post-drain window conservation failed: ${postDrainCheck.violations.join('; ')}`);
        assert(postDrainSnapshot.global.received === 192 && postDrainSnapshot.global.completed === 192 && postDrainSnapshot.global.pending === 0,
            'post-drain snapshot counts must be 192 received = 192 completed + 0 pending');

        // Post-drain status lookup for every turn sent.
        let traceLookupTotal = 0;
        let traceLookupSucceeded = 0;
        let statusHttp200Count = 0;
        let terminalStatusCount = 0;
        let lostTurns = 0;
        let unexplainedTurns = 0;
        const seenTurnIds = new Set();
        for (const turn of turns) {
            traceLookupTotal += 1;
            const response = await getStatus(turn.turnId);
            if (response.status === 200) statusHttp200Count += 1;
            const json = response.json;
            const found = response.status === 200 && json && json.turnId === turn.turnId;
            if (found) traceLookupSucceeded += 1;
            else lostTurns += 1;
            const terminal = found
                && json.status === 'completed'
                && TERMINAL_VERDICT_CLASSES.has(json.verdictClass)
                && json.settleCount === 1;
            if (terminal) terminalStatusCount += 1;
            if (!terminal) unexplainedTurns += 1;
            if (found) seenTurnIds.add(json.turnId);
        }
        const duplicateSettlesTotal = duplicateSettles;
        assert(traceLookupTotal === TURNS_TOTAL, `traceLookupTotal expected ${TURNS_TOTAL}, saw ${traceLookupTotal}`);
        assert(traceLookupSucceeded === TURNS_TOTAL, `traceLookupSucceeded expected ${TURNS_TOTAL}, saw ${traceLookupSucceeded}`);
        assert(terminalStatusCount === TURNS_TOTAL, `terminalStatusCount expected ${TURNS_TOTAL}, saw ${terminalStatusCount}`);
        assert(lostTurns === 0 && unexplainedTurns === 0 && duplicateSettlesTotal === 0, 'TC-07 lookup invariants must be zero-loss');
        assert(seenTurnIds.size === TURNS_TOTAL, 'unique status-readable turn ids must equal turns sent');

        const workerStatsResponse = await httpJson(agent, workerPort, 'GET', `${WORKER_ROUTE_PREFIX}/stats`);
        assert(workerStatsResponse.status === 200 && workerStatsResponse.json, 'worker stats endpoint must answer 200');
        const workerServerCounts = workerStatsResponse.json.processedByWorkerPhase;
        let workerServerCountsMatchExpected = true;
        for (const workerId of WORKER_IDS) {
            for (const phase of PHASE_ORDER) {
                if (workerServerCounts?.[workerId]?.[phase] !== expectedWorkerCounts[workerId][phase]) {
                    workerServerCountsMatchExpected = false;
                }
            }
        }
        assert(workerServerCountsMatchExpected, 'worker server phase counts must match deterministic assignment');

        const stageRows = buildStageRowsFromTurns(turns);
        const workerPhaseExecuteMs = buildWorkerPhaseExecuteTimings(turns);
        const slowWorkerTimings = workerPhaseExecuteMs[SLOW_WORKER_ID];
        assert(slowWorkerTimings.before.n > 0 && slowWorkerTimings.duringSlow.n > 0 && slowWorkerTimings.afterRecovery.n > 0,
            'slow worker must handle turns in before, duringSlow and afterRecovery phases');
        assert(slowWorkerTimings.afterRecovery.medianMs < slowWorkerTimings.duringSlow.medianMs,
            'post-recovery slow worker median must be lower than during-slow median');

        const liveTurnReport = errorTurnAccountingFromTurns(turns);
        const liveEvaluation = evaluateO1Alerts(stageRows, { ...thresholds, turnReport: liveTurnReport });
        assert(liveEvaluation.turnAccounting.balanced === true, 'live turn accounting must balance');
        assert(liveEvaluation.turnAccounting.okTurns + liveEvaluation.turnAccounting.errorTurns === TURNS_TOTAL,
            'okTurns + errorTurns must equal totalTurns');

        const errorTurns = turns.filter((turn) => turn.failureClass !== null);
        assert(errorTurns.length === ERROR_TURN_FIXTURES.length, 'error turn count must equal deterministic fixture');
        const errorTurnDetails = errorTurns
            .slice()
            .sort((a, b) => a.turnIndex - b.turnIndex)
            .map((turn) => ({
                turnId: turn.turnId,
                turnIndex: turn.turnIndex,
                subject: turn.subject,
                workerId: turn.workerId,
                phase: turn.phase,
                failureClass: turn.failureClass,
                verdictClass: turn.verdictClass,
                errorClass: turn.errorClass,
                finalStatus: turn.status,
                settleCount: turn.settleCount,
                settledThroughFinalize: turn.status === 'completed' && turn.settleCount === 1,
            }));
        assert(errorTurnDetails.every((detail) => detail.settledThroughFinalize === true),
            'every error turn must settle through finalize exactly once');

        const errorCountsBySubject = {};
        for (const subject of LATENCY_SUBJECTS) {
            errorCountsBySubject[subject] = turns.filter((turn) => turn.subject === subject && turn.failureClass !== null).length;
        }
        const errorCountSumPerStage = stageRows
            .filter((row) => row.stage === 'admission')
            .reduce((sum, row) => sum + row.errorCount, 0);
        assert(errorCountSumPerStage === ERROR_TURN_FIXTURES.length, 'error turns must be included in every stage sample');

        const deterministicFixtures = buildDeterministicFixtureEvaluations(thresholds);
        assert(Object.values(deterministicFixtures.assertions).every(Boolean),
            'all deterministic O1 fixture assertions must hold');

        const auditWallMs = Date.now() - wallStart;
        const observedTimings = {
            scopeLabel: MEASURED_SCOPE_LABEL,
            clockModel: CLOCK_MODEL_LABEL,
            auditWallMs: roundTo(auditWallMs, 2),
            stageRows,
            windowConservationTimings: {
                windowStartMonoMs: 0,
                midFlightEndMonoMs: roundTo(nsToMs(midFlightCutoffNs - t0Ns), 3),
                afterSlowPhaseEndMonoMs: roundTo(nsToMs(afterSlowCutoffNs - t0Ns), 3),
                postDrainEndMonoMs: roundTo(nsToMs(postDrainCutoffNs - t0Ns), 3),
            },
            tc07: {
                slowWorkerId: SLOW_WORKER_ID,
                slowAppliedDelayMs: slowDelayMs,
                restoredDelayMs: 0,
                slowControlRequestMs: {
                    applyMs: roundTo(appliedControl.elapsedMs, 2),
                    restoreMs: roundTo(restoredControl.elapsedMs, 2),
                },
                workerPhaseExecuteMs,
                slowWorkerMedianComparison: {
                    beforeMs: slowWorkerTimings.before.medianMs,
                    duringSlowMs: slowWorkerTimings.duringSlow.medianMs,
                    afterRecoveryMs: slowWorkerTimings.afterRecovery.medianMs,
                    afterLessThanDuring: slowWorkerTimings.afterRecovery.medianMs < slowWorkerTimings.duringSlow.medianMs,
                },
                midFlightStatusQuery: {
                    turnId: midFlightQuerySpec.turnId,
                    httpStatus: midFlightStatus.status,
                    state: midFlightStatus.json?.status ?? null,
                    elapsedMs: roundTo(midFlightStatus.elapsedMs, 2),
                    monoOffsetMs: roundTo(nsToMs(midFlightQueryCutoffNs - t0Ns), 3),
                },
            },
            o1LiveAlertReport: {
                label: LIVE_ALERT_LABEL,
                evaluation: liveEvaluation,
            },
        };

        const canonical = {
            schemaVersion: SCHEMA_VERSION,
            evidenceLabel: MEASURED_SCOPE_LABEL,
            deterministicFixtureLabel: DETERMINISTIC_FIXTURE_LABEL,
            observedAlertLabel: LIVE_ALERT_LABEL,
            clockModel: {
                clock: CLOCK_MODEL_LABEL,
                queueWaitClock: 'coordinator enqueue->dequeue on process.hrtime.bigint monotonic nanoseconds',
                note: 'single-process loopback HTTP on 127.0.0.1 ephemeral ports; not multi-host or staging measurement',
            },
            percentileMethod: LATENCY_PERCENTILE_METHOD,
            percentileFormula: LATENCY_PERCENTILE_FORMULA,
            stages: [...LATENCY_STAGES],
            subjects: [...LATENCY_SUBJECTS],
            workload: {
                turnsPerSubject: TURNS_PER_SUBJECT,
                subjectsCount: LATENCY_SUBJECTS.length,
                turnsTotal: TURNS_TOTAL,
                phaseOrder: [...PHASE_ORDER],
                phaseTurnCounts: { ...PHASE_TURN_COUNTS },
                perSubjectPhaseTurnCounts: { before: 15, duringSlow: 9, afterRecovery: 24 },
                perWorkerPhaseTurnCounts: { before: 20, duringSlow: 12, afterRecovery: 32 },
                turnsPerWorkerTotal: { 'w-a': 64, 'w-b': 64, 'w-c': 64 },
                slowWorkerId: SLOW_WORKER_ID,
                slowDelayMs,
                recoveryDelayMs: 0,
                errorTurnCount: ERROR_TURN_FIXTURES.length,
                errorTurnFixtures: ERROR_TURN_FIXTURES.map((entry) => {
                    const spec = turnSpec(entry.turnIndex);
                    return {
                        turnId: spec.turnId,
                        turnIndex: entry.turnIndex,
                        subject: spec.subject,
                        workerId: spec.workerId,
                        phase: spec.phase,
                        failureClass: entry.failureClass,
                        verdictClass: entry.verdictClass,
                        errorClass: entry.errorClass,
                    };
                }),
            },
            latencyDistribution: {
                rowCount: stageRows.length,
                subjectCount: LATENCY_SUBJECTS.length,
                stageCount: LATENCY_STAGES.length,
                turnsPerSubject: TURNS_PER_SUBJECT,
                samplesPerSubjectStage: TURNS_PER_SUBJECT,
                errorCountsBySubject,
                errorCountSumPerStage,
                errorTurnsIncludedInLatencyRows: stageRows.every((row) => row.n === TURNS_PER_SUBJECT && row.errorCount === errorCountsBySubject[row.subject]),
                allRowsFinitePositive: stageRows.every((row) => row.minMs > 0 && row.maxMs > 0 && row.p50Ms > 0 && row.p95Ms > 0 && row.p99Ms > 0),
                allRowsMonotonicPercentiles: stageRows.every((row) => row.p50Ms <= row.p95Ms && row.p95Ms <= row.p99Ms),
                rowsInObservedTimings: true,
            },
            windowConservation: {
                equation: 'received === completed + pending',
                clock: 'single coordinator process.hrtime.bigint monotonic',
                snapshotCount: 3,
                snapshots: [
                    {
                        id: midFlightSnapshot.id,
                        phase: midFlightSnapshot.phase,
                        global: midFlightSnapshot.global,
                        bySubject: midFlightSnapshot.bySubject,
                        checks: midFlightCheck.checks,
                        ok: midFlightCheck.ok,
                        nonQuiescent: midFlightSnapshot.global.pending > 0,
                    },
                    {
                        id: afterSlowSnapshot.id,
                        phase: afterSlowSnapshot.phase,
                        global: afterSlowSnapshot.global,
                        bySubject: afterSlowSnapshot.bySubject,
                        checks: afterSlowCheck.checks,
                        ok: afterSlowCheck.ok,
                        nonQuiescent: afterSlowSnapshot.global.pending > 0,
                    },
                    {
                        id: postDrainSnapshot.id,
                        phase: postDrainSnapshot.phase,
                        global: postDrainSnapshot.global,
                        bySubject: postDrainSnapshot.bySubject,
                        checks: postDrainCheck.checks,
                        ok: postDrainCheck.ok,
                        nonQuiescent: postDrainSnapshot.global.pending > 0,
                    },
                ],
                midFlightPendingGreaterThanZero: midFlightSnapshot.global.pending > 0,
                postDrainPendingEqualsZero: postDrainSnapshot.global.pending === 0,
                globalReceivedEqualsSubjectSum: midFlightCheck.checks.receivedCrossSumOk
                    && afterSlowCheck.checks.receivedCrossSumOk && postDrainCheck.checks.receivedCrossSumOk,
                globalCompletedEqualsSubjectSum: midFlightCheck.checks.completedCrossSumOk
                    && afterSlowCheck.checks.completedCrossSumOk && postDrainCheck.checks.completedCrossSumOk,
                globalPendingEqualsSubjectSum: midFlightCheck.checks.pendingCrossSumOk
                    && afterSlowCheck.checks.pendingCrossSumOk && postDrainCheck.checks.pendingCrossSumOk,
                allBalanced: midFlightCheck.ok && afterSlowCheck.ok && postDrainCheck.ok,
            },
            tc07: {
                workerIds: [...WORKER_IDS],
                slowWorkerId: SLOW_WORKER_ID,
                phaseOrder: [...PHASE_ORDER],
                slowDelayAppliedMs: slowDelayMs,
                slowDelayRestoredMs: 0,
                perWorkerPhaseCounts: expectedWorkerCounts,
                slowWorkerHandledCounts: { ...expectedWorkerCounts[SLOW_WORKER_ID] },
                slowWorkerAllPhasesNonZero: PHASE_ORDER.every((phase) => expectedWorkerCounts[SLOW_WORKER_ID][phase] > 0),
                allWorkerPhaseCountsNonZero: WORKER_IDS.every((id) => PHASE_ORDER.every((phase) => expectedWorkerCounts[id][phase] > 0)),
                workerServerProcessedCounts: workerServerCounts,
                workerServerCountsMatchExpected: true,
                statusLookup: {
                    turnsSent: TURNS_TOTAL,
                    traceLookupTotal,
                    traceLookupSucceeded,
                    statusHttp200Count,
                    terminalStatusCount,
                    lostTurns,
                    unexplainedTurns,
                    duplicateSettles: duplicateSettlesTotal,
                    uniqueTurnIdsReadable: seenTurnIds.size,
                    allTurnsQueryable: traceLookupSucceeded === TURNS_TOTAL,
                    allTurnsTerminalAfterDrain: terminalStatusCount === TURNS_TOTAL,
                    midFlightQuery: {
                        turnId: midFlightQuerySpec.turnId,
                        httpStatus: 200,
                        knownStatus: true,
                        nonTerminalDuringSlow: true,
                        acceptedNonTerminalStates: ['queued', 'running'],
                        no404OrTimeout: true,
                    },
                },
                errorTurnsSettledThroughFinalize: errorTurnDetails.filter((detail) => detail.settledThroughFinalize).length,
            },
            o1AlertReport: {
                liveEvaluationLabel: LIVE_ALERT_LABEL,
                deterministicFixtureLabel: DETERMINISTIC_FIXTURE_LABEL,
                thresholdsSource: {
                    catalogFile: 'packages/contracts/operations/observability-slo-v1.json',
                    catalogId: thresholds.source.catalogId,
                    schemaVersion: thresholds.source.schemaVersion,
                    evidenceLabel: thresholds.source.evidenceLabel,
                    thresholdStatusNote: thresholds.source.thresholdStatusNote,
                    stageThresholds: thresholds.stages,
                    systemErrorRatioMax: thresholds.systemErrorRatioMax,
                    systemErrorRatioThresholdStatus: thresholds.systemErrorRatioThresholdStatus,
                    lostResultsMax: thresholds.lostResultsMax,
                    duplicateRewardsMax: thresholds.duplicateRewardsMax,
                    windowRule: thresholds.windowRule,
                },
                liveEvaluationSummary: {
                    label: LIVE_ALERT_LABEL,
                    evaluationMode: liveEvaluation.evaluationMode,
                    stageRulesEvaluated: liveEvaluation.stageRulesEvaluated,
                    liveStageRuleResultsInObservedTimings: true,
                    errorTurnDetails,
                    systemErrorRatio: {
                        systemErrorTurns: liveEvaluation.systemErrorRatio.systemErrorTurns,
                        totalTurns: liveEvaluation.systemErrorRatio.totalTurns,
                        learnerErrorTurns: liveEvaluation.systemErrorRatio.learnerErrorTurns,
                        ratio: liveEvaluation.systemErrorRatio.ratio,
                        thresholdMax: liveEvaluation.systemErrorRatio.thresholdMax,
                        firing: liveEvaluation.systemErrorRatio.firing,
                        status: liveEvaluation.systemErrorRatio.status,
                    },
                    turnAccounting: liveEvaluation.turnAccounting,
                },
                deterministicFixtureEvaluations: deterministicFixtures,
            },
            boundaries: { ...NOT_RUN_BOUNDARIES },
        };

        const svgText = buildLatencyChartSvg(observedTimings, canonical);
        return { canonical, observedTimings, svgText };
    } finally {
        dispatchPaused = true;
        if (pumpTimer !== null) {
            clearTimeout(pumpTimer);
            pumpTimer = null;
        }
        if (guardTimer !== null) {
            clearTimeout(guardTimer);
            guardTimer = null;
        }
        for (const handle of delayTimers) clearTimeout(handle);
        delayTimers.clear();
        agent.destroy();
        await closeServer(admissionServer);
        await closeServer(workerServer);
    }
}

export function buildEvidenceDocument(result) {
    if (!result || !result.canonical || !result.observedTimings) {
        throw new TypeError('buildEvidenceDocument requires { canonical, observedTimings }');
    }
    return { ...result.canonical, observedTimings: result.observedTimings };
}

function parseCliArgs(argv) {
    let outDir = MODULE_DIR;
    for (let i = 0; i < argv.length; i += 1) {
        if (argv[i] === '--out') {
            const value = argv[i + 1];
            if (!value) throw new RangeError('--out requires a directory argument');
            outDir = path.resolve(value);
            i += 1;
        } else if (argv[i] === '--help') {
            return { help: true, outDir };
        } else {
            throw new RangeError(`unknown argument: ${argv[i]}`);
        }
    }
    return { help: false, outDir };
}

async function main() {
    const { help, outDir } = parseCliArgs(process.argv.slice(2));
    if (help) {
        console.log('Usage: node infra/release/perf-latency-phase07-audit.mjs [--out <dir>]');
        return;
    }
    const result = await runAudit();
    fs.mkdirSync(outDir, { recursive: true });
    const evidencePath = path.join(outDir, EVIDENCE_FILENAME);
    const svgPath = path.join(outDir, SVG_FILENAME);
    const evidence = buildEvidenceDocument(result);
    fs.writeFileSync(evidencePath, canonicalJson(evidence), 'utf8');
    fs.writeFileSync(svgPath, result.svgText, 'utf8');
    console.log(JSON.stringify({
        evidencePath,
        svgPath,
        schemaVersion: result.canonical.schemaVersion,
        auditWallMs: result.observedTimings.auditWallMs,
        turnsTotal: result.canonical.workload.turnsTotal,
        errorTurns: result.canonical.latencyDistribution.errorCountSumPerStage,
        unexplainedTurns: result.canonical.tc07.statusLookup.unexplainedTurns,
        midFlightFoundPending: result.canonical.windowConservation.snapshots[0].global.pending,
        liveFiringAlerts: result.observedTimings.o1LiveAlertReport.evaluation.totalFiringAlerts,
    }, null, 2));
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    main().catch((error) => {
        console.error(error?.stack ?? String(error));
        process.exitCode = 1;
    });
}
