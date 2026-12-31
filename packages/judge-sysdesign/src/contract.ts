import { COMPONENT_CATALOG, COMPONENT_TYPES, TIERS } from './catalog.ts';
import { FAULT_KINDS } from './types.ts';
import type {
    ComponentType,
    EdgeKind,
    FaultInjection,
    NodeConfig,
    RetryPolicy,
    ShardKeyQuality,
    SystemDesignSpec,
    TierId,
    Topology,
    TopologyEdge,
    TopologyNode,
    TrafficWave,
} from './types.ts';

export const MAX_TOPOLOGY_NODES = 40;
export const MAX_TOPOLOGY_EDGES = 80;
export const MAX_NODE_REPLICAS = 100;
export const MAX_REPLICA_LAG_MS = 10000;

const IDENT_PATTERN = /^[a-zA-Z0-9_.-]{1,64}$/;
const RETRY_POLICIES: readonly RetryPolicy[] = ['none', 'exponential_backoff', 'immediate'];
const SHARD_QUALITIES: readonly ShardKeyQuality[] = ['balanced', 'poor_hot_key'];
const EDGE_KINDS: readonly EdgeKind[] = ['sync', 'async', 'read', 'write', 'static', 'fallback'];

export class SysDesignValidationError extends Error {
    readonly code: string;
    readonly field: string;

    constructor(code: string, field: string, message?: string) {
        super(message ?? `${code}: ${field}`);
        this.name = 'SysDesignValidationError';
        this.code = code;
        this.field = field;
    }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return (
        value !== null
        && typeof value === 'object'
        && !Array.isArray(value)
        && [Object.prototype, null].includes(Object.getPrototypeOf(value))
    );
}

function assertFiniteRange(value: unknown, field: string, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new SysDesignValidationError('INVALID_CONFIG', field, `Expected finite number in [${min}, ${max}] at ${field}`);
    }
    return value;
}

function assertBoolean(value: unknown, field: string): boolean {
    if (typeof value !== 'boolean') {
        throw new SysDesignValidationError('INVALID_CONFIG', field, `Expected boolean at ${field}`);
    }
    return value;
}

function normalizeNodeConfig(raw: unknown, nodeField: string): NodeConfig {
    if (raw === undefined) return {};
    if (!isPlainObject(raw)) {
        throw new SysDesignValidationError('INVALID_CONFIG', `${nodeField}.config`);
    }
    const allowedKeys = new Set([
        'rateLimitRps',
        'botBlockRatio',
        'staticOffloadRatio',
        'ttlSeconds',
        'singleflightLock',
        'dbPoolSize',
        'retryPolicy',
        'circuitBreaker',
        'standbyMultiAz',
        'shardCount',
        'shardKeyQuality',
        'semanticCache',
        'tieredRouting',
        'maxTokensPerReq',
        'queueMaxDepth',
        'batchSize',
        'readReplicaRatio',
        'replicaLagMs',
        'cacheHitRatio',
    ]);
    for (const key of Object.keys(raw)) {
        if (!allowedKeys.has(key)) {
            throw new SysDesignValidationError('INVALID_CONFIG', `${nodeField}.config.${key}`, `Unknown config key ${key}`);
        }
    }
    const out: NodeConfig = {};
    if (raw.rateLimitRps !== undefined) out.rateLimitRps = assertFiniteRange(raw.rateLimitRps, `${nodeField}.config.rateLimitRps`, 0, 1e8);
    if (raw.botBlockRatio !== undefined) out.botBlockRatio = assertFiniteRange(raw.botBlockRatio, `${nodeField}.config.botBlockRatio`, 0, 0.95);
    if (raw.staticOffloadRatio !== undefined) out.staticOffloadRatio = assertFiniteRange(raw.staticOffloadRatio, `${nodeField}.config.staticOffloadRatio`, 0, 0.95);
    if (raw.ttlSeconds !== undefined) out.ttlSeconds = assertFiniteRange(raw.ttlSeconds, `${nodeField}.config.ttlSeconds`, 0, 86400 * 30);
    if (raw.singleflightLock !== undefined) out.singleflightLock = assertBoolean(raw.singleflightLock, `${nodeField}.config.singleflightLock`);
    if (raw.dbPoolSize !== undefined) out.dbPoolSize = assertFiniteRange(raw.dbPoolSize, `${nodeField}.config.dbPoolSize`, 1, 10000);
    if (raw.retryPolicy !== undefined) {
        if (typeof raw.retryPolicy !== 'string' || !RETRY_POLICIES.includes(raw.retryPolicy as RetryPolicy)) {
            throw new SysDesignValidationError('INVALID_CONFIG', `${nodeField}.config.retryPolicy`);
        }
        out.retryPolicy = raw.retryPolicy as RetryPolicy;
    }
    if (raw.circuitBreaker !== undefined) out.circuitBreaker = assertBoolean(raw.circuitBreaker, `${nodeField}.config.circuitBreaker`);
    if (raw.standbyMultiAz !== undefined) out.standbyMultiAz = assertBoolean(raw.standbyMultiAz, `${nodeField}.config.standbyMultiAz`);
    if (raw.shardCount !== undefined) {
        const sc = assertFiniteRange(raw.shardCount, `${nodeField}.config.shardCount`, 1, 128);
        if (!Number.isSafeInteger(sc)) throw new SysDesignValidationError('INVALID_CONFIG', `${nodeField}.config.shardCount`);
        out.shardCount = sc;
    }
    if (raw.shardKeyQuality !== undefined) {
        if (typeof raw.shardKeyQuality !== 'string' || !SHARD_QUALITIES.includes(raw.shardKeyQuality as ShardKeyQuality)) {
            throw new SysDesignValidationError('INVALID_CONFIG', `${nodeField}.config.shardKeyQuality`);
        }
        out.shardKeyQuality = raw.shardKeyQuality as ShardKeyQuality;
    }
    if (raw.semanticCache !== undefined) out.semanticCache = assertBoolean(raw.semanticCache, `${nodeField}.config.semanticCache`);
    if (raw.tieredRouting !== undefined) out.tieredRouting = assertBoolean(raw.tieredRouting, `${nodeField}.config.tieredRouting`);
    if (raw.maxTokensPerReq !== undefined) out.maxTokensPerReq = assertFiniteRange(raw.maxTokensPerReq, `${nodeField}.config.maxTokensPerReq`, 1, 1000000);
    if (raw.queueMaxDepth !== undefined) out.queueMaxDepth = assertFiniteRange(raw.queueMaxDepth, `${nodeField}.config.queueMaxDepth`, 1, 1e9);
    if (raw.batchSize !== undefined) out.batchSize = assertFiniteRange(raw.batchSize, `${nodeField}.config.batchSize`, 1, 10000);
    if (raw.readReplicaRatio !== undefined) out.readReplicaRatio = assertFiniteRange(raw.readReplicaRatio, `${nodeField}.config.readReplicaRatio`, 0, 1);
    if (raw.replicaLagMs !== undefined) out.replicaLagMs = assertFiniteRange(raw.replicaLagMs, `${nodeField}.config.replicaLagMs`, 0, MAX_REPLICA_LAG_MS);
    if (raw.cacheHitRatio !== undefined) out.cacheHitRatio = assertFiniteRange(raw.cacheHitRatio, `${nodeField}.config.cacheHitRatio`, 0, 0.96);
    return out;
}

function validateWave(wave: unknown, field: string): TrafficWave {
    if (!isPlainObject(wave)) {
        throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_WAVES', field);
    }
    const faultFields: Array<[string, unknown]> = [];
    if (wave.fault !== undefined) faultFields.push([`${field}.fault`, wave.fault]);
    if (wave.faultSchedule !== undefined) {
        if (Array.isArray(wave.faultSchedule)) {
            wave.faultSchedule.forEach((entry, index) => faultFields.push([`${field}.faultSchedule[${index}]`, entry]));
        } else {
            faultFields.push([`${field}.faultSchedule`, wave.faultSchedule]);
        }
    }
    for (const [faultField, fault] of faultFields) {
        if (!isPlainObject(fault) || typeof fault.kind !== 'string' || !FAULT_KINDS.includes(fault.kind as FaultInjection['kind'])) {
            throw new SysDesignValidationError('INVALID_FAULT_KIND', `${faultField}.kind`, `Unknown fault kind at ${faultField}.kind`);
        }
        if (fault.targetType !== undefined && (typeof fault.targetType !== 'string' || !Object.hasOwn(COMPONENT_CATALOG, fault.targetType))) {
            throw new SysDesignValidationError('INVALID_FAULT_TARGET', `${faultField}.targetType`);
        }
    }
    return wave as unknown as TrafficWave;
}

export function extractAllowedComponentTypes(
    allowedComponents?: SystemDesignSpec['allowedComponents'],
): Set<ComponentType> {
    if (!allowedComponents || !allowedComponents.length) {
        return new Set<ComponentType>(COMPONENT_TYPES);
    }
    const set = new Set<ComponentType>();
    for (const entry of allowedComponents) {
        const type = typeof entry === 'string'
            ? entry
            : (entry?.type ?? entry?.kind ?? entry?.id);
        if (typeof type === 'string' && Object.hasOwn(COMPONENT_CATALOG, type)) {
            set.add(type as ComponentType);
        }
    }
    return set;
}

export function validateSystemDesignSpec(raw: unknown): SystemDesignSpec {
    if (!isPlainObject(raw)) {
        throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_SPEC', 'systemDesign');
    }
    const allowedKeys = new Set([
        'version', 'world', 'worldTitle', 'scenarioBrief', 'sla', 'allowedComponents',
        'publicWaves', 'hiddenWaves', 'starterTopology', 'hiddenFaultSchedules', 'faultSchedules',
    ]);
    for (const key of Object.keys(raw)) {
        if (!allowedKeys.has(key)) {
            throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_SPEC', `systemDesign.${key}`);
        }
    }
    if (raw.version !== 1) throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_VERSION', 'systemDesign.version');
    if (typeof raw.world !== 'string' || !raw.world.length) throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_SPEC', 'systemDesign.world');
    if (typeof raw.worldTitle !== 'string' || !raw.worldTitle.length) throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_SPEC', 'systemDesign.worldTitle');
    if (typeof raw.scenarioBrief !== 'string' || !raw.scenarioBrief.length) throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_SPEC', 'systemDesign.scenarioBrief');
    if (!isPlainObject(raw.sla)) throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_SLA', 'systemDesign.sla');

    const sla = raw.sla as Record<string, unknown>;
    assertFiniteRange(sla.maxP95Ms, 'systemDesign.sla.maxP95Ms', 1, 1e6);
    assertFiniteRange(sla.maxErrorRate, 'systemDesign.sla.maxErrorRate', 0, 1);
    const hardBudget = sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd;
    if (hardBudget !== undefined) {
        assertFiniteRange(hardBudget, 'systemDesign.sla.hardBudgetUsd', 0, 1e9);
    }
    if (!Array.isArray(raw.allowedComponents) || !raw.allowedComponents.length || raw.allowedComponents.length > 64) {
        throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_COMPONENTS', 'systemDesign.allowedComponents');
    }
    if (!Array.isArray(raw.publicWaves) || !raw.publicWaves.length || raw.publicWaves.length > 20) {
        throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_WAVES', 'systemDesign.publicWaves');
    }
    if (raw.hiddenWaves !== undefined && (!Array.isArray(raw.hiddenWaves) || raw.hiddenWaves.length > 50)) {
        throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_WAVES', 'systemDesign.hiddenWaves');
    }
    if (!isPlainObject(raw.starterTopology)) {
        throw new SysDesignValidationError('INVALID_SYSTEM_DESIGN_TOPOLOGY', 'systemDesign.starterTopology');
    }
    (raw.publicWaves as unknown[]).forEach((wave, index) => validateWave(wave, `systemDesign.publicWaves[${index}]`));
    if (Array.isArray(raw.hiddenWaves)) {
        raw.hiddenWaves.forEach((wave, index) => validateWave(wave, `systemDesign.hiddenWaves[${index}]`));
    }
    for (const key of ['faultSchedules', 'hiddenFaultSchedules'] as const) {
        if (raw[key] === undefined) continue;
        if (!Array.isArray(raw[key]) || (raw[key] as unknown[]).length > 100) {
            throw new SysDesignValidationError('INVALID_FAULT_SCHEDULES', `systemDesign.${key}`);
        }
        (raw[key] as unknown[]).forEach((fault, index) => {
            if (!isPlainObject(fault) || typeof fault.kind !== 'string' || !FAULT_KINDS.includes(fault.kind as FaultInjection['kind'])) {
                throw new SysDesignValidationError('INVALID_FAULT_KIND', `systemDesign.${key}[${index}].kind`);
            }
            if (fault.targetType !== undefined && (typeof fault.targetType !== 'string' || !Object.hasOwn(COMPONENT_CATALOG, fault.targetType))) {
                throw new SysDesignValidationError('INVALID_FAULT_TARGET', `systemDesign.${key}[${index}].targetType`);
            }
        });
    }
    return raw as unknown as SystemDesignSpec;
}

function componentLayer(type: ComponentType): number {
    if (type === 'client_ingress') return 0;
    if (type === 'dns_cdn' || type === 'guardrail_waf' || type === 'api_gateway' || type === 'load_balancer') return 1;
    if (type === 'app_server' || type === 'worker_pool' || type === 'message_queue' || type === 'llm_router') return 2;
    return 3;
}

function clampRatio(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function waveEffectiveReadRatio(wave: TrafficWave): number {
    if (wave.readRatio !== undefined) return clampRatio(Number(wave.readRatio), 0, 1);
    if (wave.writeRatio !== undefined) return clampRatio(1 - Number(wave.writeRatio), 0, 1);
    return 0.85;
}

function specRequiresDurableStorage(spec: SystemDesignSpec): boolean {
    const waves = [...(spec.publicWaves ?? []), ...(spec.hiddenWaves ?? [])];
    return waves.some((wave) => {
        if (!wave) return false;
        const readRatio = waveEffectiveReadRatio(wave);
        const writeRatio = 1 - readRatio;
        return readRatio + writeRatio > 0;
    });
}

function specHasSynchronousHttpTraffic(spec: SystemDesignSpec): boolean {
    const waves = [...(spec.publicWaves ?? []), ...(spec.hiddenWaves ?? [])];
    return waves.some((wave) => {
        if (!wave || !(Number(wave.rps) > 0)) return false;
        const staticRatio = clampRatio(Number(wave.staticRatio ?? 0), 0, 0.95);
        return 1 - staticRatio > 0;
    });
}

function reachesTargetTypeFromStarts(
    starts: string[],
    adj: Map<string, string[]>,
    nodeById: Map<string, TopologyNode>,
    targets: readonly ComponentType[],
): boolean {
    const targetSet = new Set<string>(targets);
    const seen = new Set<string>();
    const queue: string[] = [];
    for (const id of starts) {
        if (!seen.has(id)) {
            seen.add(id);
            queue.push(id);
        }
    }
    while (queue.length > 0) {
        const id = queue.shift()!;
        if (targetSet.has(nodeById.get(id)!.type)) return true;
        for (const next of adj.get(id) ?? []) {
            if (!seen.has(next)) {
                seen.add(next);
                queue.push(next);
            }
        }
    }
    return false;
}

export function validateTopologySource(
    sourceJson: string | Topology,
    allowedComponents?: SystemDesignSpec['allowedComponents'],
    spec?: SystemDesignSpec,
): Topology {
    let parsed: unknown;
    if (typeof sourceJson === 'string') {
        if (!sourceJson.trim() || Buffer.byteLength(sourceJson, 'utf8') > 262144) {
            throw new SysDesignValidationError('INVALID_TOPOLOGY_JSON', 'source', 'Topology JSON must be non-empty and <= 256 KiB');
        }
        try {
            parsed = JSON.parse(sourceJson);
        } catch {
            throw new SysDesignValidationError('INVALID_TOPOLOGY_JSON', 'source', 'Malformed topology JSON');
        }
    } else {
        parsed = sourceJson;
    }

    if (!isPlainObject(parsed)) {
        throw new SysDesignValidationError('INVALID_TOPOLOGY_JSON', 'topology', 'Topology must be a JSON object');
    }
    for (const key of Object.keys(parsed)) {
        if (key !== 'nodes' && key !== 'edges') {
            throw new SysDesignValidationError('INVALID_TOPOLOGY_SCHEMA', `topology.${key}`, `Unexpected topology key ${key}`);
        }
    }
    if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
        throw new SysDesignValidationError('INVALID_TOPOLOGY_SCHEMA', 'topology', 'Topology requires nodes and edges arrays');
    }
    if (parsed.nodes.length < 1 || parsed.nodes.length > MAX_TOPOLOGY_NODES) {
        throw new SysDesignValidationError('NODE_LIMIT_EXCEEDED', 'topology.nodes', `Node count must be between 1 and ${MAX_TOPOLOGY_NODES}`);
    }
    if (parsed.edges.length > MAX_TOPOLOGY_EDGES) {
        throw new SysDesignValidationError('EDGE_LIMIT_EXCEEDED', 'topology.edges', `Edge count must be <= ${MAX_TOPOLOGY_EDGES}`);
    }

    const allowed = extractAllowedComponentTypes(allowedComponents);
    const nodeIds = new Set<string>();
    const nodes: TopologyNode[] = [];

    for (let i = 0; i < parsed.nodes.length; i++) {
        const rawNode = parsed.nodes[i];
        const nf = `topology.nodes[${i}]`;
        if (!isPlainObject(rawNode)) {
            throw new SysDesignValidationError('INVALID_NODE', nf);
        }
        for (const key of Object.keys(rawNode)) {
            if (!['id', 'type', 'tier', 'replicas', 'config'].includes(key)) {
                throw new SysDesignValidationError('INVALID_NODE', `${nf}.${key}`);
            }
        }
        if (typeof rawNode.id !== 'string' || !IDENT_PATTERN.test(rawNode.id)) {
            throw new SysDesignValidationError('INVALID_NODE_ID', `${nf}.id`);
        }
        if (nodeIds.has(rawNode.id)) {
            throw new SysDesignValidationError('DUPLICATE_NODE_ID', `${nf}.id`);
        }
        nodeIds.add(rawNode.id);

        if (typeof rawNode.type !== 'string' || !Object.hasOwn(COMPONENT_CATALOG, rawNode.type)) {
            throw new SysDesignValidationError('UNKNOWN_COMPONENT', `${nf}.type`);
        }
        const type = rawNode.type as ComponentType;
        if (!allowed.has(type)) {
            throw new SysDesignValidationError('DISALLOWED_COMPONENT', `${nf}.type`, `Component ${type} is not allowed in this scenario`);
        }

        const tier: TierId = rawNode.tier === undefined ? 't1_starter' : (rawNode.tier as TierId);
        if (!TIERS.includes(tier)) {
            throw new SysDesignValidationError('INVALID_TIER', `${nf}.tier`);
        }

        const replicas = rawNode.replicas === undefined ? 1 : rawNode.replicas;
        if (typeof replicas !== 'number' || !Number.isSafeInteger(replicas) || replicas < 1 || replicas > MAX_NODE_REPLICAS) {
            throw new SysDesignValidationError('INVALID_REPLICAS', `${nf}.replicas`);
        }

        const config = normalizeNodeConfig(rawNode.config, nf);
        nodes.push({ id: rawNode.id, type, tier, replicas, config });
    }

    const edgeKeys = new Set<string>();
    const edges: TopologyEdge[] = [];
    const adj = new Map<string, string[]>();
    const indegree = new Map<string, number>();
    for (const n of nodes) {
        adj.set(n.id, []);
        indegree.set(n.id, 0);
    }

    for (let i = 0; i < parsed.edges.length; i++) {
        const rawEdge = parsed.edges[i];
        const ef = `topology.edges[${i}]`;
        if (!isPlainObject(rawEdge)) {
            throw new SysDesignValidationError('INVALID_EDGE', ef);
        }
        for (const key of Object.keys(rawEdge)) {
            if (!['from', 'to', 'kind', 'weight'].includes(key)) {
                throw new SysDesignValidationError('INVALID_EDGE', `${ef}.${key}`);
            }
        }
        if (typeof rawEdge.from !== 'string' || !nodeIds.has(rawEdge.from)) {
            throw new SysDesignValidationError('INVALID_EDGE_ENDPOINT', `${ef}.from`);
        }
        if (typeof rawEdge.to !== 'string' || !nodeIds.has(rawEdge.to)) {
            throw new SysDesignValidationError('INVALID_EDGE_ENDPOINT', `${ef}.to`);
        }
        if (rawEdge.from === rawEdge.to) {
            throw new SysDesignValidationError('SELF_LOOP_FORBIDDEN', ef);
        }
        const kind: EdgeKind = rawEdge.kind === undefined ? 'sync' : (rawEdge.kind as EdgeKind);
        if (!EDGE_KINDS.includes(kind)) {
            throw new SysDesignValidationError('INVALID_EDGE_KIND', `${ef}.kind`);
        }
        let weight: number | undefined;
        if (rawEdge.weight !== undefined) {
            weight = assertFiniteRange(rawEdge.weight, `${ef}.weight`, 0.01, 100);
        }
        const edgeSig = `${rawEdge.from}->${rawEdge.to}:${kind}`;
        if (edgeKeys.has(edgeSig)) {
            throw new SysDesignValidationError('DUPLICATE_EDGE', ef);
        }
        edgeKeys.add(edgeSig);
        edges.push({ from: rawEdge.from, to: rawEdge.to, kind, ...(weight !== undefined ? { weight } : {}) });
        adj.get(rawEdge.from)!.push(rawEdge.to);
        indegree.set(rawEdge.to, (indegree.get(rawEdge.to) ?? 0) + 1);
    }

    // Cycle check via Kahn's topological sort
    const queue: string[] = [];
    for (const [id, deg] of indegree.entries()) {
        if (deg === 0) queue.push(id);
    }
    let visited = 0;
    while (queue.length > 0) {
        const curr = queue.shift()!;
        visited++;
        for (const next of adj.get(curr) ?? []) {
            const d = (indegree.get(next) ?? 0) - 1;
            indegree.set(next, d);
            if (d === 0) queue.push(next);
        }
    }
    if (visited !== nodes.length) {
        throw new SysDesignValidationError('TOPOLOGY_CYCLE_DETECTED', 'topology.edges', 'Topology graph must be a DAG');
    }

    // Ingress -> service reachability
    const ingressNodes = nodes.filter((n) => n.type === 'client_ingress');
    if (ingressNodes.length === 0) {
        throw new SysDesignValidationError('MISSING_INGRESS', 'topology.nodes', 'Topology must include at least one client_ingress node');
    }
    const reachable = new Set<string>();
    const bfs: string[] = ingressNodes.map((n) => n.id);
    for (const id of bfs) reachable.add(id);
    while (bfs.length > 0) {
        const curr = bfs.shift()!;
        for (const next of adj.get(curr) ?? []) {
            if (!reachable.has(next)) {
                reachable.add(next);
                bfs.push(next);
            }
        }
    }
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const hasServiceReachable = [...reachable].some((id) => {
        const t = nodeById.get(id)!.type;
        return t === 'app_server' || t === 'worker_pool' || t === 'llm_router';
    });
    if (!hasServiceReachable) {
        throw new SysDesignValidationError(
            'NO_SERVICE_REACHABILITY',
            'topology.edges',
            'client_ingress must have a directed path to at least one service node (app_server, worker_pool, or llm_router)',
        );
    }

    for (let i = 0; i < edges.length; i++) {
        const edge = edges[i];
        if (!reachable.has(edge.from)) continue;
        const fromType = nodeById.get(edge.from)!.type;
        const toType = nodeById.get(edge.to)!.type;
        if (componentLayer(fromType) > componentLayer(toType)) {
            throw new SysDesignValidationError(
                'INVALID_EDGE_ORDER',
                `topology.edges[${i}]`,
                'Edges from client_ingress must follow ingress -> edge -> compute -> data layer order',
            );
        }
        if (fromType === 'client_ingress' && edge.kind !== 'sync' && edge.kind !== 'static') {
            throw new SysDesignValidationError(
                'INVALID_EDGE_ORDER',
                `topology.edges[${i}]`,
                'Edges from client_ingress must be sync or static',
            );
        }
    }

    const durableTargets = ['primary_db', 'sharded_db'] as const;
    const requiresDurable = spec ? specRequiresDurableStorage(spec) : true;
    if (requiresDurable && ![...reachable].some((id) => {
        const t = nodeById.get(id)!.type;
        return t === 'primary_db' || t === 'sharded_db';
    })) {
        throw new SysDesignValidationError(
            'MISSING_DATA_TIER_PATH',
            'topology.edges',
            'Read/write traffic requires a directed path from client_ingress to primary_db or sharded_db',
        );
    }

    const requiresSyncHttp = spec ? specHasSynchronousHttpTraffic(spec) : true;
    if (requiresSyncHttp) {
        const appServerIds = nodes.filter((n) => reachable.has(n.id) && n.type === 'app_server').map((n) => n.id);
        if (appServerIds.length === 0) {
            throw new SysDesignValidationError(
                'MISSING_APP_SERVER_PATH',
                'topology.nodes',
                'Synchronous HTTP traffic requires a reachable app_server before the data tier',
            );
        }
        if (requiresDurable && !reachesTargetTypeFromStarts(appServerIds, adj, nodeById, durableTargets)) {
            throw new SysDesignValidationError(
                'MISSING_APP_SERVER_PATH',
                'topology.edges',
                'Synchronous HTTP traffic requires app_server on a directed path before primary_db or sharded_db',
            );
        }
    }

    return { nodes, edges };
}
