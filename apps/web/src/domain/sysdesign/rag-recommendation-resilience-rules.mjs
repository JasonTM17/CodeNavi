import {
    RAG_SEMANTIC_CACHE_HIT_RATIO, RAG_SEMANTIC_CACHE_MONTHLY_USD, RAG_MAX_LLM_REPLICAS,
    RAG_FAILOVER_TYPES, fmtInt, fmtNum, fmtPct, fmtUsd, toFiniteNumber, replicasOf,
} from './rag-format.mjs';
import { computeTopologyCost } from './topology.mjs';

// RAG resilience/budget/SLA recommendation builders (P3 domain split).
// Builder bodies are verbatim from ./rag-recommendations.mjs; `ctx` carries orchestrator state.
export function createRagCostActionBuilders(ctx) {
    const {
        preview,
        topology,
        waves,
        nodes,
        edges,
        metrics,
        allowed,
        reachable,
        anyOfType,
        routers,
        caches,
        wafs,
        pgbouncers,
        semanticCacheActive,
        tieredRoutingActive,
        reachableApps,
        appServerLabel,
        monthlyCost,
        gap,
        gapNote,
        appendGap,
        rawActions,
        addAction,
        overloadedRows,
        overloadedSorted,
        isPublicOnlyRun,
        maxPublicBotRatio,
        hasPublicBotRisk,
        addVectorAction,
        addLlmRouterAction,
        addSemanticCacheAction,
        addTieredRoutingAction,
        addLlmDownsizeActions,
        addGuardrailWafAction,
    } = ctx;

    function addBotFloodAction(priority) {
        const botNote = maxPublicBotRatio > 0
            ? {
                  vi: ` Lưu lượng công khai có tới ${fmtPct(maxPublicBotRatio)} bot.`,
                  en: ` Public traffic has up to ${fmtPct(maxPublicBotRatio)} bots.`,
              }
            : { vi: '', en: '' };
        if (wafs.length > 0) {
            const waf = wafs[0];
            const wafId = String(waf.id);
            const current = toFiniteNumber(waf.config?.botBlockRatio);
            const currentText = current === null ? '0.94' : current.toFixed(2);
            const isTuned = current !== null && current >= 0.95;
            addAction({
                key: 'tune_bot_block_ratio',
                kind: 'config',
                priority,
                title: { vi: 'Tinh chỉnh botBlockRatio trên guardrail_waf', en: 'Tune botBlockRatio on guardrail_waf' },
                detail: {
                    vi: isTuned
                        ? `guardrail_waf (${wafId}) đã có botBlockRatio=${currentText}; kiểm tra thêm replica/công suất WAF và rateLimitRps trên api_gateway.${botNote.vi}`
                        : `Nâng botBlockRatio trên guardrail_waf (${wafId}) từ ${currentText} lên 0.95 để chặn bot/prompt flood trước lõi.${botNote.vi}`,
                    en: isTuned
                        ? `guardrail_waf (${wafId}) already has botBlockRatio=${currentText}; check WAF replicas/capacity and api_gateway rateLimitRps.${botNote.en}`
                        : `Raise botBlockRatio on guardrail_waf (${wafId}) from ${currentText} to 0.95 to block bot/prompt floods before core.${botNote.en}`,
                },
                target: { type: 'config', value: 'botBlockRatio' },
            });
            return;
        }
        addGuardrailWafAction(priority, false);
    }

    function addSpofAction(priority) {
        const offenders = nodes.filter((node) => {
            if (!RAG_FAILOVER_TYPES.has(node.type)) return false;
            const id = String(node.id);
            if (!reachable.has(id)) return false;
            if (replicasOf(node) >= 2) return false;
            if (node.config?.standbyMultiAz === true) return false;
            return !edges.some(
                (edge) => edge.kind === 'fallback' && String(edge.to) === id && reachable.has(String(edge.from)),
            );
        });
        if (offenders.length === 0) return;
        const listText = offenders
            .map((node) => `${node.id} (${node.type}, ${replicasOf(node)} replica${replicasOf(node) === 1 ? '' : 's'})`)
            .join(', ');
        addAction({
            key: 'spof_resilience',
            kind: 'resilience',
            priority,
            title: { vi: 'Bổ sung dự phòng cho nút đơn replica', en: 'Add failover redundancy to single-replica nodes' },
            detail: {
                vi: `Các nút chưa có ≥2 replica hoặc standbyMultiAz: ${listText}. Tăng lên ≥2 replica hoặc bật standbyMultiAz cho từng nút.`,
                en: `Nodes lacking ≥2 replicas or standbyMultiAz: ${listText}. Scale each to ≥2 replicas or enable standbyMultiAz.`,
            },
            target: { type: 'node', value: String(offenders[0].id) },
        });
    }

    function addStampedeAction(priority) {
        if (caches.length > 0) {
            const offenders = caches.filter((cache) => cache.config?.singleflightLock !== true);
            if (offenders.length === 0) return;
            const cacheIds = offenders.map((cache) => String(cache.id)).join(', ');
            addAction({
                key: 'enable_singleflight_lock',
                kind: 'config',
                priority,
                title: { vi: 'Bật singleflightLock trên redis_cache', en: 'Enable singleflightLock on redis_cache' },
                detail: {
                    vi: `redis_cache (${cacheIds}) chưa bật singleflightLock; bật singleflightLock=true để chống dồn cache khi hết TTL/flush.`,
                    en: `redis_cache (${cacheIds}) does not have singleflightLock enabled; set singleflightLock=true to absorb cache stampedes on TTL expiry/flush.`,
                },
                target: { type: 'config', value: 'singleflightLock' },
            });
            return;
        }
        addAction({
            key: 'enable_singleflight_lock',
            kind: 'component',
            priority,
            title: { vi: 'Thêm redis_cache với singleflightLock', en: 'Add redis_cache with singleflightLock' },
            detail: {
                vi: 'Thêm redis_cache nối từ app_server và bật singleflightLock=true (kèm semanticCache) để chống dồn cache.',
                en: 'Add redis_cache wired from app_server with singleflightLock=true (and semanticCache) to absorb cache stampedes.',
            },
            target: { type: 'component', value: 'redis_cache' },
        });
    }

    function addConnPoolAction(priority) {
        const appNodes = reachableApps.length > 0 ? reachableApps : nodes.filter((node) => node.type === 'app_server');
        const poolSizes = appNodes
            .map((node) => toFiniteNumber(node.config?.dbPoolSize))
            .filter((value) => value !== null);
        const poolText = poolSizes.length > 0 ? [...new Set(poolSizes)].map((value) => fmtInt(value)).join(' / ') : null;
        if (pgbouncers.length === 0) {
            if (anyOfType('pgbouncer_pooler')) {
                const poolerNode = nodes.find((node) => node.type === 'pgbouncer_pooler');
                const poolerId = String(poolerNode.id);
                addAction({
                    key: 'wire_pgbouncer_pooler',
                    kind: 'wiring',
                    priority,
                    title: { vi: 'Nối pgbouncer_pooler giữa app_server và DB', en: 'Wire pgbouncer_pooler between app_server and DB' },
                    detail: {
                        vi: `pgbouncer_pooler (${poolerId}) có trong sơ đồ nhưng chưa reachable; nối ${appServerLabel} → ${poolerId} → primary_db chính.`,
                        en: `pgbouncer_pooler (${poolerId}) exists but is not reachable; wire ${appServerLabel} → ${poolerId} → primary_db.`,
                    },
                    target: { type: 'link', value: `${appServerLabel}->${poolerId}` },
                });
                return;
            }
            addAction({
                key: 'add_pgbouncer_pooler',
                kind: 'component',
                priority,
                title: { vi: 'Thêm pgbouncer_pooler', en: 'Add pgbouncer_pooler' },
                detail: {
                    vi: `Thêm pgbouncer_pooler giữa app_server và primary_db${poolText ? ` hoặc giảm dbPoolSize hiện tại (${poolText})` : ' hoặc giảm dbPoolSize'} để gom kết nối DB.`,
                    en: `Add pgbouncer_pooler between app_server and primary_db${poolText ? ` or lower the current dbPoolSize (${poolText})` : ' or lower dbPoolSize'} to pool database connections.`,
                },
                target: { type: 'component', value: 'pgbouncer_pooler' },
            });
            return;
        }
        addAction({
            key: 'lower_db_pool_size',
            kind: 'config',
            priority,
            title: { vi: 'Giảm dbPoolSize trên app_server', en: 'Lower dbPoolSize on app_server' },
            detail: {
                vi: poolText
                    ? `dbPoolSize hiện tại (${poolText}) đang vượt kết nối DB; giảm dbPoolSize trên app_server hoặc tăng công suất pgbouncer_pooler.`
                    : 'Giảm dbPoolSize trên app_server hoặc tăng công suất pgbouncer_pooler để tránh cạn kết nối DB.',
                en: poolText
                    ? `Current dbPoolSize (${poolText}) is exhausting database connections; lower dbPoolSize on app_server or scale pgbouncer_pooler.`
                    : 'Lower dbPoolSize on app_server or scale pgbouncer_pooler to avoid exhausting database connections.',
            },
            target: { type: 'config', value: 'dbPoolSize' },
        });
    }

    function addScaleLlmAction(priority, { forceHeadroom = false } = {}) {
        if (routers.length === 0) {
            addAction({
                key: 'add_llm_router',
                kind: 'component',
                priority,
                title: { vi: 'Thêm llm_router cho nhu cầu token', en: 'Add llm_router for token demand' },
                detail: {
                    vi: `Chưa có llm_router reachable nên công suất token = 0 token/s trong khi nhu cầu ước tính ~${fmtInt(metrics.tokenDemandPerSec)} token/s; thêm llm_router và nối từ app_server.`,
                    en: `No reachable llm_router gives 0 tok/s capacity while estimated demand is ~${fmtInt(metrics.tokenDemandPerSec)} tok/s; add llm_router and wire it from app_server.`,
                },
                target: { type: 'component', value: 'llm_router' },
            });
            return;
        }
        const totalReplicas = routers.reduce((sum, router) => sum + replicasOf(router), 0);
        const perReplicaTokenCap = metrics.tokenCapacityPerSec > 0 ? metrics.tokenCapacityPerSec / totalReplicas : 0;
        const perReplicaRpsCap = metrics.rpsCapacity > 0 ? metrics.rpsCapacity / totalReplicas : 0;
        const neededToken = perReplicaTokenCap > 0 ? Math.ceil(metrics.tokenDemandPerSec / perReplicaTokenCap) : totalReplicas;
        const neededRps = perReplicaRpsCap > 0 ? Math.ceil(metrics.effectiveLlmRps / perReplicaRpsCap) : totalReplicas;
        let targetTotal = Math.max(1, neededToken, neededRps);
        if (forceHeadroom && targetTotal <= totalReplicas) targetTotal = totalReplicas + 1;
        targetTotal = Math.min(RAG_MAX_LLM_REPLICAS, Math.max(targetTotal, 1));
        const additional = Math.max(0, targetTotal - totalReplicas);
        const routerList = routers.map((router) => `${router.id}(${replicasOf(router)})`).join(', ');
        const overloadedRouter = overloadedSorted.find((entry) =>
            routers.some((router) => String(router.id) === String(entry.row.nodeId)),
        );
        const targetNodeId = overloadedRouter ? String(overloadedRouter.row.nodeId) : String(routers[0].id);
        const overloadNote = overloadedRouter
            ? {
                  vi: ` Nút ${targetNodeId} đạt ${fmtNum(overloadedRouter.peak)}/${fmtNum(overloadedRouter.capacity)} RPS (${Math.max(0, Math.round(overloadedRouter.utilization * 100))}%), rơi ${fmtNum(toFiniteNumber(overloadedRouter.row.droppedRpsTotal) ?? 0)} RPS.`,
                  en: ` Node ${targetNodeId} received ${fmtNum(overloadedRouter.peak)}/${fmtNum(overloadedRouter.capacity)} RPS (${Math.max(0, Math.round(overloadedRouter.utilization * 100))}%), dropped ${fmtNum(toFiniteNumber(overloadedRouter.row.droppedRpsTotal) ?? 0)} RPS.`,
              }
            : { vi: '', en: '' };
        const actionVi = additional > 0
            ? `Thêm ${additional} replica (tổng ${targetTotal})`
            : `Cân nhắc nâng tier (đã ở trần ${RAG_MAX_LLM_REPLICAS} replica gợi ý)`;
        const actionEn = additional > 0
            ? `Add ${additional} replica${additional === 1 ? '' : 's'} (total ${targetTotal})`
            : `Consider raising the tier (at the suggested cap of ${RAG_MAX_LLM_REPLICAS} replicas)`;
        addAction({
            key: 'scale_llm_router',
            kind: 'scale',
            priority,
            title: {
                vi: `Nâng công suất llm_router (${additional > 0 ? `+${additional} replica` : 'nâng tier'})`,
                en: `Scale llm_router capacity (${additional > 0 ? `+${additional} replica${additional === 1 ? '' : 's'}` : 'raise tier'})`,
            },
            detail: {
                vi: `Nhu cầu ~${fmtInt(metrics.tokenDemandPerSec)} token/s (${fmtInt(metrics.effectiveLlmRps)} AI RPS) so với công suất ${fmtInt(metrics.tokenCapacityPerSec)} token/s (${fmtPct(metrics.utilization)}); hiện có ${totalReplicas} replica (${routerList}).${overloadNote.vi} ${actionVi}.`,
                en: `Demand ~${fmtInt(metrics.tokenDemandPerSec)} tok/s (${fmtInt(metrics.effectiveLlmRps)} AI RPS) vs ${fmtInt(metrics.tokenCapacityPerSec)} tok/s capacity (${fmtPct(metrics.utilization)}); currently ${totalReplicas} replica${totalReplicas === 1 ? '' : 's'} (${routerList}).${overloadNote.en} ${actionEn}.`,
            },
            target: { type: 'node', value: targetNodeId },
        });
    }

    function overloadHint(type) {
        const addSemantic = !semanticCacheActive;
        const addTiered = !tieredRoutingActive;
        const addRedis = caches.length === 0;
        const addPooler = pgbouncers.length === 0;
        if (type === 'llm_router') {
            const viExtras = [];
            const enExtras = [];
            if (addSemantic) {
                viExtras.push('bật semanticCache (bớt 52% lời gọi AI)');
                enExtras.push('enable semanticCache (cuts 52% of AI calls)');
            }
            if (addTiered) {
                viExtras.push('bật tieredRouting (token ×0.70, độ trễ ×0.68)');
                enExtras.push('enable tieredRouting (token ×0.70, latency ×0.68)');
            }
            return {
                vi: `Nâng tier hoặc thêm replica llm_router${viExtras.length ? `; ${viExtras.join('; ')}` : ''}.`,
                en: `Raise llm_router tier or add replicas${enExtras.length ? `; ${enExtras.join('; ')}` : ''}.`,
            };
        }
        if (type === 'vector_db') {
            return {
                vi: `Nâng tier hoặc thêm replica vector_db${addSemantic ? '; bật semanticCache để bớt 52% lời gọi AI' : ''}.`,
                en: `Raise vector_db tier or add replicas${addSemantic ? '; enable semanticCache to cut 52% of AI calls' : ''}.`,
            };
        }
        if (type === 'app_server') {
            return {
                vi: `Thêm replica hoặc nâng tier app_server${addRedis ? '; thêm redis_cache để giảm tải đọc' : ''}.`,
                en: `Add app_server replicas or raise its tier${addRedis ? '; add redis_cache to offload reads' : ''}.`,
            };
        }
        if (type === 'redis_cache') {
            return {
                vi: 'Thêm replica hoặc nâng tier redis_cache.',
                en: 'Add redis_cache replicas or raise its tier.',
            };
        }
        if (type === 'primary_db' || type === 'sharded_db') {
            return {
                vi: `Nâng tier hoặc thêm replica ${type}${addPooler ? '; thêm pgbouncer_pooler để gom kết nối' : ''}.`,
                en: `Raise ${type} tier or add replicas${addPooler ? '; add pgbouncer_pooler to pool connections' : ''}.`,
            };
        }
        return {
            vi: `Nâng tier hoặc thêm replica ${type}.`,
            en: `Raise ${type} tier or add replicas.`,
        };
    }

    function addOverloadedNodeActions(priority, rows) {
        for (const entry of rows) {
            const { row, peak, capacity, utilization } = entry;
            const nodeId = String(row.nodeId);
            const type = row.type || nodes.find((node) => String(node.id) === nodeId)?.type || 'component';
            const pct = Math.max(0, Math.round(utilization * 100));
            const dropped = toFiniteNumber(row.droppedRpsTotal) ?? 0;
            const hint = overloadHint(type);
            addAction({
                key: `overload_${nodeId}`,
                kind: 'scale',
                priority,
                title: {
                    vi: `Giảm tải ${nodeId} (${type})`,
                    en: `Relieve overload on ${nodeId} (${type})`,
                },
                detail: {
                    vi: `${nodeId} (${type}) nhận ${fmtNum(peak)}/${fmtNum(capacity)} RPS (${pct}%), rơi ${fmtNum(dropped)} RPS. ${hint.vi}`,
                    en: `${nodeId} (${type}) received ${fmtNum(peak)}/${fmtNum(capacity)} RPS (${pct}%), dropped ${fmtNum(dropped)} RPS. ${hint.en}`,
                },
                target: { type: 'node', value: nodeId },
            });
        }
    }

    function addSlaActions(priority) {
        let rows = overloadedSorted.slice(0, 2).map((entry) => entry);
        if (rows.length === 0 && preview?.bottleneckNodeId !== undefined && preview?.bottleneckNodeId !== null) {
            const bottleneck = overloadedRows.find(
                (entry) => String(entry.row.nodeId) === String(preview.bottleneckNodeId),
            );
            if (bottleneck) rows = [bottleneck];
        }
        if (rows.length > 0) {
            addOverloadedNodeActions(priority, rows);
            return;
        }
        if (
            metrics.tokenCapacityPerSec > 0
            && (metrics.tokenDemandPerSec > metrics.tokenCapacityPerSec || metrics.effectiveLlmRps > metrics.rpsCapacity)
        ) {
            addScaleLlmAction(priority, { forceHeadroom: true });
        }
    }

    function buildBudgetActions(priority) {
        const before = rawActions.length;
        addSemanticCacheAction(priority, true);
        addTieredRoutingAction(priority, true);
        addLlmDownsizeActions(priority, true);
        if (allowed.has('guardrail_waf') && wafs.length === 0 && hasPublicBotRisk) {
            addGuardrailWafAction(priority, true);
        }
        if (rawActions.length === before) {
            if (isPublicOnlyRun) {
                addAction({
                    key: 'reduce_monthly_cost',
                    kind: 'cost',
                    priority,
                    title: gapNote
                        ? {
                              vi: `Giảm chi phí ${fmtUsd(gap)} để về Gold`,
                              en: `Cut ${fmtUsd(gap)} to reach Gold`,
                          }
                        : {
                              vi: 'Tối ưu chi phí để về Gold',
                              en: 'Optimize cost to reach Gold',
                          },
                    detail: gapNote
                        ? {
                              vi: `Chi phí hiện tại ${fmtUsd(monthlyCost)}/tháng, vượt Gold ${fmtUsd(gap)}/tháng; xem lại tier/replica hạ tầng để về trong ngân sách.`,
                              en: `Current cost is ${fmtUsd(monthlyCost)}/mo, ${fmtUsd(gap)} over Gold; review infrastructure tiers/replicas to get back within budget.`,
                          }
                        : {
                              vi: 'Chi phí vượt ngân sách Gold; xem lại tier/replica hạ tầng và cache/định tuyến để về trong ngân sách.',
                              en: 'Cost exceeds the Gold budget; review infrastructure tiers/replicas and cache/routing to get back within budget.',
                          },
                });
            } else {
                addAction({
                    key: 'reduce_monthly_cost',
                    kind: 'cost',
                    priority,
                    title: gapNote
                        ? {
                              vi: `Giảm chi phí ${fmtUsd(gap)} để về Gold`,
                              en: `Cut ${fmtUsd(gap)} to reach Gold`,
                          }
                        : {
                              vi: 'Tối ưu chi phí để về Gold',
                              en: 'Optimize cost to reach Gold',
                          },
                    detail: gapNote
                        ? {
                              vi: `Chi phí hiện tại ${fmtUsd(monthlyCost)}/tháng, vượt Gold ${fmtUsd(gap)}/tháng; ưu tiên tối ưu cache/định tuyến và cấu hình không làm giảm dự phòng chịu lỗi (đợt nộp ẩn có thể có sự cố).`,
                              en: `Current cost is ${fmtUsd(monthlyCost)}/mo, ${fmtUsd(gap)} over Gold; prioritize cache/routing and configuration changes that keep failover redundancy intact (hidden submit waves may inject faults).`,
                          }
                        : {
                              vi: 'Ưu tiên tối ưu cache/định tuyến và cấu hình không làm giảm dự phòng chịu lỗi (đợt nộp ẩn có thể có sự cố).',
                              en: 'Prioritize cache/routing and configuration changes that keep failover redundancy intact (hidden submit waves may inject faults).',
                          },
                });
            }
        }
    }

    function buildBelowGoldActions(priority) {
        const before = rawActions.length;
        addSemanticCacheAction(priority, true);
        addTieredRoutingAction(priority, true);
        addLlmDownsizeActions(priority, true);
        if (semanticCacheActive && monthlyCost !== null) {
            const infraCost = computeTopologyCost(topology);
            const aiCost = Math.max(0, monthlyCost - infraCost);
            const extraInference = aiCost * (1 / (1 - RAG_SEMANTIC_CACHE_HIT_RATIO) - 1);
            const netSaving = RAG_SEMANTIC_CACHE_MONTHLY_USD - extraInference;
            if (netSaving > 0.5) {
                const cacheIds = caches.map((cache) => String(cache.id)).join(', ');
                addAction({
                    key: 'remove_semantic_cache',
                    kind: 'cost',
                    priority,
                    title: { vi: 'Bỏ semanticCache nếu chi phí AI rất nhỏ', en: 'Drop semanticCache if AI spend is tiny' },
                    detail: appendGap(
                        {
                            vi: `Chi phí suy luận AI hiện ~${fmtUsd(aiCost)}/tháng trên ${cacheIds || 'redis_cache'}; bỏ semanticCache tiết kiệm ${fmtUsd(RAG_SEMANTIC_CACHE_MONTHLY_USD)}/tháng phí cache nhưng tăng ~${fmtUsd(extraInference)}/tháng token — ước tính giảm ròng ${fmtUsd(netSaving)}/tháng.`,
                            en: `Current AI inference spend is ~${fmtUsd(aiCost)}/mo on ${cacheIds || 'redis_cache'}; dropping semanticCache saves ${fmtUsd(RAG_SEMANTIC_CACHE_MONTHLY_USD)}/mo in cache fees but adds ~${fmtUsd(extraInference)}/mo in tokens — estimated net saving ${fmtUsd(netSaving)}/mo.`,
                        },
                        true,
                    ),
                    target: { type: 'config', value: 'semanticCache' },
                });
            }
        }
        if (rawActions.length === before && gapNote && isPublicOnlyRun) {
            addAction({
                key: 'reduce_monthly_cost',
                kind: 'cost',
                priority,
                title: {
                    vi: `Giảm chi phí ${fmtUsd(gap)} để đạt Gold`,
                    en: `Cut ${fmtUsd(gap)} to reach Gold`,
                },
                detail: {
                    vi: `Chi phí hiện tại ${fmtUsd(monthlyCost)}/tháng, vượt Gold ${fmtUsd(gap)}/tháng; xem lại tier/replica hạ tầng để đạt Gold.`,
                    en: `Current cost is ${fmtUsd(monthlyCost)}/mo, ${fmtUsd(gap)} over Gold; review infrastructure tiers/replicas to reach Gold.`,
                },
            });
        }
    }

    return {
        addBotFloodAction,
        addSpofAction,
        addStampedeAction,
        addConnPoolAction,
        addScaleLlmAction,
        overloadHint,
        addOverloadedNodeActions,
        addSlaActions,
        buildBudgetActions,
        buildBelowGoldActions,
    };
}
