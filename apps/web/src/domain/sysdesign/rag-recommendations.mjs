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
