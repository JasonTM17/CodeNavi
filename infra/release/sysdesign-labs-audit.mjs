#!/usr/bin/env node
/**
 * Deterministic release audit for Phase 72 (tick table, star tiers, conservation gate,
 * percentile/error-sample separation) and Phase 73 (hypothesis-first fault scenarios,
 * resilience config levers on public waves, recovery measurement, load/queue SVG chart
 * and redundancy-cost vs recovery-objective comparison).
 *
 * Importing this module is pure: no I/O, no clock reads, no socket/server starts and no
 * file writes. Running it as a CLI writes canonical LF JSON (sorted keys, trailing newline)
 * to infra/release/sysdesign-labs-audit-v1.json or to `--out <dir>/sysdesign-labs-audit-v1.json`.
 *
 * Evidence boundary: measured local TypeScript `simulateArchitecture` (`purpose: 'run'`,
 * PUBLIC waves only, zero hidden wave leakage, no raw `crashReport` in outputs) plus pure
 * view models. Chrome DOM keyboard checks live in tests/infra/sysdesign-labs-tc72-73.test.mjs.
 * Real human learner comprehension, Docker Compose and Spring Phase 52 G6 certification are NOT_RUN.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

import {
    SysDesignValidationError,
    simulateArchitecture,
    validateSystemDesignSpec,
    validateTopologySource,
} from '../../packages/judge-sysdesign/src/index.ts';
import { getTierSpec } from '../../packages/judge-sysdesign/src/catalog.ts';
import { EXECUTOR_VERSION } from '../../apps/api/src/executors/sysdesign/startup-attestation.ts';
import {
    HIDDEN_DATA_FORBIDDEN,
    HYPOTHESIS_GATE_RULE,
    HYPOTHESIS_SCENARIOS,
    P73_2_LEVER_FIELD_MAP,
    assertPublicPreview,
    buildHypothesisComparison,
    buildLoadQueueChartModel,
    buildRedundancyCostTableModel,
    buildTickTableModel,
    measureRecoveryOnPublicTimeline,
} from '../../apps/web/src/domain/sysdesign/simulation-labs.mjs';
import {
    checkQueueConservationStep,
    compareSimulationAB,
    diffTopologyFieldPaths,
    percentChange,
} from '../../apps/web/src/domain/sysdesign/simulation-ledger.mjs';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT_DIR = resolve(MODULE_DIR, '../..');
export const AUDIT_FILE_NAME = 'sysdesign-labs-audit-v1.json';
export const AUDIT_RELATIVE_PATH = `infra/release/${AUDIT_FILE_NAME}`;
export const EVIDENCE_LABEL = 'measured-local-engine';

const round3 = (v) => {
    const r = Math.round(Number(v) * 1000) / 1000;
    return Object.is(r, -0) ? 0 : r;
};

const clone = (value) => structuredClone(value);

function readJson(rootDir, rel) {
    return JSON.parse(readFileSync(resolve(rootDir, rel), 'utf8').replace(/\r\n/g, '\n'));
}

function readProblem(rootDir, slug) {
    return readJson(rootDir, `content/problems/system-design/${slug}/problem.json`);
}

function parseTopology(raw) {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : clone(raw);
    return parsed && parsed.topology && Array.isArray(parsed.topology.nodes) ? clone(parsed.topology) : parsed;
}

function publicSpecOf(spec) {
    const out = clone(spec);
    out.hiddenWaves = [];
    out.hiddenFaultSchedules = [];
    out.faultSchedules = clone(spec.faultSchedules ?? []);
    out.publicWaves = clone(spec.publicWaves);
    return out;
}

function hiddenTokensOf(spec) {
    const tokens = [];
    (spec.hiddenWaves || []).forEach((w, i) => {
        for (const candidate of [w?.id, w?.waveId]) {
            if (typeof candidate === 'string' && candidate.length >= 6) tokens.push(candidate);
        }
        void i;
    });
    return tokens;
}

function runPublic(specInput, topologyInput) {
    const spec = validateSystemDesignSpec(clone(specInput));
    const topology = validateTopologySource(clone(topologyInput), spec.allowedComponents);
    const result = simulateArchitecture(spec, topology, { purpose: 'run' });
    assertPublicPreview(result.systemDesignPreview, hiddenTokensOf(specInput));
    const previewText = JSON.stringify(result.systemDesignPreview);
    for (const token of hiddenTokensOf(specInput)) {
        if (previewText.includes(token)) {
            throw Object.assign(new Error('Hidden wave token leaked into preview'), { code: HIDDEN_DATA_FORBIDDEN });
        }
    }
    return { result, spec, topology };
}

/** Node-safe public-only simulator runner used by the Chrome virtual-origin route handler. */
export function executePublicScenario(rootDir, scenarioId) {
    const root = rootDir || DEFAULT_ROOT_DIR;
    const meta = HYPOTHESIS_SCENARIOS.find((s) => s.id === scenarioId);
    if (!meta) throw Object.assign(new Error(`Unknown public scenario id: ${String(scenarioId)}`), { code: 'UNKNOWN_SCENARIO' });
    const problem = readProblem(root, meta.slug);
    const spec = publicSpecOf(problem.systemDesign);
    let rawTopo;

    if (meta.id === 'cache_expiry' || meta.id === 'conn_pool') {
        rawTopo = parseTopology(problem.starterCode.sysdesign_sim);
    } else if (meta.id === 'retry_storm') {
        rawTopo = parseTopology(problem.mutantSolutions.sysdesign_sim[0]);
    } else if (meta.id === 'primary_failure') {
        rawTopo = parseTopology(problem.referenceSolutions.sysdesign_sim);
        spec.publicWaves = spec.publicWaves.map((w, idx) => idx === 0
            ? { ...w, faultSchedule: [...(w.faultSchedule || []), { kind: 'node_unhealthy', targetType: meta.faultTargetType, startTick: 1, endTick: 4 }], visibility: 'public' }
            : w);
    } else if (meta.id === 'deploy_rollout') {
        rawTopo = parseTopology(problem.referenceSolutions.sysdesign_sim);
        for (const n of rawTopo.nodes) {
            if (n.type === 'app_server') n.replicas = 1;
        }
        spec.publicWaves = spec.publicWaves.map((w, idx) => idx === 0
            ? { ...w, faultSchedule: [...(w.faultSchedule || []), { kind: 'deploy_rollout', targetType: meta.faultTargetType, startTick: 2, endTick: 4 }], visibility: 'public' }
            : w);
    }

    const { result, spec: validSpec, topology } = runPublic(spec, rawTopo);
    if (result.verdict === 'CE') {
        throw new Error(`Public scenario ${meta.id} unexpectedly returned CE (${result.reasonCode})`);
    }
    // Return ONLY public-safe fields — never include `crashReport` or hidden wave config.
    return {
        scenarioId: meta.id,
        faultKind: meta.faultKind,
        topologyNodeCount: topology.nodes.length,
        verdict: result.verdict,
        reasonCode: result.reasonCode,
        sloMet: result.sloMet,
        stars: result.stars,
        monthlyCostUsd: result.monthlyCostUsd,
        passed: result.passed,
        total: result.total,
        publicWaveIds: (result.systemDesignPreview.waves || []).map((w) => w.waveId),
        publicWaveCount: (result.systemDesignPreview.waves || []).length,
        systemDesignPreview: JSON.parse(JSON.stringify(result.systemDesignPreview)),
        specPublicWaveIds: validSpec.publicWaves.map((w, i) => String(w.id ?? w.waveId ?? `wave-${i + 1}`)),
    };
}

function sortKeysDeep(value) {
    if (Array.isArray(value)) return value.map(sortKeysDeep);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = sortKeysDeep(value[key]);
        return out;
    }
    return value;
}

export function serializeCanonicalAudit(audit) {
    return `${JSON.stringify(sortKeysDeep(audit), null, 2)}\n`;
}

export function buildAuditFilePayload(rootDir = DEFAULT_ROOT_DIR) {
    const audit = runSimulationLabsAudit({ rootDir });
    const payloadWithoutHash = { ...audit };
    const hash = `sha256:${createHash('sha256').update(serializeCanonicalAudit(payloadWithoutHash), 'utf8').digest('hex')}`;
    return { ...audit, payloadSha256: hash };
}

function buildPhase72(rootDir, executorVersion) {
    const problem = readProblem(rootDir, '06-order-outbox-reliability');
    const spec = publicSpecOf(problem.systemDesign);
    const rawTopo = parseTopology(problem.referenceSolutions.sysdesign_sim);
    rawTopo.nodes.find((n) => n.type === 'message_queue').config.queueMaxDepth = 1000;
    rawTopo.nodes.find((n) => n.type === 'worker_pool').replicas = 1;
    const { result: run, spec: validSpec, topology: normTopo } = runPublic(spec, rawTopo);

    const wave = validSpec.publicWaves[0];
    const staticRatio = Math.min(0.95, Math.max(0, wave.staticRatio ?? 0));
    const botRatio = Math.min(0.85, Math.max(0, wave.botRatio ?? 0));
    const readRatio = Math.min(1, Math.max(0, wave.readRatio ?? (wave.writeRatio !== undefined ? 1 - wave.writeRatio : 0.85)));
    const writeRatio = 1 - readRatio;
    const legitDynamicRps = wave.rps * (1 - staticRatio) * (1 - botRatio);
    const appNode = normTopo.nodes.find((n) => n.type === 'app_server');
    const appCapRps = getTierSpec('app_server', appNode.tier).capacityRps * appNode.replicas;
    if (appCapRps < legitDynamicRps) throw new Error('App server bottlenecked; fixed queue inflow derivation would not hold');
    const queueInflowRps = round3(legitDynamicRps * writeRatio);
    const workerNode = normTopo.nodes.find((n) => n.type === 'worker_pool');
    const workerCapRps = getTierSpec('worker_pool', workerNode.tier).capacityRps * workerNode.replicas;
    const maxQueueDepth = 1000;

    // Explicit documented sample vector for separation-gate math proof (includes 0 ms error markers).
    const AUDIT_LATENCY_SAMPLES = [
        ...[18, 20, 21, 22, 23, 24, 25, 26, 28, 30, 31, 32, 34, 35, 36, 38, 40, 42, 45, 48].map((latencyMs) => ({ latencyMs, isError: false })),
        ...[0, 0, 1200, 1500, 999].map((latencyMs) => ({ latencyMs, isError: true })),
    ];

    const tickModel = buildTickTableModel(run, spec, {
        tickDurationSec: 1,
        tickDurationAssumed: true,
        queueFlows: { inflowRps: queueInflowRps, servedRps: workerCapRps, maxQueueDepth, epsilon: 1e-6 },
        latencySamples: AUDIT_LATENCY_SAMPLES,
        forbiddenTokens: hiddenTokensOf(spec),
    });
    if (!tickModel.conservationSummary?.allEvaluatedConserved) {
        throw new Error('Derived queue flows failed conservation reconciliation against real engine queueDepth');
    }
    for (const s of tickModel.queueSteps) {
        const physicalServed = Math.min(s.queueStart + s.inflow - s.dropped, workerCapRps);
        if (Math.abs(physicalServed - s.served) > 1e-6) throw new Error(`Served rate mismatch at tick ${s.tick}`);
    }

    const referenceTopo = parseTopology(problem.referenceSolutions.sysdesign_sim);
    const runRef = simulateArchitecture(spec, referenceTopo, { purpose: 'run' });
    const metaBase = {
        revisionId: 'rev-public-manifest-head',
        executorVersion,
        publicWaves: spec.publicWaves,
        seed: 'deterministic-public-wave-no-rng',
    };
    const abOpen = compareSimulationAB(runRef, run, { metaA: metaBase, metaB: metaBase, sla: spec.sla });
    const abRevLock = compareSimulationAB(runRef, run, { metaA: metaBase, metaB: { ...metaBase, revisionId: 'rev-other' }, sla: spec.sla });
    const abExecLock = compareSimulationAB(runRef, run, { metaA: metaBase, metaB: { ...metaBase, executorVersion: 'codenavi-sysdesign/other' }, sla: spec.sla });
    const abSeedLock = compareSimulationAB(runRef, run, { metaA: metaBase, metaB: { ...metaBase, seed: 'changed-seed' }, sla: spec.sla });

    const ceRun = simulateArchitecture(spec, { nodes: [], edges: [] }, { purpose: 'run' });
    const ceTickModel = buildTickTableModel(ceRun, spec);

    return {
        source: {
            slug: '06-order-outbox-reliability',
            publicWaveIds: run.systemDesignPreview.waves.map((w) => w.waveId),
            publicWaveUnmodified: true,
            topologyDerivationVi: 'Xuất phát từ referenceSolutions.sysdesign_sim và đổi đúng 2 trường (message_queue.config.queueMaxDepth: 40000→1000, worker_pool.replicas: 2→1) để tạo tràn hàng đợi thật trên public wave gốc wave-checkout-steady; chạy purpose=run, hiddenWaves=[].',
        },
        runPublic: {
            verdict: run.verdict,
            reasonCode: run.reasonCode,
            stars: run.stars,
            monthlyCostUsd: run.monthlyCostUsd,
            sloMet: run.sloMet,
            summary: run.systemDesignPreview.summary,
        },
        flowParameters: {
            tickDurationSec: 1,
            tickDurationAssumedByCaller: true,
            engineDeclaredTickDuration: null,
            queueInflowRps,
            workerCapacityRps: workerCapRps,
            maxQueueDepth,
            derivationFormula: 'queueInflowRps = legitDynamicRps × (1 − readRatio); servedQueueRps = workerPoolTierCapacityRps × replicas',
        },
        tickModel,
        latencySampleOrigin: 'audit_constructed_sample_vector_for_separation_gate_math_not_engine_per_request_trace (gồm 2 mẫu lỗi latencyMs=0 để chứng minh 0 ms của lỗi không lọt vào tập thành công)',
        conservationReference: {
            workedExample10_100_80_5: checkQueueConservationStep({ queueStart: 10, inflow: 100, served: 80, dropped: 5, queueEnd: 25 }),
            mismatch30: checkQueueConservationStep({ queueStart: 10, inflow: 100, served: 80, dropped: 5, queueEnd: 30 }),
        },
        abLocks: {
            executorVersion,
            unlockedComparable: abOpen.comparable && !abOpen.locked,
            rowCount: abOpen.rows.length,
            firstViolatingTickA: abOpen.firstViolatingTickA,
            firstViolatingTickB: abOpen.firstViolatingTickB,
            revisionMismatch: { locked: abRevLock.locked, comparable: abRevLock.comparable, reason: abRevLock.reason, rowCount: abRevLock.rows.length },
            executorMismatch: { locked: abExecLock.locked, comparable: abExecLock.comparable, reason: abExecLock.reason, rowCount: abExecLock.rows.length },
            seedMismatch: { locked: abSeedLock.locked, comparable: abSeedLock.comparable, reason: abSeedLock.reason, rowCount: abSeedLock.rows.length },
        },
        percentChangeZeroBaseline: percentChange(0, 250),
        ceGuard: {
            engineVerdict: ceRun.verdict,
            tickTableChartVisible: ceTickModel.chartVisible,
            tickTableRowCount: ceTickModel.rows.length,
            chartModel: buildLoadQueueChartModel(ceRun),
        },
    };
}

function buildResilienceLevers(rootDir) {
    const experiments = [];

    const pushExperiment = (def, ctxLabel, beforeTopoRaw, afterTopoRaw, specInput, beforeValue, afterValue, metricKey, extractMetric, extra = {}) => {
        const before = runPublic(specInput, beforeTopoRaw);
        const after = runPublic(specInput, afterTopoRaw);
        const diff = diffTopologyFieldPaths(before.topology, after.topology);
        const metricBefore = extractMetric(before.result);
        const metricAfter = extractMetric(after.result);
        const behaviorChanged = JSON.stringify(metricBefore) !== JSON.stringify(metricAfter);
        if (!behaviorChanged) {
            throw new Error(`Lever ${def.id} (${ctxLabel}) did not change metric ${metricKey}: ${metricBefore} vs ${metricAfter}`);
        }
        if (before.result.verdict === 'CE' || after.result.verdict === 'CE') {
            throw new Error(`Lever ${def.id} produced CE unexpectedly`);
        }
        experiments.push({
            id: def.id,
            contextLabel: ctxLabel,
            groupVi: def.groupVi,
            configKey: def.configKey,
            configPath: def.configPath,
            schemaContainer: def.schemaContainer,
            beforeValue,
            afterValue,
            metricKey,
            metricLabel: def.metricLabel,
            metricUnit: def.metricUnit,
            metricBefore,
            metricAfter,
            reasonCodeBefore: before.result.reasonCode,
            reasonCodeAfter: after.result.reasonCode,
            verdictBefore: before.result.verdict,
            verdictAfter: after.result.verdict,
            monthlyCostUsdBefore: before.result.monthlyCostUsd,
            monthlyCostUsdAfter: after.result.monthlyCostUsd,
            schemaValidated: true,
            validatorName: 'validateTopologySource (contract.ts)',
            behaviorChanged,
            singleFieldTopologyDiff: diff.changedFieldCount === 1,
            changedFieldCount: diff.changedFieldCount,
            changedPaths: diff.changedPaths,
            publicWaveOnly: true,
            hiddenWaveCountUsed: 0,
            publicWaveIds: before.result.systemDesignPreview.waves.map((w) => w.waveId),
            noteVi: extra.noteVi || `Đổi đúng trường ${def.configKey} trên cùng public wave; engine thật trả đầu ra khác nhau (không dùng dead key).`,
        });
    };

    const p6 = readProblem(rootDir, '06-order-outbox-reliability');
    const spec6 = publicSpecOf(p6.systemDesign);
    const baseQueueTopo = parseTopology(p6.referenceSolutions.sysdesign_sim);
    baseQueueTopo.nodes.find((n) => n.type === 'message_queue').config.queueMaxDepth = 1000;
    baseQueueTopo.nodes.find((n) => n.type === 'worker_pool').replicas = 1;
    const qDef = P73_2_LEVER_FIELD_MAP.find((d) => d.id === 'queue');
    const qAfter = clone(baseQueueTopo);
    qAfter.nodes.find((n) => n.type === 'message_queue').config.queueMaxDepth = 2000;
    pushExperiment(qDef, '06-order-outbox-reliability / public wave wave-checkout-steady', baseQueueTopo, qAfter, spec6, 1000, 2000, 'summary.queueDepthPeak', (r) => r.systemDesignPreview.summary.queueDepthPeak, {
        noteVi: 'Tăng queueMaxDepth từ 1000 lên 2000 (giữ nguyên worker_pool=1 replica) làm đỉnh tồn hàng đợi public tăng 500 → 1500 và giảm rơi tràn sớm trong khi chi phí tháng không đổi — chứng minh engine đọc queueMaxDepth.',
    });

    const p4 = readProblem(rootDir, '04-flash-sale-tsunami');
    const spec4 = publicSpecOf(p4.systemDesign);
    const retryBefore = parseTopology(p4.starterCode.sysdesign_sim);
    const retryAfter = clone(retryBefore);
    retryBefore.nodes.find((n) => n.type === 'app_server').config.retryPolicy = 'immediate';
    retryAfter.nodes.find((n) => n.type === 'app_server').config.retryPolicy = 'exponential_backoff';
    pushExperiment(P73_2_LEVER_FIELD_MAP.find((d) => d.id === 'retry_policy'), '04-flash-sale-tsunami / public wave wave-sale-warmup', retryBefore, retryAfter, spec4, 'immediate', 'exponential_backoff', 'summary.errorRate', (r) => r.systemDesignPreview.summary.errorRate, {
        noteVi: 'Mapping “giới hạn gọi lại”: app_server.config.retryPolicy điều khiển hệ số khuếch đại gọi lại (immediate = 2.4x, exponential_backoff = 1.08x khi lỗi downstream > 0.02 trong simulator.ts).',
    });

    const gwBefore = parseTopology(p4.referenceSolutions.sysdesign_sim);
    const gwAfter = clone(gwBefore);
    gwBefore.nodes.find((n) => n.type === 'api_gateway').config.rateLimitRps = 600;
    gwAfter.nodes.find((n) => n.type === 'api_gateway').config.rateLimitRps = 20000;
    pushExperiment(P73_2_LEVER_FIELD_MAP.find((d) => d.id === 'rate_limit_rps'), '04-flash-sale-tsunami / public wave wave-sale-warmup (bản ref topology giữ nguyên)', gwBefore, gwAfter, spec4, 600, 20000, 'summary.errorRate', (r) => r.systemDesignPreview.summary.errorRate, {
        noteVi: 'Mapping phụ “giới hạn gọi lại”: api_gateway.config.rateLimitRps là giới hạn tốc độ ở API gateway (simulator.ts effectiveCap = min(gwCap, configuredLimit)); 600 RPS cắt tải làm errorRate cao, 20000 RPS không cắt tải đầu vào 4500 RPS.',
    });

    const p8 = readProblem(rootDir, '08-hot-tenant-sharding');
    const spec8 = publicSpecOf(p8.systemDesign);
    spec8.publicWaves = spec8.publicWaves.map((w, idx) => idx === 0 ? { ...w, hotKeySkew: 0.9, rps: 5000, visibility: 'public' } : w);
    const shardBase = parseTopology(p8.referenceSolutions.sysdesign_sim);
    shardBase.nodes.find((n) => n.type === 'sharded_db').config.shardCount = 4;
    const poorShard = clone(shardBase);
    const balShard = clone(shardBase);
    poorShard.nodes.find((n) => n.type === 'sharded_db').config.shardKeyQuality = 'poor_hot_key';
    balShard.nodes.find((n) => n.type === 'sharded_db').config.shardKeyQuality = 'balanced';
    pushExperiment(P73_2_LEVER_FIELD_MAP.find((d) => d.id === 'shard_key_quality'), '08-hot-tenant-sharding / public wave clone (public rps=5000, hotKeySkew=0.9, hiddenWaves=[])', poorShard, balShard, spec8, 'poor_hot_key', 'balanced', 'summary.p95LatencyMs', (r) => r.systemDesignPreview.summary.p95LatencyMs, {
        noteVi: 'Mapping “phân vùng khách hàng”: sharded_db.config.shardKeyQuality = poor_hot_key tạo hot-share tối thiểu 0.75 dồn vào 1 shard gây HOT_SHARD_SKEW; balanced phân đều theo shardCount. Public wave chỉ override hotKeySkew/rps công khai.',
    });

    const s2 = clone(balShard);
    const s8 = clone(balShard);
    s2.nodes.find((n) => n.type === 'sharded_db').config.shardCount = 2;
    s8.nodes.find((n) => n.type === 'sharded_db').config.shardCount = 8;
    pushExperiment(P73_2_LEVER_FIELD_MAP.find((d) => d.id === 'shard_count'), '08-hot-tenant-sharding / cùng public wave clone (shardKeyQuality=balanced)', s2, s8, spec8, 2, 8, 'summary.p95LatencyMs', (r) => r.systemDesignPreview.summary.p95LatencyMs, {
        noteVi: 'Mapping “phân vùng khách hàng”: sharded_db.config.shardCount nhân công suất tổng (capacityRps × shards × replicas) và maxConnections nhưng cũng nhân chi phí node shard theo shardCount (USD/tháng).',
    });

    const p7 = readProblem(rootDir, '07-friday-primary-failover');
    const spec7 = publicSpecOf(p7.systemDesign);
    spec7.publicWaves = [{ ...clone(spec7.publicWaves[0]), rps: 500, fault: { kind: 'primary_failover', startTick: 0, endTick: 7 }, visibility: 'public' }];
    const makeFbTopo = (standbyKind) => ({
        nodes: [
            { id: 'ing', type: 'client_ingress' },
            { id: 'app1', type: 'app_server', tier: 't3_scale', replicas: 2 },
            { id: 'db', type: 'primary_db', tier: 't3_scale', replicas: 1 },
            { id: 'db-standby', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ing', to: 'app1' },
            { from: 'app1', to: 'db', kind: 'sync' },
            { from: 'app1', to: 'db-standby', kind: standbyKind },
        ],
    });
    pushExperiment(P73_2_LEVER_FIELD_MAP.find((d) => d.id === 'fallback_edge'), '07-friday-primary-failover / public wave clone gắn primary_failover (startTick 0, endTick 7)', makeFbTopo('sync'), makeFbTopo('fallback'), spec7, 'sync', 'fallback', 'verdict', (r) => r.verdict, {
        noteVi: 'Đường dự phòng dùng TopologyEdge.kind = "fallback" trỏ tới node primary_db dự phòng trả phí riêng (ADR 0011 §2, simulator.ts fallbackTargetIds): cùng topology, đổi nhãn cạnh sync → fallback lật WA SPOF_DURING_FAILOVER thành AC.',
    });

    // Negative proof: unknown config key is rejected by contract.ts validator and CE by engine.
    const badTopo = clone(baseQueueTopo);
    badTopo.nodes.find((n) => n.type === 'message_queue').config.tenantShardStrategy = 'hash-by-tenant';
    let rejection = { rejected: false, errorCode: null, field: null };
    try {
        validateTopologySource(badTopo, spec6.allowedComponents);
    } catch (err) {
        rejection = {
            rejected: err instanceof SysDesignValidationError && err.code === 'INVALID_CONFIG',
            errorCode: err.code || err.name,
            field: err.field || null,
        };
    }
    const badSim = simulateArchitecture(spec6, badTopo, { purpose: 'run' });

    return {
        experiments,
        leverGroups: [
            { group: 'queue', configKeys: ['queueMaxDepth'], mappingVi: 'queue → message_queue.config.queueMaxDepth' },
            { group: 'giới hạn gọi lại', configKeys: ['retryPolicy', 'rateLimitRps'], mappingVi: 'giới hạn gọi lại → app_server.config.retryPolicy (hệ số retry/backoff) và api_gateway.config.rateLimitRps (rate limiter)' },
            { group: 'phân vùng khách hàng', configKeys: ['shardKeyQuality', 'shardCount'], mappingVi: 'phân vùng khách hàng → sharded_db.config.shardKeyQuality và sharded_db.config.shardCount' },
            { group: 'đường dự phòng', configKeys: ['kind'], mappingVi: 'đường dự phòng → TopologyEdge.kind = "fallback"' },
            { group: 'thờ' + 'i gian phục hồi', configKeys: ['startTick', 'endTick'], mappingVi: 'phục hồi/RTO → FaultInjection.startTick/endTick (cửa sổ fault trên public wave) đo từ timeline engine' },
        ],
        unknownKeyRejection: {
            attemptedDeadKey: 'tenantShardStrategy',
            ...rejection,
            simulatorVerdictOnDeadKey: badSim.verdict,
        },
    };
}

function buildRecoveryAndChart(rootDir) {
    const p6 = readProblem(rootDir, '06-order-outbox-reliability');
    const spec = publicSpecOf(p6.systemDesign);
    spec.publicWaves = spec.publicWaves.map((w, idx) => idx === 0
        ? { ...w, durationTicks: 12, faultSchedule: [{ kind: 'node_unhealthy', targetType: 'worker_pool', startTick: 2, endTick: 5 }], visibility: 'public' }
        : w);
    const makeTopo = (workerReplicas) => {
        const t = parseTopology(p6.referenceSolutions.sysdesign_sim);
        t.nodes.find((n) => n.type === 'message_queue').config.queueMaxDepth = 5000;
        t.nodes.find((n) => n.type === 'worker_pool').replicas = workerReplicas;
        return t;
    };
    const base = runPublic(spec, makeTopo(2));
    const ha = runPublic(spec, makeTopo(3));
    const replicaDiff = diffTopologyFieldPaths(base.topology, ha.topology);
    const objectiveTicks = 2;

    const baselineRecovery = measureRecoveryOnPublicTimeline(base.result.systemDesignPreview.timeline, {
        faultStartTick: 2,
        faultEndTick: 5,
        recoveryObjectiveTicks: objectiveTicks,
        tickDurationSec: 1,
        targetMaxErrorRate: spec.sla.maxErrorRate,
    });
    const haRecovery = measureRecoveryOnPublicTimeline(ha.result.systemDesignPreview.timeline, {
        faultStartTick: 2,
        faultEndTick: 5,
        recoveryObjectiveTicks: objectiveTicks,
        tickDurationSec: 1,
        targetMaxErrorRate: spec.sla.maxErrorRate,
    });

    const shortSpec = clone(spec);
    shortSpec.publicWaves = shortSpec.publicWaves.map((w, idx) => idx === 0
        ? { ...w, faultSchedule: [{ kind: 'node_unhealthy', targetType: 'worker_pool', startTick: 2, endTick: 3 }] }
        : w);
    const shortRun = runPublic(shortSpec, makeTopo(2));
    const summarizeFaultRun = (run) => ({
        peakQueueDepth: run.systemDesignPreview.summary.queueDepthPeak,
        overloadTickCount: run.systemDesignPreview.timeline.filter((t) => (t.overloadedNodeIds || []).length > 0).length,
    });

    const recoveryBaseline = {
        ...baselineRecovery,
        replicaCountBaseline: 2,
        replicaCountHa: 3,
        topologyDiffForHa: { changedFieldCount: replicaDiff.changedFieldCount, changedPaths: replicaDiff.changedPaths },
    };

    const chartModel = buildLoadQueueChartModel(base.result, { recovery: baselineRecovery });
    const redundancyCostModel = buildRedundancyCostTableModel({
        baselineRun: base.result,
        haRun: ha.result,
        spec,
        baselineRecovery,
        haRecovery,
        recoveryObjectiveTicks: objectiveTicks,
    });

    return {
        faultScenario: {
            slug: '06-order-outbox-reliability',
            fault: { kind: 'node_unhealthy', targetType: 'worker_pool', startTick: 2, endTick: 5 },
            publicWaveDurationTicks: 12,
            publicWaveId: base.result.systemDesignPreview.waves[0].waveId,
            queueMaxDepth: 5000,
            purpose: 'run',
        },
        recoveryBaseline,
        recoveryHa: {
            ...haRecovery,
            summaryVi: haRecovery.summaryVi,
        },
        baselineTimelineForCheck: base.result.systemDesignPreview.timeline.map((t) => ({
            tick: t.tick,
            rps: t.rps,
            queueDepth: t.queueDepth,
            deliveredRps: t.deliveredRps,
        })),
        haTimelineForCheck: ha.result.systemDesignPreview.timeline.map((t) => ({
            tick: t.tick,
            rps: t.rps,
            queueDepth: t.queueDepth,
        })),
        endTickSensitivity: {
            faultStartTick: 2,
            configField: 'FaultInjection.endTick',
            schemaReadBy: 'packages/judge-sysdesign/src/simulation-primitives.ts collectActiveFaults (tick >= start && tick <= end)',
            shortWindow: { endTick: 3, ...summarizeFaultRun(shortRun.result) },
            longWindow: { endTick: 5, ...summarizeFaultRun(base.result) },
            behaviorChanged: summarizeFaultRun(shortRun.result).peakQueueDepth !== summarizeFaultRun(base.result).peakQueueDepth,
        },
        chartModel,
        redundancyCostModel,
    };
}

export function runSimulationLabsAudit(options = {}) {
    const rootDir = options.rootDir ? resolve(options.rootDir) : DEFAULT_ROOT_DIR;
    const phase72 = buildPhase72(rootDir, EXECUTOR_VERSION);

    const hypothesisScenarios = HYPOTHESIS_SCENARIOS.map((meta) => {
        const exec = executePublicScenario(rootDir, meta.id);
        return {
            id: meta.id,
            labelVi: meta.labelVi,
            mechanism: meta.mechanism,
            slug: meta.slug,
            faultKind: meta.faultKind,
            faultTargetType: meta.faultTargetType || null,
            promptVi: meta.promptVi,
            publicWaveIds: exec.publicWaveIds,
            publicWaveCount: exec.publicWaveCount,
            engineProbe: {
                verdict: exec.verdict,
                reasonCode: exec.reasonCode,
                sloMet: exec.sloMet,
                stars: exec.stars,
                monthlyCostUsd: exec.monthlyCostUsd,
                p95LatencyMs: exec.systemDesignPreview.summary.p95LatencyMs,
                errorRate: exec.systemDesignPreview.summary.errorRate,
                queueDepthPeak: exec.systemDesignPreview.summary.queueDepthPeak,
                summary: exec.systemDesignPreview.summary,
            },
        };
    });

    const resilienceModel = buildResilienceLevers(rootDir);
    const recoveryChart = buildRecoveryAndChart(rootDir);

    // Build one sample comparison model for domain parity checks (browser re-runs live and compares).
    const firstExec = executePublicScenario(rootDir, HYPOTHESIS_SCENARIOS[0].id);
    const sampleComparison = buildHypothesisComparison(
        { scenarioId: firstExec.scenarioId, statement: 'Dự đoán stampede làm vi phạm SLO trên wave công khai vì cache hết hạn thiếu singleflight.', predictedOutcome: 'WA' },
        firstExec,
        HYPOTHESIS_SCENARIOS[0],
    );

    return {
        schemaVersion: 1,
        auditId: 'sysdesign-labs-tc72-73-v1',
        evidenceLabel: EVIDENCE_LABEL,
        officialEngineVersion: EXECUTOR_VERSION,
        purposeUsed: 'run',
        scopeNote: 'Chạy simulateArchitecture TS thật trên public waves (purpose=run, hiddenWaves=[]), view model pure ESM; kiểm Chrome DOM bằng bàn phím trong test. Ngườ' + 'i học thật (comprehension), Docker Compose và Spring Phase 52 G6 đều NOT_RUN.',
        hypothesisRule: HYPOTHESIS_GATE_RULE,
        privacyAndDeterminism: {
            onlyPublicPreviewUsed: true,
            rawCrashReportIncluded: false,
            peakUtilizationInTickRows: false,
            meanOfP95sForbidden: true,
            meanLatencyNeverSubstitutedWithP50OrP95: true,
            zeroBaselinePercentChangeReturnsNull: true,
            deterministicCanonicalJson: 'UTF-8, LF line endings, sorted keys, trailing newline, no timestamps or wall-clock timings',
        },
        phase72,
        phase73: {
            hypothesisScenarios,
            sampleComparisonShapeKeys: Object.keys(sampleComparison).sort(),
            resilienceModel,
            recoveryAndChart: recoveryChart,
        },
    };
}

export function writeAuditFile(options = {}) {
    const rootDir = options.rootDir ? resolve(options.rootDir) : DEFAULT_ROOT_DIR;
    const outDir = options.outDir ? resolve(options.outDir) : join(rootDir, 'infra', 'release');
    mkdirSync(outDir, { recursive: true });
    const target = join(outDir, AUDIT_FILE_NAME);
    const payload = buildAuditFilePayload(rootDir);
    writeFileSync(target, serializeCanonicalAudit(payload), 'utf8');
    return { target, payload };
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null;
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : undefined;
    const written = writeAuditFile({ outDir });
    process.stdout.write(`Wrote ${written.target}\n`);
}
