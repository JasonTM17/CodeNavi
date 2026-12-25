import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CATALOG_BY_TYPE } from '../../apps/web/src/domain/sysdesign/catalog.mjs';
import {
    estimateRagReadiness,
    recommendRagActions,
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

function readyTopology({
    semanticCache = true,
    singleflightLock = true,
    tieredRouting = true,
    maxTokensPerReq = 1200,
    routerTier = 't1_starter',
    routerReplicas = 1,
} = {}) {
    return {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { semanticCache, singleflightLock } },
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
        ['vector_db', 'llm_router', 'semantic_cache', 'singleflight_lock', 'tiered_routing', 'context_cap', 'token_throughput'],
        'WAF check is omitted when guardrail_waf is not allowed',
    );
    for (const check of readiness.checks) {
        assert.equal(check.ok, true, `${check.id} should pass`);
        assert.ok(check.label.vi && check.label.en, `${check.id} localized label`);
        assert.ok(check.detail.vi && check.detail.en, `${check.id} localized detail`);
        if (check.id === 'singleflight_lock') {
            assert.equal(check.required, false);
            assert.equal(check.recommended, true);
        } else {
            assert.equal(check.required, true);
            assert.equal(check.recommended, false);
        }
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
    assert.match(contextCheck.detail.en, /hidden submit suite may need more/i);

    const unset = estimateRagReadiness({
        topology: readyTopology({ maxTokensPerReq: null }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    assert.equal(checkOf(unset, 'context_cap').ok, true);
    assert.match(checkOf(unset, 'context_cap').detail.en, /unset|no cap/i);
    assert.match(checkOf(unset, 'context_cap').detail.en, /hidden submit suite may need more/i);

    const ample = estimateRagReadiness({
        topology: readyTopology({ maxTokensPerReq: 2000 }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    assert.equal(checkOf(ample, 'context_cap').ok, true);
    assert.match(checkOf(ample, 'context_cap').detail.en, /hidden submit suite may need more/i);
    assert.match(checkOf(ample, 'context_cap').detail.vi, /đợt nộp đầy đủ có thể cần cao hơn/i);
});

test('singleflight_lock check warns when reachable Redis lacks the lock and passes when enabled', () => {
    const withoutLock = estimateRagReadiness({
        topology: readyTopology({ singleflightLock: false }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    const warnCheck = checkOf(withoutLock, 'singleflight_lock');
    assert.equal(warnCheck.ok, false);
    assert.equal(warnCheck.required, false);
    assert.equal(warnCheck.recommended, true);
    assert.match(warnCheck.detail.en, /singleflightLock/);
    assert.match(warnCheck.detail.en, /CACHE_STAMPEDE_OVERLOAD/);

    const withLock = estimateRagReadiness({
        topology: readyTopology({ singleflightLock: true }),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    const okCheck = checkOf(withLock, 'singleflight_lock');
    assert.equal(okCheck.ok, true);
    assert.equal(okCheck.recommended, true);
    assert.match(okCheck.detail.en, /singleflightLock/);

    const noRedis = readyTopology({ singleflightLock: false });
    noRedis.nodes = noRedis.nodes.filter((node) => node.type !== 'redis_cache');
    noRedis.edges = noRedis.edges.filter((edge) => edge.to !== 'cache');
    const absent = estimateRagReadiness({
        topology: noRedis,
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
    });
    assert.equal(absent.checks.some((check) => check.id === 'singleflight_lock'), false);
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

const recommend = (overrides = {}) =>
    recommendRagActions({
        record: { verdict: 'WA', reasonCode: 'SLA_LATENCY_EXCEEDED' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'SLA_LATENCY_EXCEEDED' }] },
        topology: readyTopology(),
        waves: RAG_WAVES,
        allowedComponents: ALLOWED_AI,
        sla: { goldBudgetUsd: 550, silverBudgetUsd: 620, hardBudgetUsd: 700 },
        catalog: CATALOG_BY_TYPE,
        ...overrides,
    });

const actionOf = (actions, key) => {
    const found = actions.find((action) => action.key === key);
    assert.ok(found, `missing action ${key} in ${actions.map((action) => action.key).join(', ')}`);
    return found;
};

test('recommendRagActions is graceful with missing inputs and returns [] for 3-star success', () => {
    assert.deepEqual(recommendRagActions(), []);
    assert.deepEqual(recommendRagActions({}), []);
    assert.deepEqual(
        recommendRagActions({
            record: { verdict: 'WA', reasonCode: 'VECTOR_INDEX_MISSING' },
            preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'VECTOR_INDEX_MISSING' }] },
            topology: null,
        }),
        [],
    );
    assert.deepEqual(recommendRagActions({ topology: readyTopology() }), []);

    const stars3 = recommend({
        record: { verdict: 'AC', reasonCode: 'SLO_AND_BUDGET_MET', stars: 3 },
        preview: {
            stars: 3,
            sloMet: true,
            monthlyCostUsd: 529,
            waves: [{ passed: true, reasonCode: 'SLO_MET' }],
        },
    });
    assert.deepEqual(stars3, [], '3-star success needs no optimization suggestions');
});

test('recommendRagActions recommends adding or wiring vector_db and llm_router', () => {
    const missingVector = readyTopology();
    missingVector.nodes = missingVector.nodes.filter((node) => node.type !== 'vector_db');
    missingVector.edges = missingVector.edges.filter((edge) => edge.to !== 'vec');
    const addVector = recommend({
        topology: missingVector,
        record: { verdict: 'WA', reasonCode: 'VECTOR_INDEX_MISSING' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'VECTOR_INDEX_MISSING' }] },
    });
    const addVectorAction = actionOf(addVector, 'add_vector_db');
    assert.equal(addVectorAction.kind, 'component');
    assert.deepEqual(addVectorAction.target, { type: 'component', value: 'vector_db' });
    assert.match(addVectorAction.detail.en, /vector_db/);
    assert.match(addVectorAction.detail.en, /wire.*app_server/i);
    assert.doesNotMatch(addVectorAction.title.en, /VECTOR_INDEX_MISSING/);

    const unreachableVector = readyTopology();
    unreachableVector.edges = unreachableVector.edges.filter((edge) => edge.to !== 'vec');
    const wireVector = recommend({
        topology: unreachableVector,
        record: { verdict: 'WA', reasonCode: 'VECTOR_INDEX_MISSING' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'VECTOR_INDEX_MISSING' }] },
    });
    const wireVectorAction = actionOf(wireVector, 'wire_vector_db');
    assert.equal(wireVectorAction.kind, 'wiring');
    assert.equal(wireVectorAction.target.type, 'link');
    assert.equal(wireVectorAction.target.value, 'app->vec');
    assert.match(wireVectorAction.detail.en, /exists but is not reachable/i);
    assert.match(wireVectorAction.detail.en, /vec/);

    const missingRouter = readyTopology();
    missingRouter.nodes = missingRouter.nodes.filter((node) => node.type !== 'llm_router');
    missingRouter.edges = missingRouter.edges.filter((edge) => edge.to !== 'llm');
    const addRouter = recommend({
        topology: missingRouter,
        record: { verdict: 'WA', reasonCode: 'LLM_ROUTER_MISSING' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'LLM_ROUTER_MISSING' }] },
    });
    assert.equal(actionOf(addRouter, 'add_llm_router').kind, 'component');

    const unreachableRouter = readyTopology();
    unreachableRouter.edges = unreachableRouter.edges.filter((edge) => edge.to !== 'llm');
    const wireRouter = recommend({
        topology: unreachableRouter,
        record: { verdict: 'WA', reasonCode: 'LLM_ROUTER_MISSING' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'LLM_ROUTER_MISSING' }] },
    });
    const wireRouterAction = actionOf(wireRouter, 'wire_llm_router');
    assert.equal(wireRouterAction.target.value, 'app->llm');
    assert.match(wireRouterAction.detail.en, /not reachable/i);
});

test('recommendRagActions context truncation is honest for submit vs public-only run', () => {
    const runActions = recommend({
        topology: readyTopology({ maxTokensPerReq: 800 }),
        record: { verdict: 'WA', reasonCode: 'CONTEXT_BUDGET_TRUNCATED', purpose: 'run' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'CONTEXT_BUDGET_TRUNCATED' }] },
    });
    const runAction = actionOf(runActions, 'raise_context_cap');
    assert.equal(runAction.kind, 'config');
    assert.deepEqual(runAction.target, { type: 'config', value: 'maxTokensPerReq' });
    assert.match(runAction.title.en, /Raise maxTokensPerReq to at least 1,200/);
    assert.match(runAction.detail.en, /800/);
    assert.match(runAction.detail.en, /1,200/);
    assert.match(runAction.detail.vi, /800/);
    assert.match(runAction.detail.vi, /1,200/);
    assert.match(runAction.detail.en, /maxTokensPerReq/);
    assert.doesNotMatch(runAction.detail.en, /hidden submit suite may need more/i);
    assert.doesNotMatch(runAction.title.en, /CONTEXT_BUDGET_TRUNCATED/);

    for (const purpose of ['submit', undefined]) {
        const submitActions = recommend({
            topology: readyTopology({ maxTokensPerReq: 800 }),
            record: {
                verdict: 'WA',
                reasonCode: 'CONTEXT_BUDGET_TRUNCATED',
                ...(purpose === undefined ? {} : { purpose }),
            },
            preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'CONTEXT_BUDGET_TRUNCATED' }] },
        });
        const submitAction = actionOf(submitActions, 'raise_context_cap');
        assert.match(submitAction.title.en, /remove|unset|above/i);
        assert.match(submitAction.title.en, /1,200/);
        assert.doesNotMatch(submitAction.title.en, /at least/i);
        assert.match(submitAction.detail.en, /800/);
        assert.match(submitAction.detail.en, /1,200/);
        assert.match(submitAction.detail.en, /hidden submit suite may need more/i);
        assert.match(submitAction.detail.vi, /đợt nộp đầy đủ.*có thể cần cao hơn/i);
        assert.match(submitAction.detail.en, /unset|leave the cap unset/i);
        assert.doesNotMatch(submitAction.title.en, /CONTEXT_BUDGET_TRUNCATED/);
    }
});

test('recommendRagActions token budget orders cache, tiered routing, and reports the Gold gap', () => {
    const actions = recommend({
        topology: readyTopology({ semanticCache: false, tieredRouting: false }),
        waves: [{ ...RAG_WAVES[0], botRatio: 0.1 }],
        record: { verdict: 'WA', reasonCode: 'TOKEN_BUDGET_BLOWOUT' },
        preview: {
            sloMet: false,
            monthlyCostUsd: 720,
            waves: [{ passed: false, reasonCode: 'TOKEN_BUDGET_BLOWOUT' }],
        },
    });
    assert.deepEqual(
        actions.map((action) => action.key),
        ['enable_semantic_cache', 'enable_tiered_routing'],
    );
    const semantic = actions[0];
    assert.equal(semantic.kind, 'config');
    assert.deepEqual(semantic.target, { type: 'config', value: 'semanticCache' });
    assert.match(semantic.detail.en, /52%/);
    assert.match(semantic.detail.en, /\$45/);
    assert.match(semantic.detail.en, /\$170 over Gold/);
    const tiered = actions[1];
    assert.deepEqual(tiered.target, { type: 'config', value: 'tieredRouting' });
    assert.match(tiered.detail.en, /\$0\.95\/1M/);
    assert.match(tiered.detail.en, /×0\.68/);
    assert.match(tiered.detail.en, /×0\.70/);
    assert.match(tiered.detail.en, /\$170 over Gold/);
    assert.ok(actions.every((action) => action.priority === 2));

    const noRedis = readyTopology({ semanticCache: false, tieredRouting: false });
    noRedis.nodes = noRedis.nodes.filter((node) => node.type !== 'redis_cache');
    noRedis.edges = noRedis.edges.filter((edge) => edge.to !== 'cache');
    const addCache = recommend({
        topology: noRedis,
        record: { verdict: 'WA', reasonCode: 'BUDGET_EXCEEDED' },
        preview: { sloMet: false, monthlyCostUsd: 720, waves: [{ passed: false, reasonCode: 'BUDGET_EXCEEDED' }] },
    });
    assert.equal(actionOf(addCache, 'add_semantic_cache').target.value, 'redis_cache');

    const withWafAllowed = recommend({
        topology: readyTopology({ semanticCache: false, tieredRouting: false }),
        waves: [{ ...RAG_WAVES[0], botRatio: 0.1 }],
        allowedComponents: [...ALLOWED_AI, 'guardrail_waf'],
        record: { verdict: 'WA', reasonCode: 'TOKEN_BUDGET_BLOWOUT' },
        preview: { sloMet: false, monthlyCostUsd: 720, waves: [{ passed: false, reasonCode: 'TOKEN_BUDGET_BLOWOUT' }] },
    });
    const waf = actionOf(withWafAllowed, 'add_guardrail_waf');
    assert.match(waf.detail.en, /botBlockRatio/);
    assert.match(waf.detail.en, /10%/);
});

test('recommendRagActions only downsizes LLM replicas/tiers for public-only run results', () => {
    const oversized = recommend({
        topology: readyTopology({ routerReplicas: 4 }),
        record: { verdict: 'WA', reasonCode: 'BUDGET_EXCEEDED', purpose: 'run' },
        preview: { sloMet: false, monthlyCostUsd: 720, waves: [{ passed: false, reasonCode: 'BUDGET_EXCEEDED' }] },
    });
    const reduce = actionOf(oversized, 'reduce_llm_replicas');
    assert.equal(reduce.kind, 'scale');
    assert.equal(reduce.target.type, 'node');
    assert.equal(reduce.target.value, 'llm');
    assert.match(reduce.detail.en, /4 replicas/);
    assert.match(reduce.detail.en, /Reduce to 1 replicas/);

    const highTier = recommend({
        topology: readyTopology({ routerTier: 't2_standard' }),
        record: { verdict: 'WA', reasonCode: 'BUDGET_EXCEEDED', purpose: 'run' },
        preview: { sloMet: false, monthlyCostUsd: 720, waves: [{ passed: false, reasonCode: 'BUDGET_EXCEEDED' }] },
    });
    const lowerTier = actionOf(highTier, 'reduce_llm_tier_llm');
    assert.match(lowerTier.title.en, /t2_standard.*t1_starter/);
    assert.match(lowerTier.detail.en, /\$55\/mo/);

    for (const purpose of ['submit', undefined]) {
        const submit = recommend({
            topology: readyTopology({ routerTier: 't2_standard', routerReplicas: 4 }),
            record: {
                verdict: 'WA',
                reasonCode: 'TOKEN_BUDGET_BLOWOUT',
                ...(purpose === undefined ? {} : { purpose }),
            },
            preview: {
                sloMet: false,
                monthlyCostUsd: 900,
                waves: [{ passed: false, reasonCode: 'TOKEN_BUDGET_BLOWOUT' }],
            },
        });
        assert.equal(
            submit.some((action) => action.key === 'reduce_llm_replicas' || action.key.startsWith('reduce_llm_tier_')),
            false,
            'submit results must not advise downsizing LLM redundancy',
        );
        assert.equal(
            submit.some((action) => /reduce (?:llm_router )?replica|lower llm_router .* tier|\$55\/mo/i.test(action.detail.en)),
            false,
            'no hidden submit suggestion may recommend lowering LLM capacity',
        );
        assert.equal(submit.some((action) => /replica/i.test(action.detail.en)), false);
    }
});

test('recommendRagActions token saturation shows demand vs capacity and replica estimate', () => {
    const overloadWaves = [{ id: 'flood', visibility: 'public', rps: 1000, aiRatio: 0.85, avgTokensPerReq: 1200 }];
    const actions = recommend({
        topology: readyTopology(),
        waves: overloadWaves,
        record: { verdict: 'WA', reasonCode: 'TOKEN_CAPACITY_SATURATED' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'TOKEN_CAPACITY_SATURATED' }] },
    });
    const scale = actionOf(actions, 'scale_llm_router');
    assert.equal(scale.kind, 'scale');
    assert.equal(scale.target.type, 'node');
    assert.equal(scale.target.value, 'llm');
    assert.match(scale.title.en, /\+1 replica/);
    assert.match(scale.detail.en, /342,720/);
    assert.match(scale.detail.en, /250,000/);
    assert.match(scale.detail.en, /137%/);
    assert.match(scale.detail.en, /currently 1 replica/);
    assert.match(scale.detail.en, /total 2/);

    const withMissingLevers = recommend({
        topology: readyTopology({ semanticCache: false, tieredRouting: false }),
        waves: overloadWaves,
        record: { verdict: 'WA', reasonCode: 'TOKEN_CAPACITY_SATURATED' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'TOKEN_CAPACITY_SATURATED' }] },
    });
    assert.ok(withMissingLevers.some((action) => action.key === 'enable_semantic_cache'));
    assert.ok(withMissingLevers.some((action) => action.key === 'enable_tiered_routing'));
    assert.ok(withMissingLevers.some((action) => action.key === 'scale_llm_router'));
});

test('recommendRagActions lists single-replica and non-standby failover targets', () => {
    const actions = recommend({
        record: { verdict: 'WA', reasonCode: 'SPOF_DURING_FAILOVER' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'SPOF_DURING_FAILOVER' }] },
    });
    const spof = actionOf(actions, 'spof_resilience');
    assert.equal(spof.kind, 'resilience');
    assert.equal(spof.target.type, 'node');
    assert.match(spof.detail.en, /app \(app_server, 1 replica\)/);
    assert.match(spof.detail.en, /cache \(redis_cache, 1 replica\)/);
    assert.match(spof.detail.en, /vec \(vector_db, 1 replica\)/);
    assert.match(spof.detail.en, /llm \(llm_router, 1 replica\)/);
    assert.match(spof.detail.en, /standbyMultiAz/);

    const protectedTopology = readyTopology();
    protectedTopology.nodes.find((node) => node.id === 'app').replicas = 2;
    protectedTopology.nodes.find((node) => node.id === 'cache').config.standbyMultiAz = true;
    const filtered = recommend({
        topology: protectedTopology,
        record: { verdict: 'WA', reasonCode: 'SPOF_DURING_FAILOVER' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'SPOF_DURING_FAILOVER' }] },
    });
    const filteredDetail = actionOf(filtered, 'spof_resilience').detail.en;
    assert.doesNotMatch(filteredDetail, /\bapp \(/);
    assert.doesNotMatch(filteredDetail, /\bcache \(/);
    assert.match(filteredDetail, /\bvec \(/);
});

test('recommendRagActions covers stampede, connection pool, bot flood, and SLA overload', () => {
    const stampede = recommend({
        topology: readyTopology({ singleflightLock: false }),
        record: { verdict: 'WA', reasonCode: 'CACHE_STAMPEDE_OVERLOAD' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'CACHE_STAMPEDE_OVERLOAD' }] },
    });
    const lock = actionOf(stampede, 'enable_singleflight_lock');
    assert.equal(lock.kind, 'config');
    assert.deepEqual(lock.target, { type: 'config', value: 'singleflightLock' });
    assert.match(lock.detail.en, /singleflightLock/);
    assert.match(lock.detail.en, /cache/);

    const poolTopology = readyTopology();
    poolTopology.nodes.find((node) => node.id === 'app').config = { dbPoolSize: 40 };
    const conn = recommend({
        topology: poolTopology,
        record: { verdict: 'WA', reasonCode: 'CONN_POOL_EXHAUSTED' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'CONN_POOL_EXHAUSTED' }] },
    });
    const pooler = actionOf(conn, 'add_pgbouncer_pooler');
    assert.equal(pooler.kind, 'component');
    assert.equal(pooler.target.value, 'pgbouncer_pooler');
    assert.match(pooler.detail.en, /pgbouncer_pooler/);
    assert.match(pooler.detail.en, /dbPoolSize/);
    assert.match(pooler.detail.en, /40/);

    const poolerTopology = readyTopology();
    poolerTopology.nodes.find((node) => node.id === 'app').config = { dbPoolSize: 40 };
    poolerTopology.nodes.push({ id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 });
    poolerTopology.edges.push({ from: 'app', to: 'pgb' });
    const pooled = recommend({
        topology: poolerTopology,
        record: { verdict: 'WA', reasonCode: 'CONN_POOL_EXHAUSTED' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'CONN_POOL_EXHAUSTED' }] },
    });
    assert.match(actionOf(pooled, 'lower_db_pool_size').detail.en, /40/);

    const botWaves = [{ ...RAG_WAVES[0], botRatio: 0.1 }];
    const botAllowed = [...ALLOWED_AI, 'guardrail_waf'];
    const botFlood = recommend({
        waves: botWaves,
        allowedComponents: botAllowed,
        record: { verdict: 'WA', reasonCode: 'BOT_FLOOD_UNMITIGATED' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'BOT_FLOOD_UNMITIGATED' }] },
    });
    const addWaf = actionOf(botFlood, 'add_guardrail_waf');
    assert.equal(addWaf.kind, 'guardrail');
    assert.match(addWaf.detail.en, /guardrail_waf/);
    assert.match(addWaf.detail.en, /botBlockRatio 0\.95/);
    assert.match(addWaf.detail.en, /10%/);

    const lowWafTopology = readyTopology();
    lowWafTopology.nodes.push({
        id: 'waf',
        type: 'guardrail_waf',
        tier: 't1_starter',
        replicas: 1,
        config: { botBlockRatio: 0.8 },
    });
    lowWafTopology.edges.push({ from: 'ingress', to: 'waf' });
    const tuneBot = recommend({
        topology: lowWafTopology,
        waves: botWaves,
        allowedComponents: botAllowed,
        record: { verdict: 'WA', reasonCode: 'BOT_FLOOD_UNMITIGATED' },
        preview: { sloMet: false, waves: [{ passed: false, reasonCode: 'BOT_FLOOD_UNMITIGATED' }] },
    });
    const tune = actionOf(tuneBot, 'tune_bot_block_ratio');
    assert.equal(tune.kind, 'config');
    assert.equal(tune.target.value, 'botBlockRatio');
    assert.match(tune.detail.en, /0\.80/);
    assert.match(tune.detail.en, /0\.95/);

    const sla = recommend({
        record: { verdict: 'WA', reasonCode: 'SLA_LATENCY_EXCEEDED' },
        preview: {
            sloMet: false,
            bottleneckNodeId: 'llm',
            nodeLoad: [
                {
                    nodeId: 'llm',
                    type: 'llm_router',
                    tier: 't1_starter',
                    peakRps: 300,
                    capacityRps: 220,
                    peakUtilization: 1.36,
                    droppedRpsTotal: 80,
                    overloaded: true,
                },
            ],
            waves: [{ passed: false, reasonCode: 'SLA_LATENCY_EXCEEDED' }],
        },
    });
    const overload = actionOf(sla, 'overload_llm');
    assert.equal(overload.kind, 'scale');
    assert.deepEqual(overload.target, { type: 'node', value: 'llm' });
    assert.match(overload.detail.en, /300\/220 RPS/);
    assert.match(overload.detail.en, /136%/);
    assert.match(overload.detail.en, /dropped 80 RPS/);
    assert.doesNotMatch(overload.title.en, /SLA_LATENCY_EXCEEDED/);
});

test('recommendRagActions gives 2-star success safe cost reductions with the actual gap', () => {
    const runActions = recommend({
        topology: readyTopology({ semanticCache: false, tieredRouting: false, routerTier: 't2_standard' }),
        record: { verdict: 'AC', reasonCode: 'SLO_AND_BUDGET_MET', stars: 2, purpose: 'run' },
        preview: {
            stars: 2,
            sloMet: true,
            monthlyCostUsd: 600,
            waves: [{ passed: true, reasonCode: 'SLO_MET' }],
        },
        sla: { goldBudgetUsd: 550, silverBudgetUsd: 620, hardBudgetUsd: 700 },
    });
    assert.deepEqual(
        runActions.map((action) => action.key),
        ['enable_semantic_cache', 'enable_tiered_routing', 'reduce_llm_tier_llm'],
    );
    assert.ok(runActions.every((action) => action.priority === 3));
    assert.ok(runActions.every((action) => /\$50 over Gold/.test(action.detail.en)));

    for (const purpose of ['submit', undefined]) {
        const submitActions = recommend({
            topology: readyTopology({ semanticCache: false, tieredRouting: false, routerTier: 't2_standard' }),
            record: {
                verdict: 'AC',
                reasonCode: 'SLO_AND_BUDGET_MET',
                stars: 2,
                ...(purpose === undefined ? {} : { purpose }),
            },
            preview: {
                stars: 2,
                sloMet: true,
                monthlyCostUsd: 600,
                waves: [{ passed: true, reasonCode: 'SLO_MET' }],
            },
            sla: { goldBudgetUsd: 550, silverBudgetUsd: 620, hardBudgetUsd: 700 },
        });
        assert.deepEqual(
            submitActions.map((action) => action.key),
            ['enable_semantic_cache', 'enable_tiered_routing'],
            'submit 2-star keeps safe levers and never lower LLM tier/replicas',
        );
        assert.ok(submitActions.every((action) => /\$50 over Gold/.test(action.detail.en)));
        assert.equal(
            submitActions.some((action) => action.key === 'reduce_llm_replicas' || action.key.startsWith('reduce_llm_tier_')),
            false,
        );
    }

    const tinySpend = recommend({
        topology: readyTopology(),
        record: { verdict: 'AC', reasonCode: 'SLO_AND_BUDGET_MET', stars: 2, purpose: 'submit' },
        preview: {
            stars: 2,
            sloMet: true,
            monthlyCostUsd: 195,
            waves: [{ passed: true, reasonCode: 'SLO_MET' }],
        },
        sla: { goldBudgetUsd: 150, silverBudgetUsd: 250, hardBudgetUsd: 300 },
    });
    const removeCache = actionOf(tinySpend, 'remove_semantic_cache');
    assert.equal(removeCache.kind, 'cost');
    assert.match(removeCache.detail.en, /semanticCache/);
    assert.match(removeCache.detail.en, /\$45 over Gold/);
    assert.match(removeCache.detail.en, /net saving/);
    assert.equal(
        tinySpend.some((action) => action.key === 'reduce_llm_replicas' || action.key.startsWith('reduce_llm_tier_')),
        false,
    );
});

test('recommendRagActions deduplicates, orders by priority, caps output, and never mutates inputs', () => {
    const topology = readyTopology({ semanticCache: false, tieredRouting: false, maxTokensPerReq: 800, routerReplicas: 4 });
    topology.nodes.find((node) => node.id === 'cache').config = { semanticCache: false };
    const waves = [{ ...RAG_WAVES[0], botRatio: 0.2 }];
    const beforeTopology = JSON.stringify(topology);
    const beforeWaves = JSON.stringify(waves);
    const actions = recommend({
        topology,
        waves,
        allowedComponents: [...ALLOWED_AI, 'guardrail_waf'],
        record: { verdict: 'WA', reasonCode: 'TOKEN_BUDGET_BLOWOUT' },
        preview: {
            sloMet: false,
            monthlyCostUsd: 900,
            bottleneckNodeId: 'llm',
            nodeLoad: [
                {
                    nodeId: 'llm',
                    type: 'llm_router',
                    peakRps: 420,
                    capacityRps: 220,
                    peakUtilization: 1.9,
                    droppedRpsTotal: 120,
                    overloaded: true,
                },
            ],
            waves: [
                { passed: false, reasonCode: 'CONTEXT_BUDGET_TRUNCATED' },
                { passed: false, reasonCode: 'TOKEN_BUDGET_BLOWOUT' },
                { passed: false, reasonCode: 'SLA_LATENCY_EXCEEDED' },
            ],
        },
    });
    assert.ok(actions.length > 0 && actions.length <= 6);
    assert.equal(new Set(actions.map((action) => action.key)).size, actions.length);
    const priorities = actions.map((action) => action.priority);
    assert.deepEqual(priorities, [...priorities].sort((a, b) => a - b));
    assert.equal(priorities[0], 1);
    for (const action of actions) {
        assert.ok(action.title.vi && action.title.en, `${action.key} has localized title`);
        assert.ok(action.detail.vi && action.detail.en, `${action.key} has localized detail`);
        assert.doesNotMatch(action.title.en, /^[A-Z0-9_]+$/);
    }
    assert.equal(actionOf(actions, 'raise_context_cap').priority, 1);
    const semantic = actionOf(actions, 'enable_semantic_cache');
    assert.equal(semantic.priority, 2);
    assert.match(semantic.detail.en, /\$350 over Gold/);
    assert.equal(JSON.stringify(topology), beforeTopology, 'topology must not be mutated');
    assert.equal(JSON.stringify(waves), beforeWaves, 'waves must not be mutated');
});
