import {
    RAG_SEMANTIC_CACHE_HIT_RATIO, RAG_FRONTIER_USD_PER_1M_TOKENS, RAG_TIERED_USD_PER_1M_TOKENS,
    RAG_SEMANTIC_CACHE_MONTHLY_USD, fmtInt, fmtPct, fmtUsd, replicasOf,
} from './rag-format.mjs';

// RAG topology/AI recommendation builders (P3 domain split).
// Builder bodies are verbatim from ./rag-recommendations.mjs; `ctx` carries orchestrator state.
export function createRagActionBuilders(ctx) {
    const {
        waves,
        catalog,
        nodes,
        metrics,
        reachable,
        anyOfType,
        routers,
        vectors,
        caches,
        wafs,
        semanticCacheActive,
        tieredRoutingActive,
        appServerLabel,
        appendGap,
        addAction,
        isPublicOnlyRun,
        maxPublicBotRatio,
    } = ctx;

    function addVectorAction(priority) {
        if (vectors.length > 0) return;
        if (anyOfType('vector_db')) {
            const vectorNode = nodes.find((node) => node.type === 'vector_db');
            const vectorId = String(vectorNode.id);
            addAction({
                key: 'wire_vector_db',
                kind: 'wiring',
                priority,
                title: { vi: 'Nối vector_db từ app_server', en: 'Wire vector_db from app_server' },
                detail: {
                    vi: `vector_db (${vectorId}) có trong sơ đồ nhưng chưa reachable từ ingress/app_server; nối ${appServerLabel} → ${vectorId} (và từ ingress) để truy hồi RAG thay vì quét toàn bảng.`,
                    en: `vector_db (${vectorId}) exists but is not reachable from ingress/app_server; wire ${appServerLabel} → ${vectorId} (and from ingress) so RAG retrieval avoids full-table scans.`,
                },
                target: { type: 'link', value: `${appServerLabel}->${vectorId}` },
            });
            return;
        }
        addAction({
            key: 'add_vector_db',
            kind: 'component',
            priority,
            title: { vi: 'Thêm vector_db cho RAG', en: 'Add vector_db for RAG' },
            detail: {
                vi: 'Thêm vector_db và nối từ app_server để truy hồi embedding thay vì quét toàn bảng.',
                en: 'Add vector_db and wire it from app_server for embedding retrieval instead of full-table scans.',
            },
            target: { type: 'component', value: 'vector_db' },
        });
    }

    function addLlmRouterAction(priority) {
        if (routers.length > 0) return;
        const demandNote = metrics.tokenDemandPerSec > 0
            ? {
                  vi: ` Hiện nhu cầu ước tính ~${fmtInt(metrics.tokenDemandPerSec)} token/s so với công suất 0 token/s.`,
                  en: ` Estimated demand is ~${fmtInt(metrics.tokenDemandPerSec)} tok/s against 0 tok/s capacity.`,
              }
            : { vi: '', en: '' };
        if (anyOfType('llm_router')) {
            const routerNode = nodes.find((node) => node.type === 'llm_router');
            const routerId = String(routerNode.id);
            addAction({
                key: 'wire_llm_router',
                kind: 'wiring',
                priority,
                title: { vi: 'Nối llm_router từ app_server', en: 'Wire llm_router from app_server' },
                detail: {
                    vi: `llm_router (${routerId}) có trong sơ đồ nhưng chưa reachable từ ingress/app_server; nối ${appServerLabel} → ${routerId} (và từ ingress) cho lưu lượng AI.${demandNote.vi}`,
                    en: `llm_router (${routerId}) exists but is not reachable from ingress/app_server; wire ${appServerLabel} → ${routerId} (and from ingress) for AI traffic.${demandNote.en}`,
                },
                target: { type: 'link', value: `${appServerLabel}->${routerId}` },
            });
            return;
        }
        addAction({
            key: 'add_llm_router',
            kind: 'component',
            priority,
            title: { vi: 'Thêm llm_router cho lưu lượng AI', en: 'Add llm_router for AI traffic' },
            detail: {
                vi: `Thêm llm_router và nối từ app_server cho lưu lượng AI.${demandNote.vi}`,
                en: `Add llm_router and wire it from app_server for AI traffic.${demandNote.en}`,
            },
            target: { type: 'component', value: 'llm_router' },
        });
    }

    function addSemanticCacheAction(priority, withGap = false) {
        if (semanticCacheActive) return;
        const redisPresent = anyOfType('redis_cache');
        const savingVi = `bớt ${fmtPct(RAG_SEMANTIC_CACHE_HIT_RATIO)} lời gọi AI (+${fmtUsd(RAG_SEMANTIC_CACHE_MONTHLY_USD)}/tháng mỗi nút)`;
        const savingEn = `cuts ${fmtPct(RAG_SEMANTIC_CACHE_HIT_RATIO)} of AI calls (+${fmtUsd(RAG_SEMANTIC_CACHE_MONTHLY_USD)}/mo per node)`;
        if (caches.length === 0 && redisPresent) {
            const cacheNode = nodes.find((node) => node.type === 'redis_cache');
            const cacheId = String(cacheNode.id);
            addAction({
                key: 'wire_semantic_cache',
                kind: 'wiring',
                priority,
                title: { vi: `Nối ${cacheId} và bật semanticCache`, en: `Wire ${cacheId} and enable semanticCache` },
                detail: appendGap(
                    {
                        vi: `redis_cache (${cacheId}) có trong sơ đồ nhưng chưa reachable từ ingress/app_server; nối ${appServerLabel} → ${cacheId} rồi bật semanticCache để ${savingVi}.`,
                        en: `redis_cache (${cacheId}) exists but is not reachable from ingress/app_server; wire ${appServerLabel} → ${cacheId} and enable semanticCache to ${savingEn}.`,
                    },
                    withGap,
                ),
                target: { type: 'link', value: `${appServerLabel}->${cacheId}` },
            });
            return;
        }
        if (caches.length === 0) {
            addAction({
                key: 'add_semantic_cache',
                kind: 'component',
                priority,
                title: { vi: 'Thêm Redis bật semanticCache', en: 'Add Redis with semanticCache' },
                detail: appendGap(
                    {
                        vi: `Thêm redis_cache nối từ app_server và bật semanticCache để ${savingVi}.`,
                        en: `Add redis_cache wired from app_server and enable semanticCache to ${savingEn}.`,
                    },
                    withGap,
                ),
                target: { type: 'component', value: 'redis_cache' },
            });
            return;
        }
        const cacheIds = caches.map((cache) => String(cache.id)).join(', ');
        addAction({
            key: 'enable_semantic_cache',
            kind: 'config',
            priority,
            title: { vi: 'Bật semanticCache trên redis_cache', en: 'Enable semanticCache on redis_cache' },
            detail: appendGap(
                {
                    vi: `Bật semanticCache trên ${cacheIds} để ${savingVi}.`,
                    en: `Enable semanticCache on ${cacheIds} to ${savingEn}.`,
                },
                withGap,
            ),
            target: { type: 'config', value: 'semanticCache' },
        });
    }

    function addTieredRoutingAction(priority, withGap = false) {
        if (tieredRoutingActive) return;
        const routerNodes = routers.length > 0 ? routers : nodes.filter((node) => node.type === 'llm_router');
        const routerIds = routerNodes.map((router) => String(router.id)).filter(Boolean).join(', ');
        const economics = {
            vi: `trộn mô hình nhỏ giảm độ trễ ×0.68, giá token ${fmtUsd(RAG_TIERED_USD_PER_1M_TOKENS)}/1M (so với ${fmtUsd(RAG_FRONTIER_USD_PER_1M_TOKENS)}/1M) và nhu cầu token ×0.70`,
            en: `blend a small model for latency ×0.68, ${fmtUsd(RAG_TIERED_USD_PER_1M_TOKENS)}/1M tokens (vs ${fmtUsd(RAG_FRONTIER_USD_PER_1M_TOKENS)}/1M), and token demand ×0.70`,
        };
        addAction({
            key: 'enable_tiered_routing',
            kind: 'config',
            priority,
            title: { vi: 'Bật tieredRouting trên llm_router', en: 'Enable tieredRouting on llm_router' },
            detail: appendGap(
                routerIds
                    ? {
                          vi: `Bật tieredRouting trên ${routerIds}: ${economics.vi}.`,
                          en: `Enable tieredRouting on ${routerIds}: ${economics.en}.`,
                      }
                    : {
                          vi: `Thêm llm_router rồi bật tieredRouting: ${economics.vi}.`,
                          en: `Add llm_router then enable tieredRouting: ${economics.en}.`,
                      },
                withGap,
            ),
            target: { type: 'config', value: 'tieredRouting' },
        });
    }

    function addLlmDownsizeActions(priority, withGap = false) {
        // Hidden submit waves include chaos/outage faults, so downsizing LLM
        // redundancy is only safe when the learner explicitly ran public waves.
        if (!isPublicOnlyRun) return;
        if (routers.length === 0) return;
        const totalReplicas = routers.reduce((sum, router) => sum + replicasOf(router), 0);
        if (totalReplicas <= 0) return;
        const perReplicaTokenCap = metrics.tokenCapacityPerSec > 0 ? metrics.tokenCapacityPerSec / totalReplicas : 0;
        const perReplicaRpsCap = metrics.rpsCapacity > 0 ? metrics.rpsCapacity / totalReplicas : 0;
        if (perReplicaTokenCap > 0) {
            const neededToken = Math.ceil(metrics.tokenDemandPerSec / perReplicaTokenCap);
            const neededRps = perReplicaRpsCap > 0 ? Math.ceil(metrics.effectiveLlmRps / perReplicaRpsCap) : 1;
            const neededTotal = Math.max(1, neededToken, neededRps);
            if (totalReplicas > neededTotal) {
                const targetRouter = [...routers].sort((a, b) => replicasOf(b) - replicasOf(a))[0];
                addAction({
                    key: 'reduce_llm_replicas',
                    kind: 'scale',
                    priority,
                    title: {
                        vi: `Giảm replica llm_router (${totalReplicas} → ${neededTotal})`,
                        en: `Reduce llm_router replicas (${totalReplicas} → ${neededTotal})`,
                    },
                    detail: appendGap(
                        {
                            vi: `Ước tính chỉ cần ~${fmtInt(metrics.tokenDemandPerSec)} token/s (${fmtInt(metrics.effectiveLlmRps)} AI RPS) — ${neededTotal} replica llm_router là đủ; hiện có ${totalReplicas} replica (tải ${fmtPct(metrics.utilization)}). Giảm còn ${neededTotal} replica.`,
                            en: `Estimated demand is ~${fmtInt(metrics.tokenDemandPerSec)} tok/s (${fmtInt(metrics.effectiveLlmRps)} AI RPS) — ${neededTotal} llm_router replicas suffice; currently ${totalReplicas} replicas (load ${fmtPct(metrics.utilization)}). Reduce to ${neededTotal} replicas.`,
                        },
                        withGap,
                    ),
                    target: { type: 'node', value: String(targetRouter.id) },
                });
            }
        }
        const def = catalog?.llm_router;
        const tiers = def?.tiers
            ? Object.entries(def.tiers).sort(
                  (a, b) => (Number(a[1]?.monthlyCostUsd) || 0) - (Number(b[1]?.monthlyCostUsd) || 0),
              )
            : [];
        if (tiers.length <= 1) return;
        const sortedRouters = [...routers].sort((a, b) => {
            const aTier = a.tier && def.tiers[a.tier] ? a.tier : 't1_starter';
            const bTier = b.tier && def.tiers[b.tier] ? b.tier : 't1_starter';
            return (Number(def.tiers[bTier]?.monthlyCostUsd) || 0) - (Number(def.tiers[aTier]?.monthlyCostUsd) || 0);
        });
        for (const router of sortedRouters) {
            const tierId = router.tier && def.tiers[router.tier] ? router.tier : 't1_starter';
            const currentSpec = def.tiers[tierId];
            if (!currentSpec) continue;
            const replicas = replicasOf(router);
            const currentToken = Number(currentSpec.tokenCapacityPerSec) || 0;
            const currentRps = Number(currentSpec.capacityRps) || 0;
            const otherToken = Math.max(0, metrics.tokenCapacityPerSec - currentToken * replicas);
            const otherRps = Math.max(0, metrics.rpsCapacity - currentRps * replicas);
            const candidate = tiers.find(([id, spec]) => {
                if (id === tierId) return false;
                const cost = Number(spec.monthlyCostUsd) || 0;
                if (cost >= (Number(currentSpec.monthlyCostUsd) || 0)) return false;
                const tokenCap = Number(spec.tokenCapacityPerSec) || 0;
                const rpsCap = Number(spec.capacityRps) || 0;
                return otherToken + tokenCap * replicas >= metrics.tokenDemandPerSec
                    && otherRps + rpsCap * replicas >= metrics.effectiveLlmRps;
            });
            if (!candidate) continue;
            const [newTierId, newSpec] = candidate;
            const monthlySaving = Math.max(0, (Number(currentSpec.monthlyCostUsd) || 0) - (Number(newSpec.monthlyCostUsd) || 0));
            addAction({
                key: `reduce_llm_tier_${router.id}`,
                kind: 'scale',
                priority,
                title: {
                    vi: `Hạ tier llm_router ${router.id} (${tierId} → ${newTierId})`,
                    en: `Lower llm_router ${router.id} tier (${tierId} → ${newTierId})`,
                },
                detail: appendGap(
                    {
                        vi: `Nhu cầu ước tính ~${fmtInt(metrics.tokenDemandPerSec)} token/s (${fmtInt(metrics.effectiveLlmRps)} AI RPS) nằm trong công suất ${newTierId}; hạ từ ${tierId} xuống ${newTierId} tiết kiệm ${fmtUsd(monthlySaving)}/tháng.`,
                        en: `Estimated demand ~${fmtInt(metrics.tokenDemandPerSec)} tok/s (${fmtInt(metrics.effectiveLlmRps)} AI RPS) fits ${newTierId}; lowering from ${tierId} to ${newTierId} saves ${fmtUsd(monthlySaving)}/mo.`,
                    },
                    withGap,
                ),
                target: { type: 'node', value: String(router.id) },
            });
            break;
        }
    }

    function addGuardrailWafAction(priority, withGap = false) {
        if (wafs.length > 0) return;
        const botNote = maxPublicBotRatio > 0
            ? {
                  vi: ` Lưu lượng công khai có tới ${fmtPct(maxPublicBotRatio)} bot.`,
                  en: ` Public traffic has up to ${fmtPct(maxPublicBotRatio)} bots.`,
              }
            : { vi: '', en: '' };
        if (anyOfType('guardrail_waf')) {
            const wafNode = nodes.find((node) => node.type === 'guardrail_waf');
            const wafId = String(wafNode.id);
            const ingress = nodes.find((node) => node.type === 'client_ingress');
            const ingressId = ingress ? String(ingress.id) : 'ingress';
            addAction({
                key: 'wire_guardrail_waf',
                kind: 'wiring',
                priority,
                title: { vi: 'Nối guardrail_waf ở biên', en: 'Wire guardrail_waf at the edge' },
                detail: appendGap(
                    {
                        vi: `guardrail_waf (${wafId}) có trong sơ đồ nhưng chưa reachable; nối ${ingressId} → ${wafId} → ${appServerLabel} và đặt botBlockRatio 0.95 để chặn bot/prompt flood trước lõi.${botNote.vi}`,
                        en: `guardrail_waf (${wafId}) exists but is not reachable; wire ${ingressId} → ${wafId} → ${appServerLabel} and set botBlockRatio 0.95 to block bot/prompt floods before core.${botNote.en}`,
                    },
                    withGap,
                ),
                target: { type: 'link', value: `${ingressId}->${wafId}` },
            });
            return;
        }
        addAction({
            key: 'add_guardrail_waf',
            kind: 'guardrail',
            priority,
            title: { vi: 'Thêm guardrail_waf ở biên', en: 'Add guardrail_waf at the edge' },
            detail: appendGap(
                {
                    vi: `Thêm guardrail_waf ở biên với botBlockRatio 0.95 (mặc định 0.94) để chặn bot/prompt flood trước lõi.${botNote.vi}`,
                    en: `Add guardrail_waf at the edge with botBlockRatio 0.95 (default 0.94) to block bot/prompt floods before core.${botNote.en}`,
                },
                withGap,
            ),
            target: { type: 'component', value: 'guardrail_waf' },
        });
    }


    return {
        addVectorAction,
        addLlmRouterAction,
        addSemanticCacheAction,
        addTieredRoutingAction,
        addLlmDownsizeActions,
        addGuardrailWafAction,
    };
}
