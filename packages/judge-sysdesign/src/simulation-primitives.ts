import { getTierSpec } from './catalog.ts';
import type {
    FaultInjection,
    SystemDesignTimelineTick,
    TierId,
    TopologyNode,
    TrafficWave,
} from './types.ts';

export const MONTHLY_AI_PEAK_SECONDS = 2000;
export const FRONTIER_USD_PER_1M_TOKENS = 3.0;
export const TIERED_USD_PER_1M_TOKENS = 0.95;
// Tiered routing sends simple prompts to a compact model, so the routed token
// demand that hits the token-throughput ceiling is 70% of raw prompt tokens.
export const TIERED_ROUTING_TOKEN_DEMAND_FACTOR = 0.7;
export const DEFAULT_AVG_TOKENS_PER_REQ = 1500;

export function round3(n: number): number {
    if (!Number.isFinite(n)) return 0;
    const r = Math.round(n * 1000) / 1000;
    return Object.is(r, -0) ? 0 : r;
}

export function clamp(n: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, n));
}

/**
 * Convex M/G/1-inspired queueing latency curve:
 * L = L0 * (1 + rho^2 / (2 * (1 - min(rho, 0.995))))
 */
export function convexQueueLatencyMs(baseLatencyMs: number, utilizationRho: number): number {
    const rho = Math.max(0, utilizationRho);
    const denom = 2 * (1 - Math.min(rho, 0.995));
    return baseLatencyMs * (1 + (rho * rho) / denom);
}

export function computeNodeMonthlyCost(node: TopologyNode): number {
    const tier: TierId = node.tier ?? 't1_starter';
    const replicas = node.replicas ?? 1;
    const spec = getTierSpec(node.type, tier);
    const cfg = node.config ?? {};

    let base = spec.monthlyCostUsd * replicas;
    if (node.type === 'sharded_db') {
        const shards = Math.max(1, cfg.shardCount ?? 4);
        base = spec.monthlyCostUsd * shards * replicas;
    }
    if (cfg.standbyMultiAz) {
        const mult = node.type === 'primary_db' || node.type === 'sharded_db' ? 0.9 : 0.65;
        base += spec.monthlyCostUsd * replicas * mult;
    }
    if (node.type === 'redis_cache' && cfg.semanticCache) {
        base += 45;
    }
    return round3(base);
}

export function resolveWaveId(wave: TrafficWave, index: number): string {
    return String(wave.id ?? wave.waveId ?? `wave-${index + 1}`);
}

export function collectActiveFaults(
    wave: TrafficWave,
    waveId: string,
    tick: number,
    globalFaults: readonly FaultInjection[],
): FaultInjection[] {
    const all: FaultInjection[] = [];
    if (wave.fault) all.push(wave.fault);
    if (Array.isArray(wave.faultSchedule)) all.push(...wave.faultSchedule);
    else if (wave.faultSchedule) all.push(wave.faultSchedule);
    for (const f of globalFaults) {
        if (!f.waveId || f.waveId === waveId) all.push(f);
    }
    return all.filter((f) => {
        const start = f.startTick ?? 0;
        const end = f.endTick ?? 1000000;
        return tick >= start && tick <= end;
    });
}

export function downsampleTimeline(ticks: SystemDesignTimelineTick[], maxCount = 120): SystemDesignTimelineTick[] {
    if (ticks.length <= maxCount) return ticks;
    const out: SystemDesignTimelineTick[] = [];
    const stride = ticks.length / maxCount;
    for (let i = 0; i < maxCount; i++) {
        const idx = Math.min(ticks.length - 1, Math.floor(i * stride));
        out.push(ticks[idx]);
    }
    return out;
}

export function resolveRequiredAvgTokens(avgTokensPerReq: number | undefined): number {
    return typeof avgTokensPerReq === 'number' && avgTokensPerReq > 0
        ? avgTokensPerReq
        : DEFAULT_AVG_TOKENS_PER_REQ;
}

export function resolveEffectiveTokensPerReq(requiredAvgTokens: number, tiered: boolean): number {
    const tokenDemandFactor = tiered ? TIERED_ROUTING_TOKEN_DEMAND_FACTOR : 1.0;
    return requiredAvgTokens * tokenDemandFactor;
}

export function resolveLlmPriceUsdPer1M(tiered: boolean): number {
    return tiered ? TIERED_USD_PER_1M_TOKENS : FRONTIER_USD_PER_1M_TOKENS;
}

export function computeTickInferenceCostUsd(
    ragRps: number,
    requiredAvgTokens: number,
    usdPer1M: number,
): number {
    return (ragRps * MONTHLY_AI_PEAK_SECONDS * requiredAvgTokens / 1_000_000) * usdPer1M;
}
