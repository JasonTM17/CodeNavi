package sysdesign

import (
	"fmt"
	"math"
)

func (w *waveRunState) runCacheQueueAndDbStages(t *tickState) {
	s := w.sim

	// 6. Cache (Redis) + Stampede Physics.
	caches := s.nodesOfType("redis_cache")
	dynamicReadRps := t.appPassingRps * w.readRatio * (1 - t.aiRatio*0.5)
	dynamicWriteRps := t.appPassingRps * w.writeRatio
	dbReadRps := dynamicReadRps
	tickCacheHitRate := 0.0
	if len(caches) > 0 && s.isReachableFromType("client_ingress", "redis_cache") {
		azFactor := w.azFactorFor(caches, false)
		cacheCapBase := 0.0
		for _, r := range caches {
			cacheCapBase += getTierSpec("redis_cache", r.tier).CapacityRps * float64(r.replicas)
		}
		cacheCap := cacheCapBase * azFactor * w.disruptionFactorFor(caches, "redis_cache")
		cfg := caches[0].node.Config
		ttl := 60.0
		if cfg != nil && cfg.TtlSeconds != nil {
			ttl = *cfg.TtlSeconds
		}
		baseHit := 0.88
		if ttl <= 0 {
			baseHit = 0
		} else if cfg != nil && cfg.CacheHitRatio != nil {
			baseHit = *cfg.CacheHitRatio
		} else if tierSpec := getTierSpec("redis_cache", caches[0].tier); tierSpec.HasCacheHitBase {
			baseHit = tierSpec.CacheHitBase
		}
		effectiveHit := baseHit
		stampedeMult := 1.0
		ttlExpiryStampede := ttl > 0 && ttl <= 30 && t.localTick > 0 && t.localTick%5 == 0 && dynamicReadRps > 1200
		if t.cacheFlushActive || ttlExpiryStampede {
			if cfg != nil && cfg.SingleflightLock != nil && *cfg.SingleflightLock {
				effectiveHit = math.Max(0.72, baseHit*0.88)
				stampedeMult = 1.08
			} else {
				effectiveHit = baseHit * 0.15
				stampedeMult = 3.5
			}
		}
		rhoCache := 10.0
		if cacheCap > 0 {
			rhoCache = dynamicReadRps / cacheCap
		}
		latCache := convexQueueLatencyMs(getTierSpec("redis_cache", caches[0].tier).BaseLatencyMs, rhoCache)
		t.tickLatencySum += latCache
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoCache)
		cacheDrop := math.Max(0, dynamicReadRps-cacheCap)
		t.tickDropped += cacheDrop
		tickCacheHitRate = effectiveHit
		dbReadRps = math.Max(0, dynamicReadRps-cacheDrop) * (1 - effectiveHit) * stampedeMult
		if stampedeMult > 1.5 {
			s.addCrash(CrashDiagnostic{
				ReasonCode: "CACHE_STAMPEDE_OVERLOAD", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
				NodeID: sp(caches[0].node.ID),
				Message: "Cache flush/TTL expiry triggered thundering herd without singleflightLock: true",
				Metric: fp(dbReadRps), Threshold: fp(dynamicReadRps * (1 - baseHit)),
			})
		}
		for _, r := range caches {
			s.recordNodeMetric(r, dynamicReadRps/float64(len(caches)), rhoCache, cacheDrop/float64(len(caches)), latCache)
		}
	}

	// 7. Async Queue + Worker Pool Buffering.
	queues := s.nodesOfType("message_queue")
	workers := s.nodesOfType("worker_pool")
	dbWriteRps := dynamicWriteRps
	hasAsyncWritePath := len(queues) > 0 && (s.hasEdgeBetweenTypes("app_server", "message_queue") || s.isReachableFromType("app_server", "message_queue"))
	if hasAsyncWritePath && dynamicWriteRps > 0 {
		azFactorQ := w.azFactorFor(queues, false)
		qCapBase := 0.0
		maxDepth := 0.0
		for _, r := range queues {
			qCapBase += getTierSpec("message_queue", r.tier).CapacityRps * float64(r.replicas)
			d := getTierSpec("message_queue", r.tier).MemoryGb * 5000
			if r.node.Config != nil && r.node.Config.QueueMaxDepth != nil {
				d = *r.node.Config.QueueMaxDepth
			}
			maxDepth += d
		}
		qCap := qCapBase * azFactorQ * w.disruptionFactorFor(queues, "message_queue")
		rhoQ := 10.0
		if qCap > 0 {
			rhoQ = dynamicWriteRps / qCap
		}
		latQ := convexQueueLatencyMs(getTierSpec("message_queue", queues[0].tier).BaseLatencyMs, rhoQ)
		t.tickLatencySum += latQ * w.writeRatio
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoQ)
		w.queueDepth += dynamicWriteRps
		if w.queueDepth > maxDepth {
			overflow := w.queueDepth - maxDepth
			w.queueDepth = maxDepth
			t.tickDropped += overflow
			s.addCrash(CrashDiagnostic{
				ReasonCode: "QUEUE_BACKLOG_OVERFLOW", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
				NodeID: sp(queues[0].node.ID),
				Message: "Message queue backlog exceeded maxDepth due to missing or under-provisioned worker_pool",
				Metric: fp(w.queueDepth + overflow), Threshold: fp(maxDepth),
			})
		}
		if len(workers) > 0 && s.isReachableFromType("message_queue", "worker_pool") {
			azFactorW := w.azFactorFor(workers, false)
			workerCapBase := 0.0
			for _, r := range workers {
				workerCapBase += getTierSpec("worker_pool", r.tier).CapacityRps * float64(r.replicas)
			}
			workerCap := workerCapBase * azFactorW * w.disruptionFactorFor(workers, "worker_pool")
			drained := math.Min(w.queueDepth, workerCap)
			w.queueDepth -= drained
			dbWriteRps = drained
			rhoW := 1.0
			if workerCap > 0 {
				rhoW = drained / workerCap
			}
			for _, r := range workers {
				s.recordNodeMetric(r, drained/float64(len(workers)), rhoW, 0, getTierSpec("worker_pool", r.tier).BaseLatencyMs)
			}
		} else {
			dbWriteRps = 0
			if t.localTick == w.duration-1 && w.queueDepth > 0 {
				s.addCrash(CrashDiagnostic{
					ReasonCode: "QUEUE_BACKLOG_OVERFLOW", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
					NodeID: sp(queues[0].node.ID),
					Message: "message_queue has no downstream worker_pool draining queued writes",
					Metric: fp(w.queueDepth), Threshold: fp(0),
				})
			}
		}
		if w.visibility == "public" {
			s.publicQueuePeak = math.Max(s.publicQueuePeak, w.queueDepth)
		}
		for _, r := range queues {
			s.recordNodeMetric(r, dynamicWriteRps/float64(len(queues)), rhoQ, 0, latQ)
		}
	}

	// 8. Connection Pool Demand & PgBouncer + Read Replica / Search / Primary / Sharded DB.
	primaryDbs := s.nodesOfType("primary_db")
	shardedDbs := s.nodesOfType("sharded_db")
	readReplicas := s.nodesOfType("read_replica")
	searchIndexes := s.nodesOfType("search_index")
	pgbouncers := s.nodesOfType("pgbouncer_pooler")

	outboundConns := 0.0
	for _, a := range t.apps {
		pool := 20.0
		if a.node.Config != nil && a.node.Config.DbPoolSize != nil {
			pool = *a.node.Config.DbPoolSize
		}
		outboundConns += float64(a.replicas) * pool
	}
	for _, wrk := range workers {
		pool := 10.0
		if wrk.node.Config != nil && wrk.node.Config.DbPoolSize != nil {
			pool = *wrk.node.Config.DbPoolSize
		}
		outboundConns += float64(wrk.replicas) * pool
	}
	dbIncomingConns := outboundConns
	if len(pgbouncers) > 0 && (len(primaryDbs) > 0 || len(shardedDbs) > 0) {
		pgbMaxBackend := 0.0
		pgbCapBase := 0.0
		for _, r := range pgbouncers {
			tierSpec := getTierSpec("pgbouncer_pooler", r.tier)
			pgbMaxBackend += tierSpec.MaxConnections * float64(r.replicas)
			pgbCapBase += tierSpec.CapacityRps * float64(r.replicas)
		}
		dbIncomingConns = math.Min(outboundConns, pgbMaxBackend)
		pgbDemand := dbReadRps + dbWriteRps
		rhoPgb := 1.0
		if pgbCapBase > 0 {
			rhoPgb = pgbDemand / pgbCapBase
		}
		latPgb := convexQueueLatencyMs(getTierSpec("pgbouncer_pooler", pgbouncers[0].tier).BaseLatencyMs, rhoPgb)
		t.tickLatencySum += latPgb
		for _, r := range pgbouncers {
			s.recordNodeMetric(r, pgbDemand/float64(len(pgbouncers)), rhoPgb, 0, latPgb)
		}
	}

	primaryReadRps := dbReadRps
	if len(readReplicas) > 0 && dbReadRps > 0 {
		cfg := readReplicas[0].node.Config
		rrOffload := 0.85
		if cfg != nil && cfg.ReadReplicaRatio != nil {
			rrOffload = *cfg.ReadReplicaRatio
		}
		rrOffload = clamp(rrOffload, 0, 0.92)
		replicaLagMs := 0.0
		if cfg != nil && cfg.ReplicaLagMs != nil {
			replicaLagMs = clamp(*cfg.ReplicaLagMs, 0, 10000)
		}
		lagFallbackShare := 0.0
		if replicaLagMs > 0 {
			writeFactor := 0.25
			if dynamicWriteRps > 0 {
				writeFactor = 1
			}
			lagFallbackShare = clamp(replicaLagMs/1000, 0, 0.8) * writeFactor
		}
		rrDemand := dbReadRps * rrOffload * (1 - lagFallbackShare)
		if lagFallbackShare >= 0.2 {
			pct := math.Floor(lagFallbackShare*100 + 0.5)
			s.addCrash(CrashDiagnostic{
				ReasonCode: "REPLICA_LAG_STALE_READS", Severity: "degraded", Tick: s.globalTick, WaveID: w.waveID,
				NodeID: sp(readReplicas[0].node.ID),
				Message: fmt.Sprintf("replicaLagMs=%s routes %d%% of replica reads back to primary", formatJSNumber(replicaLagMs), int(pct)),
				Metric: fp(replicaLagMs), Threshold: fp(200),
			})
		}
		rrDisruption := w.disruptionFactorFor(readReplicas, "read_replica")
		rrCapBase := 0.0
		rrIopsBase := 0.0
		for _, r := range readReplicas {
			tierSpec := getTierSpec("read_replica", r.tier)
			rrCapBase += tierSpec.CapacityRps * float64(r.replicas)
			rrIopsBase += tierSpec.IopsRead * float64(r.replicas)
		}
		rrCap := rrCapBase * rrDisruption
		rrIops := rrIopsBase * rrDisruption
		effCap := math.Min(rrCap, rrIops)
		rhoRr := 10.0
		if effCap > 0 {
			rhoRr = rrDemand / effCap
		}
		latRr := convexQueueLatencyMs(getTierSpec("read_replica", readReplicas[0].tier).BaseLatencyMs, rhoRr)
		t.tickLatencySum += latRr * w.readRatio
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoRr)
		rrDrop := math.Max(0, rrDemand-effCap)
		t.tickDropped += rrDrop
		primaryReadRps = dbReadRps - rrDemand
		for _, r := range readReplicas {
			s.recordNodeMetric(r, rrDemand/float64(len(readReplicas)), rhoRr, rrDrop/float64(len(readReplicas)), latRr)
		}
	}

	if len(searchIndexes) > 0 && primaryReadRps > 0 {
		searchDemand := primaryReadRps * 0.45
		searchCapBase := 0.0
		for _, r := range searchIndexes {
			searchCapBase += getTierSpec("search_index", r.tier).CapacityRps * float64(r.replicas)
		}
		searchCap := searchCapBase * w.disruptionFactorFor(searchIndexes, "search_index")
		rhoSearch := 10.0
		if searchCap > 0 {
			rhoSearch = searchDemand / searchCap
		}
		latSearch := convexQueueLatencyMs(getTierSpec("search_index", searchIndexes[0].tier).BaseLatencyMs, rhoSearch)
		t.tickLatencySum += latSearch * 0.35
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoSearch)
		searchDrop := math.Max(0, searchDemand-searchCap)
		t.tickDropped += searchDrop
		primaryReadRps -= searchDemand
		for _, r := range searchIndexes {
			s.recordNodeMetric(r, searchDemand/float64(len(searchIndexes)), rhoSearch, searchDrop/float64(len(searchIndexes)), latSearch)
		}
	}

	downstreamErrorRps := 0.0
	slowdownPenalty := 1.0
	if t.slowdownActive {
		slowdownPenalty = 1.65
	}

	if len(shardedDbs) > 0 {
		azFactor := w.azFactorFor(shardedDbs, true)
		shards := 4.0
		if shardedDbs[0].node.Config != nil && shardedDbs[0].node.Config.ShardCount != nil {
			shards = *shardedDbs[0].node.Config.ShardCount
		}
		shards = math.Max(2, shards)
		sdbTier := getTierSpec("sharded_db", shardedDbs[0].tier)
		replicas := 0.0
		for _, r := range shardedDbs {
			replicas += float64(r.replicas)
		}
		sdbDisruption := w.disruptionFactorFor(shardedDbs, "sharded_db")
		maxConns := sdbTier.MaxConnections * shards * replicas * sdbDisruption
		if dbIncomingConns > maxConns {
			s.addCrash(CrashDiagnostic{
				ReasonCode: "CONN_POOL_EXHAUSTED", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
				NodeID: sp(shardedDbs[0].node.ID),
				Message: fmt.Sprintf("Database connection demand (%s) exceeded sharded_db maxConnections (%s)", formatJSNumber(dbIncomingConns), formatJSNumber(maxConns)),
				Metric: fp(dbIncomingConns), Threshold: fp(maxConns),
			})
			dropFrac := clamp((dbIncomingConns-maxConns)/dbIncomingConns, 0.35, 0.95)
			downstreamErrorRps += (primaryReadRps + dbWriteRps) * dropFrac
		}
		quality := "balanced"
		if shardedDbs[0].node.Config != nil && shardedDbs[0].node.Config.ShardKeyQuality != "" {
			quality = shardedDbs[0].node.Config.ShardKeyQuality
		}
		totalSdbDemand := (primaryReadRps + dbWriteRps) * w.retryCarryFactor
		totalSdbCapBase := sdbTier.CapacityRps * shards * replicas
		totalSdbCap := totalSdbCapBase * azFactor * sdbDisruption
		singleShardCap := sdbTier.CapacityRps * replicas * azFactor * sdbDisruption
		rhoSdb := 10.0
		if totalSdbCap > 0 {
			rhoSdb = totalSdbDemand / totalSdbCap
		}
		if quality == "poor_hot_key" {
			hotShare := math.Max(0.75, t.hotKeySkew)
			hotShardDemand := totalSdbDemand * hotShare
			hotRho := 10.0
			if singleShardCap > 0 {
				hotRho = hotShardDemand / singleShardCap
			}
			rhoSdb = math.Max(rhoSdb, hotRho)
			if hotShardDemand > singleShardCap {
				s.addCrash(CrashDiagnostic{
					ReasonCode: "HOT_SHARD_SKEW", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
					NodeID: sp(shardedDbs[0].node.ID),
					Message: "Hot shard saturated due to shardKeyQuality === \"poor_hot_key\"",
					Metric: fp(hotShardDemand), Threshold: fp(singleShardCap),
				})
				downstreamErrorRps += math.Max(0, hotShardDemand-singleShardCap)
			}
		} else {
			dropSdb := math.Max(0, totalSdbDemand-totalSdbCap)
			downstreamErrorRps += dropSdb
		}
		latSdb := convexQueueLatencyMs(sdbTier.BaseLatencyMs*slowdownPenalty, rhoSdb)
		if w.azFaultActive && azFactor > 0 {
			latSdb += 15
		}
		t.tickLatencySum += latSdb
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoSdb)
		for _, r := range shardedDbs {
			s.recordNodeMetric(r, totalSdbDemand/float64(len(shardedDbs)), rhoSdb, downstreamErrorRps/float64(len(shardedDbs)), latSdb)
		}
	}

	if len(primaryDbs) > 0 {
		azFactor := w.azFactorFor(primaryDbs, true)
		pdb := primaryDbs[0]
		pdbTier := getTierSpec("primary_db", pdb.tier)
		totalReplicas := 0
		for _, r := range primaryDbs {
			totalReplicas += r.replicas
		}
		pdbDisruption := w.disruptionFactorFor(primaryDbs, "primary_db")
		maxConns := pdbTier.MaxConnections * float64(totalReplicas) * pdbDisruption
		if dbIncomingConns > maxConns {
			s.addCrash(CrashDiagnostic{
				ReasonCode: "CONN_POOL_EXHAUSTED", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
				NodeID: sp(pdb.node.ID),
				Message: fmt.Sprintf("Outbound DB connections (%s) exhausted primary_db.maxConnections (%s); add pgbouncer_pooler or tune dbPoolSize", formatJSNumber(dbIncomingConns), formatJSNumber(maxConns)),
				Metric: fp(dbIncomingConns), Threshold: fp(maxConns),
			})
			dropFrac := clamp((dbIncomingConns-maxConns)/dbIncomingConns, 0.4, 0.95)
			downstreamErrorRps += (primaryReadRps + dbWriteRps) * dropFrac
		}
		primaryShare := 1.0
		if len(shardedDbs) > 0 {
			primaryShare = 0.2
		}
		effWriteDemand := dbWriteRps * primaryShare * w.retryCarryFactor
		effReadDemand := primaryReadRps * primaryShare * w.retryCarryFactor
		writeCap := pdbTier.IopsWrite * float64(totalReplicas) * azFactor * pdbDisruption
		readCap := pdbTier.IopsRead * float64(totalReplicas) * azFactor * pdbDisruption
		totalCap := pdbTier.CapacityRps * float64(totalReplicas) * azFactor * pdbDisruption
		rhoWrite := 10.0
		if writeCap > 0 {
			rhoWrite = effWriteDemand / writeCap
		}
		rhoRead := 10.0
		if readCap > 0 {
			rhoRead = effReadDemand / readCap
		}
		rhoTotal := 10.0
		if totalCap > 0 {
			rhoTotal = (effWriteDemand + effReadDemand) / totalCap
		}
		rhoDb := math.Max(rhoWrite, math.Max(rhoRead, rhoTotal))
		if effWriteDemand > writeCap {
			s.addCrash(CrashDiagnostic{
				ReasonCode: "DB_WRITE_IOPS_SATURATED", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
				NodeID: sp(pdb.node.ID),
				Message: fmt.Sprintf("Write demand (%s IOPS) saturated primary_db write IOPS (%s)", formatJSNumber(round3(effWriteDemand)), formatJSNumber(round3(writeCap))),
				Metric: fp(effWriteDemand), Threshold: fp(writeCap),
			})
			downstreamErrorRps += math.Max(0, effWriteDemand-writeCap)
		} else if effReadDemand > readCap || (effWriteDemand+effReadDemand) > totalCap {
			overload := math.Max(effReadDemand-readCap, effWriteDemand+effReadDemand-totalCap)
			downstreamErrorRps += math.Max(0, overload)
		}
		latDb := convexQueueLatencyMs(pdbTier.BaseLatencyMs*slowdownPenalty, rhoDb)
		if w.azFaultActive && azFactor > 0 {
			latDb += 18
		}
		t.tickLatencySum += latDb
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoDb)
		for _, r := range primaryDbs {
			s.recordNodeMetric(r, (effWriteDemand+effReadDemand)/float64(len(primaryDbs)), rhoDb, downstreamErrorRps/float64(len(primaryDbs)), latDb)
		}
	}

	t.caches = caches
	t.tickCacheHitRate = tickCacheHitRate
	t.slowdownPenalty = slowdownPenalty
	t.downstreamErrorRps = downstreamErrorRps
}
