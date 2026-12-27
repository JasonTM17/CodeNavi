/**
 * Phase 96 / TC-96 offline model verification (node:test + assert/strict).
 * All scenarios in this file are simulated-model runs, not live Prometheus/Grafana/Alertmanager
 * or Spring/Patroni/HikariCP measurements.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
    SLO_CATALOG,
    STAGES,
    ERROR_CLASSES,
    TraceparentError,
    parseTraceparent,
    buildTraceparent,
    childTraceparent,
    createRootTraceparent,
    simulateHostMonotonicClock,
    runPipelineTrace,
    diagnoseTrace,
    percentileNearestRank,
    percentile95,
    evaluateStageWindow,
    evaluateStageAlert,
    simulateStageScenario,
    computeMetricSeriesCount,
    computeMetricSeriesBreakdown,
    createMetricRegistry,
    recordMetricSample,
    redactText,
    scrubLogRecord,
    evaluateFrozenXidAge,
} from '../../infra/release/observability-slo.mjs';

const root = resolve(import.meta.dirname, '../..');
const readRepo = (rel) => readFileSync(resolve(root, rel), 'utf8').replace(/\r\n/g, '\n');

const W3C_VECTOR = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
const W3C_TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const W3C_PARENT_ID = '00f067aa0ba902b7';

function makeJwt(payloadExtra = 'SECRET_SENTINEL_7f3a9b') {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'fake-learner', marker: payloadExtra }), 'utf8').toString('base64url');
    const sig = Buffer.from(`signature-${payloadExtra}-0123456789abcdef`, 'utf8').toString('base64url');
    const jwt = `${header}.${payload}.${sig}`;
    assert.ok(jwt.startsWith('eyJ') && jwt.split('.').length === 3, 'fixture JWT must be a 3-part base64url token starting with eyJ');
    return jwt;
}

function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const v of Object.values(value)) deepFreeze(v);
    }
    return value;
}

function withoutWallFields(hop) {
    const { wallStartIso: _ws, wallEndIso: _we, wallOffsetMs: _wo, ...rest } = hop;
    return rest;
}

test('TC-96 W3C parseTraceparent accepts the standard vector and sampled flag bits', () => {
    const parsed = parseTraceparent(W3C_VECTOR);
    assert.deepEqual(parsed, {
        version: '00',
        traceId: W3C_TRACE_ID,
        parentId: W3C_PARENT_ID,
        flags: '01',
        sampled: true,
    });
    assert.equal(parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00').sampled, false);
    assert.equal(parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-03').sampled, true);
});

test('TC-96 buildTraceparent and childTraceparent preserve traceId and mint fresh child span ids', () => {
    const built = buildTraceparent({ traceId: W3C_TRACE_ID, parentId: W3C_PARENT_ID, flags: '01' });
    assert.equal(built, W3C_VECTOR);
    const c1 = parseTraceparent(childTraceparent(W3C_VECTOR));
    const c2 = parseTraceparent(childTraceparent(W3C_VECTOR));
    assert.equal(c1.traceId, W3C_TRACE_ID);
    assert.equal(c1.flags, '01');
    assert.notEqual(c1.parentId, W3C_PARENT_ID);
    assert.match(c1.parentId, /^[0-9a-f]{16}$/);
    assert.notEqual(c1.parentId, c2.parentId, 'each childTraceparent call must mint a fresh span id');
    assert.throws(() => buildTraceparent({ traceId: '0'.repeat(32), parentId: W3C_PARENT_ID }), TraceparentError);
    assert.throws(() => buildTraceparent({ traceId: W3C_TRACE_ID.toUpperCase(), parentId: W3C_PARENT_ID }), TraceparentError);
});

test('TC-96 parseTraceparent rejects ff version, all-zero ids, uppercase, lengths and whitespace', () => {
    const badInputs = [
        `ff-${W3C_TRACE_ID}-${W3C_PARENT_ID}-01`,
        `01-${W3C_TRACE_ID}-${W3C_PARENT_ID}-01`,
        `00-${'0'.repeat(32)}-${W3C_PARENT_ID}-01`,
        `00-${W3C_TRACE_ID}-${'0'.repeat(16)}-01`,
        `00-${W3C_TRACE_ID.toUpperCase()}-${W3C_PARENT_ID}-01`,
        `00-${W3C_TRACE_ID}-${W3C_PARENT_ID.toUpperCase()}-01`,
        `00-${W3C_TRACE_ID.slice(0, 31)}-${W3C_PARENT_ID}-01`,
        `00-${W3C_TRACE_ID}0-${W3C_PARENT_ID}-01`,
        `00-${W3C_TRACE_ID}-${W3C_PARENT_ID.slice(0, 15)}-01`,
        `00-${W3C_TRACE_ID}-${W3C_PARENT_ID}0-01`,
        `00-${W3C_TRACE_ID}-${W3C_PARENT_ID}-1`,
        `00-${W3C_TRACE_ID}-${W3C_PARENT_ID}-001`,
        `00-${W3C_TRACE_ID}-${W3C_PARENT_ID}-ZZ`,
        ` ${W3C_VECTOR}`,
        `${W3C_VECTOR} `,
        `${W3C_VECTOR}\n`,
        `00- ${W3C_TRACE_ID}-${W3C_PARENT_ID}-01`,
        `00-${W3C_TRACE_ID}-${W3C_PARENT_ID}`,
        `00-${W3C_TRACE_ID}-${W3C_PARENT_ID}-01-extra`,
        '',
        '00',
        null,
        undefined,
        12345,
        {},
    ];
    for (const bad of badInputs) {
        assert.throws(
            () => parseTraceparent(bad),
            (err) => err instanceof TraceparentError && err.code === 'INVALID_TRACEPARENT',
            `expected rejection for ${String(bad)}`,
        );
    }
});

test('TC-96 5-stage pipeline keeps traceId, chains parentSpanId and measures host-local monotonic duration only', () => {
    const clocks = Object.fromEntries(STAGES.map((s, i) => [s, simulateHostMonotonicClock((i + 1) * 1_000_000)]));
    const trace = runPipelineTrace({
        seed: 'hop-chain-check',
        traceId: W3C_TRACE_ID,
        parentId: W3C_PARENT_ID,
        injectedDelayMs: { execute: 1500 },
        errorClasses: { execute: 'timeout' },
        monotonicClocks: clocks,
    });

    assert.equal(trace.hops.length, 5);
    assert.deepEqual(trace.hops.map((h) => h.stage), STAGES);
    assert.equal(trace.traceId, W3C_TRACE_ID);
    assert.match(trace.submissionRef, /^subref_[0-9a-f]{24}$/);

    let expectedParentSpan = W3C_PARENT_ID;
    for (const hop of trace.hops) {
        assert.equal(hop.traceId, W3C_TRACE_ID);
        assert.equal(hop.parentSpanId, expectedParentSpan);
        assert.notEqual(hop.spanId, hop.parentSpanId);
        expectedParentSpan = hop.spanId;
        assert.equal(hop.durationMs, hop.monotonicEndMs - hop.monotonicStartMs);
        assert.equal(hop.durationMs, hop.localElapsedMs);
        assert.equal(hop.errorClass, hop.stage === 'execute' ? 'timeout' : 'none');
        assert.ok(ERROR_CLASSES.includes(hop.errorClass));
        for (const banned of ['userId', 'accountId', 'learnerId']) {
            assert.equal(banned in hop, false, `hop must not carry ${banned}`);
        }
        const parsedIn = parseTraceparent(hop.incomingTraceparent);
        const parsedOut = parseTraceparent(hop.outgoingTraceparent);
        assert.equal(parsedIn.traceId, W3C_TRACE_ID);
        assert.equal(parsedOut.parentId, hop.spanId);
        assert.equal(parsedIn.parentId, hop.parentSpanId);
    }
    assert.throws(() => runPipelineTrace({ errorClasses: { execute: 'raw_sql_message' } }), RangeError);
});

test('TC-96 host wall-clock skew up to +300s/-90s changes neither duration, diagnosis, alert decision nor owner', () => {
    const skewOffsets = { admission: 0, queue: 120000, execute: -45000, finalize: 300000, display: -90000 };

    for (const pumpedStage of [null, 'admission', 'queue', 'execute', 'finalize']) {
        const delayByStage = { admission: 900, queue: 8000, execute: 4000, finalize: 900 };
        const base = { pumpedStage, delayMs: pumpedStage ? delayByStage[pumpedStage] : 0, seedPrefix: `skew-${String(pumpedStage)}` };
        const clean = simulateStageScenario({ ...base, wallOffsetsMs: {} });
        const skewed = simulateStageScenario({ ...base, wallOffsetsMs: skewOffsets });

        assert.deepEqual(skewed.alertEvaluation, clean.alertEvaluation);
        const stageOf = pumpedStage ?? 'queue';
        const tClean = clean.tracesBySubmissionRef.get(
            clean.stageWindowsByStage[stageOf][1].samples[7].submissionRef,
        );
        const tSkewed = skewed.tracesBySubmissionRef.get(
            skewed.stageWindowsByStage[stageOf][1].samples[7].submissionRef,
        );
        assert.deepEqual(diagnoseTrace(tSkewed), diagnoseTrace(tClean));
        assert.deepEqual(tSkewed.hops.map(withoutWallFields), tClean.hops.map(withoutWallFields));
        assert.notEqual(tSkewed.hops[1].wallStartIso, tClean.hops[1].wallStartIso, 'informational wall timestamp shifts with offset');
    }
});

test('TC-96 nearest-rank p95 formula is exact and does not mutate its input', () => {
    const values100 = Array.from({ length: 100 }, (_, i) => 100 - i);
    const snapshot = [...values100];
    assert.equal(percentile95(values100), 95);
    assert.deepEqual(values100, snapshot);
    assert.equal(percentile95(Array.from({ length: 20 }, (_, i) => i + 1)), 19);
    assert.equal(percentile95([5, 1, 3]), 5);
    assert.equal(percentile95([NaN, Infinity, 10, 20]), 20);
    assert.equal(percentile95([]), null);
    assert.equal(percentileNearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 5);
});

test('TC-96 insufficient samples (<100 or low arrivals) return INSUFFICIENT_DATA, never OK or FIRE', () => {
    const rule = SLO_CATALOG.stageAlertRules[0];
    const huge99 = { windowStartMs: 0, windowEndMs: 300000, totalArrivals: 99, samples: Array.from({ length: 99 }, () => ({ durationMs: 99999 })) };
    const r99 = evaluateStageWindow(rule, huge99);
    assert.equal(r99.status, 'INSUFFICIENT_DATA');
    assert.equal(r99.reasonCode, 'INSUFFICIENT_SAMPLES');
    assert.notEqual(r99.status, 'OK');

    const lowArrivals = { windowStartMs: 0, windowEndMs: 300000, totalArrivals: 50, samples: Array.from({ length: 120 }, () => ({ durationMs: 1 })) };
    assert.equal(evaluateStageWindow(rule, lowArrivals).reasonCode, 'INSUFFICIENT_ARRIVALS');

    const ok120 = { windowStartMs: 300000, windowEndMs: 600000, totalArrivals: 120, samples: Array.from({ length: 120 }, () => ({ durationMs: 10 })) };
    const breach120 = { windowStartMs: 0, windowEndMs: 300000, totalArrivals: 120, samples: Array.from({ length: 120 }, () => ({ durationMs: 5000 })) };
    const partial = evaluateStageAlert(rule, [breach120, { ...huge99, windowStartMs: 300000, windowEndMs: 600000 }]);
    assert.equal(partial.status, 'INSUFFICIENT_DATA');
    assert.equal(partial.firing, false);
    const onlyOneWindowBreach = evaluateStageAlert(rule, [breach120, ok120]);
    assert.equal(onlyOneWindowBreach.status, 'OK');
    assert.equal(onlyOneWindowBreach.firing, false);
});

test('TC-96 pumping each of 4 stages fires exactly 1 matching alert with correct owner and trace correlation', () => {
    const cases = [
        { stage: 'admission', delayMs: 900, ownerRole: 'api-owner' },
        { stage: 'queue', delayMs: 8000, ownerRole: 'judge-scheduler-owner' },
        { stage: 'execute', delayMs: 4000, ownerRole: 'sandbox-executor-owner' },
        { stage: 'finalize', delayMs: 900, ownerRole: 'settlement-owner' },
    ];

    for (const { stage, delayMs, ownerRole } of cases) {
        const scenario = simulateStageScenario({
            pumpedStage: stage,
            delayMs,
            samplesPerWindow: 120,
            wallOffsetsMs: { admission: 5000, queue: -70000, execute: 240000, finalize: -30000, display: 180000 },
            seedPrefix: `pump-${stage}`,
        });
        const { firingAlerts, results } = scenario.alertEvaluation;
        assert.equal(firingAlerts.length, 1, `exactly 1 alert must fire when ${stage} is pumped`);
        const alert = firingAlerts[0];
        assert.equal(alert.status, 'FIRING');
        assert.equal(alert.stage, stage);
        assert.equal(alert.ownerRole, ownerRole);
        assert.equal(alert.traceId, alert.representativeSample.traceId);
        assert.equal(alert.submissionRef, alert.representativeSample.submissionRef);
        assert.match(alert.traceId, /^[0-9a-f]{32}$/);
        assert.match(alert.submissionRef, /^subref_[0-9a-f]{24}$/);
        assert.ok(alert.diagnosis, 'firing alert must carry trace timeline diagnosis');
        assert.equal(alert.diagnosis.dominantStage, stage, 'trace timeline of submissionRef must point to pumped stage');
        assert.ok(alert.diagnosis.dominantShare > 0.5, `dominant stage share ${alert.diagnosis.dominantShare} must exceed 0.5`);
        assert.ok(alert.p95MsPerWindow.every((p95) => p95 > alert.thresholdMs));
        assert.equal(alert.alertRaisedAtWindowEnd, scenario.windows[1].windowEndMs);
        assert.equal(alert.alertLatencyMs, 600000);
        assert.match(alert.latencyNote, /mô hình/);

        const others = results.filter((r) => r.stage !== stage);
        assert.equal(others.length, 3);
        for (const other of others) {
            assert.equal(other.status, 'OK', `${other.stage} must not be blamed when ${stage} is slow`);
            assert.equal(other.firing, false);
        }
    }

    const baseline = simulateStageScenario({ pumpedStage: null });
    assert.equal(baseline.alertEvaluation.firingAlerts.length, 0);
    assert.ok(baseline.alertEvaluation.results.every((r) => r.status === 'OK'));
});

test('TC-96 display is observational and linked to runbook without creating a 5th alert rule', () => {
    assert.equal(SLO_CATALOG.stages.length, 5);
    assert.equal(SLO_CATALOG.stageAlertRules.length, 4);
    assert.deepEqual(SLO_CATALOG.stageAlertRules.map((r) => r.stage), ['admission', 'queue', 'execute', 'finalize']);
    const display = SLO_CATALOG.stages.find((s) => s.name === 'display');
    assert.equal(display.alertRuleId, null);
    assert.equal(display.participatesInAlerting, false);

    const displayPump = simulateStageScenario({ pumpedStage: 'display', delayMs: 900 });
    assert.equal(displayPump.alertEvaluation.firingAlerts.length, 0);
    const displayWindowP95 = percentile95(displayPump.stageWindowsByStage.display[0].samples.map((s) => s.durationMs));
    assert.ok(displayWindowP95 > 800, 'display duration itself is measured in the model even without a 5th alert rule');
});

test('TC-96 metric catalog series count uses explicit formula and stays <= 400', () => {
    const families = SLO_CATALOG.metricFamilies;
    const breakdown = computeMetricSeriesBreakdown(families);
    const manualSum = breakdown.reduce((acc, b) => acc + b.totalSeries, 0);
    const total = computeMetricSeriesCount(families);

    assert.equal(total, manualSum);
    assert.equal(total, 275, `expected exact catalog series total 275, got ${total}`);
    assert.ok(total <= SLO_CATALOG.metricSeriesBudget.maxSeries);
    assert.equal(SLO_CATALOG.metricSeriesBudget.maxSeries, 400);

    const counterToy = { name: 'toy_c', type: 'counter', labels: { a: ['1', '2'], b: ['x', 'y', 'z'] } };
    const histToy = { name: 'toy_h', type: 'histogram', labels: { a: ['1', '2'] }, buckets: [0.1, 0.5, 1, 5] };
    assert.equal(computeMetricSeriesCount([counterToy]), 6);
    assert.equal(computeMetricSeriesCount([histToy]), 2 * (4 + 3));
    assert.equal(computeMetricSeriesCount([histToy], { includeHistogramSumCount: false }), 2 * (4 + 1));
    assert.equal(computeMetricSeriesCount([{ name: 'g', type: 'gauge', labels: {} }]), 1);
});

test('TC-96 catalog label enums match real Node allowlists and routes are fixed allowlist templates', () => {
    const judgeText = readRepo('apps/api/src/platform/observability/judge-metrics.ts');
    const routingText = readRepo('apps/api/src/platform/observability/routing.ts');

    assert.ok(judgeText.includes("JUDGE_PHASES: readonly string[] = Object.freeze(['compile', 'run', 'check', 'total'])"));
    assert.ok(judgeText.includes("CLEANUP_UNCONFIRMED: 'codenavi_judge_cleanup_unconfirmed'"));
    assert.ok(judgeText.includes('including its projection read'), 'LEADERBOARD_UPDATE help already mentions projection read');
    assert.ok(judgeText.includes('return typeof value === \'string\' && allowed.includes(value) ? value : OTHER_LABEL;'));

    const codeRuntimes = ['cpp', 'python', 'java', 'javascript', 'postgresql', 'mysql', 'sysdesign_sim'];
    for (const r of codeRuntimes) assert.ok(judgeText.includes(`'${r}'`));
    assert.ok(!SLO_CATALOG.labelEnums.runtime.includes('c'), "runtime 'c' stays excluded (C17 deferred)");
    assert.deepEqual(
        SLO_CATALOG.labelEnums.runtime.filter((r) => r !== 'other'),
        codeRuntimes,
    );
    assert.deepEqual(
        SLO_CATALOG.labelEnums.mode.filter((m) => m !== 'other'),
        ['stdin_stdout', 'function', 'class_sequence', 'sql_query', 'system_design', 'design_pattern'],
    );

    for (const route of SLO_CATALOG.labelEnums.route.filter((r) => r !== 'other')) {
        assert.ok(routingText.includes(`'${route}'`), `route ${route} must exist in routing.ts allowlist`);
        assert.ok(!route.includes('..') && !/\d{6,}/.test(route));
    }
    assert.ok(SLO_CATALOG.labelEnums.route.includes('/codenavi/api/v1/game/weekly'));
});

test('TC-96 recording 10,000 hostile metric samples creates no new series and leaks no label keys or values', () => {
    const registry = createMetricRegistry(SLO_CATALOG);
    const familyNames = SLO_CATALOG.metricFamilies.map((f) => f.name);
    const jwt = makeJwt('METRIC_JWT_SENTINEL_9c2e');
    let sizeAt2000 = null;

    for (let i = 0; i < 10000; i += 1) {
        const familyName = familyNames[i % familyNames.length];
        const hostilePayload = i % 3 === 0 ? `user_${i}_SECRET_${jwt}` : i % 3 === 1 ? `SELECT secret_col FROM users WHERE id=${i}` : `def f${i}(): pass`;
        const labels = {
            userId: `user_${i}`,
            submissionId: `sub_${i}`,
            accountId: `acc_${i}`,
            learnerId: `learner_${i}`,
            [hostilePayload.slice(0, 20)]: `val_${i}`,
            mode: hostilePayload,
            runtime: hostilePayload,
            route: hostilePayload,
            verdict: hostilePayload,
            stage: STAGES[i % STAGES.length],
            errorClass: ERROR_CLASSES[i % ERROR_CLASSES.length],
            hotQueryId: SLO_CATALOG.labelEnums.hotQueryId[i % 9],
            ioOp: SLO_CATALOG.labelEnums.ioOp[i % 3],
            pool: SLO_CATALOG.labelEnums.pool[i % 2],
            state: SLO_CATALOG.labelEnums.state[i % 3],
            relationClass: SLO_CATALOG.labelEnums.relationClass[i % 2],
            target: SLO_CATALOG.labelEnums.target[i % 2],
        };
        recordMetricSample(registry, familyName, labels, (i % 500) / 10);
        if (i === 1999) sizeAt2000 = registry.series.size;
    }

    assert.ok(registry.series.size > 0);
    assert.ok(registry.series.size <= 400);
    assert.equal(registry.series.size, sizeAt2000, 'series count must plateau after enum space is reached');
    assert.equal(registry.recordCount + registry.rejectedCount, 10000);

    for (const entry of registry.series.values()) {
        const labelJson = JSON.stringify(entry.labels);
        for (const forbiddenKey of ['userId', 'submissionId', 'accountId', 'learnerId']) {
            assert.equal(forbiddenKey in entry.labels, false);
        }
        for (const secret of ['eyJ', 'METRIC_JWT_SENTINEL_9c2e', 'SELECT secret_col', 'def f', 'user_']) {
            assert.ok(!entry.familyName.concat(labelJson).includes(secret), `series key/labels must not contain ${secret}`);
        }
    }

    const before = registry.series.size;
    assert.equal(recordMetricSample(registry, 'nonexistent_family', {}, 1).reasonCode, 'UNKNOWN_METRIC_FAMILY');
    assert.equal(recordMetricSample(registry, familyNames[0], {}, Number.NaN).reasonCode, 'INVALID_SAMPLE_VALUE');
    // Label with no 'other' fallback (hotQueryId) rejects non-enum strings without creating a series.
    assert.equal(recordMetricSample(registry, 'codenavi_pg_stat_statements_mean_exec_seconds', { hotQueryId: hostileValue() }, 1).reasonCode, 'LABEL_VALUE_NOT_ALLOWED');
    assert.equal(registry.series.size, before);
});

function hostileValue() {
    return 'eyJhbGciOiJIUzI1NiJ9.e30.sig-and-source-code';
}

test('TC-96 scrubLogRecord redacts sensitive keys case-insensitively and preserves reasonCode/errorCode/verdict', () => {
    const event = {
        password: 'p', TOKEN: 't', AccessToken: 'at', refreshToken: 'rt', idToken: 'it',
        Authorization: 'Bearer abcdefghijk', cookie: 'c=1', 'Set-Cookie': 's=1', secret: 's', apiKey: 'k',
        sessionToken: 'st', privateKey: 'pk', source: 'code-here', sourceCode: 'def x(): return 1',
        sqlQuery: 'SELECT * FROM users WHERE password = 1', codeSnippet: 'const x = 1;',
        code: '#include <iostream>\nint main() { return 0; }',
        reasonCode: 'WORKER_FAILURE',
        errorCode: 'SQL_QUERY_TIMEOUT',
        verdict: 'TLE',
        shortCodeCheck: { code: 'RATE_LIMITED' },
        nested: [{ Token: 'deep-token' }],
    };
    const scrubbed = scrubLogRecord(event);
    const json = JSON.stringify(scrubbed);
    for (const key of ['password', 'TOKEN', 'AccessToken', 'refreshToken', 'idToken', 'Authorization', 'cookie', 'Set-Cookie', 'secret', 'apiKey', 'sessionToken', 'privateKey', 'source', 'sourceCode', 'sqlQuery', 'codeSnippet', 'code']) {
        assert.equal(scrubbed[key], '[REDACTED]', `key ${key} must be redacted`);
    }
    assert.equal(scrubbed.nested[0].Token, '[REDACTED]');
    assert.equal(scrubbed.shortCodeCheck.code, 'RATE_LIMITED');
    assert.equal(scrubbed.reasonCode, 'WORKER_FAILURE');
    assert.equal(scrubbed.errorCode, 'SQL_QUERY_TIMEOUT');
    assert.equal(scrubbed.verdict, 'TLE');
    assert.ok(!json.includes('deep-token'));
    assert.ok(!json.includes('SELECT * FROM users'));
});

test('TC-96 log scrubbing removes all code (4 languages + SQL), JWT and email sentinels and keeps correlation fields', () => {
    const jwt = makeJwt();
    const email = 'hocvien.sentinel@example.edu.vn';
    const bearer = 'Bearer live_sentinel_token_7f3a9b_abcdef';
    const snippets = {
        python: `def solve(x):\n    secret = "SECRET_SENTINEL_PY_7f3a9b"\n    return x + 1`,
        javascript: `function solve(x) {\n  const token = "SECRET_SENTINEL_JS_7f3a9b";\n  return x + 1;\n}`,
        java: `public class Main {\n  public static void main(String[] args) {\n    String secret = "SECRET_SENTINEL_JAVA_7f3a9b";\n  }\n}`,
        cpp: `#include <iostream>\nint main() {\n  const char* secret = "SECRET_SENTINEL_CPP_7f3a9b";\n  return 0;\n}`,
        sql: `SELECT id, source_code, secret_note FROM submission_records WHERE note = 'SECRET_SENTINEL_SQL_7f3a9b' AND status = 'QUEUED' ORDER BY id DESC`,
    };

    for (const [lang, snippet] of Object.entries(snippets)) {
        const event = {
            message: `Judge pipeline failure for ${lang}: ${snippet} (end of snippet)`,
            stderr: `${snippet}\n${jwt}`,
            detail: `context: token = "SECRET_SENTINEL_7f3a9b"; email=${email}; auth=${bearer}; sql=${snippets.sql}`,
            code: snippet,
            sourceCode: snippet,
            meta: {
                inner: [
                    { detail: `wrapped -> ${snippet} <- tail` },
                    [jwt, `email me at ${email}`, snippet],
                ],
            },
            traceId: W3C_TRACE_ID,
            verdict: 'TLE',
            errorCode: 'SQL_QUERY_TIMEOUT',
            reasonCode: 'WORKER_CLEANUP_UNCONFIRMED',
            stage: 'execute',
            mode: 'stdin_stdout',
            runtime: lang === 'sql' ? 'postgresql' : lang,
        };
        const before = structuredClone(event);
        deepFreeze(event);

        const scrubbed = scrubLogRecord(event);
        assert.notEqual(scrubbed, event);
        assert.deepEqual(event, before, 'input object must never be mutated');

        const out = JSON.stringify(scrubbed);
        assert.ok(!out.includes('SECRET_SENTINEL'), `sentinel leaked for ${lang}: ${out}`);
        assert.ok(!out.includes('7f3a9b'), `sentinel suffix leaked for ${lang}`);
        assert.ok(!out.includes(jwt), 'JWT leaked');
        assert.ok(!out.includes(jwt.split('.')[1]), 'JWT payload segment leaked');
        assert.ok(!out.includes(email), 'email leaked');
        assert.ok(!out.includes('live_sentinel_token'), 'bearer token leaked');
        assert.ok(out.includes('[REDACTED]'), 'redaction marker must be present');

        assert.equal(scrubbed.traceId, W3C_TRACE_ID);
        assert.equal(scrubbed.verdict, 'TLE');
        assert.equal(scrubbed.errorCode, 'SQL_QUERY_TIMEOUT');
        assert.equal(scrubbed.reasonCode, 'WORKER_CLEANUP_UNCONFIRMED');
        assert.equal(scrubbed.stage, 'execute');
        assert.equal(scrubbed.mode, 'stdin_stdout');
        assert.equal(scrubbed.runtime, lang === 'sql' ? 'postgresql' : lang);
    }

    // Arrow-function JS block redaction and circular reference safety.
    const arrow = 'const solve = (x) => { const k = "SECRET_SENTINEL_ARROW_7f3a9b"; return k; };';
    assert.ok(!redactText(`before ${arrow} after`).includes('7f3a9b'));
    const circular = { traceId: W3C_TRACE_ID, errorCode: 'SQL_QUERY_TIMEOUT' };
    circular.self = circular;
    const scrubbedCircular = scrubLogRecord(circular);
    assert.equal(scrubbedCircular.self, '[CIRCULAR]');
    assert.equal(scrubbedCircular.errorCode, 'SQL_QUERY_TIMEOUT');
});

test('TC-96 redactText negative cases avoid masking short SQL identifiers or non-code prose', () => {
    assert.equal(redactText('SELECT a FROM t'), 'SELECT a FROM t');
    assert.equal(redactText('Hàm def main() chưa có dấu hai chấm nên chỉ là văn bản mô tả'), 'Hàm def main() chưa có dấu hai chấm nên chỉ là văn bản mô tả');
    assert.equal(redactText('Mô tả lỗi: public class chứa chữ nhưng không có ngoặc mở'), 'Mô tả lỗi: public class chứa chữ nhưng không có ngoặc mở');
    assert.equal(redactText('SQL_QUERY_TIMEOUT'), 'SQL_QUERY_TIMEOUT');
    assert.equal(redactText('TLE'), 'TLE');
});

test('TC-96 real logger.ts and metrics.ts audit: what Node already redacts vs what TC-96 adds', () => {
    const loggerText = readRepo('apps/api/src/platform/observability/logger.ts');
    const metricsText = readRepo('apps/api/src/platform/observability/metrics.ts');

    // Present in real Node logger.ts: recursive secret keys, Bearer, mongo/smtp URIs, key=value secrets, circular guard, depth & length caps.
    for (const needle of ['SENSITIVE_KEY_PATTERN', 'Bearer', 'mongodb', 'MAX_REDACT_DEPTH', 'MAX_STRING_LEN', '[CIRCULAR]', 'SAFE_METRIC_CODE']) {
        assert.ok(loggerText.includes(needle), `logger.ts should contain ${needle}`);
    }
    // Gaps in real Node logger.ts covered only by TC-96 model scrubber: bare JWT, email, learner source code keys/blocks.
    assert.equal(loggerText.includes('eyJ'), false, 'logger.ts has no standalone JWT regex');
    assert.equal(loggerText.includes('sourceCode'), false, 'logger.ts does not mask sourceCode key');

    // metrics.ts registry cap is per metric family (2000), not a global <=400 budget; PG/Hikari/projection metrics absent in Node metrics.ts.
    assert.ok(metricsText.includes('MAX_SERIES_PER_METRIC = 2000'));
    for (const absent of ['projection_lag_seconds', 'outbox_lag_seconds', 'pg_stat_statements', 'datfrozenxid', 'hikari']) {
        assert.ok(!metricsText.toLowerCase().includes(absent.toLowerCase()), `metrics.ts unexpectedly has ${absent}`);
    }
});

test('TC-96 catalog PG 17 HA / HikariCP / outbox metric & alert coverage and wraparound threshold boundary', () => {
    const names = SLO_CATALOG.metricFamilies.map((f) => f.name);
    for (const required of [
        'codenavi_pg_stat_statements_mean_exec_seconds',
        'codenavi_pg_stat_statements_calls_total',
        'codenavi_pg_stat_io_latency_seconds',
        'codenavi_pg_datfrozenxid_age',
        'codenavi_patroni_sync_replication_lag_seconds',
        'codenavi_pg_synchronous_commit_wait_seconds',
        'codenavi_hikari_connections',
        'codenavi_hikari_connection_timeout_total',
        'codenavi_pg_dead_tuples',
        'codenavi_pg_dead_tuple_ratio',
        'codenavi_pg_autovacuum_lag_seconds',
        'codenavi_outbox_lag_seconds',
    ]) {
        assert.ok(names.includes(required), `missing family ${required}`);
    }

    for (const rule of SLO_CATALOG.infraAlertRules) {
        assert.ok(rule.ownerRole && rule.runbookAction && (rule.metric || rule.sourceMetric));
    }
    const sourceText = JSON.stringify(SLO_CATALOG.metricFamilies.map((f) => f.sourceMetric ?? ''));
    for (const marker of ['pg_stat_statements', 'pg_stat_io', 'datfrozenxid', 'Patroni', 'synchronous_commit', 'HikariCP', 'n_dead_tup', 'last_autovacuum', 'outbox_events']) {
        assert.ok(sourceText.includes(marker), `source metric mapping must cite ${marker}`);
    }

    const atBoundary = evaluateFrozenXidAge(500_000_000);
    assert.equal(atBoundary.alert, false);
    assert.equal(atBoundary.status, 'OK');
    const aboveBoundary = evaluateFrozenXidAge(500_000_001);
    assert.equal(aboveBoundary.alert, true);
    assert.equal(aboveBoundary.status, 'FIRING');
    assert.equal(aboveBoundary.ownerRole, 'dba-owner');
    assert.throws(() => evaluateFrozenXidAge(Number.NaN), RangeError);
});

test('TC-96 all stage alert rules bind 5-minute windows, 100-sample minimum and explicit threshold status', () => {
    for (const rule of SLO_CATALOG.stageAlertRules) {
        assert.equal(rule.windowMs, 300000);
        assert.equal(rule.consecutiveWindows, 2);
        assert.equal(rule.minSamplesPerWindow, 100);
        assert.ok(['proposed', 'proposed-o1'].includes(rule.thresholdStatus));
        assert.ok(rule.thresholdBasis.length > 20);
    }
    assert.ok(SLO_CATALOG.notRunScope.some((s) => s.includes('Alertmanager')));
    assert.ok(SLO_CATALOG.notRunScope.some((s) => s.includes('Grafana')));
});
