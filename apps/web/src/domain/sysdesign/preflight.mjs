import { CATALOG_BY_TYPE } from './catalog.mjs';
import { computeTopologyCost } from './topology.mjs';

/** Pure pre-run architecture coach, real fault label parser, and star-gap calculator. No DOM or I/O. */

export const FAULT_LABELS = Object.freeze({
    az_outage: Object.freeze({ vi: 'Mất vùng AZ', en: 'AZ Outage' }),
    primary_failover: Object.freeze({ vi: 'Failover DB chính', en: 'Primary Failover' }),
    cache_flush: Object.freeze({ vi: 'Xóa sạch Cache', en: 'Cache Flush' }),
    bot_flood: Object.freeze({ vi: 'Bão Bot', en: 'Bot Flood' }),
    hot_tenant_spike: Object.freeze({ vi: 'Đỉnh Hot Tenant', en: 'Hot Tenant Spike' }),
    token_flood: Object.freeze({ vi: 'Bão Token AI', en: 'Token Flood' }),
    downstream_slowdown: Object.freeze({ vi: 'Chậm Downstream', en: 'Downstream Slowdown' }),
    node_unhealthy: Object.freeze({ vi: 'Nút Unhealthy', en: 'Unhealthy Node' }),
    deploy_rollout: Object.freeze({ vi: 'Rolling Deploy', en: 'Rolling Deploy' }),
});

function round2(n) {
    if (!Number.isFinite(n)) return 0;
    const r = Math.round(n * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
}

/** Extract deduplicated localized fault labels from a wave's real `fault` / `faultSchedule` fields. */
export function extractWaveFaults(wave, locale = 'vi') {
    if (!wave || typeof wave !== 'object') return [];
    const loc = locale === 'en' ? 'en' : 'vi';
    const raw = [];
    if (wave.fault && typeof wave.fault === 'object') raw.push(wave.fault);
    if (Array.isArray(wave.faultSchedule)) {
        for (const f of wave.faultSchedule) {
            if (f && typeof f === 'object') raw.push(f);
        }
    } else if (wave.faultSchedule && typeof wave.faultSchedule === 'object') {
        raw.push(wave.faultSchedule);
    }
    const seen = new Set();
    const out = [];
    for (const entry of raw) {
        const kind = typeof entry.kind === 'string' ? entry.kind : '';
        if (!kind || seen.has(kind)) continue;
        seen.add(kind);
        const label = FAULT_LABELS[kind];
        out.push(label ? label[loc] : kind);
    }
    return out;
}

/** BFS reachability from all `client_ingress` nodes; returns a Set of reachable node IDs. */
export function computeReachableIds(topology) {
    const nodes = Array.isArray(topology?.nodes) ? topology.nodes : [];
    const edges = Array.isArray(topology?.edges) ? topology.edges : [];
    const ids = new Set(nodes.map((n) => String(n.id)));
    const adj = new Map(nodes.map((n) => [String(n.id), []]));
    for (const edge of edges) {
        if (!edge) continue;
        const from = String(edge.from);
        const to = String(edge.to);
        if (ids.has(from) && ids.has(to)) adj.get(from).push(to);
    }
    const starts = nodes.filter((n) => n.type === 'client_ingress').map((n) => String(n.id));
    const seen = new Set(starts);
    const queue = [...starts];
    while (queue.length > 0) {
        const cur = queue.shift();
        for (const next of adj.get(cur) || []) {
            if (!seen.has(next)) {
                seen.add(next);
                queue.push(next);
            }
        }
    }
    return seen;
}

/**
 * Deterministic pre-run architecture preflight matching real `judge-sysdesign` rules.
 * Flags structural, budget, retry, connection-pool, and wave-mitigation gaps before running.
 */
export function analyzeTopologyPreflight(
    topology,
    { sla = {}, publicWaves = [], allowedComponents = [] } = {},
) {
    const nodes = Array.isArray(topology?.nodes) ? topology.nodes : [];
    const waves = Array.isArray(publicWaves) ? publicWaves : [];
    const allowedSet = new Set(
        Array.isArray(allowedComponents)
            ? allowedComponents.map((c) => (typeof c === 'string' ? c : (c?.type || c?.kind || c?.id))).filter(Boolean)
            : [],
    );

    const hardBudgetUsd = Number(sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd ?? 1000);
    const goldBudgetUsd = Number(sla.goldBudgetUsd ?? Math.round(hardBudgetUsd * 0.65));
    const infraCostUsd = computeTopologyCost(topology);
    const reachableIds = computeReachableIds(topology);
    const orphanNodeIds = nodes
        .filter((n) => n.type !== 'client_ingress' && !reachableIds.has(String(n.id)))
        .map((n) => String(n.id));

    const reachableNodes = nodes.filter((n) => reachableIds.has(String(n.id)));
    const issues = [];

    const hasIngress = nodes.some((n) => n.type === 'client_ingress');
    if (!hasIngress) {
        issues.push({
            id: 'NO_INGRESS',
            severity: 'error',
            suggestedComponent: 'client_ingress',
            title: { vi: 'Thiếu client_ingress', en: 'Missing client_ingress' },
            detail: {
                vi: 'Thêm một khối Lưu lượng người dùng để lưu lượng đi vào sơ đồ.',
                en: 'Add a Client Ingress node so traffic can enter the topology.',
            },
        });
    }

    const hasService = reachableNodes.some(
        (n) => n.type === 'app_server' || n.type === 'worker_pool' || n.type === 'llm_router',
    );
    if (hasIngress && !hasService) {
        issues.push({
            id: 'NO_SERVICE_PATH',
            severity: 'error',
            title: { vi: 'Chưa nối tới máy chủ xử lý', en: 'No reachable service' },
            detail: {
                vi: 'Cần ít nhất một đường nối từ client_ingress tới app_server, worker_pool hoặc llm_router.',
                en: 'Wire client_ingress to at least one app_server, worker_pool, or llm_router.',
            },
        });
    }

    if (infraCostUsd > hardBudgetUsd) {
        issues.push({
            id: 'OVER_HARD_BUDGET',
            severity: 'error',
            title: {
                vi: `Vượt trần ngân sách ($${infraCostUsd} > $${hardBudgetUsd})`,
                en: `Over hard budget ($${infraCostUsd} > $${hardBudgetUsd})`,
            },
            detail: {
                vi: `Hạ tier, giảm replica hoặc tối ưu thành phần để tiết kiệm tối thiểu $${round2(infraCostUsd - hardBudgetUsd)}/tháng.`,
                en: `Lower tiers or replicas to save at least $${round2(infraCostUsd - hardBudgetUsd)}/month.`,
            },
        });
    }

    if (orphanNodeIds.length > 0) {
        const sample = orphanNodeIds.slice(0, 3).join(', ');
        const suffix = orphanNodeIds.length > 3 ? ` +${orphanNodeIds.length - 3}` : '';
        issues.push({
            id: 'ORPHAN_NODES',
            severity: 'warn',
            nodeId: orphanNodeIds[0],
            title: {
                vi: `${orphanNodeIds.length} nút chưa được nối`,
                en: `${orphanNodeIds.length} unwired node${orphanNodeIds.length > 1 ? 's' : ''}`,
            },
            detail: {
                vi: `Các nút không nhận lưu lượng từ client_ingress: ${sample}${suffix}. Nhấp để nhảy tới nút.`,
                en: `Unreachable from client_ingress: ${sample}${suffix}. Click to focus node.`,
            },
        });
    }

    const immediateApp = reachableNodes.find(
        (n) => n.type === 'app_server' && n.config?.retryPolicy === 'immediate',
    );
    if (immediateApp) {
        issues.push({
            id: 'IMMEDIATE_RETRY_RISK',
            severity: 'warn',
            nodeId: String(immediateApp.id),
            title: {
                vi: `Rủi ro bão retry (${immediateApp.id})`,
                en: `Retry storm risk (${immediateApp.id})`,
            },
            detail: {
                vi: 'retryPolicy = immediate khuếch đại lỗi 2.4× khi downstream chậm. Đổi sang exponential_backoff.',
                en: 'retryPolicy = immediate amplifies failures 2.4× during slowdowns. Switch to exponential_backoff.',
            },
        });
    }

    const hasPooler = reachableNodes.some((n) => n.type === 'pgbouncer_pooler');
    const primaryDb = reachableNodes.find((n) => n.type === 'primary_db');
    if (primaryDb && !hasPooler) {
        const dbDef = CATALOG_BY_TYPE.primary_db;
        const dbTier = dbDef?.tiers?.[primaryDb.tier] || dbDef?.tiers?.t1_starter;
        const dbMaxConn = (Number(dbTier?.maxConnections) || 100) * Math.max(1, Number(primaryDb.replicas) || 1);
        const appConns = reachableNodes
            .filter((n) => n.type === 'app_server')
            .reduce(
                (sum, n) => sum + Math.max(1, Number(n.replicas) || 1) * (Number(n.config?.dbPoolSize) || 20),
                0,
            );
        if (appConns > dbMaxConn) {
            issues.push({
                id: 'DB_POOL_RISK',
                severity: 'warn',
                nodeId: String(primaryDb.id),
                title: {
                    vi: `Cạn pool DB (${appConns}/${dbMaxConn})`,
                    en: `DB pool risk (${appConns}/${dbMaxConn})`,
                },
                detail: {
                    vi: 'Tổng kết nối app_server vượt giới hạn primary_db. Thêm pgbouncer_pooler hoặc giảm dbPoolSize.',
                    en: 'app_server connections exceed primary_db limit. Add pgbouncer_pooler or lower dbPoolSize.',
                },
            });
        }
    }

    const staticHeavy = waves.some((w) => Number(w?.staticRatio) >= 0.25);
    if (
        staticHeavy &&
        allowedSet.has('dns_cdn') &&
        !reachableNodes.some((n) => n.type === 'dns_cdn')
    ) {
        issues.push({
            id: 'STATIC_OFFLOAD_TIP',
            severity: 'info',
            suggestedComponent: 'dns_cdn',
            title: { vi: 'Gợi ý: Thêm DNS & CDN', en: 'Tip: Add DNS & CDN' },
            detail: {
                vi: 'Đợt tải có ≥25% tài nguyên tĩnh — nhấp để thêm dns_cdn offload khỏi origin.',
                en: 'Public wave has ≥25% static assets — click to add dns_cdn and offload static traffic.',
            },
        });
    }

    const botHeavy = waves.some((w) => Number(w?.botRatio) >= 0.1);
    if (
        botHeavy &&
        allowedSet.has('guardrail_waf') &&
        !reachableNodes.some((n) => n.type === 'guardrail_waf')
    ) {
        issues.push({
            id: 'BOT_SHIELD_TIP',
            severity: 'info',
            suggestedComponent: 'guardrail_waf',
            title: { vi: 'Gợi ý: Thêm Guardrail WAF', en: 'Tip: Add Guardrail WAF' },
            detail: {
                vi: 'Đợt tải có ≥10% lưu lượng bot — nhấp để thêm guardrail_waf chặn bot trước lõi.',
                en: 'Public wave has ≥10% bot traffic — click to add guardrail_waf before core compute.',
            },
        });
    }

    const hasError = issues.some((i) => i.severity === 'error');
    const hasWarn = issues.some((i) => i.severity === 'warn');
    return {
        status: hasError ? 'error' : hasWarn ? 'warn' : 'ready',
        infraCostUsd,
        orphanNodeIds,
        issues,
        underGold: infraCostUsd <= goldBudgetUsd,
    };
}

/** Calculate exact USD savings needed to reach the next budget star tier. */
export function computeStarGap(monthlyCostUsd, sla = {}, stars = 0) {
    if (!Number.isFinite(monthlyCostUsd) || Number(stars) >= 3) return null;
    const hardBudgetUsd = Number(sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd ?? 1000);
    const silverBudgetUsd = Number(sla.silverBudgetUsd ?? Math.round(hardBudgetUsd * 0.85));
    const goldBudgetUsd = Number(sla.goldBudgetUsd ?? Math.round(hardBudgetUsd * 0.65));
    const toSilverUsd = Math.max(0, round2(monthlyCostUsd - silverBudgetUsd));
    const toGoldUsd = Math.max(0, round2(monthlyCostUsd - goldBudgetUsd));
    if (toGoldUsd <= 0 && toSilverUsd <= 0) return null;
    return {
        nextTargetStars: Number(stars) < 2 && toSilverUsd > 0 ? 2 : 3,
        toSilverUsd,
        toGoldUsd,
        silverBudgetUsd,
        goldBudgetUsd,
    };
}
