import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
    COMPONENT_TYPES,
    simulateArchitecture,
    validateTopologySource,
} from '../../packages/judge-sysdesign/src/index.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const CONTENT_DIR = join(ROOT, 'content', 'problems', 'system-design');

function hardeningSpec(wave: Record<string, unknown>, overrides: Record<string, unknown> = {}): any {
    return {
        version: 1,
        world: 'hardening-test',
        worldTitle: 'Hardening Test',
        scenarioBrief: 'Graph and parity invariants.',
        sla: {
            maxP95Ms: 500,
            maxErrorRate: 0.99,
            hardBudgetUsd: 50000,
            silverBudgetUsd: 40000,
            goldBudgetUsd: 35000,
        },
        allowedComponents: [...COMPONENT_TYPES],
        publicWaves: [wave],
        hiddenWaves: [],
        starterTopology: { nodes: [], edges: [] },
        ...overrides,
    };
}

test('C02 20/20 published sysdesign references stay 3-star AC while no-DB and worker-only attacks are rejected', () => {
    const slugs = readdirSync(CONTENT_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^\d\d-/.test(entry.name))
        .map((entry) => entry.name)
        .filter((slug) => {
            try {
                readFileSync(join(CONTENT_DIR, slug, 'problem.json'));
                return true;
            } catch {
                return false;
            }
        })
        .sort();
    assert.equal(slugs.length, 20);

    const workerOnly = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'worker', type: 'worker_pool', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'worker' }],
    };
    let acceptedNoDb = 0;
    let acceptedWorkerOnly = 0;
    let referencesWithThreeStars = 0;

    for (const slug of slugs) {
        const problem = JSON.parse(readFileSync(join(CONTENT_DIR, slug, 'problem.json'), 'utf8'));
        const spec = problem.systemDesign;
        const reference = problem.referenceSolutions.sysdesign_sim;
        const referenceResult = simulateArchitecture(spec, reference, { purpose: 'submit' });
        if (referenceResult.verdict === 'AC' && referenceResult.stars === 3) {
            referencesWithThreeStars++;
        } else {
            assert.fail(`${slug} reference expected AC 3 stars, got ${referenceResult.verdict}/${referenceResult.stars} ($${referenceResult.monthlyCostUsd}) ${referenceResult.reasonCode}`);
        }

        const topology = JSON.parse(reference);
        const keptIds = new Set(topology.nodes
            .filter((node: any) => node.type !== 'primary_db' && node.type !== 'sharded_db')
            .map((node: any) => node.id));
        const noDbTopology = {
            nodes: topology.nodes.filter((node: any) => keptIds.has(node.id)),
            edges: topology.edges.filter((edge: any) => keptIds.has(edge.from) && keptIds.has(edge.to)),
        };
        const noDbResult = simulateArchitecture(spec, noDbTopology, { purpose: 'submit' });
        if (noDbResult.verdict === 'AC') {
            acceptedNoDb++;
            assert.fail(`${slug} accepted a no-database topology ($${noDbResult.monthlyCostUsd})`);
        }
        assert.equal(noDbResult.verdict, 'CE', `${slug} no-db topology must be CE`);
        assert.equal(noDbResult.reasonCode, 'MISSING_DATA_TIER_PATH', `${slug} no-db reason`);

        const workerResult = simulateArchitecture(spec, workerOnly, { purpose: 'submit' });
        if (workerResult.verdict === 'AC') {
            acceptedWorkerOnly++;
            assert.fail(`${slug} accepted client_ingress -> worker_pool`);
        }
        assert.equal(workerResult.verdict, 'CE', `${slug} worker-only topology must be CE`);
    }

    assert.equal(referencesWithThreeStars, 20);
    assert.equal(acceptedNoDb, 0);
    assert.equal(acceptedWorkerOnly, 0);
});

test('C02 graph invariants enforce durable path, app_server before data tier, and edge layer order', () => {
    const spec = hardeningSpec(
        { id: 'hardening-db', visibility: 'public', durationTicks: 3, rps: 200, readRatio: 0.9 },
        { sla: { maxP95Ms: 500, maxErrorRate: 0.05, hardBudgetUsd: 900, silverBudgetUsd: 700, goldBudgetUsd: 600 } },
    );

    const missingDb = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
        ],
        edges: [{ from: 'ingress', to: 'app' }],
    };
    const missingDbRes = simulateArchitecture(spec, missingDb, { purpose: 'submit' });
    assert.equal(missingDbRes.verdict, 'CE');
    assert.equal(missingDbRes.reasonCode, 'MISSING_DATA_TIER_PATH');

    const workerToDb = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'worker', type: 'worker_pool', tier: 't2_standard', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'worker' }, { from: 'worker', to: 'db' }],
    };
    const workerToDbRes = simulateArchitecture(spec, workerToDb, { purpose: 'submit' });
    assert.equal(workerToDbRes.verdict, 'CE');
    assert.equal(workerToDbRes.reasonCode, 'MISSING_APP_SERVER_PATH');

    const appBypassed = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
            { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'ingress', to: 'db' }],
    };
    const appBypassedRes = simulateArchitecture(spec, appBypassed, { purpose: 'submit' });
    assert.equal(appBypassedRes.verdict, 'CE');
    assert.equal(appBypassedRes.reasonCode, 'MISSING_APP_SERVER_PATH');

    const valid = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
            { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
    };
    assert.notEqual(simulateArchitecture(spec, valid, { purpose: 'submit' }).verdict, 'CE');

    const backwardsEdge = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'lb', type: 'load_balancer', tier: 't2_standard', replicas: 1 },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
            { id: 'cdn', type: 'dns_cdn', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1 },
        ],
        edges: [
            { from: 'ingress', to: 'lb' },
            { from: 'lb', to: 'app' },
            { from: 'app', to: 'cdn' },
            { from: 'app', to: 'db' },
        ],
    };
    const backwardsRes = simulateArchitecture(spec, backwardsEdge, { purpose: 'submit' });
    assert.equal(backwardsRes.verdict, 'CE');
    assert.equal(backwardsRes.reasonCode, 'INVALID_EDGE_ORDER');

    const ingressReadEdge = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
            { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app', kind: 'read' }, { from: 'app', to: 'db' }],
    };
    const ingressReadRes = simulateArchitecture(spec, ingressReadEdge, { purpose: 'submit' });
    assert.equal(ingressReadRes.verdict, 'CE');
    assert.equal(ingressReadRes.reasonCode, 'INVALID_EDGE_ORDER');
});

test('C02 fallback edge only grants hasStandby for a separately-paid standby node', () => {
    const spec = hardeningSpec(
        {
            id: 'hardening-failover',
            visibility: 'public',
            durationTicks: 5,
            rps: 500,
            readRatio: 0.9,
            fault: { kind: 'az_outage', startTick: 1, endTick: 3 },
        },
        { sla: { maxP95Ms: 140, maxErrorRate: 0.02, hardBudgetUsd: 500, silverBudgetUsd: 400, goldBudgetUsd: 350 } },
    );
    const freeFallback = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 5, config: { dbPoolSize: 20 } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: false } },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'db' },
            { from: 'app', to: 'db', kind: 'fallback' },
        ],
    };
    const freeRes = simulateArchitecture(spec, freeFallback, { purpose: 'submit' });
    assert.equal(freeRes.verdict, 'WA');
    assert.equal(freeRes.reasonCode, 'SPOF_DURING_FAILOVER');

    const paidFallback = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 5, config: { dbPoolSize: 20 } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: false } },
            { id: 'db2', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: false } },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'db' },
            { from: 'app', to: 'db2', kind: 'fallback' },
        ],
    };
    const paidRes = simulateArchitecture(spec, paidFallback, { purpose: 'submit' });
    assert.equal(paidRes.verdict, 'AC');
});

test('C02 config caps reject overrides above 0.95/0.95/0.96 without capping t1 to 0.90', () => {
    const spec = hardeningSpec(
        { id: 'hardening-caps', visibility: 'public', durationTicks: 3, rps: 200, readRatio: 0.9, staticRatio: 0.1 },
        { sla: { maxP95Ms: 500, maxErrorRate: 0.05, hardBudgetUsd: 900, silverBudgetUsd: 700, goldBudgetUsd: 600 } },
    );
    const topologyWith = (node: any, edges: any[]) => ({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
            { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
            node,
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }, ...edges],
    });
    const checks: Array<{
        type: string;
        configKey: string;
        edges: any[];
        over: number;
        at: number;
    }> = [
        {
            type: 'dns_cdn',
            configKey: 'staticOffloadRatio',
            edges: [{ from: 'ingress', to: 'cdn' }, { from: 'cdn', to: 'app' }],
            over: 1.0,
            at: 0.95,
        },
        {
            type: 'guardrail_waf',
            configKey: 'botBlockRatio',
            edges: [{ from: 'ingress', to: 'waf' }, { from: 'waf', to: 'app' }],
            over: 1.0,
            at: 0.95,
        },
        {
            type: 'redis_cache',
            configKey: 'cacheHitRatio',
            edges: [{ from: 'app', to: 'cache' }],
            over: 1.0,
            at: 0.96,
        },
    ];
    for (const check of checks) {
        const id = check.type === 'dns_cdn' ? 'cdn' : check.type === 'guardrail_waf' ? 'waf' : 'cache';
        const over = topologyWith(
            { id, type: check.type, tier: 't1_starter', replicas: 1, config: { [check.configKey]: check.over } },
            check.edges,
        );
        const overRes = simulateArchitecture(spec, over, { purpose: 'submit' });
        assert.equal(overRes.verdict, 'CE', `${check.configKey} above cap`);
        assert.equal(overRes.reasonCode, 'INVALID_CONFIG', `${check.configKey} above cap code`);

        const at = topologyWith(
            { id, type: check.type, tier: 't1_starter', replicas: 1, config: { [check.configKey]: check.at } },
            check.edges,
        );
        const atRes = simulateArchitecture(spec, at, { purpose: 'submit' });
        assert.notEqual(atRes.verdict, 'CE', `${check.configKey} at cap ${check.at} must be accepted`);
        assert.notEqual(atRes.reasonCode, 'INVALID_CONFIG');
    }

    const nullConfig = topologyWith({ id: 'app_null', type: 'app_server', tier: 't2_standard', replicas: 2, config: null }, []);
    const nullRes = simulateArchitecture(spec, nullConfig, { purpose: 'submit' });
    assert.equal(nullRes.verdict, 'CE');
    assert.equal(nullRes.reasonCode, 'INVALID_CONFIG');
    assert.throws(
        () => validateTopologySource({ nodes: nullConfig.nodes, edges: nullConfig.edges }, undefined, spec),
        { code: 'INVALID_CONFIG' },
    );
});

test('C25c zero-RPS waves report zero delivered throughput and zero error rate in Go/TS', () => {
    const spec = hardeningSpec(
        { id: 'w-zero', visibility: 'public', durationTicks: 2, rps: 0, readRatio: 0.9 },
        { sla: { maxP95Ms: 500, maxErrorRate: 0.05, hardBudgetUsd: 900, silverBudgetUsd: 700, goldBudgetUsd: 600 } },
    );
    const topo = {
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2 },
            { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
    };
    const res = simulateArchitecture(spec, topo, { purpose: 'submit' });
    const summary = res.systemDesignPreview.summary!;
    assert.equal(summary.throughputRps, 0);
    assert.equal(summary.errorRate, 0);
    assert.equal(summary.droppedRps, 0);
    assert.equal(summary.availability, 1);
    for (const tick of res.systemDesignPreview.timeline || []) {
        assert.equal(tick.deliveredRps, 0);
        assert.equal(tick.errorRate, 0);
    }
});

test('C05 gateway shedding with originStaticLeak and LB pre-drop peakRps match Go parity values', () => {
    const lbSpec = hardeningSpec({ id: 'w-lb', visibility: 'public', durationTicks: 2, rps: 20000, readRatio: 0.5, staticRatio: 0.5 });
    const lbTopo = {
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
    };
    const lbRes = simulateArchitecture(lbSpec, lbTopo, { purpose: 'submit' });
    const lbLoad = lbRes.systemDesignPreview.nodeLoad?.find((node: any) => node.nodeId === 'lb');
    assert.ok(lbLoad, 'lb node load missing');
    assert.equal(lbLoad.peakRps, 20000);
    assert.equal(lbLoad.capacityRps, 6000);
    assert.equal(lbLoad.droppedRpsTotal, 28000);
    assert.equal(lbRes.systemDesignPreview.summary?.errorRate, 0.968);

    const staticSpec = hardeningSpec({ id: 'w-static', visibility: 'public', durationTicks: 1, rps: 10000, readRatio: 1.0, staticRatio: 1.0 });
    const staticTopo = {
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
    };
    const staticRes = simulateArchitecture(staticSpec, staticTopo, { purpose: 'submit' });
    assert.equal(staticRes.systemDesignPreview.summary?.errorRate, 0.93);
    assert.equal(staticRes.crashReport.nodeStats.gw.droppedRpsTotal, 7000);
    assert.equal(staticRes.crashReport.nodeStats.db.peakRps, 3000);
});
