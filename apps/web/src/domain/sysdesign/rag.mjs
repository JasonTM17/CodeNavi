/**
 * Pure AI/RAG readiness estimator for System Design.
 * Mirrors the engine's public-wave AI physics (no DOM, fetch or storage):
 *   - required tokens/request = max public-wave avgTokensPerReq (fallback 1500)
 *   - semanticCache on a reachable Redis cuts 52% of AI requests
 *   - tieredRouting reduces token demand by 0.70 and bills $0.95/1M tokens
 *   - llm_router tokenCapacityPerSec caps requests via token throughput
 */
import { CATALOG_BY_TYPE } from './catalog.mjs';
import { traverseReachableFromStarts } from './graph-traversal.mjs';
import {
    RAG_SEMANTIC_CACHE_HIT_RATIO,
    RAG_TIERED_TOKEN_FACTOR,
    RAG_DEFAULT_TOKENS_PER_REQ,
    RAG_MONTHLY_AI_PEAK_SECONDS,
    RAG_FRONTIER_USD_PER_1M_TOKENS,
    RAG_TIERED_USD_PER_1M_TOKENS,
    fmtInt,
    fmtNum,
    fmtPct,
    fmtUsd,
    allowedTypeSet,
    replicasOf,
    tierSpecOf,
    waveRps,
    waveAiRatio,
} from './rag-format.mjs';
import { createRecommendRagActions } from './rag-recommendations.mjs';

export {
    RAG_SEMANTIC_CACHE_HIT_RATIO,
    RAG_TIERED_TOKEN_FACTOR,
    RAG_DEFAULT_TOKENS_PER_REQ,
    RAG_MONTHLY_AI_PEAK_SECONDS,
    RAG_FRONTIER_USD_PER_1M_TOKENS,
    RAG_TIERED_USD_PER_1M_TOKENS,
};

/** Max avgTokensPerReq across public waves; 1500 fallback when unset/missing. */
export function requiredTokensPerReq(waves) {
    const list = Array.isArray(waves) ? waves.filter((wave) => wave && wave.visibility !== 'hidden') : [];
    let max = 0;
    for (const wave of list) {
        const tokens = Number(wave.avgTokensPerReq);
        if (Number.isFinite(tokens) && tokens > 0) max = Math.max(max, tokens);
    }
    return max > 0 ? max : RAG_DEFAULT_TOKENS_PER_REQ;
}

function reachableIds(nodes, edges) {
    const ids = new Set(nodes.map((node) => String(node.id)));
    if (nodes.length === 0) return ids;
    const ingressIds = nodes.filter((node) => node.type === 'client_ingress').map((node) => String(node.id));
    // Lenient for partial topologies without an ingress node: treat every node as reachable.
    const starts = ingressIds.length > 0 ? ingressIds : [...ids];
    return traverseReachableFromStarts(nodes, edges, starts);
}
export function estimateRagReadiness({
    topology,
    waves,
    allowedComponents,
    catalog = CATALOG_BY_TYPE,
} = {}) {
    const nodes = Array.isArray(topology?.nodes) ? topology.nodes.filter((n) => n && typeof n === 'object') : [];
    const edges = Array.isArray(topology?.edges) ? topology.edges.filter((e) => e && e.from != null && e.to != null) : [];
    const publicWaves = Array.isArray(waves) ? waves.filter((wave) => wave && wave.visibility !== 'hidden') : [];
    const allowed = allowedTypeSet(allowedComponents, catalog);

    const hasAiTopology = nodes.some((node) => node.type === 'vector_db' || node.type === 'llm_router');
    const hasAiWave = publicWaves.some((wave) => waveAiRatio(wave) > 0);
    const isAiWorkload = hasAiTopology || hasAiWave;

    const reachable = reachableIds(nodes, edges);
    const reachableNodes = nodes.filter((node) => reachable.has(String(node.id)));
    const reachableOfType = (type) => reachableNodes.filter((node) => node.type === type);
    const anyOfType = (type) => nodes.some((node) => node.type === type);

    const routers = reachableOfType('llm_router');
    const vectors = reachableOfType('vector_db');
    const caches = reachableOfType('redis_cache');
    const wafs = reachableOfType('guardrail_waf');

    const semanticCacheActive = caches.some((cache) => cache.config?.semanticCache === true);
    const semanticHit = semanticCacheActive ? RAG_SEMANTIC_CACHE_HIT_RATIO : 0;
    const tieredRoutingActive = routers.some((router) => router.config?.tieredRouting === true);
    const tieredFactor = tieredRoutingActive ? RAG_TIERED_TOKEN_FACTOR : 1;

    const peakPublicRps = publicWaves.reduce((max, wave) => Math.max(max, waveRps(wave)), 0);
    const aiRps = publicWaves.reduce((max, wave) => Math.max(max, waveRps(wave) * waveAiRatio(wave)), 0);
    const effectiveLlmRps = aiRps * (1 - semanticHit);
    const tokensPerReq = requiredTokensPerReq(publicWaves);
    const tokenDemandPerSec = effectiveLlmRps * tokensPerReq * tieredFactor;

    let tokenCapacityPerSec = 0;
    let rpsCapacity = 0;
    for (const router of routers) {
        const spec = tierSpecOf(router, catalog);
        const replicas = replicasOf(router);
        const tokenCap = Number(spec?.tokenCapacityPerSec);
        if (Number.isFinite(tokenCap) && tokenCap > 0) tokenCapacityPerSec += tokenCap * replicas;
        const rpsCap = Number(spec?.capacityRps);
        if (Number.isFinite(rpsCap) && rpsCap > 0) rpsCapacity += rpsCap * replicas;
    }
    const tokenBoundCapRps = tokenCapacityPerSec > 0
        ? tokenCapacityPerSec / Math.max(1e-9, tokensPerReq * tieredFactor)
        : 0;
    const utilization = tokenCapacityPerSec > 0 ? tokenDemandPerSec / tokenCapacityPerSec : 0;

    const metrics = {
        peakPublicRps,
        aiRps,
        semanticHit,
        effectiveLlmRps,
        requiredTokensPerReq: tokensPerReq,
        tieredFactor,
        tokenDemandPerSec,
        tokenCapacityPerSec,
        rpsCapacity,
        tokenBoundCapRps,
        utilization,
    };

    if (!isAiWorkload) {
        return { isAiWorkload: false, metrics, checks: [] };
    }

    const checks = [];
    const pushCheck = (id, ok, { required = true, recommended = false, label, detail }) => {
        checks.push({ id, ok, required, recommended, label, detail });
    };

    // 1. Vector DB present (reachable from ingress).
    const vectorOk = vectors.length > 0;
    const vectorPresent = anyOfType('vector_db');
    pushCheck('vector_db', vectorOk, {
        required: true,
        label: { vi: 'CSDL Vector (vector_db)', en: 'Vector DB (vector_db)' },
        detail: vectorOk
            ? {
                  vi: 'Đã có vector_db kết nối; truy hồi RAG không quét toàn bảng.',
                  en: 'Reachable vector_db serves RAG retrieval without full-table scans.',
              }
            : vectorPresent
              ? {
                    vi: 'vector_db có trong sơ đồ nhưng chưa nối từ ingress/app_server.',
                    en: 'vector_db exists but is not reachable from ingress/app_server.',
                }
              : {
                    vi: 'Thêm vector_db và nối từ app_server để tránh VECTOR_INDEX_MISSING.',
                    en: 'Add vector_db and wire it from app_server to avoid VECTOR_INDEX_MISSING.',
                },
    });

    // 2. LLM router present (reachable from ingress).
    const llmOk = routers.length > 0;
    const llmPresent = anyOfType('llm_router');
    pushCheck('llm_router', llmOk, {
        required: true,
        label: { vi: 'Bộ định tuyến LLM (llm_router)', en: 'LLM Router (llm_router)' },
        detail: llmOk
            ? {
                  vi: `Có ${routers.length} llm_router: ${fmtInt(rpsCapacity)} RPS · ${fmtInt(tokenCapacityPerSec)} token/s.`,
                  en: `${routers.length} reachable llm_router: ${fmtInt(rpsCapacity)} RPS · ${fmtInt(tokenCapacityPerSec)} tok/s.`,
              }
            : llmPresent
              ? {
                    vi: 'llm_router có trong sơ đồ nhưng chưa nối từ ingress/app_server.',
                    en: 'llm_router exists but is not reachable from ingress/app_server.',
                }
              : {
                    vi: 'Thêm llm_router và nối từ app_server cho lưu lượng AI.',
                    en: 'Add llm_router and wire it from app_server for AI traffic.',
                },
    });

    // 3. Semantic cache enabled on reachable Redis.
    const redisPresent = anyOfType('redis_cache');
    pushCheck('semantic_cache', semanticCacheActive, {
        required: true,
        label: { vi: 'Bộ đệm ngữ nghĩa (semanticCache)', en: 'Semantic cache (semanticCache)' },
        detail: semanticCacheActive
            ? {
                  vi: `Đang bật trên Redis: bớt ${Math.round(RAG_SEMANTIC_CACHE_HIT_RATIO * 100)}% lời gọi LLM.`,
                  en: `Enabled on reachable Redis: cuts ${Math.round(RAG_SEMANTIC_CACHE_HIT_RATIO * 100)}% of LLM calls.`,
              }
            : caches.length === 0 && redisPresent
              ? {
                    vi: 'redis_cache chưa nối từ ingress; nối Redis và bật semanticCache (+$45/tháng mỗi nút).',
                    en: 'redis_cache is not reachable from ingress; wire Redis and enable semanticCache (+$45/mo per node).',
                }
              : caches.length === 0
                ? {
                      vi: 'Thêm redis_cache và bật semanticCache (+$45/tháng mỗi nút) để bớt 52% lời gọi AI.',
                      en: 'Add redis_cache and enable semanticCache (+$45/mo per node) to cut 52% of AI calls.',
                  }
                : {
                      vi: 'Bật semanticCache trên redis_cache (+$45/tháng mỗi nút) để bớt 52% lời gọi AI.',
                      en: 'Enable semanticCache on redis_cache (+$45/mo per node) to cut 52% of AI calls.',
                  },
    });

    // 3b. Singleflight lock recommended whenever Redis/semantic cache is in use.
    const singleflightActive = caches.some((cache) => cache.config?.singleflightLock === true);
    if (semanticCacheActive || redisPresent) {
        pushCheck('singleflight_lock', singleflightActive, {
            required: false,
            recommended: true,
            label: { vi: 'Khóa singleflight (singleflightLock)', en: 'Singleflight lock (singleflightLock)' },
            detail: singleflightActive
                ? {
                      vi: 'Đã bật singleflightLock trên redis_cache: chống dồn cache khi hết TTL/flush.',
                      en: 'singleflightLock is enabled on reachable Redis: absorbs cache stampedes on TTL expiry/flush.',
                  }
                : caches.length === 0 && redisPresent
                  ? {
                        vi: 'redis_cache chưa nối từ ingress; nối Redis và bật singleflightLock để tránh CACHE_STAMPEDE_OVERLOAD.',
                        en: 'redis_cache is not reachable from ingress; wire Redis and enable singleflightLock to avoid CACHE_STAMPEDE_OVERLOAD.',
                    }
                  : caches.length === 0
                    ? {
                          vi: 'Bật singleflightLock trên redis_cache để tránh cache stampede (CACHE_STAMPEDE_OVERLOAD).',
                          en: 'Enable singleflightLock on redis_cache to avoid cache stampedes (CACHE_STAMPEDE_OVERLOAD).',
                      }
                    : {
                          vi: 'Bật singleflightLock trên redis_cache để chống dồn cache (CACHE_STAMPEDE_OVERLOAD).',
                          en: 'Enable singleflightLock on redis_cache to absorb cache stampedes (CACHE_STAMPEDE_OVERLOAD).',
                      },
        });
    }

    // 4. Tiered routing enabled on a reachable llm_router.
    pushCheck('tiered_routing', tieredRoutingActive, {
        required: true,
        label: { vi: 'Định tuyến tầng (tieredRouting)', en: 'Tiered routing (tieredRouting)' },
        detail: tieredRoutingActive
            ? {
                  vi: `Đang bật: nhu cầu token ×${RAG_TIERED_TOKEN_FACTOR.toFixed(2)}, chi phí $${RAG_TIERED_USD_PER_1M_TOKENS.toFixed(2)}/1M token.`,
                  en: `Enabled: token demand ×${RAG_TIERED_TOKEN_FACTOR.toFixed(2)}, cost $${RAG_TIERED_USD_PER_1M_TOKENS.toFixed(2)}/1M tokens.`,
              }
            : routers.length === 0
              ? {
                    vi: 'Cần llm_router trước, rồi bật tieredRouting để giảm chi phí/độ trễ và 30% nhu cầu token.',
                    en: 'Add llm_router first, then enable tieredRouting to lower cost/latency and token demand by 30%.',
                }
              : {
                    vi: 'Bật tieredRouting để trộn mô hình nhỏ: giảm chi phí, độ trễ và 30% nhu cầu token.',
                    en: 'Enable tieredRouting to blend a small model: lower cost, latency and 30% of token demand.',
                },
    });

    // 5. Context cap: maxTokensPerReq (when set) must fit required RAG tokens.
    const caps = routers
        .map((router) => router.config?.maxTokensPerReq)
        .filter((value) => value !== undefined && value !== null && Number.isFinite(Number(value)))
        .map(Number);
    const tooSmallCaps = caps.filter((cap) => cap < tokensPerReq);
    const contextOk = tooSmallCaps.length === 0;
    pushCheck('context_cap', contextOk, {
        required: true,
        label: { vi: 'Giới hạn ngữ cảnh (maxTokensPerReq)', en: 'Context cap (maxTokensPerReq)' },
        detail: contextOk
            ? caps.length === 0
                ? {
                      vi: `Chưa đặt maxTokensPerReq (không giới hạn); đợt công khai cần ${fmtInt(tokensPerReq)} token, đợt nộp đầy đủ có thể cần cao hơn — bỏ trống là an toàn nhất.`,
                      en: `maxTokensPerReq unset (no cap); public waves need ${fmtInt(tokensPerReq)} tokens, and the full hidden submit suite may need more — leaving it unset is safest.`,
                  }
                : {
                      vi: `maxTokensPerReq ≥ ${fmtInt(tokensPerReq)} token cho đợt công khai; đợt nộp đầy đủ có thể cần cao hơn — nên đặt dư hoặc bỏ trống.`,
                      en: `maxTokensPerReq ≥ ${fmtInt(tokensPerReq)} tokens for public waves; the full hidden submit suite may need more — leave headroom or unset it.`,
                  }
            : {
                  vi: `maxTokensPerReq=${fmtInt(Math.min(...tooSmallCaps))} < ${fmtInt(tokensPerReq)} token cần cho đợt công khai; đợt nộp đầy đủ có thể cần cao hơn — nâng lên hoặc bỏ trống để tránh CONTEXT_BUDGET_TRUNCATED.`,
                  en: `maxTokensPerReq=${fmtInt(Math.min(...tooSmallCaps))} < ${fmtInt(tokensPerReq)} tokens required by public waves; the full hidden submit suite may need more — raise it or unset it to avoid CONTEXT_BUDGET_TRUNCATED.`,
              },
    });

    // 6. Token throughput + request headroom.
    const tokenOk = tokenCapacityPerSec > 0
        && tokenDemandPerSec <= tokenCapacityPerSec
        && effectiveLlmRps <= rpsCapacity;
    pushCheck('token_throughput', tokenOk, {
        required: true,
        label: { vi: 'Thông lượng token & RPS', en: 'Token & request headroom' },
        detail: routers.length === 0
            ? {
                  vi: 'Chưa có llm_router nên không có công suất token/RPS.',
                  en: 'No reachable llm_router means zero token/RPS capacity.',
              }
            : tokenOk
              ? {
                    vi: `Cần ~${fmtInt(tokenDemandPerSec)} token/s (${fmtInt(effectiveLlmRps)} AI RPS) trên công suất ${fmtInt(tokenCapacityPerSec)} token/s (${fmtPct(utilization)}).`,
                    en: `Needs ~${fmtInt(tokenDemandPerSec)} tok/s (${fmtInt(effectiveLlmRps)} AI RPS) against ${fmtInt(tokenCapacityPerSec)} tok/s capacity (${fmtPct(utilization)}).`,
                }
              : tokenDemandPerSec > tokenCapacityPerSec
                ? {
                      vi: `Cần ~${fmtInt(tokenDemandPerSec)} token/s vượt công suất ${fmtInt(tokenCapacityPerSec)} token/s (${fmtPct(utilization)}); nâng tier/replica, bật tieredRouting hoặc semanticCache.`,
                      en: `Needs ~${fmtInt(tokenDemandPerSec)} tok/s over ${fmtInt(tokenCapacityPerSec)} tok/s capacity (${fmtPct(utilization)}); scale tier/replicas or enable tieredRouting/semanticCache.`,
                  }
                : {
                      vi: `Cần ${fmtInt(effectiveLlmRps)} AI RPS vượt công suất ${fmtInt(rpsCapacity)} RPS; nâng tier hoặc thêm replica llm_router.`,
                      en: `Needs ${fmtInt(effectiveLlmRps)} AI RPS over ${fmtInt(rpsCapacity)} RPS capacity; raise tier or add llm_router replicas.`,
                  },
    });

    // 7. WAF recommended only when the scenario allows it.
    if (allowed.has('guardrail_waf')) {
        const wafOk = wafs.length > 0;
        pushCheck('guardrail_waf', wafOk, {
            required: false,
            recommended: true,
            label: { vi: 'Tường lửa WAF & AI (guardrail_waf)', en: 'Guardrail WAF (guardrail_waf)' },
            detail: wafOk
                ? {
                      vi: 'Có guardrail_waf chặn bot/prompt flood trước lõi.',
                      en: 'Reachable guardrail_waf filters bot/prompt floods before core.',
                  }
                : {
                      vi: 'Thêm guardrail_waf (và rate limit) để chặn bot/prompt flood (BOT_FLOOD_UNMITIGATED).',
                      en: 'Add guardrail_waf (and rate limit) to block bot/prompt floods (BOT_FLOOD_UNMITIGATED).',
                  },
        });
    }

    return { isAiWorkload: true, metrics, checks };
}

export const recommendRagActions = createRecommendRagActions({ estimateRagReadiness, reachableIds });
