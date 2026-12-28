import { getTierSpec } from './catalog.ts';
import { clamp, convexQueueLatencyMs, round3 } from './simulation-primitives.ts';
import { azFactorFor as computeAzFactorFor, disruptionFactorFor as computeDisruptionFactorFor } from './simulation-hazards.ts';
import type { HazardTickContext } from './simulation-hazards.ts';
import type { NodeRuntime } from './simulation-graph.ts';
import { addCrash as recordCrash, recordNodeMetric as recordMetric } from './simulation-state.ts';
import type { TickContext } from './simulation-state.ts';
import type { ComponentType, CrashDiagnostic } from './types.ts';

/**
 * Stages 6-8 of a simulation tick: cache/stampede physics, async queue/worker
 * buffering, connection pooling, read replicas/search and durable databases.
 */
export function runDataStages(tick: TickContext): void {
    const {
        graph,
        run,
        waveId,
        globalTick,
        localTick,
        duration,
        visibility,
        readRatio,
        writeRatio,
        aiRatio,
        hotKeySkew,
        appPassingRps,
        azFaultActive,
        slowdownActive,
    } = tick;
    const retryCarryFactor = tick.waveState.retryCarryFactor;
    const { nodesOfType, hasEdgeBetweenTypes, isReachableFromType } = graph;

    let tickLatencySum = tick.latencySum;
    let tickDropped = tick.dropped;
    let tickMaxUtil = tick.maxUtil;
    let tickCacheHitRate = 0;
    let downstreamErrorRps = tick.downstreamErrorRps;
    let queueDepth = tick.waveState.queueDepth;
    const apps = nodesOfType('app_server');

    const addCrash = (crash: CrashDiagnostic) => recordCrash(run.crashes, crash);
    const recordNodeMetric = (
        r: NodeRuntime,
        rps: number,
        util: number,
        dropped: number,
        latencyMs: number,
    ) => recordMetric(run, r, rps, util, dropped, latencyMs);

    const hazardCtx: HazardTickContext = {
        tick: globalTick,
        waveId,
        crashes: run.crashes,
        fallbackTargetIds: run.fallbackTargetIds,
        azFaultActive: tick.azFaultActive,
        disruptionActive: tick.disruptionActive,
        disruptionFaults: tick.disruptionFaults,
    };
    const azFactorFor = (nodes: NodeRuntime[], isPrimaryDb = false): number =>
        computeAzFactorFor(hazardCtx, nodes, isPrimaryDb);
    const disruptionFactorFor = (nodes: NodeRuntime[], type: ComponentType): number =>
        computeDisruptionFactorFor(hazardCtx, nodes, type);

    // 6. Cache (Redis) + Stampede Physics
    const caches = nodesOfType('redis_cache');
    const dynamicReadRps = appPassingRps * readRatio * (1 - aiRatio * 0.5);
    const dynamicWriteRps = appPassingRps * writeRatio;
    let dbReadRps = dynamicReadRps;

    if (caches.length > 0 && isReachableFromType('client_ingress', 'redis_cache')) {
        const azFactor = azFactorFor(caches, false);
        const cacheCap = caches.reduce((acc, r) => acc + getTierSpec('redis_cache', r.tier).capacityRps * r.replicas, 0)
            * azFactor * disruptionFactorFor(caches, 'redis_cache');
        const cacheCfg = caches[0].node.config ?? {};
        const ttl = cacheCfg.ttlSeconds ?? 60;
        const baseHit = ttl <= 0 ? 0 : (cacheCfg.cacheHitRatio ?? getTierSpec('redis_cache', caches[0].tier).cacheHitBase ?? 0.88);
        let effectiveHit = baseHit;
        let stampedeMult = 1.0;

        const ttlExpiryStampede = ttl > 0 && ttl <= 30 && localTick > 0 && localTick % 5 === 0 && dynamicReadRps > 1200;
        if (tick.cacheFlushActive || ttlExpiryStampede) {
            if (cacheCfg.singleflightLock === true) {
                effectiveHit = Math.max(0.72, baseHit * 0.88);
                stampedeMult = 1.08;
            } else {
                effectiveHit = baseHit * 0.15;
                stampedeMult = 3.5;
            }
        }

        const rhoCache = cacheCap > 0 ? dynamicReadRps / cacheCap : 10;
        const latCache = convexQueueLatencyMs(getTierSpec('redis_cache', caches[0].tier).baseLatencyMs, rhoCache);
        tickLatencySum += latCache;
        tickMaxUtil = Math.max(tickMaxUtil, rhoCache);
        const cacheDrop = Math.max(0, dynamicReadRps - cacheCap);
        tickDropped += cacheDrop;

        tickCacheHitRate = effectiveHit;
        dbReadRps = Math.max(0, dynamicReadRps - cacheDrop) * (1 - effectiveHit) * stampedeMult;
        if (stampedeMult > 1.5) {
            addCrash({
                reasonCode: 'CACHE_STAMPEDE_OVERLOAD',
                severity: 'fatal',
                tick: globalTick,
                waveId,
                nodeId: caches[0].node.id,
                message: 'Cache flush/TTL expiry triggered thundering herd without singleflightLock: true',
                metric: dbReadRps,
                threshold: dynamicReadRps * (1 - baseHit),
            });
        }
        for (const r of caches) {
            recordNodeMetric(r, dynamicReadRps / caches.length, rhoCache, cacheDrop / caches.length, latCache);
        }
    }

    // 7. Async Queue + Worker Pool Buffering
    const queues = nodesOfType('message_queue');
    const workers = nodesOfType('worker_pool');
    let dbWriteRps = dynamicWriteRps;
    const hasAsyncWritePath = queues.length > 0 && (
        hasEdgeBetweenTypes('app_server', 'message_queue')
        || isReachableFromType('app_server', 'message_queue')
    );

    if (hasAsyncWritePath && dynamicWriteRps > 0) {
        const azFactorQ = azFactorFor(queues, false);
        const qCap = queues.reduce((acc, r) => acc + getTierSpec('message_queue', r.tier).capacityRps * r.replicas, 0)
            * azFactorQ * disruptionFactorFor(queues, 'message_queue');
        const maxDepth = queues.reduce((acc, r) => acc + (r.node.config?.queueMaxDepth ?? getTierSpec('message_queue', r.tier).memoryGb * 5000), 0);

        const rhoQ = qCap > 0 ? dynamicWriteRps / qCap : 10;
        const latQ = convexQueueLatencyMs(getTierSpec('message_queue', queues[0].tier).baseLatencyMs, rhoQ);
        tickLatencySum += latQ * writeRatio;
        tickMaxUtil = Math.max(tickMaxUtil, rhoQ);

        queueDepth += dynamicWriteRps;
        if (queueDepth > maxDepth) {
            const overflow = queueDepth - maxDepth;
            queueDepth = maxDepth;
            tickDropped += overflow;
            addCrash({
                reasonCode: 'QUEUE_BACKLOG_OVERFLOW',
                severity: 'fatal',
                tick: globalTick,
                waveId,
                nodeId: queues[0].node.id,
                message: 'Message queue backlog exceeded maxDepth due to missing or under-provisioned worker_pool',
                metric: queueDepth + overflow,
                threshold: maxDepth,
            });
        }

        if (workers.length > 0 && isReachableFromType('message_queue', 'worker_pool')) {
            const azFactorW = azFactorFor(workers, false);
            const workerCap = workers.reduce((acc, r) => acc + getTierSpec('worker_pool', r.tier).capacityRps * r.replicas, 0)
                * azFactorW * disruptionFactorFor(workers, 'worker_pool');
            const drained = Math.min(queueDepth, workerCap);
            queueDepth -= drained;
            dbWriteRps = drained;
            const rhoW = workerCap > 0 ? drained / workerCap : 1;
            for (const r of workers) {
                recordNodeMetric(r, drained / workers.length, rhoW, 0, getTierSpec('worker_pool', r.tier).baseLatencyMs);
            }
        } else {
            dbWriteRps = 0;
            if (localTick === duration - 1 && queueDepth > 0) {
                addCrash({
                    reasonCode: 'QUEUE_BACKLOG_OVERFLOW',
                    severity: 'fatal',
                    tick: globalTick,
                    waveId,
                    nodeId: queues[0].node.id,
                    message: 'message_queue has no downstream worker_pool draining queued writes',
                    metric: queueDepth,
                    threshold: 0,
                });
            }
        }
        if (visibility === 'public') run.publicQueuePeak = Math.max(run.publicQueuePeak, queueDepth);
        for (const r of queues) {
            recordNodeMetric(r, dynamicWriteRps / queues.length, rhoQ, 0, latQ);
        }
    }

    // 8. Connection Pool Demand & PgBouncer
    const primaryDbs = nodesOfType('primary_db');
    const shardedDbs = nodesOfType('sharded_db');
    const readReplicas = nodesOfType('read_replica');
    const searchIndexes = nodesOfType('search_index');
    const pgbouncers = nodesOfType('pgbouncer_pooler');

    const outboundConns =
        apps.reduce((acc, a) => acc + a.replicas * (a.node.config?.dbPoolSize ?? 20), 0)
        + workers.reduce((acc, w) => acc + w.replicas * (w.node.config?.dbPoolSize ?? 10), 0);

    let dbIncomingConns = outboundConns;
    if (pgbouncers.length > 0 && (primaryDbs.length > 0 || shardedDbs.length > 0)) {
        const pgbMaxBackend = pgbouncers.reduce((acc, p) => acc + getTierSpec('pgbouncer_pooler', p.tier).maxConnections * p.replicas, 0);
        const pgbCap = pgbouncers.reduce((acc, p) => acc + getTierSpec('pgbouncer_pooler', p.tier).capacityRps * p.replicas, 0);
        dbIncomingConns = Math.min(outboundConns, pgbMaxBackend);
        const pgbDemand = dbReadRps + dbWriteRps;
        const rhoPgb = pgbCap > 0 ? pgbDemand / pgbCap : 1;
        const latPgb = convexQueueLatencyMs(getTierSpec('pgbouncer_pooler', pgbouncers[0].tier).baseLatencyMs, rhoPgb);
        tickLatencySum += latPgb;
        for (const r of pgbouncers) {
            recordNodeMetric(r, pgbDemand / pgbouncers.length, rhoPgb, 0, latPgb);
        }
    }

    // Read Replica & Search Index offload
    let primaryReadRps = dbReadRps;
    if (readReplicas.length > 0 && dbReadRps > 0) {
        const rrCfg = readReplicas[0].node.config ?? {};
        const rrOffload = clamp(rrCfg.readReplicaRatio ?? 0.85, 0, 0.92);
        const replicaLagMs = clamp(rrCfg.replicaLagMs ?? 0, 0, 10000);
        // Replication lag makes replicas stale: up to 80% of offloaded reads fall back to
        // the primary for fresh data (write-heavy traffic feels the full lag window).
        const lagFallbackShare = replicaLagMs > 0
            ? clamp(replicaLagMs / 1000, 0, 0.8) * (dynamicWriteRps > 0 ? 1 : 0.25)
            : 0;
        const rrDemand = dbReadRps * rrOffload * (1 - lagFallbackShare);
        if (lagFallbackShare >= 0.2) {
            addCrash({
                reasonCode: 'REPLICA_LAG_STALE_READS',
                severity: 'degraded',
                tick: globalTick,
                waveId,
                nodeId: readReplicas[0].node.id,
                message: `replicaLagMs=${replicaLagMs} routes ${Math.round(lagFallbackShare * 100)}% of replica reads back to primary`,
                metric: replicaLagMs,
                threshold: 200,
            });
        }
        const rrDisruption = disruptionFactorFor(readReplicas, 'read_replica');
        const rrCap = readReplicas.reduce((acc, r) => acc + getTierSpec('read_replica', r.tier).capacityRps * r.replicas, 0) * rrDisruption;
        const rrIops = readReplicas.reduce((acc, r) => acc + getTierSpec('read_replica', r.tier).iopsRead * r.replicas, 0) * rrDisruption;
        const effCap = Math.min(rrCap, rrIops);
        const rhoRr = effCap > 0 ? rrDemand / effCap : 10;
        const latRr = convexQueueLatencyMs(getTierSpec('read_replica', readReplicas[0].tier).baseLatencyMs, rhoRr);
        tickLatencySum += latRr * readRatio;
        tickMaxUtil = Math.max(tickMaxUtil, rhoRr);
        const rrDrop = Math.max(0, rrDemand - effCap);
        tickDropped += rrDrop;
        primaryReadRps = dbReadRps - rrDemand;
        for (const r of readReplicas) {
            recordNodeMetric(r, rrDemand / readReplicas.length, rhoRr, rrDrop / readReplicas.length, latRr);
        }
    }

    if (searchIndexes.length > 0 && primaryReadRps > 0) {
        const searchDemand = primaryReadRps * 0.45;
        const searchCap = searchIndexes.reduce((acc, r) => acc + getTierSpec('search_index', r.tier).capacityRps * r.replicas, 0)
            * disruptionFactorFor(searchIndexes, 'search_index');
        const rhoSearch = searchCap > 0 ? searchDemand / searchCap : 10;
        const latSearch = convexQueueLatencyMs(getTierSpec('search_index', searchIndexes[0].tier).baseLatencyMs, rhoSearch);
        tickLatencySum += latSearch * 0.35;
        tickMaxUtil = Math.max(tickMaxUtil, rhoSearch);
        const searchDrop = Math.max(0, searchDemand - searchCap);
        tickDropped += searchDrop;
        primaryReadRps -= searchDemand;
        for (const r of searchIndexes) {
            recordNodeMetric(r, searchDemand / searchIndexes.length, rhoSearch, searchDrop / searchIndexes.length, latSearch);
        }
    }

    // Evaluate Primary DB and/or Sharded DB
    const slowdownPenalty = slowdownActive ? 1.65 : 1.0;

    if (shardedDbs.length > 0) {
        const azFactor = azFactorFor(shardedDbs, true);
        const shards = Math.max(2, shardedDbs[0].node.config?.shardCount ?? 4);
        const sdbTier = getTierSpec('sharded_db', shardedDbs[0].tier);
        const replicas = shardedDbs.reduce((acc, r) => acc + r.replicas, 0);
        const sdbDisruption = disruptionFactorFor(shardedDbs, 'sharded_db');
        const maxConns = sdbTier.maxConnections * shards * replicas * sdbDisruption;
        if (dbIncomingConns > maxConns) {
            addCrash({
                reasonCode: 'CONN_POOL_EXHAUSTED',
                severity: 'fatal',
                tick: globalTick,
                waveId,
                nodeId: shardedDbs[0].node.id,
                message: `Database connection demand (${dbIncomingConns}) exceeded sharded_db maxConnections (${maxConns})`,
                metric: dbIncomingConns,
                threshold: maxConns,
            });
            const dropFrac = clamp((dbIncomingConns - maxConns) / dbIncomingConns, 0.35, 0.95);
            downstreamErrorRps += (primaryReadRps + dbWriteRps) * dropFrac;
        }
        const quality = shardedDbs[0].node.config?.shardKeyQuality ?? 'balanced';
        const totalSdbDemand = (primaryReadRps + dbWriteRps) * retryCarryFactor;
        const totalSdbCap = sdbTier.capacityRps * shards * replicas * azFactor * sdbDisruption;
        const singleShardCap = sdbTier.capacityRps * replicas * azFactor * sdbDisruption;
        let rhoSdb = totalSdbCap > 0 ? totalSdbDemand / totalSdbCap : 10;

        if (quality === 'poor_hot_key') {
            const hotShare = Math.max(0.75, hotKeySkew);
            const hotShardDemand = totalSdbDemand * hotShare;
            const hotRho = singleShardCap > 0 ? hotShardDemand / singleShardCap : 10;
            rhoSdb = Math.max(rhoSdb, hotRho);
            if (hotShardDemand > singleShardCap) {
                addCrash({
                    reasonCode: 'HOT_SHARD_SKEW',
                    severity: 'fatal',
                    tick: globalTick,
                    waveId,
                    nodeId: shardedDbs[0].node.id,
                    message: 'Hot shard saturated due to shardKeyQuality === "poor_hot_key"',
                    metric: hotShardDemand,
                    threshold: singleShardCap,
                });
                downstreamErrorRps += Math.max(0, hotShardDemand - singleShardCap);
            }
        } else {
            const dropSdb = Math.max(0, totalSdbDemand - totalSdbCap);
            downstreamErrorRps += dropSdb;
        }

        const latSdb = convexQueueLatencyMs(sdbTier.baseLatencyMs * slowdownPenalty, rhoSdb)
            + (azFaultActive && azFactor > 0 ? 15 : 0);
        tickLatencySum += latSdb;
        tickMaxUtil = Math.max(tickMaxUtil, rhoSdb);
        for (const r of shardedDbs) {
            recordNodeMetric(r, totalSdbDemand / shardedDbs.length, rhoSdb, downstreamErrorRps / shardedDbs.length, latSdb);
        }
    }

    if (primaryDbs.length > 0) {
        const azFactor = azFactorFor(primaryDbs, true);
        const pdb = primaryDbs[0];
        const pdbTier = getTierSpec('primary_db', pdb.tier);
        const totalReplicas = primaryDbs.reduce((acc, r) => acc + r.replicas, 0);
        const pdbDisruption = disruptionFactorFor(primaryDbs, 'primary_db');
        const maxConns = pdbTier.maxConnections * totalReplicas * pdbDisruption;

        if (dbIncomingConns > maxConns) {
            addCrash({
                reasonCode: 'CONN_POOL_EXHAUSTED',
                severity: 'fatal',
                tick: globalTick,
                waveId,
                nodeId: pdb.node.id,
                message: `Outbound DB connections (${dbIncomingConns}) exhausted primary_db.maxConnections (${maxConns}); add pgbouncer_pooler or tune dbPoolSize`,
                metric: dbIncomingConns,
                threshold: maxConns,
            });
            const dropFrac = clamp((dbIncomingConns - maxConns) / dbIncomingConns, 0.4, 0.95);
            downstreamErrorRps += (primaryReadRps + dbWriteRps) * dropFrac;
        }

        // If sharded_db is also present, sharded_db absorbs 75% of writes/reads
        const primaryShare = shardedDbs.length > 0 ? 0.2 : 1.0;
        const effWriteDemand = dbWriteRps * primaryShare * retryCarryFactor;
        const effReadDemand = primaryReadRps * primaryShare * retryCarryFactor;
        const writeCap = pdbTier.iopsWrite * totalReplicas * azFactor * pdbDisruption;
        const readCap = pdbTier.iopsRead * totalReplicas * azFactor * pdbDisruption;
        const totalCap = pdbTier.capacityRps * totalReplicas * azFactor * pdbDisruption;

        const rhoWrite = writeCap > 0 ? effWriteDemand / writeCap : 10;
        const rhoRead = readCap > 0 ? effReadDemand / readCap : 10;
        const rhoTotal = totalCap > 0 ? (effWriteDemand + effReadDemand) / totalCap : 10;
        const rhoDb = Math.max(rhoWrite, rhoRead, rhoTotal);

        if (effWriteDemand > writeCap) {
            addCrash({
                reasonCode: 'DB_WRITE_IOPS_SATURATED',
                severity: 'fatal',
                tick: globalTick,
                waveId,
                nodeId: pdb.node.id,
                message: `Write demand (${round3(effWriteDemand)} IOPS) saturated primary_db write IOPS (${round3(writeCap)})`,
                metric: effWriteDemand,
                threshold: writeCap,
            });
            downstreamErrorRps += Math.max(0, effWriteDemand - writeCap);
        } else if (effReadDemand > readCap || (effWriteDemand + effReadDemand) > totalCap) {
            const overload = Math.max(effReadDemand - readCap, effWriteDemand + effReadDemand - totalCap);
            downstreamErrorRps += Math.max(0, overload);
        }

        const latDb = convexQueueLatencyMs(pdbTier.baseLatencyMs * slowdownPenalty, rhoDb)
            + (azFaultActive && azFactor > 0 ? 18 : 0);
        tickLatencySum += latDb;
        tickMaxUtil = Math.max(tickMaxUtil, rhoDb);
        for (const r of primaryDbs) {
            recordNodeMetric(r, (effWriteDemand + effReadDemand) / primaryDbs.length, rhoDb, downstreamErrorRps / primaryDbs.length, latDb);
        }
    }

    tick.latencySum = tickLatencySum;
    tick.dropped = tickDropped;
    tick.maxUtil = tickMaxUtil;
    tick.cacheHitRate = tickCacheHitRate;
    tick.downstreamErrorRps = downstreamErrorRps;
    tick.waveState.queueDepth = queueDepth;
}
