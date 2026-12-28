'use strict';

const PREVIEW_MAX_BYTES = 65536;
const REASON_PATTERN = /^[A-Z][A-Z0-9_]{0,79}$/;
const IDENT_PATTERN = /^[a-zA-Z0-9_.-]+$/;

/**
 * Build the public preview sanitizers over the contract primitives owned by
 * index.cjs. Kept dependency-injected so this module never requires index.cjs
 * back, which would create a package-internal import cycle.
 */
function createPreviewSanitizers({
    ContractError,
    object,
    exactKeys,
    string,
    integer,
    finiteNumber,
    boolean,
    PURPOSE_LIST,
    canonicalJson,
}) {
    function sanitizeSystemDesignPreview(raw, purpose = 'submit') {
        object(raw, 'systemDesignPreview');
        if (!PURPOSE_LIST.includes(purpose)) throw new ContractError('UNKNOWN_PURPOSE', 'purpose');
        exactKeys(raw, ['stars', 'monthlyCostUsd', 'sloMet', 'bottleneckNodeId', 'summary', 'waves', 'timeline', 'nodeLoad'], 'systemDesignPreview');
        const out = {};
        if (Object.hasOwn(raw, 'stars') && raw.stars !== undefined) {
            const stars = integer(raw.stars, 'systemDesignPreview.stars', 0);
            if (stars > 3) throw new ContractError('INVALID_INTEGER', 'systemDesignPreview.stars');
            out.stars = stars;
        }
        if (Object.hasOwn(raw, 'monthlyCostUsd') && raw.monthlyCostUsd !== undefined) {
            out.monthlyCostUsd = finiteNumber(raw.monthlyCostUsd, 'systemDesignPreview.monthlyCostUsd', 0, 1e9);
        }
        if (Object.hasOwn(raw, 'sloMet') && raw.sloMet !== undefined) {
            out.sloMet = boolean(raw.sloMet, 'systemDesignPreview.sloMet');
        }
        if (Object.hasOwn(raw, 'bottleneckNodeId') && raw.bottleneckNodeId !== undefined) {
            out.bottleneckNodeId = raw.bottleneckNodeId === null
                ? null
                : string(raw.bottleneckNodeId, 'systemDesignPreview.bottleneckNodeId', 128, IDENT_PATTERN);
        }
        if (Object.hasOwn(raw, 'nodeLoad') && raw.nodeLoad !== undefined) {
            if (!Array.isArray(raw.nodeLoad) || raw.nodeLoad.length > 40) {
                throw new ContractError('NODELOAD_LIMIT', 'systemDesignPreview.nodeLoad');
            }
            const loadFields = ['nodeId', 'type', 'tier', 'peakRps', 'capacityRps', 'peakUtilization', 'droppedRpsTotal', 'overloaded'];
            const loadNumFields = ['peakRps', 'capacityRps', 'peakUtilization', 'droppedRpsTotal'];
            const nodeLoad = [];
            for (let i = 0; i < raw.nodeLoad.length; i++) {
                const n = raw.nodeLoad[i];
                const nf = `systemDesignPreview.nodeLoad[${i}]`;
                exactKeys(n, loadFields, nf);
                const item = {
                    nodeId: string(n.nodeId, `${nf}.nodeId`, 128, IDENT_PATTERN),
                    type: string(n.type, `${nf}.type`, 64, IDENT_PATTERN),
                    tier: string(n.tier, `${nf}.tier`, 32, IDENT_PATTERN),
                };
                for (const key of loadNumFields) {
                    item[key] = finiteNumber(n[key], `${nf}.${key}`, 0, 1e12);
                }
                item.overloaded = boolean(n.overloaded, `${nf}.overloaded`);
                nodeLoad.push(Object.freeze(item));
            }
            out.nodeLoad = Object.freeze(nodeLoad);
        }
        if (Object.hasOwn(raw, 'summary') && raw.summary !== undefined) {
            const summaryFields = [
                'p50LatencyMs', 'p95LatencyMs', 'p99LatencyMs', 'errorRate',
                'availability', 'throughputRps', 'droppedRps', 'cacheHitRate', 'queueDepthPeak',
            ];
            exactKeys(raw.summary, summaryFields, 'systemDesignPreview.summary');
            const summary = {};
            for (const key of summaryFields) {
                if (Object.hasOwn(raw.summary, key) && raw.summary[key] !== undefined) {
                    summary[key] = finiteNumber(raw.summary[key], `systemDesignPreview.summary.${key}`, 0, 1e12);
                }
            }
            out.summary = Object.freeze(summary);
        }
        if (Object.hasOwn(raw, 'waves') && raw.waves !== undefined) {
            if (!Array.isArray(raw.waves) || raw.waves.length > 20) {
                throw new ContractError('INVALID_ARRAY', 'systemDesignPreview.waves');
            }
            const waveFields = [
                'waveId', 'title', 'visibility', 'passed', 'reasonCode',
                'p95LatencyMs', 'p99LatencyMs', 'errorRate', 'availability', 'throughputRps', 'monthlyCostUsd',
            ];
            const waveNumFields = ['p95LatencyMs', 'p99LatencyMs', 'errorRate', 'availability', 'throughputRps', 'monthlyCostUsd'];
            const waves = [];
            for (let i = 0; i < raw.waves.length; i++) {
                const w = raw.waves[i];
                const wf = `systemDesignPreview.waves[${i}]`;
                exactKeys(w, waveFields, wf);
                const visibility = Object.hasOwn(w, 'visibility') && w.visibility !== undefined
                    ? string(w.visibility, `${wf}.visibility`, 16, /^(public|hidden)$/)
                    : 'public';
                const waveId = string(w.waveId, `${wf}.waveId`, 100, IDENT_PATTERN);
                const passed = boolean(w.passed, `${wf}.passed`);
                if (visibility === 'hidden') {
                    if (purpose === 'run') throw new ContractError('HIDDEN_DATA_FORBIDDEN', `${wf}.visibility`);
                    continue;
                }
                const item = { waveId, visibility, passed };
                if (Object.hasOwn(w, 'title') && w.title !== undefined) item.title = string(w.title, `${wf}.title`, 200);
                if (Object.hasOwn(w, 'reasonCode') && w.reasonCode !== undefined) {
                    item.reasonCode = string(w.reasonCode, `${wf}.reasonCode`, 80, REASON_PATTERN);
                }
                for (const nf of waveNumFields) {
                    if (Object.hasOwn(w, nf) && w[nf] !== undefined) {
                        item[nf] = finiteNumber(w[nf], `${wf}.${nf}`, 0, 1e12);
                    }
                }
                waves.push(Object.freeze(item));
            }
            out.waves = Object.freeze(waves);
        }
        if (Object.hasOwn(raw, 'timeline') && raw.timeline !== undefined) {
            if (!Array.isArray(raw.timeline) || raw.timeline.length > 120) {
                throw new ContractError('TIMELINE_LIMIT', 'systemDesignPreview.timeline');
            }
            const tickFields = [
                'tick', 'waveId', 'visibility', 'rps', 'deliveredRps', 'droppedRps',
                'p95LatencyMs', 'p99LatencyMs', 'errorRate', 'queueDepth', 'cacheHitRate',
                'cpuUtilization', 'circuitOpen', 'overloadedNodeIds',
            ];
            const tickNumFields = [
                'rps', 'deliveredRps', 'droppedRps', 'p95LatencyMs', 'p99LatencyMs',
                'errorRate', 'queueDepth', 'cacheHitRate', 'cpuUtilization',
            ];
            const timeline = [];
            for (let i = 0; i < raw.timeline.length; i++) {
                const t = raw.timeline[i];
                const tf = `systemDesignPreview.timeline[${i}]`;
                exactKeys(t, tickFields, tf);
                const tick = integer(t.tick, `${tf}.tick`, 0);
                const hasVis = Object.hasOwn(t, 'visibility') && t.visibility !== undefined;
                const visibility = hasVis ? string(t.visibility, `${tf}.visibility`, 16, /^(public|hidden)$/) : undefined;
                if (purpose === 'run' && visibility === 'hidden') {
                    throw new ContractError('HIDDEN_DATA_FORBIDDEN', `${tf}.visibility`);
                }
                const item = { tick };
                if (Object.hasOwn(t, 'waveId') && t.waveId !== undefined) {
                    item.waveId = string(t.waveId, `${tf}.waveId`, 100, IDENT_PATTERN);
                }
                if (visibility !== undefined) item.visibility = visibility;
                for (const nf of tickNumFields) {
                    if (Object.hasOwn(t, nf) && t[nf] !== undefined) {
                        item[nf] = finiteNumber(t[nf], `${tf}.${nf}`, 0, 1e12);
                    }
                }
                if (Object.hasOwn(t, 'circuitOpen') && t.circuitOpen !== undefined) {
                    item.circuitOpen = boolean(t.circuitOpen, `${tf}.circuitOpen`);
                }
                if (Object.hasOwn(t, 'overloadedNodeIds') && t.overloadedNodeIds !== undefined) {
                    if (!Array.isArray(t.overloadedNodeIds) || t.overloadedNodeIds.length > 40) {
                        throw new ContractError('NODELOAD_LIMIT', `${tf}.overloadedNodeIds`);
                    }
                    item.overloadedNodeIds = Object.freeze(
                        t.overloadedNodeIds.map((id, index) => string(id, `${tf}.overloadedNodeIds[${index}]`, 128, IDENT_PATTERN)),
                    );
                }
                if (purpose === 'run' || (purpose === 'submit' && visibility === 'public')) {
                    timeline.push(Object.freeze(item));
                }
            }
            if (purpose === 'run' || (purpose === 'submit' && timeline.length > 0)) {
                out.timeline = Object.freeze(timeline);
            }
        }
        if (Buffer.byteLength(canonicalJson(out), 'utf8') > PREVIEW_MAX_BYTES) {
            throw new ContractError('PAYLOAD_TOO_LARGE', 'systemDesignPreview');
        }
        return Object.freeze(out);
    }

    function sanitizeDesignPatternPreview(raw, purpose = 'submit') {
        object(raw, 'designPatternPreview');
        if (!PURPOSE_LIST.includes(purpose)) throw new ContractError('UNKNOWN_PURPOSE', 'purpose');
        exactKeys(raw, ['patternId', 'phases', 'structuralChecks', 'behavioralSummary', 'metrics'], 'designPatternPreview');
        const out = {};
        if (Object.hasOwn(raw, 'patternId') && raw.patternId !== undefined) {
            out.patternId = string(raw.patternId, 'designPatternPreview.patternId', 100, IDENT_PATTERN);
        }
        if (Object.hasOwn(raw, 'phases') && raw.phases !== undefined) {
            exactKeys(raw.phases, ['phaseA', 'phaseB', 'phaseC'], 'designPatternPreview.phases');
            const phases = {};
            for (const pk of ['phaseA', 'phaseB', 'phaseC']) {
                if (!Object.hasOwn(raw.phases, pk) || raw.phases[pk] === undefined) continue;
                const pf = `designPatternPreview.phases.${pk}`;
                if (pk === 'phaseC' && purpose === 'run') {
                    throw new ContractError('HIDDEN_DATA_FORBIDDEN', pf);
                }
                const p = raw.phases[pk];
                exactKeys(p, ['passed', 'passedCount', 'totalCount', 'reasonCode'], pf);
                const item = { passed: boolean(p.passed, `${pf}.passed`) };
                if (Object.hasOwn(p, 'passedCount') && p.passedCount !== undefined) {
                    const n = integer(p.passedCount, `${pf}.passedCount`, 0);
                    if (n > 500) throw new ContractError('INVALID_INTEGER', `${pf}.passedCount`);
                    item.passedCount = n;
                }
                if (Object.hasOwn(p, 'totalCount') && p.totalCount !== undefined) {
                    const n = integer(p.totalCount, `${pf}.totalCount`, 0);
                    if (n > 500) throw new ContractError('INVALID_INTEGER', `${pf}.totalCount`);
                    item.totalCount = n;
                }
                if (Object.hasOwn(p, 'reasonCode') && p.reasonCode !== undefined) {
                    item.reasonCode = string(p.reasonCode, `${pf}.reasonCode`, 80, REASON_PATTERN);
                }
                phases[pk] = Object.freeze(item);
            }
            out.phases = Object.freeze(phases);
        }
        if (Object.hasOwn(raw, 'structuralChecks') && raw.structuralChecks !== undefined) {
            if (!Array.isArray(raw.structuralChecks) || raw.structuralChecks.length > 50) {
                throw new ContractError('INVALID_ARRAY', 'designPatternPreview.structuralChecks');
            }
            const checks = [];
            for (let i = 0; i < raw.structuralChecks.length; i++) {
                const c = raw.structuralChecks[i];
                const cf = `designPatternPreview.structuralChecks[${i}]`;
                exactKeys(c, ['ruleId', 'kind', 'passed', 'message'], cf);
                const item = {
                    ruleId: string(c.ruleId, `${cf}.ruleId`, 100, IDENT_PATTERN),
                    kind: string(c.kind, `${cf}.kind`, 64, IDENT_PATTERN),
                    passed: boolean(c.passed, `${cf}.passed`),
                };
                if (Object.hasOwn(c, 'message') && c.message !== undefined) {
                    item.message = string(c.message, `${cf}.message`, 512);
                }
                checks.push(Object.freeze(item));
            }
            out.structuralChecks = Object.freeze(checks);
        }
        if (Object.hasOwn(raw, 'behavioralSummary') && raw.behavioralSummary !== undefined) {
            const bf = 'designPatternPreview.behavioralSummary';
            exactKeys(raw.behavioralSummary, ['publicPassed', 'publicTotal', 'extensionPointsVerified'], bf);
            const publicPassed = integer(raw.behavioralSummary.publicPassed, `${bf}.publicPassed`, 0);
            const publicTotal = integer(raw.behavioralSummary.publicTotal, `${bf}.publicTotal`, 0);
            if (publicPassed > 500 || publicTotal > 500) throw new ContractError('INVALID_INTEGER', bf);
            const summary = { publicPassed, publicTotal };
            if (Object.hasOwn(raw.behavioralSummary, 'extensionPointsVerified') && raw.behavioralSummary.extensionPointsVerified !== undefined) {
                summary.extensionPointsVerified = boolean(raw.behavioralSummary.extensionPointsVerified, `${bf}.extensionPointsVerified`);
            }
            out.behavioralSummary = Object.freeze(summary);
        }
        if (Object.hasOwn(raw, 'metrics') && raw.metrics !== undefined) {
            const mf = 'designPatternPreview.metrics';
            const metricFields = ['cyclomaticComplexity', 'couplingScore', 'branchCount', 'interfaceCount', 'scoreDelta'];
            exactKeys(raw.metrics, metricFields, mf);
            const metrics = {};
            for (const key of metricFields) {
                if (Object.hasOwn(raw.metrics, key) && raw.metrics[key] !== undefined) {
                    const min = key === 'scoreDelta' ? -1e12 : 0;
                    metrics[key] = finiteNumber(raw.metrics[key], `${mf}.${key}`, min, 1e12);
                }
            }
            out.metrics = Object.freeze(metrics);
        }
        if (Buffer.byteLength(canonicalJson(out), 'utf8') > PREVIEW_MAX_BYTES) {
            throw new ContractError('PAYLOAD_TOO_LARGE', 'designPatternPreview');
        }
        return Object.freeze(out);
    }

    return { sanitizeSystemDesignPreview, sanitizeDesignPatternPreview };
}

module.exports = { createPreviewSanitizers };
