import {
    RAG_MONTHLY_AI_PEAK_SECONDS,
    RAG_FRONTIER_USD_PER_1M_TOKENS,
    RAG_TIERED_USD_PER_1M_TOKENS,
    RAG_TIERED_TOKEN_FACTOR,
} from '../../../../apps/web/src/domain/sysdesign/rag.mjs';
import { computeRagTokenLoad, RAG_SIMULATOR_SCOPE_NOTICE } from './rag-lab.mjs';

/**
 * Pure Phase 74 flow-diagram model and SVG builder for retrieval, cache and model
 * call paths. Zero DOM, zero network, zero LLM provider imports. Every label about
 * budget and cost is explicitly labelled simulated/reference (isRealQuote = false).
 * Hidden waves are rejected by guard so diagrams never carry hidden wave data.
 */

export const RAG_FLOW_DIAGRAM_NODE_IDS = Object.freeze([
    'wave_ingress',
    'cache_lookup',
    'retrieval',
    'cache_hit_direct',
    'llm_call',
    'answer_join',
]);

const round2 = (n) => {
    const r = Math.round(Number(n) * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
};

function assertNonNeg(n, name) {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 0) throw new RangeError(`${name} must be finite non-negative`);
    return v;
}

function escapeXml(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function buildRagFlowDiagramModel({
    publicWave,
    sla,
    cachePosition = 'before_retrieval',
    directCacheHitRatio = 0.25,
    tieredRouting = false,
} = {}) {
    if (!publicWave || typeof publicWave !== 'object') throw new TypeError('publicWave required');
    if (publicWave.visibility !== 'public') throw new Error('HIDDEN_WAVE_NOT_ALLOWED');
    if (cachePosition !== 'before_retrieval' && cachePosition !== 'after_retrieval') {
        throw new RangeError('cachePosition must be before_retrieval or after_retrieval');
    }
    const hitRatio = assertNonNeg(directCacheHitRatio, 'directCacheHitRatio');
    if (hitRatio > 1) throw new RangeError('directCacheHitRatio must be <= 1');
    const waveRps = assertNonNeg(publicWave.rps, 'publicWave.rps');
    if (waveRps <= 0) throw new RangeError('publicWave.rps must be > 0');
    const aiRatio = Number(publicWave.aiRatio);
    if (!Number.isFinite(aiRatio) || aiRatio < 0 || aiRatio > 1) throw new RangeError('publicWave.aiRatio must be in [0,1]');
    const avgTokensPerReq = assertNonNeg(publicWave.avgTokensPerReq, 'publicWave.avgTokensPerReq');
    if (avgTokensPerReq <= 0) throw new RangeError('publicWave.avgTokensPerReq must be > 0');

    const goldBudgetUsd = assertNonNeg(sla?.goldBudgetUsd, 'sla.goldBudgetUsd');
    const silverBudgetUsd = assertNonNeg(sla?.silverBudgetUsd, 'sla.silverBudgetUsd');
    const hardBudgetUsd = assertNonNeg(sla?.hardBudgetUsd, 'sla.hardBudgetUsd');

    const aiRps = waveRps * aiRatio;
    const effectiveTokensPerMiss = tieredRouting ? avgTokensPerReq * RAG_TIERED_TOKEN_FACTOR : avgTokensPerReq;
    const load = computeRagTokenLoad({
        requestRps: aiRps,
        cacheDirectHitRatio: hitRatio,
        tokensPerMissedRequest: effectiveTokensPerMiss,
        cachePosition,
    });

    const pricePer1mTokens = tieredRouting ? RAG_TIERED_USD_PER_1M_TOKENS : RAG_FRONTIER_USD_PER_1M_TOKENS;
    const simulatedTokensInProxyWindow = load.tokensPerSecond * RAG_MONTHLY_AI_PEAK_SECONDS;
    const tokenCostProxyUsd = (simulatedTokensInProxyWindow / 1_000_000) * pricePer1mTokens;
    const referenceBudgetSharePercent = goldBudgetUsd > 0 ? (tokenCostProxyUsd / goldBudgetUsd) * 100 : 0;

    const nodeLabels = {
        wave_ingress: {
            title: 'Wave công khai (tải giả định)',
            line1: `wave: ${publicWave.id} — ${round2(waveRps)} lượt/s`,
            line2: `tỷ trọng AI: ${round2(aiRatio * 100)}% (${round2(aiRps)} lượt AI/s)`,
        },
        cache_lookup: {
            title: cachePosition === 'before_retrieval' ? 'Bộ đệm cache (TRƯỚC truy xuất)' : 'Bộ đệm cache (SAU truy xuất)',
            line1: `hit trực tiếp: ${round2(hitRatio * 100)}% (${round2(load.cacheHitsPerSecond)} lượt/s)`,
            line2: `miss: ${round2(100 * (1 - hitRatio))}% (${round2(aiRps - load.cacheHitsPerSecond)} lượt/s)`,
        },
        retrieval: {
            title: 'Truy xuất tài liệu (vector/từ khóa)',
            line1: `tần suất truy xuất: ${round2(load.retrievalCallsPerSecond)} lượt/s`,
            line2: cachePosition === 'after_retrieval' ? 'chạy cho mọi lượt AI (kể cả hit sau đó)' : 'chỉ chạy cho lượt cache miss',
        },
        cache_hit_direct: {
            title: 'Trả ngay từ cache (nhánh hit)',
            line1: `${round2(load.cacheHitsPerSecond)} lượt/s — 0 lượt gọi model`,
            line2: '0 token sinh từ model trên nhánh này',
        },
        llm_call: {
            title: tieredRouting ? 'Gọi mô hình (định tuyến từng bậc)' : 'Gọi mô hình (model frontier)',
            line1: `token mỗi yêu cầu miss: ${round2(load.tokensPerMissedRequest)} token`,
            line2: `thông lượng: ${round2(load.tokensPerSecond)} token/s (${round2(load.modelCallsPerSecond)} lời gọi/s)`,
        },
        answer_join: {
            title: 'Tổng hợp và trả lời học viên',
            line1: `nhận lượt trả lời từ cache + model (${round2(waveRps)} lượt tổng wave/s)`,
            line2: `provider thật được gọi: ${load.providerRealCallCount}`,
        },
    };

    const positions = cachePosition === 'before_retrieval'
        ? {
            wave_ingress: [20, 30, 200, 100],
            cache_lookup: [290, 30, 230, 100],
            cache_hit_direct: [290, 190, 230, 100],
            retrieval: [590, 30, 230, 100],
            llm_call: [890, 30, 240, 100],
            answer_join: [890, 210, 240, 100],
        }
        : {
            wave_ingress: [20, 30, 200, 100],
            retrieval: [290, 30, 230, 100],
            cache_lookup: [590, 30, 230, 100],
            cache_hit_direct: [590, 200, 230, 100],
            llm_call: [890, 30, 240, 100],
            answer_join: [890, 210, 240, 100],
        };

    const nodes = RAG_FLOW_DIAGRAM_NODE_IDS.map((id) => {
        const [x, y, width, height] = positions[id];
        return { id, x, y, width, height, ...nodeLabels[id] };
    });

    // Edges derived from actual box geometry (right-center to left-center or bottom-center to top-center).
    const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
    const edgeSpec = cachePosition === 'before_retrieval'
        ? [
            ['e_wave_to_cache', 'wave_ingress', 'cache_lookup', `${round2(aiRps)} lượt AI/s`],
            ['e_cache_to_hit', 'cache_lookup', 'cache_hit_direct', `hit: ${round2(load.cacheHitsPerSecond)}/s`],
            ['e_cache_to_retrieval', 'cache_lookup', 'retrieval', `miss: ${round2(load.retrievalCallsPerSecond)}/s`],
            ['e_retrieval_to_llm', 'retrieval', 'llm_call', `${round2(load.tokensPerMissedRequest)} token/miss`],
            ['e_hit_to_join', 'cache_hit_direct', 'answer_join', `${round2(load.cacheHitsPerSecond)} lượt/s (0 token model)`],
            ['e_llm_to_join', 'llm_call', 'answer_join', `${round2(load.tokensPerSecond)} token/s`],
        ]
        : [
            ['e_wave_to_retrieval', 'wave_ingress', 'retrieval', `${round2(aiRps)} lượt AI/s`],
            ['e_retrieval_to_cache', 'retrieval', 'cache_lookup', `truy xuất: ${round2(load.retrievalCallsPerSecond)}/s`],
            ['e_cache_to_hit', 'cache_lookup', 'cache_hit_direct', `hit: ${round2(load.cacheHitsPerSecond)}/s`],
            ['e_cache_to_llm', 'cache_lookup', 'llm_call', `miss: ${round2(load.tokensPerMissedRequest)} token/lượt`],
            ['e_hit_to_join', 'cache_hit_direct', 'answer_join', `${round2(load.cacheHitsPerSecond)} lượt/s (0 token model)`],
            ['e_llm_to_join', 'llm_call', 'answer_join', `${round2(load.tokensPerSecond)} token/s`],
        ];

    const edges = edgeSpec.map(([id, from, to, label]) => {
        const a = byId[from];
        const b = byId[to];
        let x1;
        let y1;
        let x2;
        let y2;
        if (Math.abs(a.x - b.x) < 5) {
            // vertical connection
            x1 = a.x + a.width / 2;
            x2 = b.x + b.width / 2;
            if (a.y < b.y) {
                y1 = a.y + a.height;
                y2 = b.y;
            } else {
                y1 = a.y;
                y2 = b.y + b.height;
            }
        } else {
            x1 = a.x < b.x ? a.x + a.width : a.x;
            x2 = a.x < b.x ? b.x : b.x + b.width;
            y1 = a.y + a.height / 2;
            y2 = b.y + b.height / 2;
        }
        return { id, from, to, label, x1, y1, x2, y2, labelX: (x1 + x2) / 2, labelY: (y1 + y2) / 2 - 8 };
    });

    const metricsLines = [
        `Vị trí cache: ${cachePosition} — ${cachePosition === 'before_retrieval' ? 'cache trước truy xuất (hit bỏ qua cả truy xuất lẫn model)' : 'cache sau truy xuất (mọi lượt AI đều truy xuất trước)'}`,
        `Số token mỗi yêu cầu gọi model (lượt miss): ${round2(load.tokensPerMissedRequest)} token; lượt cache hit trực tiếp: 0 token model`,
        `Thông lượng giả định của wave: ${round2(waveRps)} lượt/s tổng wave, ${round2(load.modelCallsPerSecond)} lời gọi model/s, ${round2(load.tokensPerSecond)} token/s, ${round2(load.retrievalCallsPerSecond)} lượt truy xuất/s`,
        `Ngân sách tham chiếu SLA bài 50 (tổng hệ thống): gold ${round2(goldBudgetUsd)} / silver ${round2(silverBudgetUsd)} / hard ${round2(hardBudgetUsd)} USD/tháng`,
        `Proxy chi phí token LLM mô phỏng trong cửa sổ ${RAG_MONTHLY_AI_PEAK_SECONDS}s: ${round2(tokenCostProxyUsd)} USD (${round2(pricePer1mTokens)} USD/1M token) — tỷ trọng ${round2(referenceBudgetSharePercent)}% trần gold tham chiếu (không phải verdict ngân sách tổng)`,
        RAG_SIMULATOR_SCOPE_NOTICE,
    ];

    return {
        schemaVersion: 1,
        cachePosition,
        tieredRouting: Boolean(tieredRouting),
        waveRef: {
            id: publicWave.id,
            title: publicWave.title,
            visibility: publicWave.visibility,
            assumedWaveRps: round2(waveRps),
            aiRatio,
            aiRps: round2(aiRps),
            avgTokensPerReqInWave: round2(avgTokensPerReq),
        },
        tokenAndThroughput: {
            tokensPerMissedRequest: round2(load.tokensPerMissedRequest),
            directCacheHitTokensModel: 0,
            cacheDirectHitRatio: hitRatio,
            cacheHitsPerSecond: round2(load.cacheHitsPerSecond),
            retrievalCallsPerSecond: round2(load.retrievalCallsPerSecond),
            modelCallsPerSecond: round2(load.modelCallsPerSecond),
            tokensPerSecond: round2(load.tokensPerSecond),
            providerRealCallCount: load.providerRealCallCount,
            providerCalled: load.providerCalled,
        },
        budgetAndCostReference: {
            goldBudgetUsd: round2(goldBudgetUsd),
            silverBudgetUsd: round2(silverBudgetUsd),
            hardBudgetUsd: round2(hardBudgetUsd),
            referenceBudgetScope: 'system_total_sla_budget_reference_only_not_token_only_verdict',
            simulatedProxyWindowSeconds: RAG_MONTHLY_AI_PEAK_SECONDS,
            pricePer1mTokensUsd: round2(pricePer1mTokens),
            simulatedTokenWindowCostUsd: round2(tokenCostProxyUsd),
            referenceTokenShareOfGoldBudgetPercent: round2(referenceBudgetSharePercent),
            isRealQuote: false,
        },
        scopeNotice: RAG_SIMULATOR_SCOPE_NOTICE,
        nodes,
        edges,
        metricsLines,
    };
}

export function buildRagFlowSvg(model) {
    if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.edges)) throw new TypeError('model required');
    const parts = [];
    parts.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1160 720" width="1160" height="720" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif">');
    parts.push(`<title id="rag-flow-title">Sơ đồ truy xuất, cache và gọi mô hình — vị trí cache ${escapeXml(model.cachePosition)}</title>`);
    parts.push(`<desc id="rag-flow-desc">${escapeXml(`${model.scopeNotice} Wave ${model.waveRef.id}: ${model.waveRef.assumedWaveRps} RPS, ${model.tokenAndThroughput.tokensPerMissedRequest} token/miss, ${model.tokenAndThroughput.tokensPerSecond} token/s, trần gold tham chiếu ${model.budgetAndCostReference.goldBudgetUsd} USD/tháng.`)}</desc>`);
    parts.push('<defs><marker id="rag-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#334155"/></marker></defs>');
    parts.push('<rect x="0" y="0" width="1160" height="720" fill="#ffffff"/>');
    for (const e of model.edges) {
        parts.push(`<g data-edge-group="${escapeXml(e.id)}"><line data-edge-id="${escapeXml(e.id)}" data-from="${escapeXml(e.from)}" data-to="${escapeXml(e.to)}" x1="${e.x1}" y1="${e.y1}" x2="${e.x2}" y2="${e.y2}" stroke="#334155" stroke-width="2" marker-end="url(#rag-arrow)"/><rect x="${round2(e.labelX - 62)}" y="${round2(e.labelY - 14)}" width="124" height="20" rx="4" fill="#f8fafc" opacity="0.94"/><text x="${round2(e.labelX)}" y="${round2(e.labelY)}" text-anchor="middle" font-size="12" fill="#0f172a">${escapeXml(e.label)}</text></g>`);
    }
    for (const n of model.nodes) {
        parts.push(`<g data-node-group="${escapeXml(n.id)}"><rect data-node-id="${escapeXml(n.id)}" x="${n.x}" y="${n.y}" width="${n.width}" height="${n.height}" rx="10" fill="#eff6ff" stroke="#2563eb" stroke-width="2"/>` +
            `<text x="${n.x + 10}" y="${n.y + 24}" font-size="13" font-weight="700" fill="#1e3a8a">${escapeXml(n.title)}</text>` +
            `<text x="${n.x + 10}" y="${n.y + 52}" font-size="12" fill="#1e293b">${escapeXml(n.line1)}</text>` +
            `<text x="${n.x + 10}" y="${n.y + 74}" font-size="12" fill="#1e293b">${escapeXml(n.line2)}</text></g>`);
    }
    parts.push('<g data-kind="metrics">');
    model.metricsLines.forEach((line, idx) => {
        const y = 392 + idx * 50;
        if (idx === model.metricsLines.length - 1) {
            // Scope notice rendered in two lines so nothing is truncated.
            const mid = Math.ceil(model.scopeNotice.length / 2);
            const splitAt = model.scopeNotice.indexOf(' ', mid) > 0 ? model.scopeNotice.indexOf(' ', mid) : mid;
            const l1 = model.scopeNotice.slice(0, splitAt);
            const l2 = model.scopeNotice.slice(splitAt + 1);
            parts.push(`<rect data-metric-box="scope" x="20" y="${y - 24}" width="1120" height="64" rx="8" fill="#fef3c7" stroke="#d97706"/>`);
            parts.push(`<text x="32" y="${y - 2}" font-size="13" font-weight="700" fill="#92400e">${escapeXml(l1)}</text>`);
            parts.push(`<text x="32" y="${y + 22}" font-size="13" font-weight="700" fill="#92400e">${escapeXml(l2)}</text>`);
        } else {
            parts.push(`<rect data-metric-box="${idx}" x="20" y="${y - 24}" width="1120" height="42" rx="8" fill="#f8fafc" stroke="#cbd5e1"/>`);
            parts.push(`<text data-metric-line="${idx}" x="32" y="${y + 2}" font-size="13" fill="#0f172a">${escapeXml(line)}</text>`);
        }
    });
    parts.push('</g></svg>');
    return parts.join('\n') + '\n';
}
