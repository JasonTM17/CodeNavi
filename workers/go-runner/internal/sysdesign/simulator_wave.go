package sysdesign

import "math"

type waveRunState struct {
	sim               *simContext
	wave              TrafficWave
	waveID            string
	visibility        string
	duration          int
	queueDepth        float64
	retryCarryFactor  float64
	circuitOpenTicks  int
	waveMaxP95        float64
	waveMaxP99        float64
	waveTotalDemand   float64
	waveTotalDelivered float64
	waveTotalDropped  float64
	waveMaxInferenceCost float64
	waveCrashesBefore int
	staticRatio       float64
	readRatio         float64
	writeRatio        float64
	baseAiRatio       float64
	azFaultActive     bool
	disruptionActive  bool
	disruptionFaults  []FaultInjection
}

type tickState struct {
	localTick          int
	cacheFlushActive   bool
	slowdownActive     bool
	botRatio           float64
	aiRatio            float64
	hotKeySkew         float64
	incomingRps        float64
	staticRps          float64
	dynamicTotalRps    float64
	botRps             float64
	legitDynamicRps    float64
	tickLatencySum     float64
	tickDropped        float64
	tickMaxUtil        float64
	cdns               []*nodeRuntime
	apps               []*nodeRuntime
	appPassingRps      float64
	hasImmediateRetry  bool
	hasCircuitBreaker  bool
	hasBackoff         bool
	caches             []*nodeRuntime
	tickCacheHitRate   float64
	slowdownPenalty    float64
	downstreamErrorRps float64
}

func (w *waveRunState) azFactorFor(nodes []*nodeRuntime, isPrimaryDb bool) float64 {
	if !w.azFaultActive || len(nodes) == 0 {
		return 1.0
	}
	s := w.sim
	hasFallbackTarget := false
	for _, n := range nodes {
		if s.fallbackTargetIDs[n.node.ID] {
			hasFallbackTarget = true
			break
		}
	}
	if isPrimaryDb {
		hasStandby := hasFallbackTarget
		for _, n := range nodes {
			if !hasStandby && n.node.Config != nil && n.node.Config.StandbyMultiAz != nil && *n.node.Config.StandbyMultiAz {
				hasStandby = true
			}
			if !hasStandby && n.replicas >= 2 {
				hasStandby = true
			}
		}
		if !hasStandby {
			s.addCrash(CrashDiagnostic{
				ReasonCode: "SPOF_DURING_FAILOVER", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
				NodeID: sp(nodes[0].node.ID),
				Message: nodes[0].node.Type + " lacks standbyMultiAz or replicas >= 2 during failover",
			})
			return 0
		}
		return 0.88
	}
	totalReplicas := 0
	for _, n := range nodes {
		totalReplicas += n.replicas
	}
	hasStandby := hasFallbackTarget
	for _, n := range nodes {
		if !hasStandby && n.node.Config != nil && n.node.Config.StandbyMultiAz != nil && *n.node.Config.StandbyMultiAz {
			hasStandby = true
		}
	}
	if totalReplicas < 2 && !hasStandby {
		s.addCrash(CrashDiagnostic{
			ReasonCode: "SPOF_DURING_FAILOVER", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
			NodeID: sp(nodes[0].node.ID),
			Message: nodes[0].node.Type + " has single replica without standbyMultiAz during AZ outage",
		})
		return 0
	}
	if hasStandby {
		return 0.85
	}
	return math.Max(0.5, float64(totalReplicas-1)/float64(totalReplicas))
}

func (w *waveRunState) disruptionFactorFor(nodes []*nodeRuntime, componentType string) float64 {
	if !w.disruptionActive || len(nodes) == 0 {
		return 1.0
	}
	s := w.sim
	matches := func(f FaultInjection, kind string) bool {
		target := f.TargetType
		if target == "" {
			target = "app_server"
		}
		return f.Kind == kind && target == componentType
	}
	unhealthy := false
	rollout := false
	for _, f := range w.disruptionFaults {
		if matches(f, "node_unhealthy") {
			unhealthy = true
		}
		if matches(f, "deploy_rollout") {
			rollout = true
		}
	}
	if !unhealthy && !rollout {
		return 1.0
	}
	totalReplicas := 0
	for _, n := range nodes {
		totalReplicas += n.replicas
	}
	if totalReplicas <= 1 {
		reasonCode := "DEPLOY_ROLLOUT_DOWNTIME"
		message := componentType + " has one replica, so a rolling deployment drains all capacity"
		if unhealthy {
			reasonCode = "NODE_UNHEALTHY_OUTAGE"
			message = componentType + " has one replica and went unhealthy without a surviving peer"
		}
		s.addCrash(CrashDiagnostic{
			ReasonCode: reasonCode, Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
			NodeID: sp(nodes[0].node.ID), Message: message,
			Metric: fp(float64(totalReplicas)), Threshold: fp(2),
		})
		return 0
	}
	return float64(totalReplicas-1) / float64(totalReplicas)
}

func (s *simContext) runWave(entry activeWave) {
	wave := entry.wave
	waveID := entry.waveID
	visibility := entry.visibility
	s.recordPublicMetrics = visibility == "public"

	duration := 10
	if wave.DurationTicks != nil {
		duration = *wave.DurationTicks
	}
	if duration < 1 {
		duration = 1
	}
	if duration > 40 {
		duration = 40
	}

	staticRatioRaw := 0.0
	if wave.StaticRatio != nil {
		staticRatioRaw = *wave.StaticRatio
	}
	staticRatio := clamp(staticRatioRaw, 0, 0.95)
	readRatioRaw := 0.85
	if wave.ReadRatio != nil {
		readRatioRaw = *wave.ReadRatio
	} else if wave.WriteRatio != nil {
		readRatioRaw = 1 - *wave.WriteRatio
	}
	readRatio := clamp(readRatioRaw, 0, 1)
	writeRatio := 1 - readRatio
	baseAiRatioRaw := 0.0
	if wave.AiRatio != nil {
		baseAiRatioRaw = *wave.AiRatio
	}
	baseAiRatio := clamp(baseAiRatioRaw, 0, 1)

	w := &waveRunState{
		sim:               s,
		wave:              wave,
		waveID:            waveID,
		visibility:        visibility,
		duration:          duration,
		retryCarryFactor:  1.0,
		waveCrashesBefore: len(s.crashes),
		staticRatio:       staticRatio,
		readRatio:         readRatio,
		writeRatio:        writeRatio,
		baseAiRatio:       baseAiRatio,
	}

	for localTick := 0; localTick < duration; localTick++ {
		faults := collectActiveFaults(wave, waveID, localTick, s.globalFaults)
		hasFault := func(kind string) bool {
			for _, f := range faults {
				if f.Kind == kind {
					return true
				}
			}
			return false
		}
		w.azFaultActive = hasFault("az_outage") || hasFault("primary_failover")
		cacheFlushActive := hasFault("cache_flush") || (wave.CacheBustTick != nil && localTick == *wave.CacheBustTick)
		botFloodActive := hasFault("bot_flood")
		hotSpikeActive := hasFault("hot_tenant_spike")
		tokenFloodActive := hasFault("token_flood")
		slowdownActive := hasFault("downstream_slowdown")
		w.disruptionFaults = []FaultInjection{}
		for _, f := range faults {
			if f.Kind == "node_unhealthy" || f.Kind == "deploy_rollout" {
				w.disruptionFaults = append(w.disruptionFaults, f)
			}
		}
		w.disruptionActive = len(w.disruptionFaults) > 0

		botRatioRaw := 0.0
		if wave.BotRatio != nil {
			botRatioRaw = *wave.BotRatio
		}
		if botFloodActive {
			botRatioRaw += 0.45
		}
		botRatio := clamp(botRatioRaw, 0, 0.85)
		aiRatioRaw := baseAiRatio
		if tokenFloodActive {
			aiRatioRaw += 0.25
		}
		aiRatio := clamp(aiRatioRaw, 0, 1)
		hotKeySkewRaw := 0.0
		if wave.HotKeySkew != nil {
			hotKeySkewRaw = *wave.HotKeySkew
		}
		if hotSpikeActive {
			hotKeySkewRaw += 0.45
		}
		hotKeySkew := clamp(hotKeySkewRaw, 0, 0.98)

		incomingRps := math.Max(0, wave.Rps)
		staticRps := incomingRps * staticRatio
		dynamicTotalRps := incomingRps - staticRps
		botRps := dynamicTotalRps * botRatio
		legitDynamicRps := dynamicTotalRps - botRps

		t := &tickState{
			localTick:        localTick,
			cacheFlushActive: cacheFlushActive,
			slowdownActive:   slowdownActive,
			botRatio:         botRatio,
			aiRatio:          aiRatio,
			hotKeySkew:       hotKeySkew,
			incomingRps:      incomingRps,
			staticRps:        staticRps,
			dynamicTotalRps:  dynamicTotalRps,
			botRps:           botRps,
			legitDynamicRps:  legitDynamicRps,
			tickLatencySum:   2.0,
		}
		w.runEdgeAndAppStages(t)
		w.runCacheQueueAndDbStages(t)
		w.runAiAndFinalizeTick(t)
	}

	waveErrorRate := 0.0
	if w.waveTotalDemand > 0 {
		waveErrorRate = clamp(w.waveTotalDropped/w.waveTotalDemand, 0, 1)
	}
	waveAvailability := round3(1 - waveErrorRate)
	waveThroughput := round3(w.waveTotalDelivered / float64(duration))
	waveNewCrashes := s.crashes[w.waveCrashesBefore:]
	var waveFatal *CrashDiagnostic
	for i := range waveNewCrashes {
		if waveNewCrashes[i].Severity == "fatal" {
			waveFatal = &waveNewCrashes[i]
			break
		}
	}
	waveMonthlyCost := round3(s.infrastructureCostUsd + w.waveMaxInferenceCost)

	waveReasonCode := "SLO_MET"
	wavePassed := true
	if waveFatal != nil {
		wavePassed = false
		waveReasonCode = waveFatal.ReasonCode
	} else if w.waveMaxP95 > s.maxP95Ms || w.waveMaxP99 > s.maxP99Ms {
		wavePassed = false
		if len(waveNewCrashes) > 0 {
			waveReasonCode = waveNewCrashes[0].ReasonCode
		} else {
			waveReasonCode = "SLA_LATENCY_EXCEEDED"
		}
	} else if waveErrorRate > s.maxErrorRate || waveAvailability < s.minAvailability {
		wavePassed = false
		if len(waveNewCrashes) > 0 {
			waveReasonCode = waveNewCrashes[0].ReasonCode
		} else {
			waveReasonCode = "SLA_ERROR_RATE_EXCEEDED"
		}
	} else if s.sla.MinThroughputRps != nil && waveThroughput < *s.sla.MinThroughputRps {
		wavePassed = false
		waveReasonCode = "SLA_THROUGHPUT_BELOW_TARGET"
	}
	if wavePassed {
		s.passedWaveCount++
	}
	if visibility == "public" {
		s.wavePreviews = append(s.wavePreviews, WavePreview{
			WaveID:         waveID,
			Title:          wave.Title,
			Visibility:     "public",
			Passed:         wavePassed,
			ReasonCode:     waveReasonCode,
			P95LatencyMs:   fp(round3(w.waveMaxP95)),
			P99LatencyMs:   fp(round3(w.waveMaxP99)),
			ErrorRate:      fp(round3(waveErrorRate)),
			Availability:   fp(waveAvailability),
			ThroughputRps:  fp(waveThroughput),
			MonthlyCostUsd: fp(waveMonthlyCost),
		})
	}
}
