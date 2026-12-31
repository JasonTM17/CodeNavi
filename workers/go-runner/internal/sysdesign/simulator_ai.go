package sysdesign

import (
	"fmt"
	"math"
)

func (w *waveRunState) runAiAndFinalizeTick(t *tickState) {
	s := w.sim

	// 9. World 4 AI / RAG (Vector DB & LLM Router).
	vectorDbs := s.nodesOfType("vector_db")
	llmRouters := s.nodesOfType("llm_router")
	if t.aiRatio > 0 {
		aiRps := t.appPassingRps * t.aiRatio
		hasSemanticCache := false
		for _, c := range t.caches {
			if c.node.Config != nil && c.node.Config.SemanticCache != nil && *c.node.Config.SemanticCache {
				hasSemanticCache = true
				break
			}
		}
		semHit := 0.0
		if hasSemanticCache {
			semHit = 0.52
			effectiveExactHit := t.tickCacheHitRate
			semanticHit := clamp(semHit*t.aiRatio, 0, 1)
			t.tickCacheHitRate = clamp(1-(1-effectiveExactHit)*(1-semanticHit), 0, 1)
		}
		ragRps := aiRps * (1 - semHit)
		if len(vectorDbs) > 0 {
			azFactorV := w.azFactorFor(vectorDbs, false)
			vecCapBase := 0.0
			for _, r := range vectorDbs {
				vecCapBase += getTierSpec("vector_db", r.tier).CapacityRps * float64(r.replicas)
			}
			vecCap := vecCapBase * azFactorV * w.disruptionFactorFor(vectorDbs, "vector_db")
			rhoVec := 10.0
			if vecCap > 0 {
				rhoVec = ragRps / vecCap
			}
			latVec := convexQueueLatencyMs(getTierSpec("vector_db", vectorDbs[0].tier).BaseLatencyMs, rhoVec)
			t.tickLatencySum += latVec * t.aiRatio
			t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoVec)
			vecDrop := math.Max(0, ragRps-vecCap)
			t.downstreamErrorRps += vecDrop
			for _, r := range vectorDbs {
				s.recordNodeMetric(r, ragRps/float64(len(vectorDbs)), rhoVec, vecDrop/float64(len(vectorDbs)), latVec)
			}
		} else {
			t.tickLatencySum += 140 * t.aiRatio
			s.addCrash(CrashDiagnostic{
				ReasonCode: "VECTOR_INDEX_MISSING", Severity: "degraded", Tick: s.globalTick, WaveID: w.waveID,
				NodeID: nil, Message: "RAG workload executed without vector_db",
			})
		}
		if len(llmRouters) > 0 {
			azFactorL := w.azFactorFor(llmRouters, false)
			llmLiveFactor := azFactorL * w.disruptionFactorFor(llmRouters, "llm_router")
			llmRpsCapBase := 0.0
			llmTokenCapBase := 0.0
			tokenCapFinite := true
			for _, r := range llmRouters {
				tierSpec := getTierSpec("llm_router", r.tier)
				llmRpsCapBase += tierSpec.CapacityRps * float64(r.replicas)
				if tierSpec.HasTokenCapacity {
					llmTokenCapBase += tierSpec.TokenCapacityPerSec * float64(r.replicas)
				} else {
					tokenCapFinite = false
				}
			}
			llmRpsCap := llmRpsCapBase * llmLiveFactor
			llmTokenCap := math.Inf(1)
			if tokenCapFinite {
				llmTokenCap = llmTokenCapBase * llmLiveFactor
			}
			requiredAvgTokens := resolveRequiredAvgTokens(w.wave.AvgTokensPerReq)
			for _, r := range llmRouters {
				if r.node.Config != nil && r.node.Config.MaxTokensPerReq != nil && *r.node.Config.MaxTokensPerReq < requiredAvgTokens {
					s.addCrash(CrashDiagnostic{
						ReasonCode: "CONTEXT_BUDGET_TRUNCATED", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
						NodeID:  sp(r.node.ID),
						Message: fmt.Sprintf("llm_router maxTokensPerReq (%s) truncates context below the wave's required average of %s tokens/request", formatJSNumber(*r.node.Config.MaxTokensPerReq), formatJSNumber(requiredAvgTokens)),
						Metric:  fp(*r.node.Config.MaxTokensPerReq), Threshold: fp(requiredAvgTokens),
					})
				}
			}
			tiered := false
			for _, r := range llmRouters {
				if r.node.Config != nil && r.node.Config.TieredRouting != nil && *r.node.Config.TieredRouting {
					tiered = true
					break
				}
			}
			effectiveTokensPerReq := resolveEffectiveTokensPerReq(requiredAvgTokens, tiered)
			tokenRequestCap := math.Inf(1)
			if !math.IsInf(llmTokenCap, 0) && effectiveTokensPerReq > 0 {
				tokenRequestCap = llmTokenCap / effectiveTokensPerReq
			}
			tokenBound := !math.IsInf(tokenRequestCap, 0) && tokenRequestCap < llmRpsCap
			effectiveLlmCap := math.Min(llmRpsCap, tokenRequestCap)
			llmDemand := ragRps * w.retryCarryFactor
			tokenDemand := llmDemand * effectiveTokensPerReq
			tokenSaturated := tokenBound && llmDemand > tokenRequestCap
			rhoLlm := 10.0
			if llmRpsCap > 0 {
				if tokenSaturated {
					rhoLlm = llmDemand / math.Max(1e-9, effectiveLlmCap)
				} else {
					rhoLlm = llmDemand / llmRpsCap
				}
			}
			baseLlmLat := getTierSpec("llm_router", llmRouters[0].tier).BaseLatencyMs
			if tiered {
				baseLlmLat *= 0.68
			}
			latLlm := convexQueueLatencyMs(baseLlmLat*t.slowdownPenalty, rhoLlm)
			t.tickLatencySum += latLlm * t.aiRatio
			t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoLlm)
			llmDrop := math.Max(0, llmDemand-effectiveLlmCap)
			t.downstreamErrorRps += llmDrop
			if tokenSaturated {
				s.addCrash(CrashDiagnostic{
					ReasonCode: "TOKEN_CAPACITY_SATURATED", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
					NodeID:  sp(llmRouters[0].node.ID),
					Message: fmt.Sprintf("Token demand (%s tok/s) exceeded llm_router token throughput (%s tok/s)", formatJSNumber(round3(tokenDemand)), formatJSNumber(round3(llmTokenCap))),
					Metric:  fp(round3(tokenDemand)), Threshold: fp(round3(llmTokenCap)),
				})
			}
			usdPer1M := resolveLlmPriceUsdPer1M(tiered)
			tickInferenceCost := computeTickInferenceCostUsd(ragRps, requiredAvgTokens, usdPer1M)
			w.waveMaxInferenceCost = math.Max(w.waveMaxInferenceCost, tickInferenceCost)
			s.peakInferenceCostUsd = math.Max(s.peakInferenceCostUsd, tickInferenceCost)
			for _, r := range llmRouters {
				s.recordNodeMetric(r, llmDemand/float64(len(llmRouters)), rhoLlm, llmDrop/float64(len(llmRouters)), latLlm)
			}
		} else {
			s.addCrash(CrashDiagnostic{
				ReasonCode: "LLM_ROUTER_MISSING", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
				NodeID: nil, Message: "AI workload requires a reachable llm_router node",
			})
			t.downstreamErrorRps += ragRps
		}
	}

	// 10. Downstream drop accounting & Retry Storm Cascade update.
	totalTickDownstreamDrop := math.Min(t.appPassingRps, t.downstreamErrorRps)
	t.tickDropped += totalTickDownstreamDrop
	downstreamErrRatio := 0.0
	if t.appPassingRps > 0 {
		downstreamErrRatio = totalTickDownstreamDrop / t.appPassingRps
	}
	if t.hasCircuitBreaker && downstreamErrRatio > 0.35 {
		w.circuitOpenTicks++
		w.retryCarryFactor = 1.0
	} else if t.hasImmediateRetry && (downstreamErrRatio > 0.02 || t.tickMaxUtil > 0.96) {
		w.retryCarryFactor = 2.4
		var nodeID *string
		if len(t.apps) > 0 {
			nodeID = sp(t.apps[0].node.ID)
		}
		s.addCrash(CrashDiagnostic{
			ReasonCode: "RETRY_STORM_CASCADE", Severity: "fatal", Tick: s.globalTick, WaveID: w.waveID,
			NodeID:  nodeID,
			Message: "retryPolicy === \"immediate\" amplified downstream drops by 2.4x causing a retry storm cascade",
			Metric:  fp(2.4), Threshold: fp(1.2),
		})
	} else if t.hasBackoff && downstreamErrRatio > 0.02 {
		w.retryCarryFactor = 1.08
	} else {
		w.retryCarryFactor = 1.0
	}

	expectedServiceRps := math.Max(0, t.staticRps+t.legitDynamicRps)
	effectiveDrop := 0.0
	deliveredRps := 0.0
	tickErrorRate := 0.0
	if expectedServiceRps > 0 {
		effectiveDrop = math.Min(expectedServiceRps, t.tickDropped)
		deliveredRps = math.Max(0, expectedServiceRps-effectiveDrop)
		tickErrorRate = clamp(effectiveDrop/expectedServiceRps, 0, 1)
	}
	tickP50 := round3(t.tickLatencySum * 0.85)
	tickP95 := round3(t.tickLatencySum * 1.35)
	tickP99 := round3(t.tickLatencySum * 1.85)

	w.waveMaxP95 = math.Max(w.waveMaxP95, tickP95)
	w.waveMaxP99 = math.Max(w.waveMaxP99, tickP99)
	w.waveTotalDemand += expectedServiceRps
	w.waveTotalDelivered += deliveredRps
	w.waveTotalDropped += effectiveDrop

	s.overallMaxP95 = math.Max(s.overallMaxP95, tickP95)
	if w.visibility == "public" {
		s.publicMaxP50 = math.Max(s.publicMaxP50, tickP50)
		s.publicMaxP95 = math.Max(s.publicMaxP95, tickP95)
		s.publicMaxP99 = math.Max(s.publicMaxP99, tickP99)
		s.publicMaxErrorRate = math.Max(s.publicMaxErrorRate, tickErrorRate)
		s.publicMinAvailability = math.Min(s.publicMinAvailability, 1-tickErrorRate)
		s.publicThroughputRps = math.Max(s.publicThroughputRps, deliveredRps)
		s.publicDroppedRps += effectiveDrop
		if len(t.caches) > 0 || len(t.cdns) > 0 {
			s.publicCacheHitRateSum += t.tickCacheHitRate
			s.publicCacheTicks++
		}
	}
	_ = w.circuitOpenTicks
	s.globalTick++
}
