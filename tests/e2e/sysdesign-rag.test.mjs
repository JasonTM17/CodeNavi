import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CATALOG_BY_TYPE } from '../../apps/web/src/domain/sysdesign/catalog.mjs';
import {
    estimateRagReadiness,
    requiredTokensPerReq,
    RAG_DEFAULT_TOKENS_PER_REQ,
    RAG_FRONTIER_USD_PER_1M_TOKENS,
    RAG_MONTHLY_AI_PEAK_SECONDS,
    RAG_SEMANTIC_CACHE_HIT_RATIO,
    RAG_TIERED_TOKEN_FACTOR,
    RAG_TIERED_USD_PER_1M_TOKENS,
} from '../../apps/web/src/domain/sysdesign/rag.mjs';

const approx = (actual, expected, epsilon = 1e-6, label = '') => {
    assert.ok(
        Math.abs(actual - expected) <= epsilon,
        `${label}: expected ${expected}, got ${actual}`,
    );
};

const ALLOWED_AI = ['client_ingress', 'app_server', 'redis_cache', 'vector_db', 'llm_router', 'primary_db'];

function readyTopology({ semanticCache = true, tieredRouting = true, maxTokensPerReq = 1200, routerTier = 't1_starter', routerReplicas = 1 } = {}) {
    return {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { semanticCache } },
            { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 1 },
            {
                id: 'llm',
                type: 'llm_router',
                tier: routerTier,
                replicas: routerReplicas,
                config: {
                    tieredRouting,
                    ...(maxTokensPerReq === null ? {} : { maxTokensPerReq }),
                },
            },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'cache' },
            { from: 'app', to: 'vec' },
            { from: 'app', to: 'llm' },
        ],
    };
}

const RAG_WAVES = [
    { id: 'wave-rag', visibility: 'public', rps: 180, aiRatio: 0.85, avgTokensPerReq: 1200 },
];

const checkOf = (readiness, id) => {
    const found = readiness.checks.find((check) => check.id === id);
    assert.ok(found, `missing check ${id}`);
    return found;
};

test('RAG readiness constants mirror the engine AI economics', () => {
    assert.equal(RAG_SEMANTIC_CACHE_HIT_RATIO, 0.52);
    assert.equal(RAG_TIERED_TOKEN_FACTOR, 0.7);
    assert.equal(RAG_TIERED_USD_PER_1M_TOKENS, 0.95);
    assert.equal(RAG_FRONTIER_USD_PER_1M_TOKENS, 3.0);
    assert.equal(RAG_MONTHLY_AI_PEAK_SECONDS, 2000);
    assert.equal(RAG_DEFAULT_TOKENS_PER_REQ, 1500);
    assert.equal(CATALOG_BY_TYPE.llm_router.tiers.t1_starter.tokenCapacityPerSec, 250000);
    assert.equal(CATALOG_BY_TYPE.llm_router.tiers.t4_enterprise.tokenCapacityPerSec, 9000000);
});

test('ready AI/RAG topology passes every required check and mirrors engine metrics', () => {
    const readiness = estimateRagReadiness({
        topology: readyTopology(),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
        catalog: CATALOG_BY_TYPE,
    });
    assert.equal(readiness.isAiWorkload, true);
    const m = readiness.metrics;
    assert.equal(m.peakPublicRps, 180);
    approx(m.aiRps, 180 * 0.85, 1e-9, 'aiRps');
    assert.equal(m.semanticHit, 0.52);
    approx(m.effectiveLlmRps, 180 * 0.85 * 0.48, 1e-9, 'effectiveLlmRps');
    assert.equal(m.requiredTokensPerReq, 1200);
    assert.equal(m.tieredFactor, 0.7);
    approx(m.tokenDemandPerSec, 180 * 0.85 * 0.48 * 1200 * 0.7, 1e-6, 'tokenDemandPerSec');
    assert.equal(m.tokenCapacityPerSec, 250000);
    assert.equal(m.rpsCapacity, 220);
    approx(m.tokenBoundCapRps, 250000 / (1200 * 0.7), 1e-6, 'tokenBoundCapRps');
    approx(m.utilization, m.tokenDemandPerSec / 250000, 1e-9, 'utilization');
    assert.ok(m.utilization < 1);

    assert.deepEqual(
        readiness.checks.map((check) => check.id),
        ['vector_db', 'llm_router', 'semantic_cache', 'tiered_routing', 'context_cap', 'token_throughput'],
        'WAF check is omitted when guardrail_waf is not allowed',
    );
    for (const check of readiness.checks) {
        assert.equal(check.ok, true, `${check.id} should pass`);
        assert.ok(check.label.vi && check.label.en, `${check.id} localized label`);
        assert.ok(check.detail.vi && check.detail.en, `${check.id} localized detail`);
        assert.equal(check.required, true);
        assert.equal(check.recommended, false);
    }
});

test('each missing AI/RAG lever flips its targeted check with actionable detail', () => {
    const withoutVector = readyTopology();
    withoutVector.nodes = withoutVector.nodes.filter((node) => node.type !== 'vector_db');
    withoutVector.edges = withoutVector.edges.filter((edge) => edge.to !== 'vec');
    const rVector = estimateRagReadiness({ topology: withoutVector, waves: RAG_WAVES, allowedComponents: ALLOWED_AI });
    assert.equal(checkOf(rVector, 'vector_db').ok, false);
    assert.match(checkOf(rVector, 'vector_db').detail.en, /VECTOR_INDEX_MISSING|vector_db/);

    const withoutRouter = readyTopology();
    withoutRouter.nodes = withoutRouter.nodes.filter((node) => node.type !== 'llm_router');
    withoutRouter.edges = withoutRouter.edges.filter((edge) => edge.to !== 'llm');
    const rRouter = estimateRagReadiness({ topology: withoutRouter, waves: RAG_WAVES, allowedComponents: ALLOWED_AI });
    assert.equal(checkOf(rRouter, 'llm_router').ok, false);
    assert.equal(checkOf(rRouter, 'token_throughput').ok, false);
    assert.equal(rRouter.metrics.tokenCapacityPerSec, 0);

    const noSemantic = estimateRagReadiness({
        topology: readyTopology({ semanticCache: false }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    assert.equal(noSemantic.metrics.semanticHit, 0);
    approx(noSemantic.metrics.effectiveLlmRps, 180 * 0.85, 1e-9, 'effective without semantic cache');
    assert.equal(checkOf(noSemantic, 'semantic_cache').ok, false);
    assert.match(checkOf(noSemantic, 'semantic_cache').detail.en, /52%/);

    const noTiered = estimateRagReadiness({
        topology: readyTopology({ tieredRouting: false }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    assert.equal(noTiered.metrics.tieredFactor, 1);
    assert.equal(checkOf(noTiered, 'tiered_routing').ok, false);
    assert.match(checkOf(noTiered, 'tiered_routing').detail.en, /small model/i);
});

test('semantic cache only applies to a reachable Redis node', () => {
    const topology = readyTopology({ semanticCache: true });
    topology.edges = topology.edges.filter((edge) => edge.to !== 'cache');
    const readiness = estimateRagReadiness({ topology, waves: RAG_WAVES, allowedComponents: ALLOWED_AI });
    assert.equal(readiness.metrics.semanticHit, 0);
    assert.equal(checkOf(readiness, 'semantic_cache').ok, false);
    assert.match(checkOf(readiness, 'semantic_cache').detail.en, /not reachable/i);
});

test('context cap truncation fails only when maxTokensPerReq is set below required RAG tokens', () => {
    const truncated = estimateRagReadiness({
        topology: readyTopology({ maxTokensPerReq: 800 }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    const contextCheck = checkOf(truncated, 'context_cap');
    assert.equal(contextCheck.ok, false);
    assert.equal(truncated.metrics.requiredTokensPerReq, 1200);
    assert.match(contextCheck.detail.en, /CONTEXT_BUDGET_TRUNCATED/);
    assert.match(contextCheck.detail.en, /800/);

    const unset = estimateRagReadiness({
        topology: readyTopology({ maxTokensPerReq: null }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    assert.equal(checkOf(unset, 'context_cap').ok, true);
    assert.match(checkOf(unset, 'context_cap').detail.en, /unset|no cap/i);

    const ample = estimateRagReadiness({
        topology: readyTopology({ maxTokensPerReq: 2000 }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    assert.equal(checkOf(ample, 'context_cap').ok, true);
});

test('tieredRouting gives 0.70 token relief and token overload is flagged', () => {
    const withTiered = estimateRagReadiness({
        topology: readyTopology({ tieredRouting: true }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    const withoutTiered = estimateRagReadiness({
        topology: readyTopology({ tieredRouting: false }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    approx(
        withTiered.metrics.tokenDemandPerSec / withoutTiered.metrics.tokenDemandPerSec,
        0.7,
        1e-9,
        'tiered token relief ratio',
    );
    approx(
        withTiered.metrics.utilization / withoutTiered.metrics.utilization,
        0.7,
        1e-9,
        'tiered utilization relief ratio',
    );

    const overloadWaves = [{ id: 'flood', visibility: 'public', rps: 1000, aiRatio: 0.85, avgTokensPerReq: 1200 }];
    const overload = estimateRagReadiness({
        topology: readyTopology({ tieredRouting: true }),
        waves: overloadWaves,
        allowedComponents: ALLOWED_AI,
    });
    assert.ok(overload.metrics.utilization > 1);
    const throughput = checkOf(overload, 'token_throughput');
    assert.equal(throughput.ok, false);
    assert.match(throughput.detail.en, /over|vượt/i);

    // Request headroom binds before token capacity at tiny token counts.
    const rpsBound = estimateRagReadiness({
        topology: readyTopology({ tieredRouting: true }),
        waves: [{ id: 'many', visibility: 'public', rps: 1000, aiRatio: 0.85, avgTokensPerReq: 100 }],
        allowedComponents: ALLOWED_AI,
    });
    assert.ok(rpsBound.metrics.tokenDemandPerSec <= rpsBound.metrics.tokenCapacityPerSec);
    assert.ok(rpsBound.metrics.effectiveLlmRps > rpsBound.metrics.rpsCapacity);
    assert.equal(checkOf(rpsBound, 'token_throughput').ok, false);
    assert.match(checkOf(rpsBound, 'token_throughput').detail.en, /RPS/);
});

test('required tokens and capacity use max public wave tokens, tiers, and replicas', () => {
    const waves = [
        { id: 'a', visibility: 'public', rps: 100, aiRatio: 0.5, avgTokensPerReq: 900 },
        { id: 'b', visibility: 'public', rps: 80, aiRatio: 0.4, avgTokensPerReq: 1400 },
        { id: 'hidden', visibility: 'hidden', rps: 5000, aiRatio: 1, avgTokensPerReq: 9000 },
    ];
    assert.equal(requiredTokensPerReq(waves), 1400);
    assert.equal(requiredTokensPerReq([]), 1500);
    assert.equal(requiredTokensPerReq([{ id: 'x', visibility: 'public' }]), 1500);

    const readiness = estimateRagReadiness({
        topology: readyTopology({ routerTier: 't2_standard', routerReplicas: 2 }),
        waves,
        allowedComponents: ALLOWED_AI,
    });
    assert.equal(readiness.metrics.requiredTokensPerReq, 1400);
    assert.equal(readiness.metrics.peakPublicRps, 100);
    // peak AI product is 80 * 0.4 = 32 vs 100 * 0.5 = 50 -> 50
    approx(readiness.metrics.aiRps, 50, 1e-9, 'peak AI RPS across public waves');
    assert.equal(readiness.metrics.tokenCapacityPerSec, 900000 * 2);
    assert.equal(readiness.metrics.rpsCapacity, 750 * 2);
});

test('WAF check is recommended only when guardrail_waf is allowed', () => {
    const allowedWithWaf = [...ALLOWED_AI, 'guardrail_waf'];
    const missingWaf = estimateRagReadiness({
        topology: readyTopology(),
        waves: RAG_WAVES,
        allowedComponents: allowedWithWaf,
    });
    const wafCheck = checkOf(missingWaf, 'guardrail_waf');
    assert.equal(wafCheck.ok, false);
    assert.equal(wafCheck.required, false);
    assert.equal(wafCheck.recommended, true);
    assert.match(wafCheck.detail.en, /BOT_FLOOD_UNMITIGATED|guardrail_waf/);

    const topology = readyTopology();
    topology.nodes.push({ id: 'waf', type: 'guardrail_waf', tier: 't1_starter', replicas: 1 });
    topology.edges.push({ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' });
    const withWaf = estimateRagReadiness({
        topology,
        waves: RAG_WAVES,
        allowedComponents: allowedWithWaf,
    });
    assert.equal(checkOf(withWaf, 'guardrail_waf').ok, true);

    const disallowed = estimateRagReadiness({
        topology: readyTopology(),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    assert.equal(disallowed.checks.some((check) => check.id === 'guardrail_waf'), false);
});

test('non-AI specs and empty inputs return gracefully with empty checks', () => {
    const empty = estimateRagReadiness({});
    assert.equal(empty.isAiWorkload, false);
    assert.deepEqual(empty.checks, []);
    assert.equal(empty.metrics.peakPublicRps, 0);
    assert.equal(empty.metrics.tokenCapacityPerSec, 0);
    assert.equal(empty.metrics.requiredTokensPerReq, 1500);
    assert.equal(empty.metrics.tieredFactor, 1);

    const designPattern = estimateRagReadiness({
        topology: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server' },
                { id: 'db', type: 'primary_db' },
            ],
            edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
        },
        waves: [{ id: 'normal', rps: 200, aiRatio: 0, avgTokensPerReq: 1200 }],
        allowedComponents: ['client_ingress', 'app_server', 'primary_db'],
    });
    assert.equal(designPattern.isAiWorkload, false);
    assert.deepEqual(designPattern.checks, []);

    // A topology with AI nodes but no public waves still produces AI checks and fallback tokens.
    const aiTopologyOnly = estimateRagReadiness({
        topology: readyTopology({ maxTokensPerReq: null }),
        waves: [],
        allowedComponents: ALLOWED_AI,
    });
    assert.equal(aiTopologyOnly.isAiWorkload, true);
    assert.equal(aiTopologyOnly.metrics.requiredTokensPerReq, 1500);
    assert.ok(aiTopologyOnly.checks.length > 0);
    assert.equal(checkOf(aiTopologyOnly, 'context_cap').ok, true);
});
