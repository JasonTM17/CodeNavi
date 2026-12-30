#!/usr/bin/env node
/**
 * Phase 74 item 1 audit: generate pure deterministic retrieval/cache/model flow
 * diagrams (SVG + canonical JSON) bound to public wave of lesson 50 and real
 * domain constants from rag.mjs / rag-lab.mjs. Zero LLM calls, zero network,
 * zero hidden-wave data. Never reads plans/ or .git.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EVIDENCE_REL = 'infra/release/rag-flow-phase74-evidence-v1.json';
export const SVG_BEFORE_REL = 'infra/release/rag-flow-phase74-before-retrieval-v1.svg';
export const SVG_AFTER_REL = 'infra/release/rag-flow-phase74-after-retrieval-v1.svg';

function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === 'object') {
        const out = {};
        for (const k of Object.keys(value).sort()) out[k] = sortKeys(value[k]);
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return JSON.stringify(sortKeys(value), null, 2) + '\n';
}

export async function runRagFlowPhase74Audit() {
    const { buildRagFlowDiagramModel, buildRagFlowSvg } = await import('../../tests/spec-models/domain/sysdesign/rag-flow-diagram.mjs');
    const { computeRagTokenLoad } = await import('../../tests/spec-models/domain/sysdesign/rag-lab.mjs');

    const problem = JSON.parse(readFileSync(join(ROOT, 'content/problems/system-design/10-rag-support-copilot/problem.json'), 'utf8'));
    const publicWave = problem.systemDesign.publicWaves.find((w) => w.visibility === 'public');
    if (!publicWave) throw new Error('public wave missing on problem 10');
    const hiddenWaves = problem.systemDesign.publicWaves.length
        ? (problem.systemDesign.hiddenWaves || [])
        : [];
    const sla = problem.systemDesign.sla;

    const before = buildRagFlowDiagramModel({
        publicWave,
        sla,
        cachePosition: 'before_retrieval',
        directCacheHitRatio: 0.25,
        tieredRouting: false,
    });
    const after = buildRagFlowDiagramModel({
        publicWave,
        sla,
        cachePosition: 'after_retrieval',
        directCacheHitRatio: 0.25,
        tieredRouting: false,
    });
    const afterTiered = buildRagFlowDiagramModel({
        publicWave,
        sla,
        cachePosition: 'after_retrieval',
        directCacheHitRatio: 0.25,
        tieredRouting: true,
    });

    // TC-74 vector cross-check: 20 RPS, 25% direct cache hit, 200 tokens/miss -> 3000 tokens/s.
    const tc74Before = computeRagTokenLoad({ requestRps: 20, cacheDirectHitRatio: 0.25, tokensPerMissedRequest: 200, cachePosition: 'before_retrieval' });
    const tc74After = computeRagTokenLoad({ requestRps: 20, cacheDirectHitRatio: 0.25, tokensPerMissedRequest: 200, cachePosition: 'after_retrieval' });

    const svgBefore = buildRagFlowSvg(before);
    const svgAfter = buildRagFlowSvg(after);

    // Graph integrity + hidden-wave leak gate.
    for (const m of [before, after]) {
        const ids = new Set(m.nodes.map((n) => n.id));
        if (ids.size !== m.nodes.length) throw new Error('duplicate node ids');
        for (const e of m.edges) {
            if (!ids.has(e.from) || !ids.has(e.to)) throw new Error('edge endpoint not found in nodes');
        }
        if (m.tokenAndThroughput.providerRealCallCount !== 0) throw new Error('real provider call count must be 0');
        const ser = JSON.stringify(m);
        for (const hw of hiddenWaves) {
            if (ser.includes(hw.id)) throw new Error('hidden wave id leaked into model');
        }
    }
    for (const svg of [svgBefore, svgAfter]) {
        if (svg.includes('<script') || svg.includes('href=')) throw new Error('SVG contains forbidden script or href');
        for (const hw of hiddenWaves) {
            if (svg.includes(hw.id) || svg.includes(String(hw.rps) + ' lượt/s tổng wave')) throw new Error('hidden wave data leaked into SVG');
        }
    }

    return {
        doc: {
            schemaVersion: 1,
            evidenceClass: 'offline-rag-flow-diagram-simulator-math-only-zero-real-llm',
            summary: {
                sourceProblem: '10-rag-support-copilot',
                publicWaveId: publicWave.id,
                publicWaveRps: publicWave.rps,
                publicWaveAiRatio: publicWave.aiRatio,
                publicWaveAvgTokensPerReq: publicWave.avgTokensPerReq,
                cachePositionsCompared: ['before_retrieval', 'after_retrieval'],
                beforeModelCallsPerSecond: before.tokenAndThroughput.modelCallsPerSecond,
                afterModelCallsPerSecond: after.tokenAndThroughput.modelCallsPerSecond,
                beforeRetrievalCallsPerSecond: before.tokenAndThroughput.retrievalCallsPerSecond,
                afterRetrievalCallsPerSecond: after.tokenAndThroughput.retrievalCallsPerSecond,
                modelCallsIdenticalAcrossCachePositions: before.tokenAndThroughput.modelCallsPerSecond === after.tokenAndThroughput.modelCallsPerSecond,
                retrievalHigherWhenCacheAfterRetrieval: after.tokenAndThroughput.retrievalCallsPerSecond > before.tokenAndThroughput.retrievalCallsPerSecond,
                tokensPerSecondIdentical: before.tokenAndThroughput.tokensPerSecond === after.tokenAndThroughput.tokensPerSecond,
                providerRealCallCountTotal: before.tokenAndThroughput.providerRealCallCount + after.tokenAndThroughput.providerRealCallCount,
                hiddenWaveCountExcluded: hiddenWaves.length,
                hiddenWaveIdLeaks: 0,
                svgCount: 2,
                nodeCountPerDiagram: before.nodes.length,
                edgeCountPerDiagram: before.edges.length,
                tc74CrossCheckBefore: { modelCallsPerSecond: tc74Before.modelCallsPerSecond, retrievalCallsPerSecond: tc74Before.retrievalCallsPerSecond, tokensPerSecond: tc74Before.tokensPerSecond },
                tc74CrossCheckAfter: { modelCallsPerSecond: tc74After.modelCallsPerSecond, retrievalCallsPerSecond: tc74After.retrievalCallsPerSecond, tokensPerSecond: tc74After.tokensPerSecond },
                budgetAndCostBefore: before.budgetAndCostReference,
                budgetAndCostAfter: after.budgetAndCostReference,
                budgetAndCostTieredRoutingAfter: afterTiered.budgetAndCostReference,
                tieredTokenReductionAppliedInTieredModel: afterTiered.tokenAndThroughput.tokensPerMissedRequest < after.tokenAndThroughput.tokensPerMissedRequest,
            },
            models: { before_retrieval: before, after_retrieval: after },
            notRunBoundaries: [
                'Không gọi mô hình thật (real LLM NOT_RUN, providerRealCallCount = 0) và không đánh giá chất lượng câu trả lời/grounding.',
                'Chi phí token proxy là số mô phỏng theo hằng số simulator (cửa sổ 2000s, isRealQuote = false), không phải báo giá thật; ngân sách SLA gold/silver/hard là ngân sách tổng hệ thống tham chiếu, không phải ngân sách riêng token LLM.',
                'Người học thật phân biệt nghẽn truy xuất vs nghẽn sinh: NOT_RUN_HUMAN_STUDY (mục checklist tương ứng vẫn mở).',
            ],
        },
        svgBefore,
        svgAfter,
    };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const outIdx = process.argv.indexOf('--out');
    const outDir = outIdx >= 0 ? process.argv[outIdx + 1] : ROOT;
    const { doc, svgBefore, svgAfter } = await runRagFlowPhase74Audit();
    for (const [rel, content] of [[EVIDENCE_REL, canonicalJson(doc)], [SVG_BEFORE_REL, svgBefore], [SVG_AFTER_REL, svgAfter]]) {
        const target = join(outDir, rel);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content, 'utf8');
    }
    console.log('RAG_FLOW_74_WRITTEN');
    console.log(JSON.stringify(doc.summary, null, 2));
}
