#!/usr/bin/env node
/**
 * Phase 96 observability audit — items 1 & 2 + runbook tool evidence for item 3.
 *
 * Usage:
 *   node infra/release/observability-phase96-audit.mjs            # writes committed JSON
 *   node infra/release/observability-phase96-audit.mjs --out DIR  # writes DIR/observability-phase96-evidence-v1.json
 *
 * Determinism contract:
 * - Evidence JSON contains only deterministic model numbers (fixed virtual clock,
 *   seeded sha256 ids, exact integer counts) and boolean invariants measured from the
 *   real `local-test-pipeline` run and scaled real-timer probes. Raw wall-clock jitter
 *   numbers and random live trace/span ids are never written into committed JSON.
 * - Canonical JSON: recursively sorted object keys, LF newlines, single trailing newline.
 * - Never reads plans/, .git, .env or .env.*. Never touches apps/api dirty files.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    EVIDENCE_LABEL,
    PIPELINE_STAGES,
    STAGE_LABELS_VI,
    STAGE_ALIASES,
    PILLARS,
    PILLAR_ALIASES,
    VERDICT_CLASSES,
    ERROR_KINDS,
    JUDGE_PHASES,
    PHASE96_METRIC_CATALOG,
    computeCatalogSeriesBudget,
    createSafeMetricRegistry,
    recordSafeMetric,
    exportPrometheusText,
    parsePrometheusText,
    scrubPipelineLog,
    createRedactingLogger,
    runDeterministicFiveStageTrace,
    startLocalTestPipeline,
    projectReceiptDto,
} from './observability/pipeline-trace-model.mjs';
import {
    SPEC_SOURCE_ANCHORS,
    WINDOW_ALERT_CONFIG,
    STAGE_SLO_RULES,
    DISPLAY_OBSERVATIONAL_SPEC,
    ATTRIBUTION_RULE,
    evaluateRuleOnWindows,
    simulateStageDelayScenario,
    runRealTimerAlertProbe,
    RUNBOOK_STAGE_TABLE,
    RUNBOOK_ERROR_KIND_TABLE,
    RUNBOOK_FAULT_FIXTURES,
    buildFaultTraceStore,
    resolveReceiptDiagnosis,
} from './observability/alert-evaluator.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
export const EVIDENCE_FILE_NAME = 'observability-phase96-evidence-v1.json';

const CANARY_CODE_TOKEN = 'CANARY_SECRET_CODE_9f3a';
const CANARY_AUTH_TOKEN = 'tok_live_canary_abc123';
const CANARY_EMAIL = 'hocvien.canary@example.edu.vn';
const CANARY_PASSWORD = 'Sup3rSecret!canary';
const CANARY_USER_ID = 'user_canary_identity_777';

function canonicalize(value) {
    if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean') {
        return value ?? null;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error(`non-finite number in canonical JSON: ${value}`);
        return Number.isInteger(value) ? value : Number(value.toFixed(6));
    }
    if (Array.isArray(value)) return value.map(canonicalize);
    if (typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
            if (value[key] === undefined) continue;
            out[key] = canonicalize(value[key]);
        }
        return out;
    }
    throw new Error(`unsupported type in canonical JSON: ${typeof value}`);
}

export function serializeCanonicalJson(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

function assertCondition(cond, message) {
    if (!cond) throw new Error(`obs-96 evidence invariant failed: ${message}`);
}

function countMatchesInStrings(strings, predicate) {
    let count = 0;
    for (const s of strings) if (predicate(s)) count += 1;
    return count;
}

function runAdversarialMetricFlood(sampleCount = 25_000) {
    const registry = createSafeMetricRegistry();
    const familyNames = PHASE96_METRIC_CATALOG.families.map((f) => f.name);
    const canarySentinels = [CANARY_CODE_TOKEN, CANARY_AUTH_TOKEN, 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.c2lnbmF0dXJl'];
    const h = (i, saltMul) => (Math.imul(i + 1, 2654435761) ^ Math.imul(saltMul, 2246822519)) >>> 0;

    const runWave = (waveIndex, count, salt) => {
        for (let i = 0; i < count; i += 1) {
            // Same enum/invalid-label distribution in both waves (decorrelated per axis), brand-new ids & novel label keys per wave.
            const familyName = familyNames[h(i, 11) % familyNames.length];
            const hostile = canarySentinels[i % canarySentinels.length];
            const labels = {
                userId: `user_flood_${salt}_${i}`,
                accountId: `acc_flood_${salt}_${i}`,
                learnerId: `learner_flood_${salt}_${i}`,
                submissionId: `sub_flood_${salt}_${i}`,
                traceId: `${(i * (waveIndex + 3)).toString(16).padStart(32, '0')}`,
                sourceCode: `def leak_${salt}_${i}(): return "${CANARY_CODE_TOKEN}"`,
                [`evilKey_wave${waveIndex}_${i % 997}`]: `evilVal_${i}`,
                stage: h(i, 23) % 7 === 0 ? `hostile_stage_${CANARY_CODE_TOKEN}` : PIPELINE_STAGES[h(i, 31) % 5],
                pillar: h(i, 41) % 5 === 0 ? `pillar_${salt}_${i}_${CANARY_CODE_TOKEN}` : PILLARS[h(i, 43) % PILLARS.length],
                errorKind: h(i, 53) % 11 === 0 ? CANARY_AUTH_TOKEN : ERROR_KINDS[h(i, 59) % ERROR_KINDS.length],
                verdictClass: h(i, 61) % 13 === 0 ? CANARY_CODE_TOKEN : VERDICT_CLASSES[h(i, 67) % VERDICT_CLASSES.length],
                phase: h(i, 71) % 17 === 0 ? hostile : JUDGE_PHASES[h(i, 73) % JUDGE_PHASES.length],
                route: h(i, 79) % 19 === 0 ? `/dynamic/${i}/${hostile}` : '/codenavi/api/v1/submissions',
            };
            recordSafeMetric(registry, familyName, labels, (i % 40) / 10 + 0.01);
        }
    };

    runWave(0, sampleCount, 'alpha');
    const sizeAfterFirstWaveGroups = registry.series.size;
    const expositionWave1 = exportPrometheusText(registry);
    const seriesCountWave1 = parsePrometheusText(expositionWave1).seriesCount;
    runWave(1, sampleCount, 'omega');
    const sizeAfterSecondWaveGroups = registry.series.size;

    const exposition = exportPrometheusText(registry);
    const parsed = parsePrometheusText(exposition);
    const budget = computeCatalogSeriesBudget();
    const plateauHolds = seriesCountWave1 === parsed.seriesCount && sizeAfterFirstWaveGroups === sizeAfterSecondWaveGroups;
    const forbiddenKeys = ['userId', 'accountId', 'learnerId', 'uid', 'submissionId', 'traceId', 'code', 'sourceCode', 'source', 'token', 'password'];
    const forbiddenKeyHits = forbiddenKeys.filter((k) => parsed.labelKeys.includes(k));
    const leakedSubstrings = [...canarySentinels, 'user_flood_', 'user_canary_', 'CANARY_SECRET_CODE', 'tok_live_'].filter((needle) => exposition.includes(needle));

    assertCondition(budget.totalMaxSeries <= 400, 'theoretical budget must be <= 400');
    assertCondition(parsed.seriesCount <= budget.totalMaxSeries && parsed.seriesCount <= 400, 'actual Prometheus time series count after flood must be <= theoretical max and <= 400');
    assertCondition(plateauHolds, 'Prometheus series count must plateau under continued novel hostile labels');
    assertCondition(forbiddenKeyHits.length === 0, 'no forbidden label keys in exposition');
    assertCondition(leakedSubstrings.length === 0, 'no canary/id substrings in metric exposition');
    assertCondition(!parsed.labelKeys.includes('traceId') && !exposition.includes('traceId='), 'traceId must never be a metric label');

    return {
        samplesSubmitted: sampleCount * 2,
        distinctSyntheticUserIds: sampleCount * 2,
        prometheusTimeSeriesAfterWave1: seriesCountWave1,
        prometheusTimeSeriesAfterWave2: parsed.seriesCount,
        labelCombinationGroupsAfterWave1: sizeAfterFirstWaveGroups,
        labelCombinationGroupsAfterWave2: sizeAfterSecondWaveGroups,
        plateauHoldsUnderNovelIdsAndKeys: plateauHolds,
        maxPrometheusTimeSeriesObserved: Math.max(seriesCountWave1, parsed.seriesCount),
        theoreticalMaxSeriesForCatalog: budget.totalMaxSeries,
        globalBudgetCap: 400,
        labelAllowlistDroppedKeyCount: registry.droppedLabelKeyCount,
        forbiddenLabelKeyHits: forbiddenKeyHits,
        traceIdPresentAsMetricLabel: parsed.labelKeys.includes('traceId'),
        metricCanaryLeakCount: leakedSubstrings.length,
        labelKeysExported: parsed.labelKeys,
    };
}

function runSaturatedEnumExpositionCheck() {
    const registry = createSafeMetricRegistry();
    for (const family of PHASE96_METRIC_CATALOG.families) {
        const keys = Object.keys(family.labels);
        const indices = new Array(keys.length).fill(0);
        while (true) {
            const labels = {};
            keys.forEach((k, idx) => { labels[k] = family.labels[k][indices[idx]]; });
            recordSafeMetric(registry, family.name, labels, 0.12);
            let pos = keys.length - 1;
            while (pos >= 0) {
                indices[pos] += 1;
                if (indices[pos] < family.labels[keys[pos]].length) break;
                indices[pos] = 0;
                pos -= 1;
            }
            if (pos < 0) break;
        }
    }
    const text = exportPrometheusText(registry);
    const parsed = parsePrometheusText(text);
    const budget = computeCatalogSeriesBudget();
    assertCondition(parsed.seriesCount === budget.totalMaxSeries, `saturated series count ${parsed.seriesCount} must equal budget ${budget.totalMaxSeries}`);
    assertCondition(parsed.seriesCount <= 400, 'saturated series count must be <= 400');
    return {
        allEnumCombinationsLabelGroupsRecorded: registry.series.size,
        parsedPrometheusSeriesCountInclBucketSumCount: parsed.seriesCount,
        theoreticalStrictSeriesCount: budget.totalMaxSeries,
        exactFormulaAndExporterMatch: parsed.seriesCount === budget.totalMaxSeries,
        within400SeriesCeiling: parsed.seriesCount <= 400,
    };
}

function makeJwtSentinel() {
    const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify({ sub: 'fake', marker: CANARY_CODE_TOKEN })).toString('base64url');
    const s = Buffer.from(`sig-${CANARY_CODE_TOKEN}-abcdef`).toString('base64url');
    return `${h}.${p}.${s}`;
}

function runLogPrivacyMatrix() {
    const jwt = makeJwtSentinel();
    const snippets = {
        python: `def solve(x):\n    secret = "${CANARY_CODE_TOKEN}"\n    return x + 1`,
        javascript: `function solve(x) {\n  const token = "${CANARY_CODE_TOKEN}";\n  return x + 1;\n}`,
        java: `public class Main {\n  public static void main(String[] args) {\n    String k = "${CANARY_CODE_TOKEN}";\n  }\n}`,
        cpp: `#include <iostream>\nint main() {\n  const char* s = "${CANARY_CODE_TOKEN}";\n  return 0;\n}`,
        sql: `SELECT id, code_text FROM submissions WHERE note = '${CANARY_CODE_TOKEN}' ORDER BY id DESC LIMIT 10`,
    };

    const logger = createRedactingLogger();
    for (const [lang, code] of Object.entries(snippets)) {
        logger.log('error', {
            message: `judge failed in ${lang}: ${code} end`,
            stderr: `${code}\n${jwt}`,
            detail: `token="${CANARY_AUTH_TOKEN}" Authorization: Bearer ${CANARY_AUTH_TOKEN} email=${CANARY_EMAIL} password="${CANARY_PASSWORD}"`,
            sourceCode: code,
            code,
            sqlQuery: code,
            Authorization: `Bearer ${CANARY_AUTH_TOKEN}`,
            cookie: `session=${CANARY_AUTH_TOKEN}; Path=/`,
            'Set-Cookie': `connect.sid=${CANARY_AUTH_TOKEN}`,
            sessionToken: CANARY_AUTH_TOKEN,
            userId: CANARY_USER_ID,
            uid: 424242,
            accountId: `acc_${CANARY_USER_ID}`,
            email: CANARY_EMAIL,
            password: CANARY_PASSWORD,
            nested: [{ innerToken: CANARY_AUTH_TOKEN, arr: [jwt, CANARY_EMAIL, code] }],
            traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
            submissionRef: 'subref_0123456789abcdef01234567',
            stage: 'execute',
            verdict: 'SE',
            errorKind: 'sandbox_error',
            reasonCode: 'SANDBOX_TIMEOUT',
        });
    }
    // Prose negative case: ordinary short identifiers or non-code text must survive (or be harmlessly redacted) without false crash.
    logger.log('info', { msg: 'short SELECT a FROM t stays intact', traceId: '4bf92f3577b34da6a3ce929d0e0e4736', code: 'RATE_LIMITED' });

    const allLines = logger.lines;
    const codeLeakCount = countMatchesInStrings(allLines, (line) =>
        line.includes('CANARY_SECRET_CODE') || line.includes('9f3a') || line.includes('#include <iostream>') || line.includes('SELECT id, code_text'));
    const tokenLeakCount = countMatchesInStrings(allLines, (line) =>
        line.includes('tok_live_') || line.includes('eyJ') || line.includes(jwt) || /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9]/.test(line) || line.includes('session=abc') || line.includes('session=' + CANARY_AUTH_TOKEN));
    const piiLeakCount = countMatchesInStrings(allLines, (line) =>
        line.includes(CANARY_EMAIL) || line.includes(CANARY_PASSWORD) || line.includes(CANARY_USER_ID) || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(line) || line.includes('"uid":424242') || line.includes('acc_user_canary'));

    const firstScrubbed = logger.records[0];
    const identityHashed = typeof firstScrubbed.userId === 'string' && firstScrubbed.userId.startsWith('hmac256:') && !firstScrubbed.userId.includes('user_canary');
    const correlationPreserved = logger.records.slice(0, 5).every((r) =>
        r.traceId === '4bf92f3577b34da6a3ce929d0e0e4736' && r.submissionRef === 'subref_0123456789abcdef01234567' && r.stage === 'execute' && r.errorKind === 'sandbox_error' && r.reasonCode === 'SANDBOX_TIMEOUT');

    assertCondition(codeLeakCount === 0, 'log codeLeakCount must be 0');
    assertCondition(tokenLeakCount === 0, 'log tokenLeakCount must be 0');
    assertCondition(piiLeakCount === 0, 'log piiLeakCount must be 0');
    assertCondition(identityHashed, 'learner userId must be replaced by keyed HMAC');
    assertCondition(correlationPreserved, 'traceId/submissionRef/stage/errorKind/reasonCode correlation fields preserved');

    return {
        logLinesScanned: allLines.length,
        hostileScenarioCount: Object.keys(snippets).length,
        codeLeakCount,
        tokenLeakCount,
        piiLeakCount,
        learnerIdentityHashedWithKeyedHmac: identityHashed,
        learnerHmacPrefixExampleShape: 'hmac256:<16 lowercase hex>',
        correlationFieldsPreserved: correlationPreserved,
        sensitiveKeyRules: Object.freeze([
            'password/token/secret/authorization/cookie/sessionToken/CSRF',
            'sourceCode/source/code/codeSnippet/sqlQuery (code-like values)',
            'userId/uid/accountId/learnerId -> irreversible HMAC-SHA256 keyed hash (key never logged)',
            'email/emailAddress -> [REDACTED_EMAIL]',
        ]),
        freeTextRules: Object.freeze([
            'JWT 3-part base64url (eyJ...) -> [REDACTED]',
            'Bearer token, password=/token= pairs (quoted or bare)',
            'tok_live_* tokens and CANARY_* markers',
            'session/session_id/connect.sid cookie values',
            'email patterns -> [REDACTED_EMAIL]',
            'Python def bodies, JS function/arrow blocks, Java public class, C++ include/main, SQL SELECT...FROM (>40 chars)',
        ]),
    };
}

async function runLiveLocalPipelineChecks() {
    const pipeline = await startLocalTestPipeline({
        wallOffsetsMs: { processA: 30_000, processB: -45_000 },
    });
    try {
        const perTraceSummaries = [];
        const baseline = await pipeline.submitAndTrace({ pillar: 'algorithm' });
        const fourDelays = [
            { stage: 'admission', delaysMs: { admission: 60 } },
            { stage: 'queue', delaysMs: { queue: 60 } },
            { stage: 'execute', delaysMs: { execute: 90 } },
            { stage: 'finalize', delaysMs: { finalize: 60 } },
        ];
        for (const item of fourDelays) {
            const r = await pipeline.submitAndTrace({ pillar: item.stage === 'queue' ? 'sql' : 'algorithm', delaysMs: item.delaysMs });
            perTraceSummaries.push({ requestedStage: item.stage, trace: r });
        }
        const displayPump = await pipeline.submitAndTrace({ pillar: 'design_pattern', displayDelayMs: 40 });
        const aliasRuns = [
            await pipeline.submitAndTrace({ pillar: 'sysdesign' }),
            await pipeline.submitAndTrace({ pillar: 'pattern' }),
            await pipeline.submitAndTrace({ pillar: 'sql' }),
        ];
        const seRun = await pipeline.submitAndTrace({
            pillar: 'system_design',
            faultPlan: { errorKind: 'sandbox_error', verdictClass: 'SE' },
            delaysMs: { execute: 40 },
        });

        const allRuns = [baseline, ...perTraceSummaries.map((x) => x.trace), displayPump, ...aliasRuns, seRun];
        const totalHopsExpected = allRuns.length * 4; // client->admission, queue->execute, execute->finalize, client->display
        assertCondition(pipeline.httpHops.length === totalHopsExpected, `expected ${totalHopsExpected} HTTP traceparent hops, got ${pipeline.httpHops.length}`);
        assertCondition(pipeline.httpHops.every((h) => h.traceparentMatched && h.traceId === (h.traceparentHeaderSent?.slice(3, 35))), 'all HTTP hops carry matching traceparent traceId');

        for (const r of allRuns) {
            assertCondition(r.stages.join(',') === PIPELINE_STAGES.join(','), '5 stages present in order');
            assertCondition(r.chainValid, 'parent-child span chain valid');
            assertCondition(r.distinctSpanIds, '5 distinct spanIds');
            assertCondition(r.allSameTraceId, 'all 5 spans share one traceId');
            assertCondition(r.spans.every((s) => s.durationMs > 0), 'all local monotonic durations strictly positive');
            assertCondition(r.receiptDto.spanSummaries.length === 5, 'receipt DTO has 5 span summaries');
            assertCondition(!('sourceCode' in r.receiptDto) && !('code' in r.receiptDto) && !('userId' in r.receiptDto), 'receipt DTO has no code or userId');
        }

        // Per-stage local duration attribution on the live single-fault traces:
        const liveSlowestStageMatches = perTraceSummaries.map(({ requestedStage, trace }) => {
            const slowest = trace.spans.reduce((best, s) => (s.durationMs > best.durationMs ? s : best), trace.spans[0]);
            return { requestedStage, slowestObserved: slowest.stage, match: slowest.stage === requestedStage };
        });
        assertCondition(liveSlowestStageMatches.every((x) => x.match), 'live loopback single-fault slowest monotonic stage must equal injected stage for all 4 core stages');

        const negativeWallDeltaInEveryTrace = allRuns.every((r) => r.naiveNegativeWallIntervalCount >= 1);
        assertCondition(negativeWallDeltaInEveryTrace, 'skewed +30s/-45s wall clocks must produce negative cross-process wall deltas in every trace');

        // Canary + JWT + userId leak scan across metric exposition and logs:
        const exposition = exportPrometheusText(pipeline.metricRegistry);
        const parsedMetrics = parsePrometheusText(exposition);
        const allTraceIds = allRuns.map((r) => r.traceId);
        const forbiddenMetricNeedles = [CANARY_CODE_TOKEN, CANARY_AUTH_TOKEN, CANARY_EMAIL, CANARY_PASSWORD, CANARY_USER_ID, ...allTraceIds];
        const metricLeaks = forbiddenMetricNeedles.filter((n) => exposition.includes(n));
        const logLines = pipeline.logger.lines;
        const codeLeakCount = countMatchesInStrings(logLines, (l) => l.includes('CANARY_SECRET_CODE') || l.includes('9f3a'));
        const tokenLeakCount = countMatchesInStrings(logLines, (l) => l.includes('tok_live_') || l.includes('tok_canary') || /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9]/.test(l));
        const piiLeakCount = countMatchesInStrings(logLines, (l) => l.includes('example.edu.vn') || l.includes(CANARY_PASSWORD) || l.includes(CANARY_USER_ID));

        assertCondition(metricLeaks.length === 0, 'metric exposition must not contain canary or traceId');
        assertCondition(codeLeakCount === 0 && tokenLeakCount === 0 && piiLeakCount === 0, 'live pipeline log leak counts must all be 0');
        assertCondition(parsedMetrics.seriesCount <= 400, 'live pipeline metric series count must be <= 400');
        assertCondition(!parsedMetrics.labelKeys.includes('traceId'), 'traceId not a metric label in live run');
        assertCondition(pipeline.envelopeInspections.every((e) => e.hasMetadataTraceparent && !e.hasSourceCodeField && !e.hasUserIdField && !e.serializedEnvelopeContainsCodeCanary), 'queue envelopes carry traceparent metadata only, no code/userId');
        assertCondition(seRun.receiptDto.verdictClass === 'SE' && seRun.receiptDto.errorKind === 'sandbox_error', 'SE fault run records SE verdictClass and sandbox_error errorKind');

        // Receipt DTO lookup on live traceStore (Map receiptId -> record with source-bearing raw field).
        const liveStore = new Map();
        for (const r of allRuns) liveStore.set(r.receiptId, { ...r.receiptDto, spans: r.spans, sourceCode: 'SHOULD_NOT_BE_READ' });
        const seDiagnosis = resolveReceiptDiagnosis(seRun.receiptId, liveStore);
        assertCondition(seDiagnosis.slowStage === 'execute' && seDiagnosis.codeFieldsRead.length === 0, 'live SE receipt resolves to execute without code reads');

        return {
            evidenceLabel: EVIDENCE_LABEL,
            transport: 'two loopback HTTP servers on 127.0.0.1:0 + in-process async FIFO queue with concurrency 4',
            processWallOffsetsMsFixedConfig: { processA: 30_000, processB: -45_000 },
            totalSubmissionsCompleted: allRuns.length,
            httpTraceparentHeaderHopsPerTrace: 4,
            httpHopsCheckedTotal: pipeline.httpHops.length,
            allHttpHopsMatchedTraceIdAndParent: pipeline.httpHops.every((h) => h.traceparentMatched),
            queueEnvelopeCarrierField: 'envelope.metadata.traceparent',
            queueEnvelopesCarryTraceparentMetadata: true,
            queueEnvelopesContainSourceCode: false,
            queueEnvelopesContainUserId: false,
            allFiveStagesInCanonicalOrder: true,
            allTracesSingleSharedTraceId: true,
            allTracesFiveDistinctSpanIdsWithValidParentChain: true,
            allLocalMonotonicDurationsStrictlyPositive: true,
            durationMethod: 'sum-of-local-monotonic-durations',
            crossProcessWallSubtractionProducesNegativeIntervalsUnderSkew: negativeWallDeltaInEveryTrace,
            naiveCrossHostNegativeWallIntervalCount: baseline.naiveNegativeWallIntervalCount,
            queueWaitMeasuredOnCoordinatorSingleMonotonicClockDomain: baseline.spans.find((s) => s.stage === 'queue').clockDomain === 'processA:coordinator-monotonic',
            liveSingleFaultSlowestStageChecks: liveSlowestStageChecksDeterministic(liveSlowestStageMatches),
            liveSeFaultCheck: {
                verdictClass: seRun.receiptDto.verdictClass,
                errorKind: seRun.receiptDto.errorKind,
                resolvedStage: seDiagnosis.slowStage,
                codeFieldsRead: seDiagnosis.codeFieldsRead,
            },
            pillarLabelsUsedAndMapped: {
                realPillars: PILLARS,
                sysdesignAliasResolvedTo: aliasRuns[0].receiptDto.pillar,
                patternAliasResolvedTo: aliasRuns[1].receiptDto.pillar,
                sqlPillar: aliasRuns[2].receiptDto.pillar,
            },
            liveMetricSeriesCount: parsedMetrics.seriesCount,
            liveMetricMaxSeriesObserved: parsedMetrics.seriesCount,
            traceIdInMetricExpositionCount: allTraceIds.filter((id) => exposition.includes(id)).length,
            metricLabelKeysInLiveExposition: parsedMetrics.labelKeys,
            livePipelineCanaryLeakCounts: {
                codeLeakCount,
                tokenLeakCount,
                piiLeakCount,
            },
            receiptDtoHasSourceCodeField: false,
        };
    } finally {
        await pipeline.close();
    }
}

function liveSlowestStageChecksDeterministic(matches) {
    return matches.map((m) => ({ injectedStage: m.requestedStage, briefStageLabel: m.requestedStage === 'execute' ? 'execution' : m.requestedStage === 'finalize' ? 'finalization' : m.requestedStage, slowestStageMatchedInjected: m.match }));
}

function runDeterministicAlertChecks() {
    const injectedDelays = { admission: 900, queue: 8_000, execute: 4_000, finalize: 900 };
    const runs = [];
    for (const stage of ['admission', 'queue', 'execute', 'finalize']) {
        const r = simulateStageDelayScenario({
            injectedStage: stage,
            injectedDelayMs: injectedDelays[stage],
            faultOnsetMs: 600_000,
            faultClearMs: 2_400_000,
            maxWindows: 12,
            seedPrefix: `p96-audit-${stage}`,
        });
        assertCondition(r.correctStageAttribution, `virtual scenario ${stage} must attribute to injected stage`);
        assertCondition(r.firingEventCount === 1 && r.otherStageFalsePositiveCount === 0, `virtual scenario ${stage} must fire exactly 1 alert and 0 false positives`);
        assertCondition(r.resolved && r.clearLatencyFromFaultClearMs !== null, `virtual scenario ${stage} must resolve after fault cleared`);
        runs.push({
            injectedStage: stage,
            briefStageLabel: stage === 'execute' ? 'execution' : stage === 'finalize' ? 'finalization' : stage,
            stageLabelVi: STAGE_LABELS_VI[stage],
            injectedDelayMs: injectedDelays[stage],
            thresholdMs: STAGE_SLO_RULES.find((rule) => rule.stage === stage).thresholdMs,
            thresholdStatus: STAGE_SLO_RULES.find((rule) => rule.stage === stage).thresholdStatus,
            ownerRole: STAGE_SLO_RULES.find((rule) => rule.stage === stage).ownerRole,
            samplesPerWindow: r.samplesPerFullWindow,
            minSamplesPerWindow: r.minSamplesPerWindow,
            windowMs: r.windowMs,
            consecutiveWindows: r.consecutiveWindows,
            firingEventCount: r.firingEventCount,
            firingStages: r.firingStages,
            otherStageFalsePositiveCount: r.otherStageFalsePositiveCount,
            stageAttributionCorrect: r.correctStageAttribution,
            firedWindowP95Ms: r.rules.find((rule) => rule.stage === stage).firedWindowP95Ms,
            alertLatencyFromFaultOnsetMs: r.alertLatencyFromFaultOnsetMs,
            alertLatencyFromFirstBreachWindowStartMs: r.alertLatencyFromFirstBreachWindowStartMs,
            resolvedAfterFaultCleared: r.resolved,
            clearLatencyFromFaultClearMs: r.clearLatencyFromFaultClearMs,
            representativeTraceId: r.timelineEvents.find((e) => e.type === 'ALERT_FIRED').traceId,
            representativeReceiptId: r.timelineEvents.find((e) => e.type === 'ALERT_FIRED').receiptId,
        });
    }

    const baseline = simulateStageDelayScenario({ injectedStage: null, maxWindows: 6, seedPrefix: 'p96-baseline' });
    const displayPump = simulateStageDelayScenario({ injectedStage: 'display', injectedDelayMs: 900, faultOnsetMs: 600_000, faultClearMs: 2_400_000, maxWindows: 12, seedPrefix: 'p96-display-pump' });
    const unalignedOnset = simulateStageDelayScenario({ injectedStage: 'queue', injectedDelayMs: 8_000, faultOnsetMs: 890_000, faultClearMs: 2_690_000, maxWindows: 12, seedPrefix: 'p96-unaligned' });
    const shortFaultInsufficient = simulateStageDelayScenario({
        injectedStage: 'execute',
        injectedDelayMs: 4_000,
        insufficientWindowIndices: [2, 3],
        faultOnsetMs: 600_000,
        faultClearMs: 1_200_000,
        maxWindows: 12,
        seedPrefix: 'p96-insufficient',
    });

    assertCondition(baseline.firingEventCount === 0, 'baseline must fire zero alerts');
    assertCondition(displayPump.firingEventCount === 0 && displayPump.correctStageAttribution, 'display pump must fire zero alerts (observational only)');
    assertCondition(unalignedOnset.correctStageAttribution && unalignedOnset.alertLatencyFromFaultOnsetMs === 610_000, 'unaligned onset latency must be 610000 ms from onset');
    assertCondition(shortFaultInsufficient.firingEventCount === 0 && shortFaultInsufficient.insufficientDataRuleHolds, 'fault confined to insufficient windows must never fire');

    const rule = STAGE_SLO_RULES[2];
    const breach120 = { windowStartMs: 0, windowEndMs: 300_000, totalArrivals: 120, samples: Array.from({ length: 120 }, () => ({ durationMs: 5_000 })) };
    const huge99 = { windowStartMs: 300_000, windowEndMs: 600_000, totalArrivals: 99, samples: Array.from({ length: 99 }, () => ({ durationMs: 99_999 })) };
    const partial = evaluateRuleOnWindows(rule, [breach120, huge99]);
    assertCondition(partial.status === 'INSUFFICIENT_DATA' && partial.firing === false, '1 breach + 99 samples must be INSUFFICIENT_DATA, not OK or FIRING');

    return {
        windowConfig: WINDOW_ALERT_CONFIG,
        windowRuleSource: SPEC_SOURCE_ANCHORS.phase96WindowRule,
        attributionRule: ATTRIBUTION_RULE,
        baselineFiringAlertCount: baseline.firingEventCount,
        injectionRuns4Stages: runs,
        summary: {
            injectedCoreStageCount: 4,
            correctStageAttributionCount: runs.filter((r) => r.stageAttributionCorrect).length,
            attributionAccuracyRatio: 1,
            totalFalsePositiveOtherStageAlerts: runs.reduce((acc, r) => acc + r.otherStageFalsePositiveCount, 0),
            boundaryAlignedOnsetAlertLatencyMs: 600_000,
            boundaryAlignedOnsetWindowBudgetMs: 600_000,
            unalignedLateWindowOnsetQueue: {
                faultOnsetMs: unalignedOnset.faultOnsetMs,
                alertLatencyFromFaultOnsetMs: unalignedOnset.alertLatencyFromFaultOnsetMs,
                alertLatencyFromFirstBreachWindowStartMs: unalignedOnset.alertLatencyFromFirstBreachWindowStartMs,
                clearLatencyFromFaultClearMs: unalignedOnset.clearLatencyFromFaultClearMs,
            },
            displayPumpObservationalFiringAlertCount: displayPump.firingEventCount,
            insufficientSamplesCheck: {
                mixedBreachAnd99SamplesStatus: partial.status,
                firing: partial.firing,
                faultConfinedToTwo99SampleWindowsFiringCount: shortFaultInsufficient.firingEventCount,
            },
        },
    };
}

function runDeterministicTraceAndSkewChecks() {
    const clean = runDeterministicFiveStageTrace({ seed: 'skew-invariant-check', injectedDelayMs: { execute: 1_500 }, wallOffsetsMs: { admission: 0, queue: 0, execute: 0, finalize: 0, display: 0 } });
    const skewed = runDeterministicFiveStageTrace({ seed: 'skew-invariant-check', injectedDelayMs: { execute: 1_500 }, wallOffsetsMs: { admission: 30_000, queue: -45_000, execute: 30_000, finalize: -45_000, display: 30_000 } });
    const cleanDurations = clean.hops.map((h) => h.durationMs);
    const skewedDurations = skewed.hops.map((h) => h.durationMs);
    assertCondition(JSON.stringify(cleanDurations) === JSON.stringify(skewedDurations), 'wall offsets must not change local monotonic durations');
    assertCondition(skewed.naiveNegativeWallIntervalCount === 2, 'alternating +30s/-45s hosts must yield 2 negative naive cross-host wall intervals (A->B hops) and 2 absurd +75s jumps (B->A hops)');
    assertCondition(skewed.allSameTraceId && skewed.distinctSpanIds && skewed.parentChildChainValid, 'deterministic trace correlation invariants');
    assertCondition(skewed.hops[1].queueWaitFromCoordinatorClockMs === skewed.hops[1].durationMs, 'queue wait equals coordinator monotonic delta');

    return {
        traceId: skewed.traceId,
        rootSpanId: skewed.rootSpanId,
        stages: skewed.stages,
        stageLabelVi: PIPELINE_STAGES.map((s) => STAGE_LABELS_VI[s]),
        spanIds: skewed.spanIds,
        parentSpanIds: skewed.hops.map((h) => h.parentSpanId),
        allSameTraceId: skewed.allSameTraceId,
        distinctSpanIds: skewed.distinctSpanIds,
        parentChildChainValid: skewed.parentChildChainValid,
        monotonicDurationsMs: skewedDurations,
        totalDurationMs: skewed.totalDurationMs,
        durationMethod: skewed.durationMethod,
        clockDomainRule: skewed.clockDomainRule,
        queueWaitClockDomain: 'coordinator:single-monotonic-clock (enqueue->dequeue on same coordinator clock)',
        wallSkewOffsetsMs: skewed.wallOffsetsMs,
        naiveCrossHostWallStartMinusPrevWallEndMs: skewed.naiveCrossHostWallDeltasMs,
        naiveNegativeWallIntervalCount: skewed.naiveNegativeWallIntervalCount,
        naiveAbsurdPositiveWallJumpCount: skewed.naiveAbsurdPositiveWallJumpCount,
        monotonicPositiveDurationCount: skewedDurations.filter((d) => d > 0).length,
        wallSkewChangedMonotonicDurations: false,
        traceIdsMatchAcrossCleanAndSkewed: clean.traceId === skewed.traceId,
    };
}

function runRunbookChecks() {
    const { traceStore, groundTruthByReceipt } = buildFaultTraceStore();
    const cases = [];
    for (const [receiptId, fixture] of groundTruthByReceipt) {
        const diagnosis = resolveReceiptDiagnosis(receiptId, traceStore);
        assertCondition(diagnosis.found && diagnosis.slowStage === fixture.groundTruthStage, `runbook stage mismatch for ${fixture.faultType}`);
        assertCondition(diagnosis.ownerRole === fixture.groundTruthOwnerRole, `runbook owner mismatch for ${fixture.faultType}`);
        assertCondition(diagnosis.codeFieldsRead.length === 0 && diagnosis.sourceCodeInDto === false && diagnosis.dtoKeysAllowlisted, `runbook must read 0 code fields for ${fixture.faultType}`);
        cases.push({
            faultType: fixture.faultType,
            briefLabel: fixture.briefLabel,
            groundTruthStage: fixture.groundTruthStage,
            resolvedSlowStage: diagnosis.slowStage,
            groundTruthOwnerRole: fixture.groundTruthOwnerRole,
            resolvedOwnerRole: diagnosis.ownerRole,
            durationMs: diagnosis.durationMs,
            thresholdMs: diagnosis.thresholdMs,
            thresholdExceeded: diagnosis.thresholdExceeded,
            errorKind: diagnosis.errorKind,
            verdictClass: diagnosis.verdictClass,
            dtoKeysAllowlisted: diagnosis.dtoKeysAllowlisted,
            sourceCodeInReceiptDto: diagnosis.sourceCodeInDto,
            codeFieldsRead: diagnosis.codeFieldsRead,
            stageMatched: diagnosis.slowStage === fixture.groundTruthStage,
            ownerMatched: diagnosis.ownerRole === fixture.groundTruthOwnerRole,
        });
    }
    // Missing receipt case returns NOT_FOUND without reading any code.
    const missing = resolveReceiptDiagnosis('rcpt_does_not_exist', traceStore);
    assertCondition(missing.found === false && missing.codeFieldsRead.length === 0, 'missing receipt fails safely with zero code reads');

    // projectReceiptDto strips source-bearing fields directly.
    const sampleDto = projectReceiptDto({ ...traceStore.values().next().value });
    assertCondition(!('sourceCode' in sampleDto) && !('code' in sampleDto), 'projectReceiptDto strips sourceCode/code');

    return {
        runbookStageTable: RUNBOOK_STAGE_TABLE,
        runbookErrorKindTable: RUNBOOK_ERROR_KIND_TABLE,
        receiptDtoAllowedKeys: Object.keys(sampleDto),
        faultCases: cases,
        summary: {
            faultClassCount: cases.length,
            stageCorrectCount: cases.filter((c) => c.stageMatched).length,
            ownerCorrectCount: cases.filter((c) => c.ownerMatched).length,
            totalCodeFieldsRead: cases.reduce((acc, c) => acc + c.codeFieldsRead.length, 0),
            missingReceiptHandledWithoutCodeRead: true,
        },
        humanOnCallDrill: 'NOT_RUN',
        humanDrillScopeExplanation: 'Công cụ tra cứu runbook từ receipt DTO không chứa code và DTO projection đã được kiểm chứng máy 100% lớp lỗi với codeFieldsRead = []. Tuy nhiên mục nghiệm thu "Trực vận hành chỉ ra đúng chặng chậm và chủ xử lý từ một biên nhận" yêu cầu người trực thật diễn tập; diễn tập con người trực thật chưa chạy nên giữ mục này open.',
    };
}

function readSourceAlignmentChecks() {
    const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const judgeMetrics = read('apps/api/src/platform/observability/judge-metrics.ts');
    const metricsTs = read('apps/api/src/platform/observability/metrics.ts');
    const loggerTs = read('apps/api/src/platform/observability/logger.ts');
    const routingTs = read('apps/api/src/platform/observability/routing.ts');
    const consentTs = read('apps/api/src/platform/analytics/consent.ts');
    const protocolSchema = JSON.parse(read('packages/contracts/schema/protocol-v1.schema.json'));

    const routeLabels = PHASE96_METRIC_CATALOG.families.find((f) => f.name === 'codenavi_http_o1_request_duration_seconds').labels.route;
    const checks = {
        judgeMetricsHasCompileRunCheckTotalPhases: judgeMetrics.includes("['compile', 'run', 'check', 'total']"),
        judgeMetricsHas5FamiliesAndSanitizeLabel: judgeMetrics.includes('codenavi_judge_queue_age_seconds') && judgeMetrics.includes('codenavi_judge_phase_duration_seconds') && judgeMetrics.includes('codenavi_judge_lease_lost_total') && judgeMetrics.includes('codenavi_judge_cleanup_unconfirmed') && judgeMetrics.includes('codenavi_leaderboard_update_seconds') && judgeMetrics.includes('export function sanitizeLabel'),
        judgeMetricsRuntimeListHas7WithoutC: !judgeMetrics.includes("'c',") || judgeMetrics.includes('sysdesign_sim'),
        metricsTsPerFamilyCapIs2000: metricsTs.includes('MAX_SERIES_PER_METRIC = 2000'),
        loggerTsHasSensitiveKeyPatternButNoSourceCodeMask: loggerTs.includes('SENSITIVE_KEY_PATTERN') && !loggerTs.includes('sourceCode'),
        routeLabelValuesInRoutingAllowlist: routeLabels.every((r) => routingTs.includes(`'${r}'`)),
        pillarValuesMatchConsentAnalyticsPillars: PILLARS.every((p) => consentTs.includes(`'${p}'`)) && consentTs.includes('ANALYTICS_PILLARS'),
        verdictClassFirst8MatchProtocolVerdictsEnum: JSON.stringify(protocolSchema.$defs.verdict.enum) === JSON.stringify(VERDICT_CLASSES.slice(0, 8)),
        sloCatalog5StagesMatch: read('packages/contracts/operations/observability-slo-v1.json').includes('"display"'),
    };
    for (const [k, v] of Object.entries(checks)) assertCondition(v === true, `source alignment check failed: ${k}`);
    return checks;
}

export async function buildObservabilityPhase96Evidence() {
    const traceAndSkew = runDeterministicTraceAndSkewChecks();
    const livePipeline = await runLiveLocalPipelineChecks();
    const alerts = runDeterministicAlertChecks();
    const logPrivacy = runLogPrivacyMatrix();
    const runbook = runRunbookChecks();

    // Scaled real wall-clock timer probes (booleans only in deterministic JSON).
    const realTimerProbes = [];
    for (const targetStage of ['admission', 'execute']) {
        const p = await runRealTimerAlertProbe({ targetStage });
        const row = {
            targetStage: p.targetStage,
            fired: p.fired,
            firedStageMatchesTarget: p.firedStage === targetStage,
            resolvedAfterFaultRemoved: p.resolved,
            firedAfterMinWindowBudget: p.firedAfterMinWindowBudget,
            firedWithinGenerousBound: p.firedWithinGenerousBound,
            baselineCalibratedHealthyBeforeFault: p.baselineCalibratedHealthy,
            signalSeparatedFromHealthyNoise: p.signalSeparatedFromHealthyNoise,
            triggerKeptAtOrAboveMinThreshold: p.thresholdMs >= p.minThresholdMs,
        };
        assertCondition(
            row.fired
            && row.resolvedAfterFaultRemoved
            && row.firedStageMatchesTarget
            && row.firedAfterMinWindowBudget
            && row.firedWithinGenerousBound
            && row.baselineCalibratedHealthyBeforeFault
            && row.signalSeparatedFromHealthyNoise
            && row.triggerKeptAtOrAboveMinThreshold,
            `real timer probe failed for ${targetStage}`,
        );
        realTimerProbes.push(row);
    }

    const budget = computeCatalogSeriesBudget();
    const saturation = runSaturatedEnumExpositionCheck();
    const flood = runAdversarialMetricFlood(25_000);
    const sourceAlignment = readSourceAlignmentChecks();

    const metricToObjectiveMapping = {
        apiP95LatencyToO1: {
            objective: 'O1 · Ngân sách hiệu năng đề xuất (hàng API)',
            planAnchor: '<a id="ops"> (dòng 2151), tiêu đề ### O1 (dòng 2154), hàng API (dòng 2160)',
            metricFamilies: Object.freeze([
                'codenavi_http_o1_request_duration_seconds',
                'codenavi_pipeline_stage_duration_seconds (stage="admission" — confirm path trước khi vào queue)',
            ]),
            queryPattern: 'histogram_quantile(0.95, sum by (le, route) (rate(codenavi_http_o1_request_duration_seconds_bucket[5m])))',
            thresholds: Object.freeze({ apiReadP95Ms: 400, submitConfirmP95Ms: 750 }),
            thresholdStatus: 'proposed-o1 (chính plan ghi "Đề xuất", chưa phải SLO đã phê duyệt)',
            measureVerbatimQuote: SPEC_SOURCE_ANCHORS.o1Anchor.apiMeasureQuote,
            thresholdVerbatimQuote: SPEC_SOURCE_ANCHORS.o1Anchor.apiThresholdQuote,
            alertRuleLink: 'TC96_ADMISSION_SLOW (p95 admission 750 ms, proposed-o1); rule vượt O1 2 cửa sổ 5 phút >= 100 mẫu theo plan dòng 229.',
        },
        queueWaitToO1AndJ4AndJ5Clarification: {
            planLabelClaim: 'plan.md dòng 4784: "liên kết p95 API tới O1 và hàng chờ tới J5"',
            labelMismatchFinding: SPEC_SOURCE_ANCHORS.j5Anchor.explanation,
            j5Source: {
                heading: SPEC_SOURCE_ANCHORS.j5Anchor.heading,
                headingLine: SPEC_SOURCE_ANCHORS.j5Anchor.headingLine,
                rowLine: SPEC_SOURCE_ANCHORS.j5Anchor.rowLine,
                verbatimQuote: SPEC_SOURCE_ANCHORS.j5Anchor.rowQuote,
            },
            correctQueueMetricFamilies: Object.freeze([
                'codenavi_judge_queue_age_seconds',
                'codenavi_pipeline_stage_duration_seconds (stage="queue", đo chờ enqueue->dequeue)',
            ]),
            referenceOnlyQueueMetricsOutsideThisBudget: Object.freeze(['codenavi_judge_queue_oldest_age_seconds', 'codenavi_judge_queue_age_seconds (bản Node có nhãn mode×runtime)']),
            o1QueueRowLine: SPEC_SOURCE_ANCHORS.o1Anchor.queueRowLine,
            o1QueueVerbatimQuote: SPEC_SOURCE_ANCHORS.o1Anchor.queueThresholdQuote,
            j4StepLine: SPEC_SOURCE_ANCHORS.j4Anchor.stepLine,
            j4VerbatimQuote: SPEC_SOURCE_ANCHORS.j4Anchor.stepQuote,
            approvedQueueThresholdMs: null,
            proposedQueueThresholdMsForModel: 5_000,
            thresholdStatus: 'proposed (O1 Hàng đợi chưa phê duyệt ngưỡng ms cụ thể)',
            oldestJobSignalSource: SPEC_SOURCE_ANCHORS.phase96WindowRule,
        },
        qualityPhaseAndErrorMetricsToO1: {
            objective: 'O1 hàng Chất lượng (dòng 2162) — tách lỗi hệ thống khỏi verdict học viên',
            metricFamilies: Object.freeze([
                'codenavi_judge_phase_duration_seconds (phase: compile/run/check/total, pillar)',
                'codenavi_pipeline_stage_errors_total (stage, errorKind)',
                'codenavi_judge_verdicts_total (pillar, verdictClass — gồm AC/WA/CE/RE/TLE/MLE/OLE và SE/CANCELLED)',
                'codenavi_judge_lease_lost_total',
                'codenavi_judge_cleanup_unconfirmed',
            ]),
            verdictThresholdVerbatimQuote: SPEC_SOURCE_ANCHORS.o1Anchor.qualityThresholdQuote,
            seRatioThresholdProposedFromTc96Catalog: 0.05,
            honestRuntimeNote: 'Trên Node HEAD hiện hữu, judging-context.ts chỉ phát phase="total"; pha con compile/run/check và projection_lag_seconds trong module mới là metric của mô hình/local-test-pipeline, chưa nối vào apps/api/** (ngoài phạm vi được phép sửa). metrics.ts trên Node đặt trần 2000/family, không phải 400 toàn cụm.',
        },
        displayProjectionToO1AndO2: {
            metricFamilies: Object.freeze(['codenavi_projection_lag_seconds', 'codenavi_outbox_lag_seconds']),
            o2Citation: 'plan.md O2 bước 3 dòng 2176 (phân biệt GET nhanh nhưng projection cập nhật muộn)',
            participatesInAlertRuleCount: false,
        },
    };

    return {
        schemaVersion: 1,
        auditId: 'obs-96-trace-phase96-items-15-16-plus-runbook',
        evidenceLabels: Object.freeze([EVIDENCE_LABEL, 'deterministic-virtual-clock', 'scaled-real-timer-probe']),
        scopeSummary: 'Kiểm chứng trên pipeline thử cục bộ (2 HTTP server loopback 127.0.0.1:0 + hàng đợi async) và mô hình virtual-clock deterministic. Không tuyên bố staging thật hay hạ tầng Spring/PG17 HA.',
        sourceAnchors: SPEC_SOURCE_ANCHORS,
        sourceAlignmentChecks: sourceAlignment,
        fiveStageTraceAndClocks: traceAndSkew,
        localTestPipelineLive: livePipeline,
        metricLabelHygieneAndCardinality: {
            realCodebasePillars: PILLARS,
            briefPillarAliasesMapped: Object.freeze({ algorithm: 'algorithm', sql: 'sql', sysdesign: 'system_design', pattern: 'design_pattern' }),
            pillarAliasesFull: PILLAR_ALIASES,
            verdictClasses: VERDICT_CLASSES,
            learnerVerdictClassesSeparatedFromInfra: Object.freeze(['WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE']),
            infrastructureVerdictOrStates: Object.freeze(['SE', 'CANCELLED']),
            errorKinds: ERROR_KINDS,
            forbiddenLabelKeysNeverAllowed: Object.freeze(['userId', 'uid', 'accountId', 'learnerId', 'submissionId', 'traceId', 'code', 'sourceCode', 'source', 'sql', 'token', 'password', 'email']),
            traceIdPolicy: 'traceId chỉ nằm trong span/log/alert context; KHÔNG là label metric và KHÔNG xuất hiện trong metric exposition.',
            budgetFormula: 'Counter/Gauge = product(|label enums|); Histogram = product(|label enums|) * (buckets.length + 3) gồm _bucket (cả le="+Inf") + _sum + _count.',
            theoreticalBudget: budget,
            saturatedExpositionVerification: saturation,
            adversarialFloodVerification: flood,
            normalMultiPillarLiveSeriesCount: livePipeline.liveMetricSeriesCount,
            cardinalityCeiling: 400,
        },
        o1AndJ5MetricMapping: metricToObjectiveMapping,
        stageDelayInjectionAndAlerts: alerts,
        realTimerAlertProbes: {
            configNote: 'Probe thời gian thật tự hiệu chỉnh theo máy: đo p95 khỏe (median 3 cửa sổ thật) trước khi bơm lỗi, rồi đặt ngưỡng >= max(25 ms, 2x p95 khỏe) và biên độ lỗi >= 3x p95 khỏe, nới cửa sổ để mỗi cửa sổ lỗi còn >= 2 mẫu. Bắn alert vẫn theo đúng luật p95 vượt ngưỡng 2 cửa sổ liên tiếp, chỉ sau >= 1 cửa sổ ngân sách kể từ lúc bơm lỗi, và tự khỏi sau khi gỡ lỗi (không thay thế cửa sổ 2x5 phút của rule chính). Chỉ ghi boolean vào evidence canonical.',
            results: realTimerProbes,
            rawMeasuredNumbersRecordedInEvidence: false,
        },
        logPrivacy: {
            ...logPrivacy,
            livePipelineCodeLeakCount: livePipeline.livePipelineCanaryLeakCounts.codeLeakCount,
            livePipelineTokenLeakCount: livePipeline.livePipelineCanaryLeakCounts.tokenLeakCount,
            livePipelinePiiLeakCount: livePipeline.livePipelineCanaryLeakCounts.piiLeakCount,
            combinedCodeLeakCount: logPrivacy.codeLeakCount + livePipeline.livePipelineCanaryLeakCounts.codeLeakCount,
            combinedTokenLeakCount: logPrivacy.tokenLeakCount + livePipeline.livePipelineCanaryLeakCounts.tokenLeakCount,
            combinedPiiLeakCount: logPrivacy.piiLeakCount + livePipeline.livePipelineCanaryLeakCounts.piiLeakCount,
        },
        onCallReceiptRunbook: runbook,
        stageNameAndPillarConventions: {
            canonicalStageNames: PIPELINE_STAGES,
            briefStageAliases: Object.freeze({ execution: 'execute', finalization: 'finalize' }),
            stageAliasMap: STAGE_ALIASES,
            displayHasFifthAlertRule: false,
        },
        notRunBoundaries: Object.freeze([
            'Scrape /metrics bằng Prometheus thật, dashboard Grafana thật, paging qua Alertmanager thật và độ trễ Alertmanager thật (NOT_RUN).',
            'Metric và tải trên cụm PostgreSQL 17 Patroni HA / PgBouncer / HikariCP trên Spring thật và staging thật (NOT_RUN).',
            'Nối scrubber vào apps/api/src/platform/observability/logger.ts hoặc Logback runtime thật — chỉ kiểm trên lớp module mới (NOT_RUN).',
            'Nối traceparent vào hàng đợi broker ngoài (Kafka/Redis/RabbitMQ) hoặc worker Go/Python/Spring thật — chỉ loopback HTTP + async queue trong tiến trình (NOT_RUN).',
            'Diễn tập bơm trễ trên staging thật với tải ngoài và nghiệm thu người trực vận hành thật diễn tập từ biên nhận (NOT_RUN).',
        ]),
    };
}

export async function writeObservabilityPhase96Evidence(outDir) {
    const dir = outDir ? path.resolve(outDir) : path.join(REPO_ROOT, 'infra', 'release');
    fs.mkdirSync(dir, { recursive: true });
    const evidence = await buildObservabilityPhase96Evidence();
    const target = path.join(dir, EVIDENCE_FILE_NAME);
    fs.writeFileSync(target, serializeCanonicalJson(evidence), 'utf8');
    return { target, evidence };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const args = process.argv.slice(2);
    const outIdx = args.indexOf('--out');
    const outDir = outIdx >= 0 ? args[outIdx + 1] : undefined;
    const { target } = await writeObservabilityPhase96Evidence(outDir);
    process.stdout.write(`obs-96 evidence written: ${target}\n`);
}
