/**
 * Shared constants, formatters, and node/wave accessors for System Design
 * AI/RAG readiness estimation and action recommendations.
 * Zero DOM, fetch, or storage side effects.
 */

export const RAG_SEMANTIC_CACHE_HIT_RATIO = 0.52;
export const RAG_TIERED_TOKEN_FACTOR = 0.70;
export const RAG_DEFAULT_TOKENS_PER_REQ = 1500;
export const RAG_MONTHLY_AI_PEAK_SECONDS = 2000;
export const RAG_FRONTIER_USD_PER_1M_TOKENS = 3.0;
export const RAG_TIERED_USD_PER_1M_TOKENS = 0.95;

export const RAG_SEMANTIC_CACHE_MONTHLY_USD = 45;
export const RAG_RECOMMENDATION_LIMIT = 6;
export const RAG_MAX_LLM_REPLICAS = 8;

export const fmtInt = (value) => {
    const rounded = Math.round(Number.isFinite(value) ? value : 0);
    return rounded.toLocaleString('en-US');
};
export const fmtNum = (value, digits = 1) => {
    const factor = 10 ** digits;
    const rounded = Math.round((Number.isFinite(value) ? value : 0) * factor) / factor;
    return rounded.toLocaleString('en-US', { maximumFractionDigits: digits });
};
export const fmtPct = (ratio) => `${(Math.max(0, ratio) * 100).toFixed(0)}%`;
export const fmtUsd = (value) => {
    const rounded = Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
    return `$${rounded.toLocaleString('en-US', {
        minimumFractionDigits: Number.isInteger(rounded) ? 0 : 2,
        maximumFractionDigits: 2,
    })}`;
};
export const toFiniteNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
};

export const RAG_SUCCESS_REASON_CODES = new Set(['SLO_MET', 'SLO_AND_BUDGET_MET']);
export const RAG_SLA_REASON_CODES = new Set([
    'SLA_LATENCY_EXCEEDED',
    'SLA_ERROR_RATE_EXCEEDED',
    'SLA_THROUGHPUT_BELOW_TARGET',
]);
export const RAG_FAILOVER_TYPES = new Set([
    'load_balancer',
    'app_server',
    'redis_cache',
    'message_queue',
    'worker_pool',
    'sharded_db',
    'primary_db',
    'vector_db',
    'llm_router',
]);

export function allowedTypeSet(allowedComponents, catalog) {
    const catalogTypes = Object.keys(catalog || {});
    const list =
        Array.isArray(allowedComponents) && allowedComponents.length
            ? allowedComponents
                  .map((entry) => (typeof entry === 'string' ? entry : entry?.type || entry?.kind || entry?.id))
                  .filter(Boolean)
            : catalogTypes;
    return new Set(list);
}

export function replicasOf(node) {
    return Number.isFinite(node?.replicas) && node.replicas >= 1 ? Math.floor(node.replicas) : 1;
}

export function tierSpecOf(node, catalog) {
    const def = catalog?.[node.type];
    const tierId = node.tier || 't1_starter';
    return def?.tiers?.[tierId] || def?.tiers?.t1_starter || null;
}

export function waveRps(wave) {
    const value = Number(wave?.rps);
    return Number.isFinite(value) && value > 0 ? value : 0;
}

export function waveAiRatio(wave) {
    const value = Number(wave?.aiRatio);
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
