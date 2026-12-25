import { createRequire } from 'node:module';
import { COMPONENT_CATALOG, simulateArchitecture } from '@codenavi/sysdesign';
import type { Purpose, SystemDesignSpec } from '@codenavi/sysdesign';
import type { ExecutorRegistryPort } from '../../platform/contracts/ports.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../../../../packages/contracts/index.cjs');

export const EXECUTOR_VERSION = 'codenavi-sysdesign/2';

export interface SysDesignJob {
    mode: string;
    runtimeId: string;
    purpose?: Purpose;
    source: string;
    execution?: {
        systemDesign?: unknown;
        limits?: {
            wallMs?: number;
            maxSourceBytes?: number;
        };
    };
}

export interface SysDesignAttestation {
    passed: true;
    version: string;
    runtimeDigest: `sha256:${string}`;
    evidenceRef: string;
    checks: {
        referenceAc: boolean;
        overBudgetWa: boolean;
        spofWa: boolean;
        connPoolWa: boolean;
        replayDigestMatch: boolean;
        runPrivacyIsolated: boolean;
        replicaLagBites: boolean;
        fallbackFailoverSurvives: boolean;
        tokenCapacityCaps: boolean;
        nodeUnhealthyWa: boolean;
        deployRolloutWa: boolean;
    };
}

function buildAttestationSpec(): SystemDesignSpec {
    return {
        version: 1,
        world: 'self-attestation',
        worldTitle: 'Startup Attestation Probe',
        scenarioBrief: 'Self-attestation baseline verifying deterministic physics and SLA/budget invariants.',
        sla: {
            maxP95Ms: 140,
            maxP99Ms: 260,
            maxErrorRate: 0.01,
            minAvailability: 0.99,
            hardBudgetUsd: 360,
            silverBudgetUsd: 345,
            goldBudgetUsd: 330,
        },
        allowedComponents: [
            'client_ingress',
            'load_balancer',
            'app_server',
            'pgbouncer_pooler',
            'redis_cache',
            'primary_db',
            'read_replica',
            'vector_db',
            'llm_router',
        ],
        publicWaves: [
            {
                id: 'attest-public',
                title: 'Baseline Public Load',
                visibility: 'public',
                durationTicks: 5,
                rps: 1800,
                readRatio: 0.9,
            },
        ],
        hiddenWaves: [
            {
                id: 'attest-hidden-chaos',
                title: 'Hidden AZ Failover',
                visibility: 'hidden',
                durationTicks: 6,
                rps: 2200,
                readRatio: 0.9,
                fault: { kind: 'az_outage', startTick: 2, endTick: 4 },
            },
        ],
        starterTopology: {
            nodes: [
                { id: 'ingress', type: 'client_ingress' },
                { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
                { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
            ],
            edges: [
                { from: 'ingress', to: 'app' },
                { from: 'app', to: 'db' },
            ],
        },
    };
}

export function runStartupAttestation(): SysDesignAttestation {
    const spec = buildAttestationSpec();

    const referenceTopology = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2 },
            {
                id: 'app',
                type: 'app_server',
                tier: 't1_starter',
                replicas: 5,
                config: { dbPoolSize: 20, retryPolicy: 'exponential_backoff' },
            },
            {
                id: 'cache',
                type: 'redis_cache',
                tier: 't1_starter',
                replicas: 2,
                config: { ttlSeconds: 60, singleflightLock: true },
            },
            { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: true } },
        ],
        edges: [
            { from: 'ingress', to: 'lb' },
            { from: 'lb', to: 'app' },
            { from: 'app', to: 'cache' },
            { from: 'app', to: 'pgb' },
            { from: 'pgb', to: 'db' },
        ],
    });

    const overBudgetTopology = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'lb', type: 'load_balancer', tier: 't3_scale', replicas: 2, config: { standbyMultiAz: true } },
            { id: 'app', type: 'app_server', tier: 't3_scale', replicas: 2, config: { dbPoolSize: 20, standbyMultiAz: true } },
            { id: 'cache', type: 'redis_cache', tier: 't2_standard', replicas: 2, config: { ttlSeconds: 60, singleflightLock: true, standbyMultiAz: true } },
            { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't2_standard', replicas: 1, config: { standbyMultiAz: true } },
        ],
        edges: [
            { from: 'ingress', to: 'lb' },
            { from: 'lb', to: 'app' },
            { from: 'app', to: 'cache' },
            { from: 'app', to: 'pgb' },
            { from: 'pgb', to: 'db' },
        ],
    });

    const spofTopology = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: false } },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 2, config: { dbPoolSize: 20, standbyMultiAz: true } },
            { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { ttlSeconds: 60, singleflightLock: true } },
            { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: false } },
        ],
        edges: [
            { from: 'ingress', to: 'lb' },
            { from: 'lb', to: 'app' },
            { from: 'app', to: 'cache' },
            { from: 'app', to: 'pgb' },
            { from: 'pgb', to: 'db' },
        ],
    });

    const connPoolTopology = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'lb', type: 'load_balancer', tier: 't1_starter', replicas: 2, config: { standbyMultiAz: true } },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 4, config: { dbPoolSize: 40, standbyMultiAz: true } },
            { id: 'cache', type: 'redis_cache', tier: 't1_starter', replicas: 2, config: { ttlSeconds: 60, singleflightLock: true } },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: true } },
        ],
        edges: [
            { from: 'ingress', to: 'lb' },
            { from: 'lb', to: 'app' },
            { from: 'app', to: 'cache' },
            { from: 'app', to: 'db' },
        ],
    });

    const ref1 = simulateArchitecture(spec, referenceTopology, { purpose: 'submit' });
    const ref2 = simulateArchitecture(spec, referenceTopology, { purpose: 'submit' });
    const runProbe = simulateArchitecture(spec, referenceTopology, { purpose: 'run' });
    const overBudget = simulateArchitecture(spec, overBudgetTopology, { purpose: 'submit' });
    const spof = simulateArchitecture(spec, spofTopology, { purpose: 'submit' });
    const connPool = simulateArchitecture(spec, connPoolTopology, { purpose: 'submit' });

    const probeSpec = (publicWaves: SystemDesignSpec['publicWaves']): SystemDesignSpec => ({
        ...spec,
        publicWaves,
        hiddenWaves: [],
        faultSchedules: [],
        hiddenFaultSchedules: [],
    });

    const lagSpec = probeSpec([{ id: 'attest-lag', visibility: 'public', durationTicks: 5, rps: 1500, readRatio: 0.9 }]);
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
    const lagProbe = simulateArchitecture(lagSpec, lagTopology(1500), { purpose: 'submit' });

    const failoverSpec = probeSpec([{
        id: 'attest-fallback',
        visibility: 'public',
        durationTicks: 5,
        rps: 600,
        readRatio: 0.9,
        fault: { kind: 'az_outage', startTick: 1, endTick: 3 },
    }]);
    const failoverNodes = [
        { id: 'ingress', type: 'client_ingress' },
        { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 5, config: { dbPoolSize: 20 } },
        { id: 'pgb', type: 'pgbouncer_pooler', tier: 't1_starter', replicas: 1 },
        { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: false } },
        { id: 'db-fallback', type: 'primary_db', tier: 't1_starter', replicas: 1, config: { standbyMultiAz: false } },
    ];
    const failoverEdges = [
        { from: 'ingress', to: 'app' },
        { from: 'app', to: 'pgb' },
        { from: 'pgb', to: 'db' },
        { from: 'app', to: 'db-fallback', kind: 'fallback' },
    ];
    const fallbackTopology = JSON.stringify({ nodes: failoverNodes, edges: failoverEdges });
    const syncTopology = JSON.stringify({
        nodes: failoverNodes,
        edges: failoverEdges.map((edge) => (edge.to === 'db-fallback' ? { ...edge, kind: 'sync' } : edge)),
    });
    const fallbackProbe = simulateArchitecture(failoverSpec, fallbackTopology, { purpose: 'submit' });
    const syncProbe = simulateArchitecture(failoverSpec, syncTopology, { purpose: 'submit' });

    const tokenSpec = probeSpec([{ id: 'attest-token', visibility: 'public', durationTicks: 5, rps: 400, readRatio: 0.9, aiRatio: 0.9, avgTokensPerReq: 4000 }]);
    const tokenTopology = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 2 },
            { id: 'vec', type: 'vector_db', tier: 't1_starter', replicas: 1 },
            { id: 'llm', type: 'llm_router', tier: 't1_starter', replicas: 1, config: { maxTokensPerReq: 4000, tieredRouting: true } },
        ],
        edges: [
            { from: 'ingress', to: 'app' },
            { from: 'app', to: 'vec' },
            { from: 'app', to: 'llm' },
        ],
    });
    const tokenProbe = simulateArchitecture(tokenSpec, tokenTopology, { purpose: 'submit' });

    const disruptionTopology = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't2_standard', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }],
    });
    const unhealthyProbe = simulateArchitecture(probeSpec([{
        id: 'attest-unhealthy',
        visibility: 'public',
        durationTicks: 4,
        rps: 800,
        readRatio: 0.9,
        fault: { kind: 'node_unhealthy', targetType: 'app_server', startTick: 1, endTick: 2 },
    }]), disruptionTopology, { purpose: 'submit' });
    const rolloutProbe = simulateArchitecture(probeSpec([{
        id: 'attest-rollout',
        visibility: 'public',
        durationTicks: 4,
        rps: 800,
        readRatio: 0.9,
        fault: { kind: 'deploy_rollout', targetType: 'app_server', startTick: 1, endTick: 2 },
    }]), disruptionTopology, { purpose: 'submit' });

    const checks = {
        referenceAc: ref1.verdict === 'AC' && ref1.stars >= 1,
        overBudgetWa: overBudget.verdict === 'WA' && overBudget.reasonCode === 'BUDGET_EXCEEDED',
        spofWa: spof.verdict === 'WA' && spof.reasonCode === 'SPOF_DURING_FAILOVER',
        connPoolWa: connPool.verdict === 'WA' && connPool.reasonCode === 'CONN_POOL_EXHAUSTED',
        replayDigestMatch:
            ref1.crashReport.digest === ref2.crashReport.digest &&
            contracts.canonicalJson(ref1.systemDesignPreview) === contracts.canonicalJson(ref2.systemDesignPreview),
        runPrivacyIsolated:
            !JSON.stringify(runProbe.systemDesignPreview).includes('attest-hidden-chaos') &&
            (runProbe.systemDesignPreview.waves?.length ?? 0) === 1 &&
            runProbe.total === 1,
        replicaLagBites:
            lagProbe.crashReport.digest !== lagFree.crashReport.digest &&
            lagProbe.crashReport.crashes.some((crash) => crash.reasonCode === 'REPLICA_LAG_STALE_READS'),
        fallbackFailoverSurvives:
            fallbackProbe.verdict === 'AC' &&
            syncProbe.verdict === 'WA' &&
            syncProbe.reasonCode === 'SPOF_DURING_FAILOVER',
        tokenCapacityCaps:
            tokenProbe.verdict === 'WA' && tokenProbe.reasonCode === 'TOKEN_CAPACITY_SATURATED',
        nodeUnhealthyWa:
            unhealthyProbe.verdict === 'WA' && unhealthyProbe.reasonCode === 'NODE_UNHEALTHY_OUTAGE',
        deployRolloutWa:
            rolloutProbe.verdict === 'WA' && rolloutProbe.reasonCode === 'DEPLOY_ROLLOUT_DOWNTIME',
    };

    if (!Object.values(checks).every(Boolean)) {
        throw new Error(`System design startup self-attestation failed: ${JSON.stringify(checks)}`);
    }

    const digestHex = contracts.sha256({
        version: EXECUTOR_VERSION,
        catalog: COMPONENT_CATALOG,
        replayDigest: ref1.crashReport.digest,
        checks,
    });

    return {
        passed: true,
        version: EXECUTOR_VERSION,
        runtimeDigest: `sha256:${digestHex}`,
        evidenceRef: `sysdesign:self-attestation:${digestHex.slice(0, 16)}`,
        checks,
    };
}

export function createSysDesignExecutor() {
    return async (job: SysDesignJob, signal: AbortSignal) => {
        if (signal.aborted) {
            const err = new Error('Simulation aborted before start');
            (err as any).code = 'ABORTED';
            throw err;
        }
        if (job?.mode !== 'system_design' || job?.runtimeId !== 'sysdesign_sim') {
            return {
                verdict: 'SE',
                reasonCode: 'INVALID_RUNTIME_MODE',
                timeMs: 0,
                memoryKiB: 0,
                passed: 0,
                total: 0,
            };
        }
        const purpose: Purpose = job.purpose === 'run' || job.purpose === 'validate' ? job.purpose : 'submit';
        const maxBytes = job.execution?.limits?.maxSourceBytes ?? 131072;
        if (typeof job.source !== 'string' || Buffer.byteLength(job.source, 'utf8') > maxBytes) {
            return {
                verdict: 'CE',
                reasonCode: 'SOURCE_LIMIT',
                timeMs: 0,
                memoryKiB: 0,
                passed: 0,
                total: 0,
            };
        }

        const result = simulateArchitecture(job.execution?.systemDesign, job.source, { purpose });
        if (signal.aborted) {
            const err = new Error('Simulation aborted');
            (err as any).code = 'ABORTED';
            throw err;
        }

        const sanitizedPreview = contracts.sanitizeSystemDesignPreview(result.systemDesignPreview, purpose);

        return {
            verdict: result.verdict,
            reasonCode: result.reasonCode,
            timeMs: result.timeMs,
            memoryKiB: result.memoryKiB,
            passed: result.passed,
            total: result.total,
            ...(result.verdict === 'AC' ? { stars: result.stars, monthlyCostUsd: result.monthlyCostUsd } : {}),
            systemDesignPreview: sanitizedPreview,
        };
    };
}

export async function registerSysDesignExecutor(service: ExecutorRegistryPort): Promise<() => Promise<void>> {
    const attestation = runStartupAttestation();
    const execute = createSysDesignExecutor();
    return await service.registerExecutor('system_design', 'sysdesign_sim', {
        execute,
        version: attestation.version,
        runtimeDigest: attestation.runtimeDigest,
        verified: true,
        cancellationSafe: true,
        evidenceRef: attestation.evidenceRef,
    });
}
