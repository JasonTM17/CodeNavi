import { addCrash } from './simulation-state.ts';
import type { NodeRuntime } from './simulation-graph.ts';
import type { ComponentType, CrashDiagnostic, FaultInjection } from './types.ts';

export interface HazardTickContext {
    tick: number;
    waveId: string;
    crashes: CrashDiagnostic[];
    fallbackTargetIds: ReadonlySet<string>;
    azFaultActive: boolean;
    disruptionActive: boolean;
    disruptionFaults: readonly FaultInjection[];
}

export function azFactorFor(ctx: HazardTickContext, nodes: NodeRuntime[], isPrimaryDb = false): number {
    if (!ctx.azFaultActive || nodes.length === 0) return 1.0;
    const hasFallbackTarget = nodes.some((n) => ctx.fallbackTargetIds.has(n.node.id));
    if (isPrimaryDb) {
        const hasStandby = hasFallbackTarget || nodes.some((n) => n.node.config?.standbyMultiAz || n.replicas >= 2);
        if (!hasStandby) {
            addCrash(ctx.crashes, {
                reasonCode: 'SPOF_DURING_FAILOVER',
                severity: 'fatal',
                tick: ctx.tick,
                waveId: ctx.waveId,
                nodeId: nodes[0].node.id,
                message: `${nodes[0].node.type} lacks standbyMultiAz or replicas >= 2 during failover`,
            });
            return 0;
        }
        return 0.88;
    }
    const totalReplicas = nodes.reduce((acc, n) => acc + n.replicas, 0);
    const hasStandby = hasFallbackTarget || nodes.some((n) => n.node.config?.standbyMultiAz);
    if (totalReplicas < 2 && !hasStandby) {
        addCrash(ctx.crashes, {
            reasonCode: 'SPOF_DURING_FAILOVER',
            severity: 'fatal',
            tick: ctx.tick,
            waveId: ctx.waveId,
            nodeId: nodes[0].node.id,
            message: `${nodes[0].node.type} has single replica without standbyMultiAz during AZ outage`,
        });
        return 0;
    }
    return hasStandby ? 0.85 : Math.max(0.5, (totalReplicas - 1) / totalReplicas);
}

// Hard health failure / planned rolling drain removes one replica of the targeted
// component type for the tick. Redundant fleets degrade proportionally; single-replica
// fleets fail with a distinct reason code so health-checks and rolling deploys are graded.
export function disruptionFactorFor(ctx: HazardTickContext, nodes: NodeRuntime[], type: ComponentType): number {
    if (!ctx.disruptionActive || nodes.length === 0) return 1.0;
    const matches = (fault: FaultInjection, kind: FaultInjection['kind']) =>
        fault.kind === kind && (fault.targetType ?? 'app_server') === type;
    const unhealthy = ctx.disruptionFaults.some((fault) => matches(fault, 'node_unhealthy'));
    const rollout = ctx.disruptionFaults.some((fault) => matches(fault, 'deploy_rollout'));
    if (!unhealthy && !rollout) return 1.0;
    const totalReplicas = nodes.reduce((acc, n) => acc + n.replicas, 0);
    if (totalReplicas <= 1) {
        const reasonCode = unhealthy ? 'NODE_UNHEALTHY_OUTAGE' : 'DEPLOY_ROLLOUT_DOWNTIME';
        addCrash(ctx.crashes, {
            reasonCode,
            severity: 'fatal',
            tick: ctx.tick,
            waveId: ctx.waveId,
            nodeId: nodes[0].node.id,
            message: unhealthy
                ? `${type} has one replica and went unhealthy without a surviving peer`
                : `${type} has one replica, so a rolling deployment drains all capacity`,
            metric: totalReplicas,
            threshold: 2,
        });
        return 0;
    }
    return (totalReplicas - 1) / totalReplicas;
}
