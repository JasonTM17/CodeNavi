// Phase 75 / TC-75 offline System Design curriculum audit.
// Pure module: importing it performs no I/O, starts no servers and writes no files.
// Evidence label: measured-local-engine (real TS simulateArchitecture + executor/domain
// projections on real manifests), NOT a Go worker / Spring sandbox run.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';

import {
    SysDesignValidationError,
    simulateArchitecture,
    validateSystemDesignSpec,
    validateTopologySource,
} from '../../packages/judge-sysdesign/src/index.ts';
import { runStartupAttestation } from '../../apps/api/src/executors/sysdesign/startup-attestation.ts';
import { createSysDesignExecutor } from '../../apps/api/src/executors/sysdesign/executor.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');
const domain = require('../../apps/api/src/domain/validation.cjs');

export const EVIDENCE_LABEL = 'measured-local-engine';
export const DETERMINISM_TOLERANCE = 0;
export const MIN_MUTANTS = 3;
export const SLA_GROUPS = Object.freeze(['latency', 'error_availability', 'throughput', 'budget']);
export const NEAR_MISS_MAX_CHANGED_FIELDS = 2;
export const DEFAULT_EVIDENCE_PATH = 'plans/261226-1624-codenavi-judge-roadmap/reports/phase-75-evidence.json';

const TIERS = Object.freeze(['t1_starter', 't2_standard', 't3_scale', 't4_enterprise']);
const BUDGET_REASON_CODES = Object.freeze(new Set(['BUDGET_EXCEEDED', 'TOKEN_BUDGET_BLOWOUT']));
const GROUP_REASON_CODES = Object.freeze({
    latency: ['SLA_LATENCY_EXCEEDED'],
    error_availability: ['SLA_ERROR_RATE_EXCEEDED'],
    throughput: ['SLA_THROUGHPUT_BELOW_TARGET'],
    budget: ['BUDGET_EXCEEDED', 'TOKEN_BUDGET_BLOWOUT'],
});

const rootFromModule = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const clone = (value) => structuredClone(value);
const round3 = (n) => Math.round(n * 1000) / 1000;

function readJson(rootDir, relativePath) {
    return JSON.parse(readFileSync(resolve(rootDir, relativePath), 'utf8').replace(/\r\n/g, '\n'));
}

export function sha256Lf(text) {
    return `sha256:${createHash('sha256').update(String(text).replace(/\r\n/g, '\n'), 'utf8').digest('hex')}`;
}

export function freezeSimulation(result, purpose) {
    const preview = result.systemDesignPreview || {};
    const firstCrash = (result.crashReport?.crashes || [])[0] || null;
    return {
        verdict: result.verdict,
        reasonCode: result.reasonCode,
        stars: result.stars,
        monthlyCostUsd: result.monthlyCostUsd,
        sloMet: result.sloMet,
        previewDigest: contracts.sha256(preview),
        crashDigest: result.crashReport?.digest ?? null,
        nodeCount: (preview.nodeLoad || []).length,
        overloadedCount: (preview.nodeLoad || []).filter((node) => node.overloaded).length,
        firstCrash: firstCrash
            ? {
                reasonCode: firstCrash.reasonCode,
                nodeId: firstCrash.nodeId,
                ...(firstCrash.metric !== undefined ? { metric: firstCrash.metric } : {}),
                ...(firstCrash.threshold !== undefined ? { threshold: firstCrash.threshold } : {}),
            }
            : null,
        purpose,
    };
}

/**
 * Audit-only pre-star unit boundary guard for spec-level quantities whose unit domain is
 * published in contract.ts / types.ts / simulator.ts.
 * Engine-native checks duplicated here: maxP95Ms [1,1e6] ms, maxErrorRate [0,1] fraction,
 * hardBudgetUsd [0,1e9] USD/month.
 * Audit-added bounds (validateSystemDesignSpec omits them): maxP99Ms, minAvailability [0,1],
 * silver/gold budgets, wave ratio fields in [0,1], wave rps >= 0 and token demand bounds.
 */
export function assertUnitBoundaries(spec) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
        throw new SysDesignValidationError('AUDIT_UNIT_BOUNDS', 'systemDesign', 'spec must be an object');
    }
    const sla = spec.sla || {};
    const checkRange = (value, field, min, max) => {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
            throw new SysDesignValidationError('AUDIT_UNIT_BOUNDS', field, `Expected finite ${field} in [${min}, ${max}] (unit-bounded)`);
        }
    };
    checkRange(sla.maxP95Ms, 'systemDesign.sla.maxP95Ms', 1, 1e6);
    if (sla.maxP99Ms !== undefined) checkRange(sla.maxP99Ms, 'systemDesign.sla.maxP99Ms', 1, 1e6);
    checkRange(sla.maxErrorRate, 'systemDesign.sla.maxErrorRate', 0, 1);
    if (sla.minAvailability !== undefined) checkRange(sla.minAvailability, 'systemDesign.sla.minAvailability', 0, 1);
    const hard = sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd;
    if (hard !== undefined) checkRange(hard, 'systemDesign.sla.hardBudgetUsd', 0, 1e9);
    if (sla.silverBudgetUsd !== undefined) checkRange(sla.silverBudgetUsd, 'systemDesign.sla.silverBudgetUsd', 0, 1e9);
    if (sla.goldBudgetUsd !== undefined) checkRange(sla.goldBudgetUsd, 'systemDesign.sla.goldBudgetUsd', 0, 1e9);

    const ratioFields = ['readRatio', 'writeRatio', 'staticRatio', 'botRatio', 'aiRatio', 'hotKeySkew'];
    const checkWaves = (waves, prefix) => {
        if (!Array.isArray(waves)) return;
        waves.forEach((wave, index) => {
            const wf = `${prefix}[${index}]`;
            if (wave.rps !== undefined) checkRange(wave.rps, `${wf}.rps`, 0, 1e9);
            for (const key of ratioFields) {
                if (wave[key] !== undefined) checkRange(wave[key], `${wf}.${key}`, 0, 1);
            }
            if (wave.avgTokensPerReq !== undefined) checkRange(wave.avgTokensPerReq, `${wf}.avgTokensPerReq`, 1, 1e6);
        });
    };
    checkWaves(spec.publicWaves, 'systemDesign.publicWaves');
    checkWaves(spec.hiddenWaves, 'systemDesign.hiddenWaves');
    return spec;
}

/**
 * Runs the audit unit guard BEFORE invoking simulateFn. Returns both the simulation result
 * and invocation metadata so tests can verify simulateFn was never called when guard blocks.
 */
export function simulateWithUnitGuard(spec, topology, options = {}, simulateFn = simulateArchitecture) {
    assertUnitBoundaries(spec);
    return simulateFn(spec, topology, options);
}

function slaThresholds(spec) {
    const sla = spec.sla;
    const hardBudgetUsd = sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd ?? 1e9;
    return {
        maxP95Ms: sla.maxP95Ms,
        maxP99Ms: sla.maxP99Ms ?? sla.maxP95Ms * 2.5,
        maxErrorRate: sla.maxErrorRate,
        minAvailability: sla.minAvailability ?? (1 - sla.maxErrorRate),
        minThroughputRps: sla.minThroughputRps,
        hardBudgetUsd,
        silverBudgetUsd: sla.silverBudgetUsd ?? hardBudgetUsd * 0.85,
        goldBudgetUsd: sla.goldBudgetUsd ?? hardBudgetUsd * 0.65,
    };
}

/**
 * Visibility-flipped local diagnostic spec: moves hidden waves into publicWaves (preserving
 * array order, ids and hiddenFaultSchedules) so the engine's sanitized wave preview exposes
 * per-wave aggregate numbers for local audit group counting only. Physics invariance against
 * the untouched submit run is checked explicitly on every use (probeInvariantOk).
 */
export function buildAllWavesProbeSpec(spec) {
    return {
        ...clone(spec),
        publicWaves: [...clone(spec.publicWaves), ...clone(spec.hiddenWaves || []).map((w) => ({ ...w, visibility: 'public' }))],
        hiddenWaves: [],
    };
}

function summarizeWaveMetrics(waves, thresholds, monthlyCostUsd) {
    const p95s = waves.map((w) => w.p95LatencyMs ?? 0);
    const p99s = waves.map((w) => w.p99LatencyMs ?? 0);
    const errs = waves.map((w) => w.errorRate ?? 0);
    const avails = waves.map((w) => w.availability ?? 1);
    const tps = waves.map((w) => w.throughputRps ?? 0);
    const latBad = waves.filter((w) => (w.p95LatencyMs ?? 0) > thresholds.maxP95Ms || (w.p99LatencyMs ?? 0) > thresholds.maxP99Ms);
    const errBad = waves.filter((w) => (w.errorRate ?? 0) > thresholds.maxErrorRate || (w.availability ?? 1) < thresholds.minAvailability);
    const tpBad = thresholds.minThroughputRps !== undefined ? waves.filter((w) => (w.throughputRps ?? 0) < thresholds.minThroughputRps) : [];
    const groups = [];
    if (latBad.length) groups.push('latency');
    if (errBad.length) groups.push('error_availability');
    if (tpBad.length) groups.push('throughput');
    if (monthlyCostUsd > thresholds.hardBudgetUsd) groups.push('budget');
    return {
        groups,
        maxP95Ms: p95s.length ? round3(Math.max(...p95s)) : 0,
        maxP99Ms: p99s.length ? round3(Math.max(...p99s)) : 0,
        maxErrorRate: errs.length ? round3(Math.max(...errs)) : 0,
        minAvailability: avails.length ? round3(Math.min(...avails)) : 1,
        minThroughputRpsObserved: tps.length ? round3(Math.min(...tps)) : null,
        monthlyCostUsd,
        failingWaves: {
            latency: latBad.map((w) => ({ waveId: w.waveId, p95LatencyMs: w.p95LatencyMs, p99LatencyMs: w.p99LatencyMs })),
            error_availability: errBad.map((w) => ({ waveId: w.waveId, errorRate: w.errorRate, availability: w.availability })),
            throughput: tpBad.map((w) => ({ waveId: w.waveId, throughputRps: w.throughputRps })),
        },
    };
}

export function assessSubmitWithProbe(spec, topology) {
    const result = simulateArchitecture(spec, topology, { purpose: 'submit' });
    const probe = simulateArchitecture(buildAllWavesProbeSpec(spec), topology, { purpose: 'submit' });
    const probeInvariantOk = probe.verdict === result.verdict
        && probe.reasonCode === result.reasonCode
        && probe.stars === result.stars
        && probe.monthlyCostUsd === result.monthlyCostUsd
        && probe.sloMet === result.sloMet
        && JSON.stringify(probe.crashReport.crashes) === JSON.stringify(result.crashReport.crashes);

    const thresholds = slaThresholds(spec);
    const allWaves = summarizeWaveMetrics(probe.systemDesignPreview.waves || [], thresholds, result.monthlyCostUsd);
    const publicPreviewWaves = result.systemDesignPreview.waves || [];
    const publicWaveMetrics = summarizeWaveMetrics(publicPreviewWaves, thresholds, result.monthlyCostUsd);
    const nonBudgetCrashes = result.crashReport.crashes.filter((c) => !BUDGET_REASON_CODES.has(c.reasonCode));
    const firstCrash = result.crashReport.crashes[0] || null;
    return {
        result,
        probeInvariantOk,
        thresholds,
        allWaves,
        publicWaveMetrics,
        summary: result.systemDesignPreview.summary || {},
        violatedGroups: allWaves.groups,
        publicWaveViolatedGroups: publicWaveMetrics.groups,
        nonBudgetCrashCount: nonBudgetCrashes.length,
        crashReasonCodes: [...new Set(result.crashReport.crashes.map((c) => c.reasonCode))],
        firstCrash,
        cleanSingleGroupReason: allWaves.groups.length === 1
            && probeInvariantOk
            && nonBudgetCrashes.length === 0
            && GROUP_REASON_CODES[allWaves.groups[0]].includes(result.reasonCode),
    };
}

export function diffNormalizedTopologies(base, candidate) {
    const aNodes = new Map(base.nodes.map((n) => [n.id, n]));
    const bNodes = new Map(candidate.nodes.map((n) => [n.id, n]));
    const out = {
        nodeAdded: 0,
        nodeRemoved: 0,
        nodeFieldChanges: 0,
        edgeAdded: 0,
        edgeRemoved: 0,
        totalChangedFields: 0,
        changes: [],
    };
    for (const [id] of aNodes) {
        if (!bNodes.has(id)) {
            out.nodeRemoved++;
            out.changes.push({ path: `nodes[${id}]`, from: 'present', to: 'removed' });
        }
    }
    for (const [id, n] of bNodes) {
        const o = aNodes.get(id);
        if (!o) {
            out.nodeAdded++;
            out.changes.push({ path: `nodes[${id}]`, from: 'absent', to: `${n.type}:${n.tier}x${n.replicas}` });
            continue;
        }
        for (const key of ['type', 'tier', 'replicas']) {
            if (o[key] !== n[key]) {
                out.nodeFieldChanges++;
                out.changes.push({ path: `${id}.${key}`, from: o[key], to: n[key] });
            }
        }
        const keys = new Set([...Object.keys(o.config || {}), ...Object.keys(n.config || {})].sort());
        for (const key of keys) {
            const before = o.config?.[key];
            const after = n.config?.[key];
            if (JSON.stringify(before) !== JSON.stringify(after)) {
                out.nodeFieldChanges++;
                out.changes.push({ path: `${id}.config.${key}`, from: before === undefined ? '(unset)' : before, to: after === undefined ? '(unset)' : after });
            }
        }
    }
    const edgeKey = (e) => `${e.from}->${e.to}:${e.kind}:${e.weight ?? ''}`;
    const aEdges = new Set(base.edges.map(edgeKey));
    const bEdges = new Set(candidate.edges.map(edgeKey));
    for (const e of aEdges) {
        if (!bEdges.has(e)) {
            out.edgeRemoved++;
            out.changes.push({ path: `edge ${e}`, from: 'present', to: 'removed' });
        }
    }
    for (const e of bEdges) {
        if (!aEdges.has(e)) {
            out.edgeAdded++;
            out.changes.push({ path: `edge ${e}`, from: 'absent', to: 'added' });
        }
    }
    out.totalChangedFields = out.nodeAdded + out.nodeRemoved + out.nodeFieldChanges + out.edgeAdded + out.edgeRemoved;
    return out;
}

function overshootForGroup(assessed, group) {
    const { allWaves, thresholds } = assessed;
    if (group === 'budget') return round3((allWaves.monthlyCostUsd - thresholds.hardBudgetUsd) / thresholds.hardBudgetUsd);
    if (group === 'latency') {
        const bad = allWaves.failingWaves.latency;
        const ratios = bad.map((w) => Math.max(w.p95LatencyMs / thresholds.maxP95Ms - 1, w.p99LatencyMs / thresholds.maxP99Ms - 1));
        return Math.round(Math.max(...ratios) * 100000) / 100000;
    }
    if (group === 'error_availability') {
        const bad = allWaves.failingWaves.error_availability;
        const ratios = bad.map((w) => Math.max(
            (w.errorRate - thresholds.maxErrorRate) / Math.max(1e-9, thresholds.maxErrorRate),
            (thresholds.minAvailability - w.availability) / Math.max(1e-9, thresholds.minAvailability),
        ));
        return Math.round(Math.max(...ratios) * 100000) / 100000;
    }
    return Math.max(...allWaves.failingWaves.throughput.map((w) => (thresholds.minThroughputRps - w.throughputRps) / Math.max(1, thresholds.minThroughputRps)));
}

function buildNearMissCandidates(spec, refTopology) {
    const out = [];
    const seen = new Set();
    const add = (label, fieldPath, mutate) => {
        const topology = clone(refTopology);
        mutate(topology);
        const key = JSON.stringify(topology);
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ label, fieldPath, topology });
    };
    const peakRps = Math.max(1, ...spec.publicWaves.map((w) => w.rps || 0), ...(spec.hiddenWaves || []).map((w) => w.rps || 0));
    for (const n of refTopology.nodes) {
        const ti = TIERS.indexOf(n.tier || 't1_starter');
        if (ti > 0) add(`${n.id}.tier: ${n.tier} -> ${TIERS[ti - 1]}`, `${n.id}.tier`, (t) => { t.nodes.find((x) => x.id === n.id).tier = TIERS[ti - 1]; });
        if (ti < 3) add(`${n.id}.tier: ${n.tier} -> ${TIERS[ti + 1]}`, `${n.id}.tier`, (t) => { t.nodes.find((x) => x.id === n.id).tier = TIERS[ti + 1]; });
        const r0 = n.replicas || 1;
        for (let r = 1; r <= Math.min(100, r0 + 24); r++) {
            if (r !== r0) add(`${n.id}.replicas: ${r0} -> ${r}`, `${n.id}.replicas`, (t) => { t.nodes.find((x) => x.id === n.id).replicas = r; });
        }
        const cfg = n.config || {};
        const addCfg = (key, values) => {
            for (const v of [...new Set(values.map((x) => (typeof x === 'number' ? round3(x) : x)))]) {
                if (cfg[key] === v) continue;
                add(`${n.id}.config.${key}: ${JSON.stringify(cfg[key])} -> ${JSON.stringify(v)}`, `${n.id}.config.${key}`, (t) => {
                    const node = t.nodes.find((x) => x.id === n.id);
                    node.config = { ...(node.config || {}), [key]: v };
                });
            }
        };
        if (n.type === 'api_gateway' || cfg.rateLimitRps !== undefined) {
            const cur = cfg.rateLimitRps ?? 0;
            addCfg('rateLimitRps', [...Array.from({ length: 50 }, (_, i) => peakRps * (0.2 + i * 0.015)), cur * 0.5, cur * 0.8, cur * 1.2]);
        }
        if (n.type === 'redis_cache' || cfg.ttlSeconds !== undefined) {
            addCfg('ttlSeconds', [0, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120, 300]);
            addCfg('singleflightLock', [true, false]);
            addCfg('cacheHitRatio', Array.from({ length: 38 }, (_, i) => 0.1 + i * 0.02));
        }
        if (cfg.staticOffloadRatio !== undefined || n.type === 'dns_cdn') addCfg('staticOffloadRatio', Array.from({ length: 18 }, (_, i) => 0.1 + i * 0.04));
        if (cfg.botBlockRatio !== undefined || n.type === 'guardrail_waf') addCfg('botBlockRatio', Array.from({ length: 18 }, (_, i) => 0.1 + i * 0.04));
        if (cfg.standbyMultiAz !== undefined || ['primary_db', 'sharded_db', 'app_server', 'load_balancer', 'redis_cache'].includes(n.type)) addCfg('standbyMultiAz', [true, false]);
        if (cfg.shardCount !== undefined || n.type === 'sharded_db') {
            addCfg('shardCount', [2, 3, 4, 5, 6, 8, 10, 12]);
            addCfg('shardKeyQuality', ['balanced', 'poor_hot_key']);
        }
        if (n.type === 'app_server') {
            addCfg('dbPoolSize', [5, 10, 15, 20, 30, 40, 60, 100]);
            addCfg('retryPolicy', ['none', 'immediate', 'exponential_backoff']);
            addCfg('circuitBreaker', [true, false]);
        }
        if (n.type === 'llm_router') {
            addCfg('tieredRouting', [true, false]);
            addCfg('maxTokensPerReq', [200, 300, 400, 500, 600, 800, 1000, 1500, 2000]);
        }
        if (cfg.queueMaxDepth !== undefined || n.type === 'message_queue') addCfg('queueMaxDepth', [200, 500, 1000, 2000, 5000, 10000, 20000]);
        if (cfg.readReplicaRatio !== undefined || n.type === 'read_replica') {
            addCfg('readReplicaRatio', [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.88, 0.9, 0.92]);
            addCfg('replicaLagMs', [100, 200, 300, 500, 1000]);
        }
        if (cfg.semanticCache !== undefined) addCfg('semanticCache', [true, false]);
    }
    return out;
}

function nearMissMetricsSnapshot(assessed) {
    return {
        publicSummary: assessed.summary,
        publicWaveMaxP95Ms: assessed.publicWaveMetrics.maxP95Ms,
        publicWaveMaxErrorRate: assessed.publicWaveMetrics.maxErrorRate,
        allWavesMaxP95Ms: assessed.allWaves.maxP95Ms,
        allWavesMaxP99Ms: assessed.allWaves.maxP99Ms,
        allWavesMaxErrorRate: assessed.allWaves.maxErrorRate,
        allWavesMinAvailability: assessed.allWaves.minAvailability,
        monthlyCostUsd: assessed.result.monthlyCostUsd,
        hardBudgetUsd: assessed.thresholds.hardBudgetUsd,
        goldBudgetUsd: assessed.thresholds.goldBudgetUsd,
        silverBudgetUsd: assessed.thresholds.silverBudgetUsd,
        slaMaxP95Ms: assessed.thresholds.maxP95Ms,
        slaMaxP99Ms: assessed.thresholds.maxP99Ms,
        slaMaxErrorRate: assessed.thresholds.maxErrorRate,
        slaMinAvailability: assessed.thresholds.minAvailability,
    };
}

function selectNearMiss(spec, slug, referenceRaw, referenceAssessed, manifestMutants) {
    const refNorm = validateTopologySource(referenceRaw, spec.allowedComponents);
    const mutantTrials = manifestMutants.map((raw, index) => {
        try {
            const norm = validateTopologySource(raw, spec.allowedComponents);
            const assessed = assessSubmitWithProbe(spec, raw);
            const diff = diffNormalizedTopologies(refNorm, norm);
            const qualifiesNearMiss = assessed.result.verdict === 'WA'
                && assessed.violatedGroups.length === 1
                && diff.totalChangedFields <= NEAR_MISS_MAX_CHANGED_FIELDS
                && assessed.cleanSingleGroupReason;
            return {
                source: `manifest-mutant[${index}]`,
                verdict: assessed.result.verdict,
                reasonCode: assessed.result.reasonCode,
                stars: assessed.result.stars,
                monthlyCostUsd: assessed.result.monthlyCostUsd,
                violatedGroups: assessed.violatedGroups,
                publicWaveViolatedGroups: assessed.publicWaveViolatedGroups,
                crashReasonCodes: assessed.crashReasonCodes,
                changedFieldCount: diff.totalChangedFields,
                changes: diff.changes,
                cleanSingleGroupReason: assessed.cleanSingleGroupReason,
                qualifiesNearMiss,
            };
        } catch (err) {
            return { source: `manifest-mutant[${index}]`, error: err.code || err.message, qualifiesNearMiss: false };
        }
    });

    const qualifyingMutants = mutantTrials.filter((t) => t.qualifiesNearMiss);
    const candidateLogs = [];
    const cleanCandidates = [];
    for (const candidate of buildNearMissCandidates(spec, refNorm)) {
        let schemaValid = true;
        try {
            validateTopologySource(candidate.topology, spec.allowedComponents);
        } catch (err) {
            schemaValid = false;
            candidateLogs.push({ label: candidate.label, fieldPath: candidate.fieldPath, schemaValid, error: err.code || err.message });
        }
        if (!schemaValid) continue;
        const res = simulateArchitecture(spec, candidate.topology, { purpose: 'submit' });
        const baseLog = {
            label: candidate.label,
            fieldPath: candidate.fieldPath,
            schemaValid: true,
            verdict: res.verdict,
            reasonCode: res.reasonCode,
            stars: res.stars,
            monthlyCostUsd: res.monthlyCostUsd,
        };
        if (res.verdict !== 'WA' || res.stars !== 0) {
            candidateLogs.push({ ...baseLog, eligibleOneGroupWa: false });
            continue;
        }
        const assessed = assessSubmitWithProbe(spec, candidate.topology);
        const norm = validateTopologySource(candidate.topology, spec.allowedComponents);
        const diff = diffNormalizedTopologies(refNorm, norm);
        const oneGroup = assessed.probeInvariantOk && assessed.violatedGroups.length === 1 && diff.totalChangedFields === 1;
        const eligible = oneGroup && assessed.cleanSingleGroupReason;
        const group = oneGroup ? assessed.violatedGroups[0] : null;
        candidateLogs.push({
            ...baseLog,
            violatedGroups: assessed.violatedGroups,
            publicWaveViolatedGroups: assessed.publicWaveViolatedGroups,
            probeInvariantOk: assessed.probeInvariantOk,
            changedFieldCount: diff.totalChangedFields,
            cleanSingleGroupReason: assessed.cleanSingleGroupReason,
            overshootRatio: group ? overshootForGroup(assessed, group) : null,
            eligibleOneGroupWa: eligible,
        });
        if (eligible) {
            cleanCandidates.push({ ...candidate, topologyNormalized: norm, assessed, diff, group, overshootRatio: overshootForGroup(assessed, group) });
        }
    }

    // Preference order rotates across levels to exercise all SLA dimensions while always
    // staying inside cleanSingleGroupReason (exact 1 breached SLA group, matching reasonCode,
    // zero non-budget crashes, exactly 1 topology leaf field changed from reference).
    const preferenceOrders = [
        ['latency', 'budget', 'error_availability'],
        ['budget', 'latency', 'error_availability'],
        ['error_availability', 'latency', 'budget'],
    ];
    // Deterministic rotation keyed by slug index (01..20) for derived candidates.
    const levelNumber = Number(slug.slice(0, 2));
    const orderedPreference = preferenceOrders[(levelNumber - 1) % 3];

    qualifyingMutants.sort((a, b) => a.changedFieldCount - b.changedFieldCount || a.source.localeCompare(b.source));
    let selected = null;
    if (qualifyingMutants.length > 0) {
        const originalIndex = qualifyingMutants[0].source.match(/\[(\d+)\]/)[1];
        const chosenMutant = manifestMutants[Number(originalIndex)];
        const assessed = assessSubmitWithProbe(spec, chosenMutant);
        const norm = validateTopologySource(chosenMutant, spec.allowedComponents);
        const diff = diffNormalizedTopologies(refNorm, norm);
        selected = {
            source: `manifest-mutant[${originalIndex}]`,
            topology: chosenMutant,
            topologyNormalized: norm,
            label: `manifest-mutant[${originalIndex}]`,
            changes: diff.changes,
            changedFieldCount: diff.totalChangedFields,
            assessed,
            overshootRatio: overshootForGroup(assessed, assessed.violatedGroups[0]),
            selectionPath: 'manifest-mutant-first (qualified: WA, 1 group, <=2 changed fields, clean reasonCode)',
        };
    } else {
        cleanCandidates.sort((a, b) => a.overshootRatio - b.overshootRatio || a.label.localeCompare(b.label));
        for (const group of orderedPreference) {
            const match = cleanCandidates.find((c) => c.group === group);
            if (match) {
                selected = {
                    source: 'derived-minimal',
                    topology: match.topology,
                    topologyNormalized: match.topologyNormalized,
                    label: match.label,
                    changes: match.diff.changes,
                    changedFieldCount: match.diff.totalChangedFields,
                    assessed: match.assessed,
                    overshootRatio: match.overshootRatio,
                    targetPreferenceGroup: group,
                    selectionPath: 'derived-minimal after all manifest mutants failed strict near-miss criteria',
                    orderedPreference,
                };
                break;
            }
        }
    }

    if (selected) {
        selected.beforeMetrics = nearMissMetricsSnapshot(referenceAssessed);
        selected.afterMetrics = nearMissMetricsSnapshot(selected.assessed);
    }

    return {
        mutantTrials,
        qualifyingManifestMutantCount: qualifyingMutants.length,
        derivedCandidatesEvaluated: candidateLogs.length,
        derivedEligibleCount: cleanCandidates.length,
        candidateLog: candidateLogs,
        selected,
    };
}

function findAlternativeTopologies(spec, refTopology) {
    const refNorm = validateTopologySource(refTopology, spec.allowedComponents);
    const refRes = simulateArchitecture(spec, refNorm, { purpose: 'submit' });
    const nonIngress = (refRes.systemDesignPreview.nodeLoad || [])
        .filter((n) => n.type !== 'client_ingress')
        .slice()
        .sort((a, b) => a.peakUtilization - b.peakUtilization || a.nodeId.localeCompare(b.nodeId));

    const attempts = [];
    for (const nl of nonIngress) {
        attempts.push({
            kind: 'replicas-plus-one',
            label: `${nl.nodeId}.replicas +1 (public peakUtilization ${nl.peakUtilization})`,
            mutate: (t) => { const n = t.nodes.find((x) => x.id === nl.nodeId); n.replicas = (n.replicas ?? 1) + 1; },
        });
    }
    for (const nl of nonIngress) {
        const cur = refNorm.nodes.find((n) => n.id === nl.nodeId);
        const ti = TIERS.indexOf(cur.tier || 't1_starter');
        if (ti < TIERS.length - 1) {
            attempts.push({
                kind: 'tier-upgrade',
                label: `${nl.nodeId}.tier ${cur.tier} -> ${TIERS[ti + 1]}`,
                mutate: (t) => { t.nodes.find((x) => x.id === nl.nodeId).tier = TIERS[ti + 1]; },
            });
        }
    }

    const trials = [];
    const accepted = [];
    for (const attempt of attempts) {
        const topology = clone(refNorm);
        attempt.mutate(topology);
        const entry = { kind: attempt.kind, label: attempt.label };
        try {
            const norm = validateTopologySource(topology, spec.allowedComponents);
            const res = simulateArchitecture(spec, norm, { purpose: 'submit' });
            entry.verdict = res.verdict;
            entry.reasonCode = res.reasonCode;
            entry.stars = res.stars;
            entry.monthlyCostUsd = res.monthlyCostUsd;
            entry.schemaValid = true;
            if (res.verdict === 'AC' && JSON.stringify(norm) !== JSON.stringify(refNorm)) {
                entry.accepted = true;
                accepted.push({ ...entry, topology: norm, topologyJson: JSON.stringify(norm) });
            } else {
                entry.accepted = false;
            }
        } catch (err) {
            entry.schemaValid = false;
            entry.error = err.code || err.message;
            entry.accepted = false;
        }
        trials.push(entry);
    }

    const primary = accepted[0] || null;
    const secondary = accepted.find((a) => a.kind !== primary?.kind || a.label.split('.')[0] !== primary.label.split('.')[0]) || null;
    return {
        referenceDiffCountCheck: trials.length,
        trials,
        acceptedCount: accepted.length,
        primary: primary ? { ...stripTopologyStrings(primary), diff: diffNormalizedTopologies(refNorm, primary.topology).changes } : null,
        secondary: secondary ? { ...stripTopologyStrings(secondary), diff: diffNormalizedTopologies(refNorm, secondary.topology).changes } : null,
    };
}

function stripTopologyStrings(entry) {
    const { topologyJson, ...rest } = entry;
    void topologyJson;
    return rest;
}

function checkStarBoundaries(spec, referenceRaw) {
    const refNorm = validateTopologySource(referenceRaw, spec.allowedComponents);
    const refRun = simulateArchitecture(spec, refNorm, { purpose: 'submit' });
    const cost = refRun.monthlyCostUsd;
    const gold = spec.sla.goldBudgetUsd;
    const silver = spec.sla.silverBudgetUsd;
    const hard = spec.sla.hardBudgetUsd;

    // Discrete real topology variants under the UNCHANGED published sla.
    const variants = [];
    for (const n of refNorm.nodes) {
        const r0 = n.replicas || 1;
        for (const delta of [-1, 1, 2, 3, 4, 6, 10]) {
            const r = r0 + delta;
            if (r >= 1 && r <= 100 && r !== r0) {
                variants.push({
                    label: `${n.id}.replicas ${r0}->${r}`,
                    mutate: (t) => { t.nodes.find((x) => x.id === n.id).replicas = r; },
                });
            }
        }
        const ti = TIERS.indexOf(n.tier || 't1_starter');
        if (ti > 0) variants.push({ label: `${n.id}.tier down`, mutate: (t) => { t.nodes.find((x) => x.id === n.id).tier = TIERS[ti - 1]; } });
        if (ti < 3) variants.push({ label: `${n.id}.tier up`, mutate: (t) => { t.nodes.find((x) => x.id === n.id).tier = TIERS[ti + 1]; } });
        variants.push({
            label: `${n.id}.standbyMultiAz toggle`,
            mutate: (t) => { const nn = t.nodes.find((x) => x.id === n.id); nn.config = { ...(nn.config || {}), standbyMultiAz: !nn.config?.standbyMultiAz }; },
        });
    }
    const acCosts = new Map();
    let starRuleMismatches = 0;
    for (const v of variants) {
        const t = clone(refNorm);
        v.mutate(t);
        try { validateTopologySource(t, spec.allowedComponents); } catch { continue; }
        const r = simulateArchitecture(spec, t, { purpose: 'submit' });
        if (r.verdict === 'AC') {
            const expectedStars = r.monthlyCostUsd <= gold ? 3 : (r.monthlyCostUsd <= silver ? 2 : 1);
            if (r.stars !== expectedStars) starRuleMismatches++;
            if (!acCosts.has(r.monthlyCostUsd)) acCosts.set(r.monthlyCostUsd, { label: v.label, monthlyCostUsd: r.monthlyCostUsd, stars: r.stars });
        }
    }
    acCosts.set(refRun.monthlyCostUsd, { label: 'reference', monthlyCostUsd: refRun.monthlyCostUsd, stars: refRun.stars });
    const costs = [...acCosts.values()].sort((a, b) => a.monthlyCostUsd - b.monthlyCostUsd);
    const nearest = (predicate, pickFn) => {
        const list = costs.filter(predicate);
        return list.length ? pickFn(list) : null;
    };
    const nearestTo = (list, target) => list.reduce((best, x) => (Math.abs(x.monthlyCostUsd - target) < Math.abs(best.monthlyCostUsd - target) ? x : best), list[0]);

    const discrete = {
        goldAtOrBelow: nearest((c) => c.monthlyCostUsd <= gold, (l) => l[l.length - 1]),
        goldStrictlyBelow: nearest((c) => c.monthlyCostUsd < gold, (l) => l[l.length - 1]),
        goldAbove: nearest((c) => c.monthlyCostUsd > gold, (l) => l[0]),
        silverBelow: nearest((c) => c.monthlyCostUsd <= silver && c.monthlyCostUsd > gold, (l) => l[l.length - 1]),
        silverAbove: nearest((c) => c.monthlyCostUsd > silver, (l) => l[0]),
        nearestGoldOverall: nearest(() => true, (l) => nearestTo(l, gold)),
        nearestSilverOverall: nearest(() => true, (l) => nearestTo(l, silver)),
        hardNearestBelow: nearest((c) => c.monthlyCostUsd <= hard, (l) => l[l.length - 1]),
        distinctAcCostSamples: costs.length,
        starRuleMismatches,
    };
    discrete.goldGapAtOrBelowUsd = discrete.goldAtOrBelow ? round3(gold - discrete.goldAtOrBelow.monthlyCostUsd) : null;
    discrete.goldGapAboveUsd = discrete.goldAbove ? round3(discrete.goldAbove.monthlyCostUsd - gold) : null;
    discrete.silverGapAboveUsd = discrete.silverAbove ? round3(discrete.silverAbove.monthlyCostUsd - silver) : null;

    // Exact boundary equality / +/-0.001 USD probes: cloned in-memory spec with threshold pinned
    // to the measured monthlyCostUsd of the real reference topology, run through real simulateArchitecture.
    const runWithSla = (slaOverride) => {
        const probeSpec = { ...clone(spec), sla: { ...clone(spec.sla), ...slaOverride } };
        const r = simulateArchitecture(probeSpec, refNorm, { purpose: 'submit' });
        return { verdict: r.verdict, stars: r.stars, monthlyCostUsd: r.monthlyCostUsd, reasonCode: r.reasonCode };
    };
    const exactBoundary = {
        method: 'in-memory cloned sla budget pinned to measured reference monthlyCostUsd; real simulateArchitecture runs',
        goldExact: { threshold: cost, ...runWithSla({ goldBudgetUsd: cost }) },
        goldJustBelowCost: { threshold: round3(cost - 0.001), ...runWithSla({ goldBudgetUsd: round3(cost - 0.001) }) },
        silverExact: { threshold: cost, goldBudgetOverride: round3(cost - 1), ...runWithSla({ goldBudgetUsd: round3(cost - 1), silverBudgetUsd: cost }) },
        silverJustBelowCost: { threshold: round3(cost - 0.001), goldBudgetOverride: round3(cost - 1), ...runWithSla({ goldBudgetUsd: round3(cost - 1), silverBudgetUsd: round3(cost - 0.001) }) },
        hardExact: { threshold: cost, ...runWithSla({ hardBudgetUsd: cost }) },
        hardJustBelowCost: { threshold: round3(cost - 0.001), ...runWithSla({ hardBudgetUsd: round3(cost - 0.001) }) },
    };
    exactBoundary.ok = exactBoundary.goldExact.verdict === 'AC' && exactBoundary.goldExact.stars === 3
        && exactBoundary.goldJustBelowCost.verdict === 'AC' && exactBoundary.goldJustBelowCost.stars === 2
        && exactBoundary.silverExact.verdict === 'AC' && exactBoundary.silverExact.stars === 2
        && exactBoundary.silverJustBelowCost.verdict === 'AC' && exactBoundary.silverJustBelowCost.stars === 1
        && exactBoundary.hardExact.verdict === 'AC'
        && exactBoundary.hardJustBelowCost.verdict === 'WA' && exactBoundary.hardJustBelowCost.stars === 0
        && starRuleMismatches === 0;

    return { discrete, exactBoundary, starRuleMismatches };
}

function checkPrivacyAndLeakage(spec, referenceRaw, nearMissRaw, problemId, slug, manifest, raw) {
    const publicSpec = domain.publicSystemDesignSpec(spec);
    const pub = domain.publicProblem({ _id: `rev-${slug}`, manifest }, { docId: problemId });
    const pubJson = JSON.stringify(pub);
    const pubSpecJson = JSON.stringify(pub.systemDesign);
    const hiddenIds = (spec.hiddenWaves || []).map((h) => h.id).filter(Boolean);
    const hiddenTitles = (spec.hiddenWaves || []).map((h) => h.title).filter(Boolean);

    const leaksIn = (json) => ({
        hiddenWaveIds: hiddenIds.filter((id) => json.includes(id)),
        hiddenWaveTitles: hiddenTitles.filter((t) => json.includes(t)),
        hasHiddenWavesKey: json.includes('hiddenWaves'),
    });

    const runRes = simulateArchitecture(spec, referenceRaw, { purpose: 'run' });
    const submitRef = simulateArchitecture(spec, referenceRaw, { purpose: 'submit' });
    const submitNearMiss = simulateArchitecture(spec, nearMissRaw, { purpose: 'submit' });
    const runPreviewJson = JSON.stringify(runRes.systemDesignPreview);
    const submitRefPreviewJson = JSON.stringify(submitRef.systemDesignPreview);
    const submitNmPreviewJson = JSON.stringify(submitNearMiss.systemDesignPreview);
    const runWavesAllPublic = runRes.systemDesignPreview.waves.every((w) => w.visibility === 'public');
    const runTimelineAllPublic = runRes.systemDesignPreview.timeline.every((t) => t.visibility === 'public');
    const subWavesAllPublic = submitNearMiss.systemDesignPreview.waves.every((w) => w.visibility === 'public')
        && submitNearMiss.systemDesignPreview.timeline.every((t) => t.visibility === 'public');

    let executorChecked = false;
    let executorError = null;
    return (async () => {
        const exec = createSysDesignExecutor();
        const execSubmitRef = await exec({
            mode: 'system_design',
            runtimeId: 'sysdesign_sim',
            purpose: 'submit',
            source: referenceRaw,
            execution: { systemDesign: spec, limits: { maxSourceBytes: 262144 } },
        }, new AbortController().signal);
        const execSubmitNearMiss = await exec({
            mode: 'system_design',
            runtimeId: 'sysdesign_sim',
            purpose: 'submit',
            source: typeof nearMissRaw === 'string' ? nearMissRaw : JSON.stringify(nearMissRaw),
            execution: { systemDesign: spec, limits: { maxSourceBytes: 262144 } },
        }, new AbortController().signal);
        const execRefJson = JSON.stringify(execSubmitRef);
        const execNmJson = JSON.stringify(execSubmitNearMiss);
        executorChecked = true;

        const previewPurposeError = (() => {
            try {
                simulateArchitecture(spec, referenceRaw, { purpose: 'preview' });
                return null;
            } catch (err) {
                return { name: err.name, code: err.code || null, message: err.message };
            }
        })();

        const checks = {
            publicProblemNoHiddenWavesKey: !Object.hasOwn(pub.systemDesign, 'hiddenWaves') && !publicSpec.hiddenWaves && !pubSpecJson.includes('hiddenWaves'),
            publicProblemNoHiddenWaveIds: hiddenIds.every((id) => !pubJson.includes(id)),
            publicProblemSpecNoHiddenTitles: hiddenTitles.every((t) => !pubSpecJson.includes(t)),
            publicProblemNoHiddenFaultSchedules: !Object.hasOwn(pub.systemDesign, 'hiddenFaultSchedules'),
            runTotalIsPublicOnly: runRes.total === spec.publicWaves.length && runRes.total < (spec.publicWaves.length + (spec.hiddenWaves || []).length),
            runPreviewNoLeak: runPreviewJson.indexOf('hiddenWaves') === -1
                && leaksIn(runPreviewJson).hiddenWaveIds.length === 0
                && leaksIn(runPreviewJson).hiddenWaveTitles.length === 0
                && runWavesAllPublic && runTimelineAllPublic,
            submitTotalGradesHiddenWaves: submitRef.total === spec.publicWaves.length + (spec.hiddenWaves || []).length,
            submitReferencePreviewNoLeak: leaksIn(submitRefPreviewJson).hiddenWaveIds.length === 0
                && leaksIn(submitRefPreviewJson).hiddenWaveTitles.length === 0
                && !submitRefPreviewJson.includes('hiddenWaves')
                && subWavesAllPublic,
            submitNearMissWaPreviewNoLeak: submitNearMiss.verdict === 'WA'
                && leaksIn(submitNmPreviewJson).hiddenWaveIds.length === 0
                && leaksIn(submitNmPreviewJson).hiddenWaveTitles.length === 0
                && !submitNmPreviewJson.includes('hiddenWaves')
                && subWavesAllPublic,
            executorResultsNoLeak: !execRefJson.includes('crashReport') && !execNmJson.includes('crashReport')
                && leaksIn(execRefJson).hiddenWaveIds.length === 0 && leaksIn(execNmJson).hiddenWaveIds.length === 0
                && leaksIn(execRefJson).hiddenWaveTitles.length === 0 && leaksIn(execNmJson).hiddenWaveTitles.length === 0,
            executorNonAcOmitsStars: submitNearMiss.verdict !== 'AC' ? !Object.hasOwn(execSubmitNearMiss, 'stars') : true,
            previewPurposeRejected: previewPurposeError?.code === 'UNKNOWN_PURPOSE',
        };

        return {
            slug,
            hiddenWaveCount: (spec.hiddenWaves || []).length,
            hiddenWaveIdsInEvidenceInternalOnly: hiddenIds,
            publicSystemDesignKeys: Object.keys(pub.systemDesign).sort(),
            publicWaveCount: spec.publicWaves.length,
            runTotal: runRes.total,
            submitTotal: submitResTotal(submitRef),
            nearMissVerdict: submitNearMiss.verdict,
            nearMissReasonCode: submitNearMiss.reasonCode,
            executorNearMissVerdict: execSubmitNearMiss.verdict,
            previewPurposeError,
            runLeaks: leaksIn(runPreviewJson),
            submitNearMissLeaks: leaksIn(submitNmPreviewJson),
            executorChecked,
            executorError,
            checks,
            ok: Object.values(checks).every(Boolean),
        };
    })();
}

function submitResTotal(res) {
    return res.total;
}

export function runUnitBoundaryChecks(spec, referenceRaw) {
    const refNorm = validateTopologySource(referenceRaw, spec.allowedComponents);
    const cacheNode = refNorm.nodes.find((n) => n.type === 'redis_cache') || refNorm.nodes.find((n) => n.type !== 'client_ingress');

    const ratioCase = (fieldKey, goodValue, badValue) => {
        const goodTopo = clone(refNorm);
        const badTopo = clone(refNorm);
        const gNode = goodTopo.nodes.find((n) => n.id === cacheNode.id);
        const bNode = badTopo.nodes.find((n) => n.id === cacheNode.id);
        gNode.config = { ...(gNode.config || {}), [fieldKey]: goodValue };
        bNode.config = { ...(bNode.config || {}), [fieldKey]: badValue };
        let validatorThrew = false;
        let validatorError = null;
        try { validateTopologySource(badTopo, spec.allowedComponents); } catch (err) {
            validatorThrew = true;
            validatorError = { name: err.name, code: err.code, field: err.field, isSysDesignValidationError: err instanceof SysDesignValidationError };
        }
        const simResult = simulateArchitecture(spec, badTopo, { purpose: 'submit' });
        return {
            goodValue,
            badValue,
            nodeId: cacheNode.id,
            field: `config.${fieldKey}`,
            goodPassesTopologyValidator: (() => { try { validateTopologySource(goodTopo, spec.allowedComponents); return true; } catch { return false; } })(),
            validateTopologySourceThrew: validatorThrew,
            validatorError,
            simulateArchitectureVerdict: simResult.verdict,
            simulateArchitectureStars: simResult.stars,
            simulateArchitectureReasonCode: simResult.reasonCode,
            simulateArchitectureSloMet: simResult.sloMet,
        };
    };

    const cacheHit = ratioCase('cacheHitRatio', 0.75, 75);
    const offload = ratioCase('staticOffloadRatio', 0.85, 85);

    // SLA maxErrorRate percent unit error (5 meaning 5% instead of 0.05): engine spec validator throws.
    const badErrorSpec = clone(spec);
    badErrorSpec.sla.maxErrorRate = 5;
    let maxErrSpecThrew = false;
    let maxErrSpecField = null;
    try { validateSystemDesignSpec(badErrorSpec); } catch (err) { maxErrSpecThrew = err instanceof SysDesignValidationError; maxErrSpecField = err.field; }
    let maxErrSimThrew = false;
    try { simulateArchitecture(badErrorSpec, referenceRaw, { purpose: 'submit' }); } catch (err) { maxErrSimThrew = err instanceof SysDesignValidationError; }

    // SLA minAvailability percent unit error (99 meaning 99% instead of 0.99): engine spec
    // validator omits minAvailability bounds; engine grades WA/0 stars; audit layer blocks pre-sim.
    const badAvailSpec = clone(spec);
    badAvailSpec.sla.minAvailability = 99;
    let availEngineSpecThrew = false;
    try { validateSystemDesignSpec(badAvailSpec); } catch { availEngineSpecThrew = true; }
    const availSim = simulateArchitecture(badAvailSpec, referenceRaw, { purpose: 'submit' });
    let availAuditThrew = false;
    let availAuditField = null;
    try { assertUnitBoundaries(badAvailSpec); } catch (err) { availAuditThrew = err instanceof SysDesignValidationError; availAuditField = err.field; }
    let engineCallsForBadAvail = 0;
    let guardBlocked = false;
    try {
        simulateWithUnitGuard(badAvailSpec, referenceRaw, { purpose: 'submit' }, (s, t, o) => {
            engineCallsForBadAvail++;
            return simulateArchitecture(s, t, o);
        });
    } catch { guardBlocked = true; }

    // Wave readRatio percent unit error: engine spec validator does not bound wave ratios; audit does.
    const badRatioSpec = clone(spec);
    badRatioSpec.publicWaves[0].readRatio = 85;
    let readRatioEngineSpecThrew = false;
    try { validateSystemDesignSpec(badRatioSpec); } catch { readRatioEngineSpecThrew = true; }
    let readRatioAuditThrew = false;
    let readRatioAuditField = null;
    try { assertUnitBoundaries(badRatioSpec); } catch (err) { readRatioAuditThrew = err instanceof SysDesignValidationError; readRatioAuditField = err.field; }
    let engineCallsForBadReadRatio = 0;
    try {
        simulateWithUnitGuard(badRatioSpec, referenceRaw, { purpose: 'submit' }, (s, t, o) => {
            engineCallsForBadReadRatio++;
            return simulateArchitecture(s, t, o);
        });
    } catch { /* expected audit block */ }

    // maxP99Ms bound (ms): engine spec validator omits maxP99Ms; audit catches invalid 0 ms.
    const badP99Spec = clone(spec);
    badP99Spec.sla.maxP99Ms = 0;
    let p99AuditThrew = false;
    try { assertUnitBoundaries(badP99Spec); } catch (err) { p99AuditThrew = err instanceof SysDesignValidationError; }

    // Valid control: audit guard passes and invokes real engine exactly once.
    let validEngineCalls = 0;
    const controlSim = simulateWithUnitGuard(spec, referenceRaw, { purpose: 'submit' }, (s, t, o) => {
        validEngineCalls++;
        return simulateArchitecture(s, t, o);
    });

    const checks = {
        cacheHitRatioEngineRejects75: cacheHit.goodPassesTopologyValidator && cacheHit.validateTopologySourceThrew
            && cacheHit.validatorError?.isSysDesignValidationError === true
            && cacheHit.simulateArchitectureVerdict === 'CE' && cacheHit.simulateArchitectureStars === 0 && cacheHit.simulateArchitectureSloMet === false,
        staticOffloadRatioEngineRejects85: offload.goodPassesTopologyValidator && offload.validateTopologySourceThrew
            && offload.simulateArchitectureVerdict === 'CE' && offload.simulateArchitectureStars === 0,
        maxErrorRateEngineSpecValidatorThrows5: maxErrSpecThrew && maxErrSpecField === 'systemDesign.sla.maxErrorRate' && maxErrSimThrew,
        minAvailabilityEngineAccepts99AsInvalidTargetThenWa0Stars: !availEngineSpecThrew && availSim.verdict === 'WA' && availSim.stars === 0,
        auditBlocksMinAvailability99BeforeEngine: availAuditThrew && availAuditField === 'systemDesign.sla.minAvailability' && guardBlocked && engineCallsForBadAvail === 0,
        auditBlocksWaveReadRatio85BeforeEngine: !readRatioEngineSpecThrew && readRatioAuditThrew
            && readRatioAuditField === 'systemDesign.publicWaves[0].readRatio' && engineCallsForBadReadRatio === 0,
        auditBlocksMaxP99Zero: p99AuditThrew,
        validSpecPassesAuditGuardAndCallsEngineOnce: validEngineCalls === 1 && controlSim.verdict === 'AC',
    };

    return {
        scopeNote: 'Engine-native bounds live in contract.ts; audit-added spec/wave bounds live in assertUnitBoundaries of system-curriculum-audit.mjs',
        cacheHitRatio75: cacheHit,
        staticOffloadRatio85: offload,
        maxErrorRate5: { specValidatorThrew: maxErrSpecThrew, field: maxErrSpecField, simulateArchitectureThrew: maxErrSimThrew },
        minAvailability99: {
            engineSpecValidatorThrew: availEngineSpecThrew,
            engineSimVerdict: availSim.verdict,
            engineSimStars: availSim.stars,
            engineSimReasonCode: availSim.reasonCode,
            auditThrew: availAuditThrew,
            auditField: availAuditField,
            engineCallsAfterAuditBlock: engineCallsForBadAvail,
        },
        waveReadRatio85: {
            engineSpecValidatorThrew: readRatioEngineSpecThrew,
            auditThrew: readRatioAuditThrew,
            auditField: readRatioAuditField,
            engineCallsAfterAuditBlock: engineCallsForBadReadRatio,
        },
        maxP99ZeroAuditThrew: p99AuditThrew,
        validControlEngineCalls: validEngineCalls,
        checks,
        ok: Object.values(checks).every(Boolean),
    };
}

async function checkProblemPrivacyWithExecutor(spec, referenceRaw, nearMissRaw, problemId, slug, manifest, raw) {
    return checkPrivacyAndLeakage(spec, referenceRaw, nearMissRaw, problemId, slug, manifest, raw);
}

export async function runSystemCurriculumAudit({ rootDir = rootFromModule } = {}) {
    const startedAt = new Date().toISOString();
    const sysRoot = join('content', 'problems', 'system-design');
    const catalog = readJson(rootDir, `${sysRoot.replaceAll('\\', '/')}/catalog.json`);
    const goldenFile = readJson(rootDir, 'tests/sysdesign/golden-vectors.json');
    const campaign = readJson(rootDir, 'content/game/campaign.json');

    const slugs = catalog.problems.map((p) => p.slug);
    const sortedSlugs = [...slugs].sort();
    const vectors = goldenFile.vectors;

    // Campaign 4 System Design worlds from real campaign.json.
    const sysWorlds = campaign.worlds.filter((w) => w.pillar === 'system_design');
    const sysLevels = campaign.levels.filter((l) => l.pillar === 'system_design');
    const campaignWorlds = sysWorlds.map((w) => {
        const levels = sysLevels.filter((l) => l.worldId === w.id);
        return {
            id: w.id,
            title: w.title,
            maxStars: w.maxStars,
            levelIds: levels.map((l) => l.levelId),
            slugs: levels.map((l) => l.slug),
            bossLevelIds: levels.filter((l) => l.isBoss === true).map((l) => l.levelId),
            levelCount: levels.length,
        };
    });

    const catalogMap = new Map(catalog.problems.map((item) => [item.slug, item]));
    const campaignMappingChecks = {
        worldCount: sysWorlds.length === 4,
        levelCount: sysLevels.length === 20,
        everyWorldFiveLevels: campaignWorlds.every((w) => w.levelCount === 5),
        everyWorldSingleBoss: campaignWorlds.every((w) => w.bossLevelIds.length === 1),
        everyWorldMaxStars15: campaignWorlds.every((w) => w.maxStars === 15),
        slugsMatchCatalogUnique: sysLevels.map((l) => l.slug).slice().sort().join('|') === sortedSlugs.join('|')
            && new Set(sysLevels.map((l) => l.slug)).size === 20,
        planLevelSetsMatch: campaignWorlds.every((w) => {
            const expected = {
                'world-1-surge': { ids: ['41', '42', '43', '92', '93'], boss: '93' },
                'world-2-bottleneck': { ids: ['44', '45', '46', '94', '95'], boss: '95' },
                'world-3-chaos': { ids: ['47', '48', '49', '96', '97'], boss: '97' },
                'world-4-ai': { ids: ['50', '51', '52', '98', '99'], boss: '99' },
            }[w.id];
            return expected && w.levelIds.join(',') === expected.ids.join(',') && w.bossLevelIds[0] === expected.boss;
        }),
    };
    campaignMappingChecks.ok = Object.values(campaignMappingChecks).every(Boolean);

    const problems = [];
    for (let idx = 0; idx < slugs.length; idx++) {
        const slug = slugs[idx];
        const catItem = catalogMap.get(slug);
        const rawRelPath = `${sysRoot.replaceAll('\\', '/')}/${slug}/problem.json`;
        const raw = readJson(rootDir, rawRelPath);
        const rawFileText = readFileSync(resolve(rootDir, rawRelPath), 'utf8');
        const spec = validateSystemDesignSpec(raw.systemDesign);
        const manifest = domain.validateManifest(raw);
        const vector = vectors.find((v) => v.slug === slug);
        const levelEntry = sysLevels.find((l) => l.slug === slug);

        // 1. Golden parity & determinism (2 runs per topology, byte-for-byte full result comparison).
        const goldenChecks = [];
        const checkTarget = (label, topology, expected) => {
            const r1 = simulateArchitecture(spec, topology, { purpose: 'submit' });
            const r2 = simulateArchitecture(spec, topology, { purpose: 'submit' });
            const f1 = freezeSimulation(r1, 'submit');
            const f2 = freezeSimulation(r2, 'submit');
            const matchesGolden = isDeepStrictEqual(f1, expected);
            const byteIdentical = JSON.stringify(r1) === JSON.stringify(r2) && JSON.stringify(f1) === JSON.stringify(f2);
            goldenChecks.push({
                label,
                matchesGolden,
                byteIdenticalAcross2Runs: byteIdentical,
                freeze: f1,
                expectedVerdict: expected?.verdict,
                driftFields: matchesGolden ? [] : Object.keys(expected || {}).filter((k) => !isDeepStrictEqual(f1[k], expected[k])),
            });
        };
        if (vector) {
            checkTarget('reference', raw.referenceSolutions.sysdesign_sim, vector.reference);
            checkTarget('starter', raw.starterCode.sysdesign_sim, vector.starter);
            vector.mutants.forEach((expected, mIndex) => {
                checkTarget(`mutants[${mIndex}]`, raw.mutantSolutions.sysdesign_sim[mIndex], expected);
            });
        }
        const goldenSummary = {
            vectorPresent: Boolean(vector),
            topologyCasesChecked: goldenChecks.length,
            expectedTopologyCases: vector ? 2 + vector.mutants.length : 0,
            mutantCountInManifest: raw.mutantSolutions.sysdesign_sim.length,
            goldenMutantCountMatchesManifest: vector ? vector.mutants.length === raw.mutantSolutions.sysdesign_sim.length && vector.mutants.length >= MIN_MUTANTS : false,
            referenceVerdict: goldenChecks[0]?.freeze.verdict,
            starterVerdict: goldenChecks[1]?.freeze.verdict,
            allMutantsWa: goldenChecks.slice(2).every((g) => g.freeze.verdict === 'WA'),
            mismatches: goldenChecks.filter((g) => !matchesGoldenSafe(g)),
            runsChecked: goldenChecks.length * 2,
            parityOk: goldenChecks.length > 0
                && goldenChecks.every((g) => g.matchesGolden)
                && vector
                && vector.mutants.length === raw.mutantSolutions.sysdesign_sim.length
                && goldenChecks.slice(2).every((g) => g.freeze.verdict === 'WA'),
            determinismOk: goldenChecks.every((g) => g.byteIdenticalAcross2Runs),
            cases: goldenChecks,
        };
        function matchesGoldenSafe(g) { return g.matchesGolden; }

        // 2. Near-miss pair: reference (valid) + near-miss violating exactly 1 SLA group.
        const referenceTopologyRaw = raw.referenceSolutions.sysdesign_sim;
        const referenceAssessed = assessSubmitWithProbe(spec, referenceTopologyRaw);
        const nearMiss = selectNearMiss(spec, slug, referenceTopologyRaw, referenceAssessed, raw.mutantSolutions.sysdesign_sim);
        const nm = nearMiss.selected;
        const nearMissOk = Boolean(nm)
            && nm.assessed.result.verdict === 'WA'
            && nm.assessed.result.stars === 0
            && nm.assessed.probeInvariantOk
            && nm.assessed.violatedGroups.length === 1
            && nm.changedFieldCount <= NEAR_MISS_MAX_CHANGED_FIELDS
            && nm.assessed.cleanSingleGroupReason
            && referenceAssessed.result.verdict === 'AC';

        // 3. Alternative AC topology different from reference.
        const alternatives = findAlternativeTopologies(spec, referenceTopologyRaw);
        const alternativesOk = Boolean(alternatives.primary) && alternatives.primary.verdict === 'AC' && alternatives.acceptedCount >= 1;

        // 6b. Star boundaries.
        const starBoundaries = checkStarBoundaries(spec, referenceTopologyRaw);

        // 5. Privacy & hiddenWaves leaks (publicProblem + preview run/submit + executor).
        const nearMissSourceForExec = JSON.stringify(nm.topologyNormalized);
        const privacy = await checkProblemPrivacyWithExecutor(
            spec,
            typeof referenceTopologyRaw === 'string' ? referenceTopologyRaw : JSON.stringify(referenceTopologyRaw),
            nearMissSourceForExec,
            catItem.problemId,
            slug,
            manifest,
            raw,
        );

        const campaignConsistency = {
            catalogWorld: catItem.world,
            specWorld: spec.world,
            campaignWorldId: levelEntry?.worldId,
            catalogProblemId: catItem.problemId,
            campaignLevelId: levelEntry?.levelId,
            rawHasIdField: Object.hasOwn(raw, 'id'),
            rawHasRevisionField: Object.hasOwn(raw, 'revision'),
            contractVersion: raw.contractVersion,
            contentDigestLf: sha256Lf(rawFileText),
            budgetsMatchCampaign: levelEntry && levelEntry.budget.hard === spec.sla.hardBudgetUsd
                && levelEntry.budget.silver === spec.sla.silverBudgetUsd
                && levelEntry.budget.gold === spec.sla.goldBudgetUsd,
            catalogBudgetsMatch: catItem.goldBudgetUsd === spec.sla.goldBudgetUsd && catItem.hardBudgetUsd === spec.sla.hardBudgetUsd,
            difficultyMatches: catItem.difficulty === raw.difficulty && raw.difficulty === levelEntry?.difficulty,
            idMappingMatches: catItem.problemId === Number(levelEntry?.levelId),
            statementViPresent: Boolean(manifest.statement?.vi),
            statementEnPresent: Boolean(manifest.statement?.en),
            scenarioBriefPresent: typeof spec.scenarioBrief === 'string' && spec.scenarioBrief.length > 0,
        };
        campaignConsistency.ok = campaignConsistency.budgetsMatchCampaign
            && campaignConsistency.catalogBudgetsMatch
            && campaignConsistency.difficultyMatches
            && campaignConsistency.idMappingMatches
            && campaignConsistency.specWorld === campaignConsistency.campaignWorldId
            && campaignConsistency.catalogWorld === campaignConsistency.specWorld
            && campaignConsistency.statementViPresent
            && campaignConsistency.statementEnPresent
            && campaignConsistency.scenarioBriefPresent;

        problems.push({
            index: idx,
            slug,
            levelId: levelEntry?.levelId ?? null,
            problemId: catItem.problemId,
            campaignId: levelEntry?.levelId ?? String(catItem.problemId),
            world: spec.world,
            worldTitle: spec.worldTitle,
            difficulty: spec.difficulty,
            revisionFieldSource: 'contractVersion',
            contractVersion: raw.contractVersion,
            revision: raw.contractVersion,
            contentDigestLf: campaignConsistency.contentDigestLf,
            sla: spec.sla,
            reference: {
                verdict: referenceAssessed.result.verdict,
                stars: referenceAssessed.result.stars,
                monthlyCostUsd: referenceAssessed.result.monthlyCostUsd,
                reasonCode: referenceAssessed.result.reasonCode,
                metrics: nearMissMetricsSnapshot(referenceAssessed),
            },
            nearMiss: nm ? {
                source: nm.source,
                label: nm.label,
                topology: nm.topologyNormalized,
                changes: nm.changes,
                changedFieldCount: nm.changedFieldCount,
                verdict: nm.assessed.result.verdict,
                stars: nm.assessed.result.stars,
                monthlyCostUsd: nm.assessed.result.monthlyCostUsd,
                reasonCode: nm.assessed.reasonCode || nm.assessed.result.reasonCode,
                violatedGroups: nm.assessed.violatedGroups,
                publicWaveViolatedGroups: nm.assessed.publicWaveViolatedGroups,
                crashReasonCodes: nm.assessed.crashReasonCodes,
                firstCrash: nm.assessed.firstCrash,
                probeInvariantOk: nm.assessed.probeInvariantOk,
                cleanSingleGroupReason: nm.assessed.cleanSingleGroupReason,
                overshootRatio: nm.overshootRatio,
                metricsBefore: nm.beforeMetrics,
                metricsAfter: nm.afterMetrics,
                selectionPath: nm.selectionPath,
                orderedPreference: nm.orderedPreference || null,
                targetPreferenceGroup: nm.targetPreferenceGroup || null,
            } : null,
            nearMissOk,
            nearMissDiagnostics: {
                qualifyingManifestMutantCount: nearMiss.qualifyingManifestMutantCount,
                derivedCandidatesEvaluated: nearMiss.derivedCandidatesEvaluated,
                derivedEligibleCount: nearMiss.derivedEligibleCount,
                mutantTrials: nearMiss.mutantTrials,
                candidateLog: nearMiss.candidateLog,
            },
            alternatives,
            alternativesOk,
            starBoundaries,
            privacy,
            campaignConsistency,
            golden: goldenSummary,
        });
    }

    const startupAttestation = (() => {
        const att = runStartupAttestation();
        const names = Object.keys(att.checks);
        const passedCount = names.filter((k) => att.checks[k] === true).length;
        return {
            passed: att.passed,
            version: att.version,
            runtimeDigest: att.runtimeDigest,
            evidenceRef: att.evidenceRef,
            totalChecks: names.length,
            passedCheckCount: passedCount,
            checks: att.checks,
            ok: att.passed === true && names.length === 11 && passedCount === 11,
        };
    })();

    const firstProblemRaw = readJson(rootDir, `${sysRoot.replaceAll('\\', '/')}/${problems[0].slug}/problem.json`);
    const unitBoundaries = runUnitBoundaryChecks(validateSystemDesignSpec(firstProblemRaw.systemDesign), firstProblemRaw.referenceSolutions.sysdesign_sim);

    const summary = {
        evidenceLabel: EVIDENCE_LABEL,
        tolerance: DETERMINISM_TOLERANCE,
        levelsAudited: problems.length,
        goldenParityPassedCount: problems.filter((p) => p.golden.parityOk).length,
        determinismPassedCount: problems.filter((p) => p.golden.determinismOk).length,
        goldenTopologyCasesTotal: problems.reduce((acc, p) => acc + p.golden.topologyCasesChecked, 0),
        goldenSimulateRunsTotal: problems.reduce((acc, p) => acc + p.golden.runsChecked, 0),
        nearMissOneConditionPassedCount: problems.filter((p) => p.nearMissOk).length,
        nearMissManifestMutantSelectedCount: problems.filter((p) => p.nearMiss?.source.startsWith('manifest-mutant')).length,
        nearMissDerivedSelectedCount: problems.filter((p) => p.nearMiss?.source === 'derived-minimal').length,
        nearMissGroupCounts: problems.reduce((acc, p) => {
            const key = p.nearMiss?.violatedGroups[0] || 'none';
            acc[key] = (acc[key] || 0) + 1;
            return acc;
        }, {}),
        manifestMutantsEvaluatedTotal: problems.reduce((acc, p) => acc + p.nearMissDiagnostics.mutantTrials.length, 0),
        derivedNearMissCandidatesEvaluatedTotal: problems.reduce((acc, p) => acc + p.nearMissDiagnostics.derivedCandidatesEvaluated, 0),
        alternativeAcLevelsCount: problems.filter((p) => p.alternativesOk).length,
        starBoundaryExactPassedCount: problems.filter((p) => p.starBoundaries.exactBoundary.ok).length,
        starRuleMismatchesTotal: problems.reduce((acc, p) => acc + p.starBoundaries.starRuleMismatches, 0),
        privacyNoLeakPassedCount: problems.filter((p) => p.privacy.ok).length,
        unitBoundaryOk: unitBoundaries.ok,
        startupAttestationOk: startupAttestation.ok,
        startupAttestationPassedChecks: startupAttestation.passedCheckCount,
        startupAttestationTotalChecks: startupAttestation.totalChecks,
        startupRuntimeDigest: startupAttestation.runtimeDigest,
        campaignMappingOk: campaignMappingChecks.ok,
        campaignConsistencyOkCount: problems.filter((p) => p.campaignConsistency.ok).length,
        hiddenWaveIdsLeakedInPublicProblemOrPreview: problems.reduce((acc, p) => (
            acc + p.privacy.runLeaks.hiddenWaveIds.length + p.privacy.submitNearMissLeaks.hiddenWaveIds.length
        ), 0),
    };
    summary.ok = summary.levelsAudited === 20
        && summary.goldenParityPassedCount === 20
        && summary.determinismPassedCount === 20
        && summary.nearMissOneConditionPassedCount === 20
        && summary.alternativeAcLevelsCount === 20
        && summary.starBoundaryExactPassedCount === 20
        && summary.starRuleMismatchesTotal === 0
        && summary.privacyNoLeakPassedCount === 20
        && summary.unitBoundaryOk
        && summary.startupAttestationOk
        && summary.campaignMappingOk
        && summary.campaignConsistencyOkCount === 20;

    return {
        meta: {
            phase: 75,
            tc: 'TC-75',
            evidenceLabel: EVIDENCE_LABEL,
            scopeNote: 'Chay engine TS that cuc bo (simulateArchitecture + startup attestation + domain/executor projections) tren manifest that; KHONG chay worker Go, sandbox Spring hay G6 certifier.',
            startedAt,
            nodeVersion: process.version,
            tolerance: DETERMINISM_TOLERANCE,
            floatFieldsInFreeze: ['monthlyCostUsd', 'firstCrash.metric', 'firstCrash.threshold'],
            seedNote: 'Deterministic simulator is khong dung random seed ngau nhien: dau vao topology + spec (wave rps/faults) quyet dinh toan bo output.',
        },
        summary,
        campaign: {
            worlds: campaignWorlds,
            mappingChecks: campaignMappingChecks,
            planReferenceStrings: {
                'world-1-surge': '41..43,92,93 boss 93',
                'world-2-bottleneck': '44..46,94,95 boss 95',
                'world-3-chaos': '47..49,96,97 boss 97',
                'world-4-ai': '50..52,98,99 boss 99',
            },
        },
        startupAttestation,
        unitBoundaries,
        problems,
    };
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const args = process.argv.slice(2);
    runSystemCurriculumAudit().then((report) => {
        if (args.includes('--write-evidence')) {
            const outRel = DEFAULT_EVIDENCE_PATH;
            const outAbs = resolve(rootFromModule, outRel);
            mkdirSync(dirname(outAbs), { recursive: true });
            writeFileSync(outAbs, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8' });
            console.log(`Evidence written: ${outRel}`);
        }
        console.log(JSON.stringify(report.summary, null, 2));
        process.exit(report.summary.ok ? 0 : 1);
    }).catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
