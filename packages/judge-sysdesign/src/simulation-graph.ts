import { computeNodeMonthlyCost, round3 } from './simulation-primitives.ts';
import type {
    ComponentType,
    Topology,
    TopologyNode,
    TierId,
} from './types.ts';

export interface NodeRuntime {
    node: TopologyNode;
    tier: TierId;
    replicas: number;
    monthlyCostUsd: number;
    peakRps: number;
    peakUtilization: number;
    droppedRpsTotal: number;
    peakLatencyMs: number;
    // Public-wave-only peaks for player-facing previews, so hidden waves can grade the
    // submission without leaking their load into summary, nodeLoad, or bottleneckNodeId.
    publicPeakRps: number;
    publicPeakUtilization: number;
    publicDroppedRpsTotal: number;
    publicPeakLatencyMs: number;
}

export interface SimulationGraph {
    topology: Topology;
    nodeMap: Map<string, TopologyNode>;
    adj: Map<string, string[]>;
    reachableIds: Set<string>;
    runtimeMap: Map<string, NodeRuntime>;
    infrastructureCostUsd: number;
    nodesOfType(type: ComponentType): NodeRuntime[];
    hasEdgeBetweenTypes(fromType: ComponentType, toType: ComponentType): boolean;
    isReachableFromType(sourceType: ComponentType, targetType: ComponentType): boolean;
}

export function buildSimulationGraph(topology: Topology): SimulationGraph {
    // Build reachability graph from client_ingress
    const nodeMap = new Map<string, TopologyNode>(topology.nodes.map((n) => [n.id, n]));
    const adj = new Map<string, string[]>();
    for (const n of topology.nodes) adj.set(n.id, []);
    for (const e of topology.edges) adj.get(e.from)!.push(e.to);

    const reachableIds = new Set<string>();
    const bfsQueue = topology.nodes.filter((n) => n.type === 'client_ingress').map((n) => n.id);
    for (const id of bfsQueue) reachableIds.add(id);
    while (bfsQueue.length > 0) {
        const cur = bfsQueue.shift()!;
        for (const nxt of adj.get(cur) ?? []) {
            if (!reachableIds.has(nxt)) {
                reachableIds.add(nxt);
                bfsQueue.push(nxt);
            }
        }
    }

    const runtimeMap = new Map<string, NodeRuntime>();
    let infrastructureCostUsd = 0;
    for (const n of topology.nodes) {
        const cost = computeNodeMonthlyCost(n);
        infrastructureCostUsd += cost;
        runtimeMap.set(n.id, {
            node: n,
            tier: n.tier ?? 't1_starter',
            replicas: n.replicas ?? 1,
            monthlyCostUsd: cost,
            peakRps: 0,
            peakUtilization: 0,
            droppedRpsTotal: 0,
            peakLatencyMs: 0,
            publicPeakRps: 0,
            publicPeakUtilization: 0,
            publicDroppedRpsTotal: 0,
            publicPeakLatencyMs: 0,
        });
    }
    infrastructureCostUsd = round3(infrastructureCostUsd);

    const nodesOfType = (type: ComponentType): NodeRuntime[] =>
        topology.nodes
            .filter((n) => n.type === type && reachableIds.has(n.id))
            .map((n) => runtimeMap.get(n.id)!);

    const hasEdgeBetweenTypes = (fromType: ComponentType, toType: ComponentType): boolean =>
        topology.edges.some((e) => {
            if (!reachableIds.has(e.from) || !reachableIds.has(e.to)) return false;
            return nodeMap.get(e.from)?.type === fromType && nodeMap.get(e.to)?.type === toType;
        });

    const isReachableFromType = (sourceType: ComponentType, targetType: ComponentType): boolean => {
        const starts = topology.nodes.filter((n) => n.type === sourceType && reachableIds.has(n.id)).map((n) => n.id);
        const seen = new Set(starts);
        const q = [...starts];
        while (q.length > 0) {
            const id = q.shift()!;
            if (nodeMap.get(id)?.type === targetType) return true;
            for (const nxt of adj.get(id) ?? []) {
                if (!seen.has(nxt)) {
                    seen.add(nxt);
                    q.push(nxt);
                }
            }
        }
        return false;
    };

    return {
        topology,
        nodeMap,
        adj,
        reachableIds,
        runtimeMap,
        infrastructureCostUsd,
        nodesOfType,
        hasEdgeBetweenTypes,
        isReachableFromType,
    };
}
