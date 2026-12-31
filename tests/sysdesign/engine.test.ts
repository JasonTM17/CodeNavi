import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
    COMPONENT_CATALOG,
    COMPONENT_TYPES,
    TIERS,
    convexQueueLatencyMs,
    simulateArchitecture,
    validateTopologySource,
} from '../../packages/judge-sysdesign/src/index.ts';
import type { SystemDesignSpec } from '../../packages/judge-sysdesign/src/index.ts';
import {
    createSysDesignExecutor,
    registerSysDesignExecutor,
    runStartupAttestation,
} from '../../apps/api/src/executors/sysdesign-executor.ts';
import * as sysDesignExecutorModule from '../../apps/api/src/executors/sysdesign/executor.ts';
import * as sysDesignFacade from '../../apps/api/src/executors/sysdesign-executor.ts';
import {
    clamp,
    collectActiveFaults,
    computeNodeMonthlyCost,
    computeTickInferenceCostUsd,
    downsampleTimeline,
    resolveEffectiveTokensPerReq,
    resolveLlmPriceUsdPer1M,
    resolveRequiredAvgTokens,
    resolveWaveId,
} from '../../packages/judge-sysdesign/src/simulation-primitives.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');
const ROOT = resolve(import.meta.dirname, '../..');
const loadProblem = (slug: string) => JSON.parse(
    readFileSync(resolve(ROOT, 'content/problems/system-design', slug, 'problem.json'), 'utf8'),
);

const EXPECTED_COMPONENTS = [
    'client_ingress', 'dns_cdn', 'guardrail_waf', 'api_gateway', 'load_balancer',
    'app_server', 'worker_pool', 'pgbouncer_pooler', 'redis_cache', 'message_queue',
    'primary_db', 'read_replica', 'sharded_db', 'search_index', 'object_storage',
    'vector_db', 'llm_router',
];

function baseSpec(overrides: Partial<SystemDesignSpec> = {}): SystemDesignSpec {
    return {
        version: 1,
        world: 'test-world',
        worldTitle: 'Test World',
        scenarioBrief: 'Unit test scenario.',
        sla: {
            maxP95Ms: 140,
            maxP99Ms: 280,
            maxErrorRate: 0.02,
            minAvailability: 0.98,
            hardBudgetUsd: 500,
            silverBudgetUsd: 400,
            goldBudgetUsd: 300,
        },
        allowedComponents: [...EXPECTED_COMPONENTS] as any,
        publicWaves: [{ id: 'pub-1', title: 'Public Wave', visibility: 'public', durationTicks: 5, rps: 1000, readRatio: 0.9 }],
        hiddenWaves: [{ id: 'hid-1-CANARY', title: 'Hidden Wave', visibility: 'hidden', durationTicks: 6, rps: 1500, readRatio: 0.9 }],
        starterTopology: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            ],
            edges: [{ from: 'ingress', to: 'app' }],
        },
        ...overrides,
    };
}

test('catalog defines all 17 cloud & AI/RAG components with 4 pricing/capacity tiers', () => {
    assert.equal(COMPONENT_TYPES.length, 17);
    for (const c of EXPECTED_COMPONENTS) {
        assert.ok(Object.hasOwn(COMPONENT_CATALOG, c), `Missing component ${c}`);
        for (const tier of TIERS) {
            const spec = COMPONENT_CATALOG[c as keyof typeof COMPONENT_CATALOG].tiers[tier];
            assert.ok(Number.isFinite(spec.monthlyCostUsd) && spec.monthlyCostUsd >= 0);
            assert.ok(Number.isFinite(spec.capacityRps) && spec.capacityRps > 0);
            assert.ok(Number.isFinite(spec.baseLatencyMs) && spec.baseLatencyMs > 0);
        }
    }
});

test('validateTopologySource enforces bounds (<=40 nodes, <=80 edges), cycles, allowedComponents, and reachability', () => {
    assert.throws(() => validateTopologySource('{bad json'), { code: 'INVALID_TOPOLOGY_JSON' });

    const fortyOne = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            ...Array.from({ length: 40 }, (_, i) => ({ id: `app-${i}`, type: 'app_server' })),
        ],
        edges: [{ from: 'ingress', to: 'app-0' }],
    };
    assert.throws(() => validateTopologySource(JSON.stringify(fortyOne)), { code: 'NODE_LIMIT_EXCEEDED' });

    const manyNodes = Array.from({ length: 15 }, (_, i) => ({
        id: i === 0 ? 'ingress' : `n-${i}`,
        type: i === 0 ? 'client_ingress' : 'app_server',
    }));
    const eightyOneEdges = [];
    for (let i = 0; i < manyNodes.length && eightyOneEdges.length < 81; i++) {
        for (let k = i + 1; k < manyNodes.length && eightyOneEdges.length < 81; k++) {
            eightyOneEdges.push({ from: manyNodes[i].id, to: manyNodes[k].id });
        }
    }
    assert.throws(
        () => validateTopologySource(JSON.stringify({ nodes: manyNodes, edges: eightyOneEdges })),
        { code: 'EDGE_LIMIT_EXCEEDED' },
    );

    assert.throws(
        () =>
            validateTopologySource(
                JSON.stringify({
                    nodes: [
                        { id: 'ingress', type: 'client_ingress' },
                        { id: 'llm', type: 'llm_router' },
                    ],
                    edges: [{ from: 'ingress', to: 'llm' }],
                }),
                ['client_ingress', 'app_server'],
            ),
        { code: 'DISALLOWED_COMPONENT' },
    );

    assert.throws(
        () =>
            validateTopologySource(
                JSON.stringify({
                    nodes: [
                        { id: 'ingress', type: 'client_ingress' },
                        { id: 'a', type: 'app_server' },
                        { id: 'b', type: 'primary_db' },
                    ],
                    edges: [
                        { from: 'ingress', to: 'a' },
                        { from: 'a', to: 'b' },
                        { from: 'b', to: 'a' },
                    ],
                }),
            ),
        { code: 'TOPOLOGY_CYCLE_DETECTED' },
    );

    assert.throws(
        () => validateTopologySource(JSON.stringify({ nodes: [{ id: 'app', type: 'app_server' }], edges: [] })),
        { code: 'MISSING_INGRESS' },
    );

    assert.throws(
        () =>
            validateTopologySource(
                JSON.stringify({
                    nodes: [
                        { id: 'ingress', type: 'client_ingress' },
                        { id: 'app', type: 'app_server' },
                    ],
                    edges: [],
                }),
            ),
        { code: 'NO_SERVICE_REACHABILITY' },
    );
});

test('convex queueing latency matches L = L0 * (1 + rho^2 / (2 * (1 - min(rho, 0.995))))', () => {
    assert.equal(convexQueueLatencyMs(10, 0), 10);
    assert.equal(convexQueueLatencyMs(10, 0.5), 12.5);
    assert.ok(Math.abs(convexQueueLatencyMs(10, 0.9) - 50.5) < 1e-9);
    assert.ok(Math.abs(convexQueueLatencyMs(10, 1.0) - 1010) < 1e-6);
    assert.ok(Math.abs(convexQueueLatencyMs(10, 1.5) - 2260) < 1e-6);
});

test('physics triggers and mitigates CONN_POOL_EXHAUSTED, RETRY_STORM_CASCADE, CACHE_STAMPEDE_OVERLOAD, QUEUE_BACKLOG_OVERFLOW, HOT_SHARD_SKEW, SPOF_DURING_FAILOVER, and TOKEN_BUDGET_BLOWOUT', () => {
    const poolSpec = baseSpec({ hiddenWaves: [{ id: 'hid-pool', visibility: 'hidden', durationTicks: 4, rps: 1500, readRatio: 0.9 }] });
    const badPool = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 6, config: { dbPoolSize: 30 } },
            { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 60, singleflightLock: true } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
    };
    const rBadPool = simulateArchitecture(poolSpec, JSON.stringify(badPool), { purpose: 'submit' });
    assert.equal(rBadPool.verdict, 'WA');
    assert.equal(rBadPool.reasonCode, 'CONN_POOL_EXHAUSTED');

    const goodPool = {
        nodes: [...badPool.nodes.slice(0, 3), { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 }, badPool.nodes[3]],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'pgb' }, { from: 'pgb', to: 'db' }],
    };
    assert.equal(simulateArchitecture(poolSpec, JSON.stringify(goodPool), { purpose: 'submit' }).verdict, 'AC');

    const retrySpec = baseSpec({ hiddenWaves: [{ id: 'hid-retry', visibility: 'hidden', durationTicks: 6, rps: 2500, readRatio: 0.5 }] });
    const badRetry = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { retryPolicy: 'immediate' } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
    };
    assert.equal(simulateArchitecture(retrySpec, JSON.stringify(badRetry), { purpose: 'submit' }).reasonCode, 'RETRY_STORM_CASCADE');

    const stampedeSpec = baseSpec({
        publicWaves: [{ id: 'pub-stamp', visibility: 'public', durationTicks: 6, rps: 3000, readRatio: 0.95, cacheBustTick: 2 }],
        hiddenWaves: [{ id: 'hid-stamp', visibility: 'hidden', durationTicks: 6, rps: 3500, readRatio: 0.95, fault: { kind: 'cache_flush', startTick: 2, endTick: 2 } }],
    });
    const badStampede = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
            { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { ttlSeconds: 60, singleflightLock: false } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'cache' }, { from: 'app', to: 'db' }],
    };
    assert.equal(simulateArchitecture(stampedeSpec, JSON.stringify(badStampede), { purpose: 'submit' }).reasonCode, 'CACHE_STAMPEDE_OVERLOAD');

    const queueSpec = baseSpec({ hiddenWaves: [{ id: 'hid-q', visibility: 'hidden', durationTicks: 6, rps: 1200, readRatio: 0.2 }] });
    const badQueue = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 1 },
            { id: 'mq', type: 'message_queue', tier: 't1_starter', replicas: 1, config: { queueMaxDepth: 1500 } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'mq' }, { from: 'app', to: 'db' }],
    };
    assert.equal(simulateArchitecture(queueSpec, JSON.stringify(badQueue), { purpose: 'submit' }).reasonCode, 'QUEUE_BACKLOG_OVERFLOW');

    const shardSpec = baseSpec({
        sla: { maxP95Ms: 140, maxErrorRate: 0.02, hardBudgetUsd: 700, goldBudgetUsd: 500 },
        hiddenWaves: [{ id: 'hid-shard', visibility: 'hidden', durationTicks: 6, rps: 3000, readRatio: 0.5, hotKeySkew: 0.7, fault: { kind: 'hot_tenant_spike', startTick: 1, endTick: 5 } }],
    });
    const badShard = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
            { id: 'sdb', type: 'sharded_db', tier: 't1_starter', replicas: 1, config: { shardCount: 4, shardKeyQuality: 'poor_hot_key' } },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'sdb' }],
    };
    assert.equal(simulateArchitecture(shardSpec, JSON.stringify(badShard), { purpose: 'submit' }).reasonCode, 'HOT_SHARD_SKEW');

    const chaosSpec = baseSpec({
        hiddenWaves: [{ id: 'hid-az', visibility: 'hidden', durationTicks: 6, rps: 1000, readRatio: 0.9, fault: { kind: 'az_outage', startTick: 1, endTick: 4 } }],
    });
    const spofTopo = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: false } },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
    };
    assert.equal(simulateArchitecture(chaosSpec, JSON.stringify(spofTopo), { purpose: 'submit' }).reasonCode, 'SPOF_DURING_FAILOVER');

    const aiSpec = baseSpec({
        sla: { maxP95Ms: 250, maxErrorRate: 0.02, hardBudgetUsd: 400, goldBudgetUsd: 300 },
        publicWaves: [{ id: 'pub-ai', visibility: 'public', durationTicks: 5, rps: 200, readRatio: 0.9, aiRatio: 0.9, avgTokensPerReq: 1500 }],
        hiddenWaves: [{ id: 'hid-ai', visibility: 'hidden', durationTicks: 5, rps: 250, readRatio: 0.9, aiRatio: 0.9, avgTokensPerReq: 1500 }],
    });
    const blowoutAi = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 1 },
            { id: 'llm', type: 'llm_router', tier: 't2_standard', replicas: 1, config: { tieredRouting: false, maxTokensPerReq: 1500 } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'vec' }, { from: 'app', to: 'llm' }, { from: 'app', to: 'db' }],
    };
    assert.equal(simulateArchitecture(aiSpec, JSON.stringify(blowoutAi), { purpose: 'submit' }).reasonCode, 'TOKEN_BUDGET_BLOWOUT');
});

test('extended capability envelope: replica lag, fallback edges, unhealthy/rollout faults, and token throughput are graded', () => {
    // 1. replicaLagMs makes stale replica reads fall back to the primary DB.
    const lagSpec = baseSpec({
        sla: { maxP95Ms: 220, maxErrorRate: 0.05, hardBudgetUsd: 700, goldBudgetUsd: 600 },
        publicWaves: [{ id: 'lag-wave', visibility: 'public', durationTicks: 5, rps: 1500, readRatio: 0.9 }],
        hiddenWaves: [],
    });
    const lagTopology = (replicaLagMs: number) => JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 5, config: { dbPoolSize: 20 } },
            { id: 'rr', type: 'read_replica', tier: 't1_starter', replicas: 1, config: { readReplicaRatio: 0.85, replicaLagMs } },
            { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'rr' },
            { from: 'app', to: 'db' },
        ],
    });
    const lagFree = simulateArchitecture(lagSpec, lagTopology(0), { purpose: 'submit' });
    const lagged = simulateArchitecture(lagSpec, lagTopology(1500), { purpose: 'submit' });
    assert.equal(lagFree.crashReport.crashes.some((c) => c.reasonCode === 'REPLICA_LAG_STALE_READS'), false);
    assert.equal(lagged.crashReport.crashes.some((c) => c.reasonCode === 'REPLICA_LAG_STALE_READS'), true);
    assert.notEqual(lagged.crashReport.digest, lagFree.crashReport.digest);
    assert.ok(lagged.crashReport.nodeStats.db.peakRps > lagFree.crashReport.nodeStats.db.peakRps);
    assert.ok(lagged.crashReport.nodeStats.db.peakLatencyMs > lagFree.crashReport.nodeStats.db.peakLatencyMs);
    assert.ok(lagged.crashReport.nodeStats.rr.peakRps < lagFree.crashReport.nodeStats.rr.peakRps);
    assert.throws(
        () => validateTopologySource(JSON.stringify({
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server' },
                { id: 'rr', type: 'read_replica', config: { replicaLagMs: 10001 } },
            ],
            edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'rr' }],
        })),
        { code: 'INVALID_CONFIG' },
    );

    // 2. EdgeKind:'fallback' turns an otherwise SPOF primary DB into a surviving failover pair.
    const failoverSpec = baseSpec({
        sla: { maxP95Ms: 140, maxErrorRate: 0.02, hardBudgetUsd: 500, goldBudgetUsd: 350 },
        publicWaves: [{
            id: 'failover-wave',
            visibility: 'public',
            durationTicks: 5,
            rps: 500,
            readRatio: 0.9,
            fault: { kind: 'az_outage', startTick: 1, endTick: 3 },
        }],
        hiddenWaves: [],
    });
    const failoverNodes = [
        { id: 'ingress', type: 'client_ingress' },
        { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 5, config: { dbPoolSize: 20 } },
        { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: false } },
        { id: 'db2', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: false } },
    ];
    const baseEdges = [
        { from: 'ingress', to: 'app' },
        { from: 'app', to: 'db' },
    ];
    const withFallback = simulateArchitecture(failoverSpec, JSON.stringify({
        nodes: failoverNodes,
        edges: [...baseEdges, { from: 'app', to: 'db2', kind: 'fallback' }],
    }), { purpose: 'submit' });
    const withoutFallback = simulateArchitecture(failoverSpec, JSON.stringify({
        nodes: failoverNodes,
        edges: [...baseEdges, { from: 'app', to: 'db2', kind: 'sync' }],
    }), { purpose: 'submit' });
    assert.equal(withFallback.verdict, 'AC');
    assert.equal(withoutFallback.verdict, 'WA');
    assert.equal(withoutFallback.reasonCode, 'SPOF_DURING_FAILOVER');

    // 3. node_unhealthy and deploy_rollout take one replica out; single-replica fleets fail loudly.
    const disruptionSpec = (kind: 'node_unhealthy' | 'deploy_rollout') => baseSpec({
        publicWaves: [{
            id: `wave-${kind}`,
            visibility: 'public',
            durationTicks: 4,
            rps: 800,
            readRatio: 0.9,
            fault: { kind, ...(kind === 'node_unhealthy' ? {} : { targetType: 'app_server' as const }), startTick: 1, endTick: 2 },
        }],
        hiddenWaves: [],
    });
    const appTopology = (replicas: number) => JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas },
            { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
    });
    const unhealthySingle = simulateArchitecture(disruptionSpec('node_unhealthy'), appTopology(1), { purpose: 'submit' });
    assert.equal(unhealthySingle.verdict, 'WA');
    assert.equal(unhealthySingle.reasonCode, 'NODE_UNHEALTHY_OUTAGE');
    const rolloutSingle = simulateArchitecture(disruptionSpec('deploy_rollout'), appTopology(1), { purpose: 'submit' });
    assert.equal(rolloutSingle.verdict, 'WA');
    assert.equal(rolloutSingle.reasonCode, 'DEPLOY_ROLLOUT_DOWNTIME');
    assert.equal(simulateArchitecture(disruptionSpec('node_unhealthy'), appTopology(3), { purpose: 'submit' }).verdict, 'AC');
    assert.equal(simulateArchitecture(disruptionSpec('deploy_rollout'), appTopology(3), { purpose: 'submit' }).verdict, 'AC');
    assert.throws(
        () => simulateArchitecture(baseSpec({
            publicWaves: [{ id: 'bad-fault', visibility: 'public', durationTicks: 2, rps: 100, fault: { kind: 'meteor_strike' as any } }],
        }), appTopology(1), { purpose: 'submit' }),
        { code: 'INVALID_FAULT_KIND' },
    );

    // 4. tokenCapacityPerSec caps LLM requests even when RPS capacity still has headroom.
    const tokenSpec = baseSpec({
        sla: { maxP95Ms: 220, maxErrorRate: 0.02, hardBudgetUsd: 2600, silverBudgetUsd: 2400, goldBudgetUsd: 2200 },
        publicWaves: [{ id: 'token-wave', visibility: 'public', durationTicks: 5, rps: 250, readRatio: 0.9, aiRatio: 0.9, avgTokensPerReq: 4000 }],
        hiddenWaves: [],
    });
    const tokenTopology = (llmReplicas: number) => JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 2 },
            { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 1 },
            { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: llmReplicas, config: { maxTokensPerReq: 4000, tieredRouting: true } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'vec' },
            { from: 'app', to: 'llm' },
            { from: 'app', to: 'db' },
        ],
    });
    const saturated = simulateArchitecture(tokenSpec, tokenTopology(1), { purpose: 'submit' });
    assert.equal(saturated.verdict, 'WA');
    assert.equal(saturated.reasonCode, 'TOKEN_CAPACITY_SATURATED');
    assert.equal(simulateArchitecture(tokenSpec, tokenTopology(8), { purpose: 'submit' }).verdict, 'AC');
});

test('stars, determinism, run vs submit privacy, and >120 tick downsampling conform strictly to @codenavi/contracts', () => {
    const manyPublicWaves = Array.from({ length: 10 }, (_, i) => ({
        id: `pub-${i + 1}`,
        visibility: 'public' as const,
        durationTicks: 20,
        rps: 400,
        readRatio: 0.9,
    }));
    const spec = baseSpec({
        sla: { maxP95Ms: 150, maxErrorRate: 0.02, hardBudgetUsd: 200, silverBudgetUsd: 160, goldBudgetUsd: 130 },
        publicWaves: manyPublicWaves,
        hiddenWaves: [{ id: 'hid-1-CANARY', title: 'Hidden Wave', visibility: 'hidden', durationTicks: 5, rps: 500, readRatio: 0.9 }],
    });
    const topo = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 2 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
    });
    const s1 = simulateArchitecture(spec, topo, { purpose: 'submit' });
    const s2 = simulateArchitecture(spec, topo, { purpose: 'submit' });
    assert.equal(s1.verdict, 'AC');
    assert.equal(s1.stars, 3);
    assert.equal(s1.crashReport.digest, s2.crashReport.digest);
    assert.equal(contracts.canonicalJson(s1.systemDesignPreview), contracts.canonicalJson(s2.systemDesignPreview));
    assert.equal(s1.systemDesignPreview.timeline!.length, 120);
    assert.equal(s1.systemDesignPreview.waves!.length, 10);
    assert.equal(JSON.stringify(s1.systemDesignPreview).includes('hid-1-CANARY'), false);

    const runRes = simulateArchitecture(spec, topo, { purpose: 'run' });
    assert.equal(runRes.total, 10);
    assert.equal(JSON.stringify(runRes.systemDesignPreview).includes('hid-1-CANARY'), false);
    assert.doesNotThrow(() => contracts.sanitizeSystemDesignPreview(runRes.systemDesignPreview, 'run'));

    const silverSpec = baseSpec({
        sla: { maxP95Ms: 150, maxErrorRate: 0.02, hardBudgetUsd: 150, silverBudgetUsd: 110, goldBudgetUsd: 80 },
        publicWaves: [{ id: 'pub-1', visibility: 'public', durationTicks: 5, rps: 400, readRatio: 0.9 }],
        hiddenWaves: [{ id: 'hid-1', visibility: 'hidden', durationTicks: 5, rps: 500, readRatio: 0.9 }],
    });
    assert.equal(simulateArchitecture(silverSpec, topo, { purpose: 'submit' }).stars, 2);

    const bronzeSpec = baseSpec({
        sla: { maxP95Ms: 150, maxErrorRate: 0.02, hardBudgetUsd: 120, silverBudgetUsd: 90, goldBudgetUsd: 70 },
        publicWaves: [{ id: 'pub-1', visibility: 'public', durationTicks: 5, rps: 400, readRatio: 0.9 }],
        hiddenWaves: [{ id: 'hid-1', visibility: 'hidden', durationTicks: 5, rps: 500, readRatio: 0.9 }],
    });
    assert.equal(simulateArchitecture(bronzeSpec, topo, { purpose: 'submit' }).stars, 1);
});

test('maxTokensPerReq is a context cap: below-average caps crash fatally, larger caps never cheapen cost or throughput', () => {
    const spec = baseSpec({
        sla: { maxP95Ms: 300, maxErrorRate: 0.02, hardBudgetUsd: 5000, silverBudgetUsd: 4000, goldBudgetUsd: 3000 },
        publicWaves: [{
            id: 'cap-wave', visibility: 'public', durationTicks: 4, rps: 60,
            readRatio: 0.9, aiRatio: 0.75, avgTokensPerReq: 4000,
        }],
        hiddenWaves: [],
    });
    const topo = (config: Record<string, unknown>) => JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 1 },
            { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 1, config },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'vec' }, { from: 'app', to: 'llm' }, { from: 'app', to: 'db' }],
    });

    for (const cap of [1, 1200, 3999]) {
        const truncated = simulateArchitecture(spec, topo({ maxTokensPerReq: cap }), { purpose: 'submit' });
        assert.equal(truncated.verdict, 'WA', `cap ${cap} must not yield AC`);
        assert.equal(truncated.reasonCode, 'CONTEXT_BUDGET_TRUNCATED');
        const crash = truncated.crashReport.crashes.find((c) => c.reasonCode === 'CONTEXT_BUDGET_TRUNCATED');
        assert.ok(crash);
        assert.equal(crash.severity, 'fatal');
        assert.equal(crash.nodeId, 'llm');
        assert.equal(crash.metric, cap);
        assert.equal(crash.threshold, 4000);
        assert.match(crash.message, /truncates context below/i);
    }

    const noCap = simulateArchitecture(spec, topo({}), { purpose: 'submit' });
    const atCap = simulateArchitecture(spec, topo({ maxTokensPerReq: 4000 }), { purpose: 'submit' });
    const aboveCap = simulateArchitecture(spec, topo({ maxTokensPerReq: 8000 }), { purpose: 'submit' });
    assert.equal(noCap.verdict, 'AC');
    assert.equal(noCap.stars, 3);
    for (const capped of [atCap, aboveCap]) {
        assert.equal(capped.verdict, 'AC');
        assert.equal(capped.monthlyCostUsd, noCap.monthlyCostUsd);
        assert.equal(capped.inferenceCostUsd, noCap.inferenceCostUsd);
        assert.equal(capped.crashReport.nodeStats.llm.peakRps, noCap.crashReport.nodeStats.llm.peakRps);
        assert.equal(capped.crashReport.crashes.some((c) => c.reasonCode === 'CONTEXT_BUDGET_TRUNCATED'), false);
    }
});

test('semantic cache hit rate combines exact and semantic hits deterministically instead of recursively averaging', () => {
    const spec = baseSpec({
        sla: { maxP95Ms: 300, maxErrorRate: 0.02, hardBudgetUsd: 2000, silverBudgetUsd: 1800, goldBudgetUsd: 1500 },
        publicWaves: [{
            id: 'semantic-wave', visibility: 'public', durationTicks: 3, rps: 120,
            readRatio: 0.9, aiRatio: 0.9, avgTokensPerReq: 1200,
        }],
        hiddenWaves: [],
    });
    const topo = (semanticCache: boolean) => JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            {
                id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1,
                config: { ttlSeconds: 300, singleflightLock: true, semanticCache },
            },
            { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 1 },
            { id: 'llm', type: 'llm_router', tier: 't2_standard', replicas: 1, config: { tieredRouting: true } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'app' }, { from: 'app', to: 'cache' },
            { from: 'app', to: 'vec' }, { from: 'app', to: 'llm' }, { from: 'app', to: 'db' },
        ],
    });

    const first = simulateArchitecture(spec, topo(true), { purpose: 'submit' });
    const second = simulateArchitecture(spec, topo(true), { purpose: 'submit' });
    const exactOnly = simulateArchitecture(spec, topo(false), { purpose: 'submit' });
    assert.equal(first.verdict, 'AC');
    assert.equal(first.stars, 3);
    assert.equal(first.crashReport.digest, second.crashReport.digest);
    assert.equal(
        contracts.canonicalJson(first.systemDesignPreview),
        contracts.canonicalJson(second.systemDesignPreview),
    );
    // Exact hit = 0.86 from t1 redis, semantic hit = 0.52 * aiRatio(0.9) = 0.468.
    const expectedCombined = 1 - (1 - 0.86) * (1 - 0.52 * 0.9);
    assert.equal(first.systemDesignPreview.summary!.cacheHitRate, Math.round(expectedCombined * 1000) / 1000);
    for (const tick of first.systemDesignPreview.timeline!) {
        assert.equal(tick.cacheHitRate, Math.round(expectedCombined * 1000) / 1000);
    }
    assert.notEqual(first.systemDesignPreview.summary!.cacheHitRate, 0.69);
    // Semantic hits still cut 52% of RAG token spend.
    const ratio = first.inferenceCostUsd / exactOnly.inferenceCostUsd;
    assert.ok(Math.abs(ratio - 0.48) < 0.005, `expected ~48% inference cost, got ${ratio}`);
});

test('tieredRouting relieves token saturation that fails without tiered routing', () => {
    const spec = baseSpec({
        sla: { maxP95Ms: 300, maxErrorRate: 0.02, hardBudgetUsd: 5000, silverBudgetUsd: 4000, goldBudgetUsd: 3000 },
        publicWaves: [{
            id: 'tier-wave', visibility: 'public', durationTicks: 4, rps: 100,
            readRatio: 0.9, aiRatio: 0.75, avgTokensPerReq: 4000,
        }],
        hiddenWaves: [],
    });
    const topo = (tieredRouting: boolean) => JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 1 },
            { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 1, config: { tieredRouting } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'vec' }, { from: 'app', to: 'llm' }, { from: 'app', to: 'db' }],
    });

    const frontier = simulateArchitecture(spec, topo(false), { purpose: 'submit' });
    const tiered = simulateArchitecture(spec, topo(true), { purpose: 'submit' });
    assert.equal(frontier.verdict, 'WA');
    assert.equal(frontier.reasonCode, 'TOKEN_CAPACITY_SATURATED');
    assert.equal(frontier.crashReport.crashes.some((c) => c.reasonCode === 'TOKEN_CAPACITY_SATURATED'), true);
    assert.equal(tiered.verdict, 'AC');
    assert.equal(tiered.stars, 3);
    assert.equal(tiered.crashReport.crashes.some((c) => c.reasonCode === 'TOKEN_CAPACITY_SATURATED'), false);
});

test('hidden waves grade verdict without leaking peaks into preview summary, nodeLoad, or bottleneckNodeId', () => {
    const spec = baseSpec({
        sla: { maxP95Ms: 140, maxErrorRate: 0.02, hardBudgetUsd: 1000, goldBudgetUsd: 800 },
        publicWaves: [{ id: 'pub-calm', title: 'Calm Public', visibility: 'public', durationTicks: 4, rps: 300, readRatio: 0.9 }],
        hiddenWaves: [{
            id: 'hid-OVERLOAD-CANARY', title: 'Hidden Overload Canary',
            visibility: 'hidden', durationTicks: 6, rps: 9000, readRatio: 0.9,
        }],
    });
    const topo = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
    });

    const run = simulateArchitecture(spec, topo, { purpose: 'run' });
    const submit = simulateArchitecture(spec, topo, { purpose: 'submit' });
    assert.equal(run.verdict, 'AC');
    assert.equal(submit.verdict, 'WA', 'hidden overload still grades the submission');
    assert.deepEqual(submit.systemDesignPreview.summary, run.systemDesignPreview.summary);
    assert.deepEqual(submit.systemDesignPreview.nodeLoad, run.systemDesignPreview.nodeLoad);
    assert.equal(submit.systemDesignPreview.bottleneckNodeId, run.systemDesignPreview.bottleneckNodeId);
    const previewJson = JSON.stringify(submit.systemDesignPreview);
    assert.equal(previewJson.includes('hid-OVERLOAD-CANARY'), false);
    assert.equal(previewJson.includes('Hidden Overload Canary'), false);
    assert.deepEqual(submit.systemDesignPreview.waves!.map((w) => w.waveId), ['pub-calm']);
});

test('multi-fault capstone wave (token_flood + bot_flood + az_outage + cache_flush) is deterministic', () => {
    const problem = loadProblem('12-autonomous-agent-harness');
    const spec = structuredClone(problem.systemDesign);
    spec.hiddenWaves[0].faultSchedule.push({ kind: 'bot_flood', startTick: 0, endTick: 11 });
    const topo = problem.referenceSolutions.sysdesign_sim;
    const first = simulateArchitecture(spec, topo, { purpose: 'submit' });
    const second = simulateArchitecture(spec, topo, { purpose: 'submit' });
    assert.equal(first.crashReport.digest, second.crashReport.digest);
    assert.equal(contracts.canonicalJson(first.systemDesignPreview), contracts.canonicalJson(second.systemDesignPreview));
    assert.equal(first.verdict, second.verdict);
    assert.equal(first.reasonCode, second.reasonCode);
    assert.ok(first.verdict === 'AC' || first.verdict === 'WA');
    assert.match(first.reasonCode, /^[A-Z][A-Z0-9_]+$/);
    const preview = JSON.stringify(first.systemDesignPreview);
    assert.equal(preview.includes('wave-capstone-chaos'), false);
    assert.equal(preview.includes('Hidden Multi-Fault Apocalypse'), false);
});

test('RAG reference levels stay 3-star AC and omission mutants stay WA with meaningful reason codes', () => {
    const expectedMutantReasons: Record<string, string[]> = {
        '10-rag-support-copilot': ['TOKEN_BUDGET_BLOWOUT', 'VECTOR_INDEX_MISSING', 'LLM_ROUTER_MISSING'],
        '11-prompt-flood-defense': ['TOKEN_BUDGET_BLOWOUT', 'TOKEN_BUDGET_BLOWOUT', 'SLA_ERROR_RATE_EXCEEDED'],
        '12-autonomous-agent-harness': ['CACHE_STAMPEDE_OVERLOAD', 'SPOF_DURING_FAILOVER', 'TOKEN_BUDGET_BLOWOUT'],
    };
    for (const [slug, reasons] of Object.entries(expectedMutantReasons)) {
        const problem = loadProblem(slug);
        const spec = problem.systemDesign;
        const reference = simulateArchitecture(spec, problem.referenceSolutions.sysdesign_sim, { purpose: 'submit' });
        assert.equal(reference.verdict, 'AC', `${slug} reference must AC`);
        assert.equal(reference.stars, 3, `${slug} reference must be 3 stars`);
        assert.equal(reference.reasonCode, 'SLO_AND_BUDGET_MET', `${slug} reference reason`);
        assert.ok(reference.monthlyCostUsd <= spec.sla.goldBudgetUsd, `${slug} reference must stay within Gold`);

        problem.mutantSolutions.sysdesign_sim.forEach((mutant: string, index: number) => {
            const result = simulateArchitecture(spec, mutant, { purpose: 'submit' });
            assert.equal(result.verdict, 'WA', `${slug} mutant ${index} must WA`);
            assert.equal(result.stars, 0, `${slug} mutant ${index} must not earn stars`);
            assert.equal(result.reasonCode, reasons[index], `${slug} mutant ${index} reason`);
            assert.match(result.reasonCode, /^[A-Z][A-Z0-9_]+$/);
        });
    }
});

test('sysdesign-executor self-attests, registers executor, and honors AbortSignal', async () => {
    const att = runStartupAttestation();
    assert.equal(att.passed, true);
    assert.equal(att.version, 'codenavi-sysdesign/3');
    assert.deepEqual(att.checks, {
        referenceAc: true,
        overBudgetWa: true,
        spofWa: true,
        connPoolWa: true,
        replayDigestMatch: true,
        runPrivacyIsolated: true,
        replicaLagBites: true,
        fallbackFailoverSurvives: true,
        tokenCapacityCaps: true,
        nodeUnhealthyWa: true,
        deployRolloutWa: true,
    });
    assert.match(att.runtimeDigest, /^sha256:[0-9a-f]{64}$/);

    const registered: any[] = [];
    let disposed = false;
    const mockService: any = {
        registerExecutor(mode: string, runtimeId: string, executor: any) {
            registered.push({ mode, runtimeId, executor });
            return () => {
                disposed = true;
            };
        },
    };
    const cleanup = await registerSysDesignExecutor(mockService, () => att);
    assert.equal(registered.length, 1);
    assert.equal(registered[0].mode, 'system_design');
    assert.equal(registered[0].runtimeId, 'sysdesign_sim');
    assert.equal(registered[0].executor.verified, true);
    assert.equal(registered[0].executor.cancellationSafe, true);
    assert.equal(registered[0].executor.runtimeDigest, att.runtimeDigest);
    assert.equal(disposed, false);
    await cleanup();
    assert.equal(disposed, true);

    // Default registration attests with the sealed oracle, which must pass 11/11.
    const defaultRegistrations: unknown[] = [];
    const defaultService: any = {
        registerExecutor(...args: unknown[]) {
            defaultRegistrations.push(args);
            return () => {};
        },
    };
    await registerSysDesignExecutor(defaultService);
    assert.equal(defaultRegistrations.length, 1, 'sealed oracle attests and registers the executor');

    const exec = createSysDesignExecutor();
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    await assert.rejects(
        exec({ mode: 'system_design', runtimeId: 'sysdesign_sim', purpose: 'submit', source: '{}', execution: { systemDesign: baseSpec() } }, abortCtrl.signal),
        { code: 'ABORTED' },
    );
});

test('sysdesign executor module and root facade preserve their export surface', () => {
    assert.equal(sysDesignExecutorModule.EXECUTOR_VERSION, 'codenavi-sysdesign/3');
    assert.equal(sysDesignFacade.runStartupAttestation, sysDesignExecutorModule.runStartupAttestation);
    assert.equal(sysDesignFacade.createSysDesignExecutor, sysDesignExecutorModule.createSysDesignExecutor);
    assert.equal(sysDesignFacade.registerSysDesignExecutor, sysDesignExecutorModule.registerSysDesignExecutor);
});

test('sysdesign executor refuses registration when startup attestation throws', async () => {
    const registrations: unknown[] = [];
    const mockService: any = {
        registerExecutor(...args: unknown[]) {
            registrations.push(args);
            return () => {};
        },
    };
    await assert.rejects(
        () => registerSysDesignExecutor(mockService, () => {
            throw new Error('attestation probe failed');
        }),
        /attestation probe failed/,
    );
    assert.equal(registrations.length, 0, 'registerExecutor must not be called when attestation fails');
});

test('same public waves keep public preview fields identical across hidden chaos variants', () => {
    const publicWaves = [{
        id: 'pub-shared',
        title: 'Shared Public',
        visibility: 'public' as const,
        durationTicks: 4,
        rps: 300,
        readRatio: 0.9,
    }];
    const sla = { maxP95Ms: 140, maxErrorRate: 0.02, hardBudgetUsd: 1000, goldBudgetUsd: 800 };
    const topology = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
    });
    const calmSpec = baseSpec({
        sla,
        publicWaves,
        hiddenWaves: [{
            id: 'hid-calm',
            title: 'Hidden Calm',
            visibility: 'hidden',
            durationTicks: 4,
            rps: 150,
            readRatio: 0.9,
        }],
    });
    const chaosSpec = baseSpec({
        sla,
        publicWaves,
        hiddenWaves: [{
            id: 'hid-OVERLOAD-CANARY',
            title: 'Hidden Overload Canary',
            visibility: 'hidden',
            durationTicks: 6,
            rps: 9000,
            readRatio: 0.9,
            fault: { kind: 'az_outage', startTick: 2, endTick: 4 },
        }],
        hiddenFaultSchedules: [{
            kind: 'downstream_slowdown',
            waveId: 'hid-OVERLOAD-CANARY',
            startTick: 0,
            endTick: 5,
        }],
    });

    const calmRun = simulateArchitecture(calmSpec, topology, { purpose: 'run' });
    const chaosRun = simulateArchitecture(chaosSpec, topology, { purpose: 'run' });
    assert.deepEqual(chaosRun, calmRun, 'run purpose must ignore hidden waves and hidden faults entirely');

    const calmSubmit = simulateArchitecture(calmSpec, topology, { purpose: 'submit' });
    const chaosSubmit = simulateArchitecture(chaosSpec, topology, { purpose: 'submit' });
    assert.equal(calmSubmit.verdict, 'AC');
    assert.equal(chaosSubmit.verdict, 'WA', 'hidden chaos still grades the submission');
    assert.notEqual(chaosSubmit.crashReport.digest, calmSubmit.crashReport.digest);
    assert.deepEqual(chaosSubmit.systemDesignPreview.summary, calmSubmit.systemDesignPreview.summary);
    assert.deepEqual(chaosSubmit.systemDesignPreview.nodeLoad, calmSubmit.systemDesignPreview.nodeLoad);
    assert.deepEqual(chaosSubmit.systemDesignPreview.timeline, calmSubmit.systemDesignPreview.timeline);
    assert.equal(chaosSubmit.systemDesignPreview.bottleneckNodeId, calmSubmit.systemDesignPreview.bottleneckNodeId);
    assert.deepEqual(chaosSubmit.systemDesignPreview.waves, calmSubmit.systemDesignPreview.waves);
    const previewJson = JSON.stringify(chaosSubmit.systemDesignPreview);
    assert.equal(previewJson.includes('hid-OVERLOAD-CANARY'), false);
    assert.equal(previewJson.includes('Hidden Overload Canary'), false);
});

test('seeded simulation replay is fully deterministic for the same topology and spec', () => {
    const problem = loadProblem('12-autonomous-agent-harness');
    const spec = structuredClone(problem.systemDesign);
    spec.hiddenWaves[0].faultSchedule.push({ kind: 'bot_flood', startTick: 0, endTick: 11 });
    const topology = problem.referenceSolutions.sysdesign_sim;
    const first = simulateArchitecture(spec, topology, { purpose: 'submit' });
    const second = simulateArchitecture(spec, topology, { purpose: 'submit' });
    assert.deepEqual(second, first);
    assert.equal(second.crashReport.digest, first.crashReport.digest);
    assert.equal(
        contracts.canonicalJson(second.systemDesignPreview),
        contracts.canonicalJson(first.systemDesignPreview),
    );
});

test('extracted simulation primitives preserve cost, fault-window, timeline, and AI pricing semantics', () => {
    assert.equal(computeNodeMonthlyCost({ id: 'app', type: 'app_server', tier: 't1_starter', replicas: 3 }), 90);
    assert.equal(
        computeNodeMonthlyCost({ id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: true } }),
        76,
    );
    assert.equal(
        computeNodeMonthlyCost({ id: 'sdb', type: 'sharded_db', tier: 't1_starter', replicas: 2, config: { shardCount: 3 } }),
        330,
    );
    assert.equal(
        computeNodeMonthlyCost({ id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 1, config: { semanticCache: true } }),
        COMPONENT_CATALOG.redis_cache.tiers.t1_starter.monthlyCostUsd + 45,
    );

    const wave = {
        id: 'wave-a',
        visibility: 'public' as const,
        rps: 100,
        fault: { kind: 'az_outage' as const, startTick: 1, endTick: 2 },
        faultSchedule: [
            { kind: 'cache_flush' as const, startTick: 2, endTick: 2 },
            { kind: 'bot_flood' as const, startTick: 3, endTick: 4 },
        ],
    };
    const globalFaults = [
        { kind: 'downstream_slowdown' as const, waveId: 'wave-a', startTick: 0, endTick: 1 },
        { kind: 'token_flood' as const, waveId: 'other-wave', startTick: 0, endTick: 10 },
        { kind: 'hot_tenant_spike' as const, startTick: 2, endTick: 5 },
    ];
    assert.deepEqual(collectActiveFaults(wave, 'wave-a', 0, globalFaults).map((f) => f.kind), ['downstream_slowdown']);
    assert.deepEqual(
        collectActiveFaults(wave, 'wave-a', 1, globalFaults).map((f) => f.kind),
        ['az_outage', 'downstream_slowdown'],
    );
    assert.deepEqual(
        collectActiveFaults(wave, 'wave-a', 2, globalFaults).map((f) => f.kind),
        ['az_outage', 'cache_flush', 'hot_tenant_spike'],
    );

    assert.equal(resolveWaveId({ rps: 1, id: 'explicit', waveId: 'legacy' }, 0), 'explicit');
    assert.equal(resolveWaveId({ rps: 1, waveId: 'legacy' }, 1), 'legacy');
    assert.equal(resolveWaveId({ rps: 1 }, 2), 'wave-3');

    const ticks = Array.from({ length: 250 }, (_, tick) => ({ tick }));
    assert.deepEqual(downsampleTimeline(ticks.slice(0, 120), 120), ticks.slice(0, 120));
    const down = downsampleTimeline(ticks, 120);
    assert.equal(down.length, 120);
    assert.equal(down[0].tick, 0);
    assert.equal(down[119].tick, ticks[Math.floor(119 * (250 / 120))].tick);
    assert.ok(down.every((entry, index) => index === 0 || entry.tick > down[index - 1].tick));

    assert.equal(resolveRequiredAvgTokens(undefined), 1500);
    assert.equal(resolveRequiredAvgTokens(0), 1500);
    assert.equal(resolveRequiredAvgTokens(4000), 4000);
    assert.equal(resolveEffectiveTokensPerReq(4000, false), 4000);
    assert.equal(resolveEffectiveTokensPerReq(4000, true), 4000 * 0.7);
    assert.equal(resolveLlmPriceUsdPer1M(false), 3.0);
    assert.equal(resolveLlmPriceUsdPer1M(true), 0.95);
    assert.equal(
        computeTickInferenceCostUsd(100, 2000, 3.0),
        (100 * 2000 * 2000 / 1_000_000) * 3.0,
    );
    assert.equal(clamp(5, 0, 1), 1);
});

test('load balancer records incoming demand RPS rather than post-drop RPS and gateway shed counts originStaticLeak', () => {
    const spec = baseSpec({
        sla: { maxP95Ms: 500, maxP99Ms: 1000, maxErrorRate: 0.99, minAvailability: 0.01, hardBudgetUsd: 50000 },
        publicWaves: [{ id: 'w-lb', title: 'Overload', visibility: 'public', durationTicks: 2, rps: 20000, readRatio: 0.5, staticRatio: 0.5 }],
        hiddenWaves: [],
        starterTopology: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'gw', type: 'api_gateway', tier: 't4_enterprise', replicas: 1 },
                { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 1 },
                { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [
                { from: 'ingress', to: 'gw' },
                { from: 'gw', to: 'lb' },
                { from: 'lb', to: 'app' },
                { from: 'app', to: 'db' },
            ],
        },
    });
    const result = simulateArchitecture(spec, spec.starterTopology, { purpose: 'submit' });
    const lbMetric = result.systemDesignPreview.nodeLoad.find((n: any) => n.nodeId === 'lb');
    assert.ok(lbMetric, 'lb node metric must exist');
    assert.ok(lbMetric.peakRps > lbMetric.capacityRps, `LB peakRps (${lbMetric.peakRps}) must reflect incoming demand > capacity (${lbMetric.capacityRps})`);
    assert.ok(lbMetric.droppedRpsTotal > 0, 'LB must record dropped RPS when demand exceeds capacity');

    // Verify gateway shed includes originStaticLeak in legitShare: with 100% static traffic and 0 dynamic traffic,
    // shedding at api_gateway must still count dropped requests against tick errorRate / dropped metrics.
    const staticSpec = baseSpec({
        sla: { maxP95Ms: 500, maxP99Ms: 1000, maxErrorRate: 0.99, minAvailability: 0.01, hardBudgetUsd: 50000 },
        publicWaves: [{ id: 'w-static', title: 'Static Overload', visibility: 'public', durationTicks: 1, rps: 10000, readRatio: 1.0, staticRatio: 1.0 }],
        hiddenWaves: [],
        starterTopology: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'gw', type: 'api_gateway', tier: 't1_starter', replicas: 1 },
                { id: 'app', type: 'app_server', tier: 't4_enterprise', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [
                { from: 'ingress', to: 'gw' },
                { from: 'gw', to: 'app' },
                { from: 'app', to: 'db' },
            ],
        },
    });
    const staticRes = simulateArchitecture(staticSpec, staticSpec.starterTopology, { purpose: 'submit' });
    assert.ok(staticRes.systemDesignPreview.summary.errorRate > 0, `expected gateway static shed to affect errorRate, got ${staticRes.systemDesignPreview.summary.errorRate}`);
});
