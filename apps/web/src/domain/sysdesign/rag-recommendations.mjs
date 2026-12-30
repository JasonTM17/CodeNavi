import { CATALOG_BY_TYPE } from './catalog.mjs';
import { computeTopologyCost } from './topology.mjs';
import {
    RAG_SEMANTIC_CACHE_HIT_RATIO,
    RAG_TIERED_TOKEN_FACTOR,
    RAG_MONTHLY_AI_PEAK_SECONDS,
    RAG_FRONTIER_USD_PER_1M_TOKENS,
    RAG_TIERED_USD_PER_1M_TOKENS,
    RAG_SEMANTIC_CACHE_MONTHLY_USD,
    RAG_RECOMMENDATION_LIMIT,
    RAG_MAX_LLM_REPLICAS,
    RAG_SUCCESS_REASON_CODES,
    RAG_SLA_REASON_CODES,
    RAG_FAILOVER_TYPES,
    fmtInt,
    fmtNum,
    fmtPct,
    fmtUsd,
    toFiniteNumber,
    allowedTypeSet,
    replicasOf,
    tierSpecOf,
    waveRps,
    waveAiRatio,
} from './rag-format.mjs';
import { createRagActionBuilders } from './rag-recommendation-rules.mjs';
import { createRagCostActionBuilders } from './rag-recommendation-resilience-rules.mjs';
/**
 * Turn simulation failures (or a below-Gold success) into ordered, concrete
 * recommendations derived from the current topology, AI configuration and
 * preview numbers. Pure: no DOM, fetch or storage side effects.
 */
export function createRecommendRagActions({ estimateRagReadiness, reachableIds }) {
    return function recommendRagActions({
    record,
    preview,
    topology,
    waves,
    allowedComponents,
    sla,
    catalog = CATALOG_BY_TYPE,
} = {}) {
    const nodes = Array.isArray(topology?.nodes)
        ? topology.nodes.filter((node) => node && typeof node === 'object' && node.id !== undefined && node.id !== null)
        : [];
    if (!topology || nodes.length === 0) return [];
    if (!record && !preview) return [];

    const edges = Array.isArray(topology?.edges)
        ? topology.edges.filter((edge) => edge && edge.from !== undefined && edge.from !== null && edge.to !== undefined && edge.to !== null)
        : [];
    const publicWaves = Array.isArray(waves) ? waves.filter((wave) => wave && wave.visibility !== 'hidden') : [];
    const readiness = estimateRagReadiness({ topology, waves, allowedComponents, catalog });
    const metrics = readiness.metrics;
    const allowed = allowedTypeSet(allowedComponents, catalog);

    const reachable = reachableIds(nodes, edges);
    const reachableNodes = nodes.filter((node) => reachable.has(String(node.id)));
    const reachableOfType = (type) => reachableNodes.filter((node) => node.type === type);
    const anyOfType = (type) => nodes.some((node) => node.type === type);

    const routers = reachableOfType('llm_router');
    const vectors = reachableOfType('vector_db');
    const caches = reachableOfType('redis_cache');
    const wafs = reachableOfType('guardrail_waf');
    const pgbouncers = reachableOfType('pgbouncer_pooler');
    const semanticCacheActive = caches.some((cache) => cache.config?.semanticCache === true);
    const tieredRoutingActive = routers.some((router) => router.config?.tieredRouting === true);

    const reachableApps = reachableNodes.filter((node) => node.type === 'app_server');
    const appServer = reachableApps.find((node) => String(node.id) === 'app') || reachableApps[0] || null;
    const appServerLabel = appServer ? String(appServer.id) : 'app_server';

    const monthlyCost = toFiniteNumber(preview?.monthlyCostUsd);
    const goldBudget = toFiniteNumber(sla?.goldBudgetUsd);
    const hardBudget = toFiniteNumber(sla?.hardBudgetUsd);
    const gap = monthlyCost !== null && goldBudget !== null && monthlyCost > goldBudget
        ? Math.round((monthlyCost - goldBudget) * 100) / 100
        : 0;
    const gapNote = gap > 0
        ? { vi: `Vượt Gold ${fmtUsd(gap)}.`, en: `${fmtUsd(gap)} over Gold.` }
        : null;
    const appendGap = (detail, include = true) => {
        if (!include || !gapNote) return detail;
        return { vi: `${detail.vi} ${gapNote.vi}`, en: `${detail.en} ${gapNote.en}` };
    };

    const rawActions = [];
    let insertionOrder = 0;
    const addAction = (action) => {
        rawActions.push({ action: { ...action, _order: insertionOrder++ } });
    };

    const rawCodes = [];
    const addCode = (code) => {
        if (typeof code !== 'string' || !code || RAG_SUCCESS_REASON_CODES.has(code) || rawCodes.includes(code)) return;
        rawCodes.push(code);
    };
    if (record && typeof record.reasonCode === 'string') addCode(record.reasonCode);
    if (Array.isArray(preview?.waves)) {
        for (const wave of preview.waves) {
            if (wave && !wave.passed) addCode(wave.reasonCode);
        }
    }

    const overloadedRows = (Array.isArray(preview?.nodeLoad) ? preview.nodeLoad : [])
        .filter((row) => row && row.nodeId !== undefined && row.nodeId !== null)
        .map((row) => {
            const peak = toFiniteNumber(row.peakRps) ?? 0;
            const capacity = toFiniteNumber(row.capacityRps) ?? 0;
            const rawUtil = toFiniteNumber(row.peakUtilization);
            const utilization = rawUtil !== null ? rawUtil : capacity > 0 ? peak / capacity : 0;
            const overloaded = row.overloaded === true || utilization >= 1 || (capacity > 0 && peak >= capacity);
            return { row, peak, capacity, utilization, overloaded };
        });
    const overloadedSorted = overloadedRows
        .filter((entry) => entry.overloaded)
        .sort((a, b) => b.utilization - a.utilization);

    const failed = record?.verdict === 'WA'
        || record?.verdict === 'CE'
        || preview?.sloMet === false
        || (Array.isArray(preview?.waves) && preview.waves.some((wave) => wave && wave.passed === false))
        || rawCodes.length > 0;
    const isPublicOnlyRun = record?.purpose === 'run';

    if (!failed) {
        if (!readiness.isAiWorkload) return [];
        const rawStars = toFiniteNumber(preview?.stars ?? record?.stars);
        const stars = rawStars === null ? 1 : rawStars;
        if (stars >= 3) return [];
    } else if (rawCodes.length === 0) {
        if (overloadedSorted.length > 0) addCode('SLA_LATENCY_EXCEEDED');
        else if (metrics.tokenCapacityPerSec > 0 && metrics.tokenDemandPerSec > metrics.tokenCapacityPerSec) addCode('TOKEN_CAPACITY_SATURATED');
        else if (monthlyCost !== null && hardBudget !== null && monthlyCost > hardBudget) addCode('BUDGET_EXCEEDED');
        else addCode('SLA_LATENCY_EXCEEDED');
    }

    const hasCode = (code) => rawCodes.includes(code);

    const maxPublicBotRatio = publicWaves.reduce((max, wave) => {
        const ratio = toFiniteNumber(wave?.botRatio);
        return ratio !== null ? Math.max(max, ratio) : max;
    }, 0);
    const publicFaultKinds = new Set();
    for (const wave of publicWaves) {
        if (!Array.isArray(wave?.faultSchedule)) continue;
        for (const fault of wave.faultSchedule) {
            if (fault && typeof fault.kind === 'string') publicFaultKinds.add(fault.kind);
        }
    }
    const hasPublicBotRisk = maxPublicBotRatio > 0 || publicFaultKinds.has('bot_flood') || publicFaultKinds.has('token_flood');

    const builders = createRagActionBuilders({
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
    });
    const costBuilders = createRagCostActionBuilders({
        ...builders,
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
    });
    const {
        addVectorAction,
        addLlmRouterAction,
        addSemanticCacheAction,
        addTieredRoutingAction,
        addLlmDownsizeActions,
        addGuardrailWafAction,
    } = builders;
    const {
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
    } = costBuilders;

    if (!failed) {
        buildBelowGoldActions(3);
    } else {
        const hasFailureCode = (code) => hasCode(code);
        const hasBudgetCode = hasFailureCode('TOKEN_BUDGET_BLOWOUT') || hasFailureCode('BUDGET_EXCEEDED');
        const hasSlaCode = rawCodes.some((code) => RAG_SLA_REASON_CODES.has(code));

        if (
            hasFailureCode('VECTOR_INDEX_MISSING')
            || (readiness.isAiWorkload && vectors.length === 0)
        ) {
            addVectorAction(1);
        }
        if (
            hasFailureCode('LLM_ROUTER_MISSING')
            || (readiness.isAiWorkload && routers.length === 0)
        ) {
            addLlmRouterAction(1);
        }
        if (hasFailureCode('CONTEXT_BUDGET_TRUNCATED')) {
            const routerNodes = routers.length > 0 ? routers : nodes.filter((node) => node.type === 'llm_router');
            const caps = routerNodes
                .map((router) => toFiniteNumber(router.config?.maxTokensPerReq))
                .filter((value) => value !== null);
            const required = metrics.requiredTokensPerReq;
            const tooSmall = caps.filter((cap) => cap < required);
            const configuredCap = tooSmall.length > 0 ? Math.min(...tooSmall) : caps.length > 0 ? Math.min(...caps) : null;
            const capText = configuredCap === null ? null : fmtInt(configuredCap);
            const requiredText = fmtInt(required);
            let title;
            let detail;
            if (!isPublicOnlyRun) {
                // Submit (or unknown) runs include hidden waves; public required is only a floor.
                title = {
                    vi: `Bỏ trống hoặc nâng dư maxTokensPerReq trên ${requiredText}`,
                    en: `Remove the maxTokensPerReq cap or raise it above ${requiredText}`,
                };
                detail = configuredCap !== null
                    ? {
                          vi: `maxTokensPerReq=${capText} token; đợt công khai cần ${requiredText} token/request nhưng đợt nộp đầy đủ (ẩn) có thể cần cao hơn. Bỏ trống giới hạn hoặc nâng dư trên ${requiredText} để tránh cắt ngữ cảnh.`,
                          en: `maxTokensPerReq is ${capText} tokens; public waves need ${requiredText} tokens/request, but the full hidden submit suite may need more. Leave the cap unset or raise it above ${requiredText} so context is not truncated.`,
                      }
                    : {
                          vi: `maxTokensPerReq chưa đặt rõ giới hạn; đợt công khai cần ${requiredText} token/request nhưng đợt nộp đầy đủ (ẩn) có thể cần cao hơn. Bỏ trống giới hạn hoặc nâng dư trên ${requiredText} để tránh cắt ngữ cảnh.`,
                          en: `maxTokensPerReq is not clearly capped; public waves need ${requiredText} tokens/request, but the full hidden submit suite may need more. Leave the cap unset or raise it above ${requiredText} so context is not truncated.`,
                      };
            } else {
                title = {
                    vi: `Nâng maxTokensPerReq lên tối thiểu ${requiredText}`,
                    en: `Raise maxTokensPerReq to at least ${requiredText}`,
                };
                if (configuredCap !== null && configuredCap < required) {
                    detail = {
                        vi: `maxTokensPerReq đang đặt ${capText} token, thấp hơn ${requiredText} token/request cần cho ngữ cảnh RAG (đợt công khai); nâng lên ≥ ${requiredText} hoặc bỏ trống để không cắt ngữ cảnh.`,
                        en: `maxTokensPerReq is ${capText} tokens, below the ${requiredText} tokens/request required for RAG context (public waves); raise it to ≥ ${requiredText} or leave it unset so context is not truncated.`,
                    };
                } else if (configuredCap !== null) {
                    detail = {
                        vi: `maxTokensPerReq=${capText} đang cắt ngữ cảnh RAG; đợt công khai cần ${requiredText} token/request — nâng lên ≥ ${requiredText} hoặc bỏ trống nếu đợt dài hơn vẫn bị cắt.`,
                        en: `maxTokensPerReq=${capText} is truncating RAG context; public waves need ${requiredText} tokens/request — raise it to ≥ ${requiredText} or leave it unset if a longer wave is still truncated.`,
                    };
                } else {
                    detail = {
                        vi: `maxTokensPerReq chưa đặt; ngữ cảnh RAG cần ${requiredText} token/request — đặt ≥ ${requiredText} hoặc bỏ trống.`,
                        en: `maxTokensPerReq is unset; RAG context needs ${requiredText} tokens/request — set it to ≥ ${requiredText} or leave it unset.`,
                    };
                }
            }
            addAction({
                key: 'raise_context_cap',
                kind: 'config',
                priority: 1,
                title,
                detail,
                target: { type: 'config', value: 'maxTokensPerReq' },
            });
        }
        if (hasFailureCode('TOKEN_CAPACITY_SATURATED')) {
            addSemanticCacheAction(1, true);
            addTieredRoutingAction(1, true);
            addScaleLlmAction(1, { forceHeadroom: true });
        }
        if (hasFailureCode('BOT_FLOOD_UNMITIGATED')) {
            addBotFloodAction(1);
        }
        if (hasFailureCode('SPOF_DURING_FAILOVER')) {
            addSpofAction(1);
        }
        if (hasFailureCode('CACHE_STAMPEDE_OVERLOAD')) {
            addStampedeAction(1);
        }
        if (hasFailureCode('CONN_POOL_EXHAUSTED')) {
            addConnPoolAction(1);
        }
        if (hasBudgetCode) {
            buildBudgetActions(2);
        }
        if (hasSlaCode) {
            addSlaActions(3);
        }
    }

    const deduped = new Map();
    for (const { action } of rawActions) {
        if (!action || !action.key) continue;
        const { _order, ...clean } = action;
        const existing = deduped.get(action.key);
        if (!existing) {
            deduped.set(action.key, { action: clean, order: _order });
        } else if (clean.priority < existing.action.priority) {
            deduped.set(action.key, { action: clean, order: existing.order });
        }
    }
    return [...deduped.values()]
        .sort((a, b) => a.action.priority - b.action.priority || a.order - b.order)
        .slice(0, RAG_RECOMMENDATION_LIMIT)
        .map((entry) => entry.action);
}

}
