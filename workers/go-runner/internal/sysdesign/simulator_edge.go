package sysdesign

import "math"

func (w *waveRunState) runEdgeAndAppStages(t *tickState) {
	s := w.sim

	// 1. DNS / CDN & Object Storage static offload.
	cdns := s.nodesOfType("dns_cdn")
	objectStores := s.nodesOfType("object_storage")
	originStaticLeak := t.staticRps
	cdnDeliveredStatic := 0.0
	if len(cdns) > 0 {
		cdnCap := 0.0
		for _, r := range cdns {
			cdnCap += getTierSpec("dns_cdn", r.tier).CapacityRps * float64(r.replicas)
		}
		hasObj := len(objectStores) > 0 && s.isReachableFromType("dns_cdn", "object_storage")
		offload := 0.75
		if hasObj {
			offload = 0.93
		}
		if cdns[0].node.Config != nil && cdns[0].node.Config.StaticOffloadRatio != nil {
			offload = *cdns[0].node.Config.StaticOffloadRatio
		}
		served := math.Min(t.staticRps, cdnCap)
		droppedCdn := math.Max(0, t.staticRps-cdnCap)
		t.tickDropped += droppedCdn
		rhoCdn := 1.0
		if cdnCap > 0 {
			rhoCdn = t.staticRps / cdnCap
		}
		latCdn := convexQueueLatencyMs(getTierSpec("dns_cdn", cdns[0].tier).BaseLatencyMs, rhoCdn)
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoCdn)
		for _, r := range cdns {
			s.recordNodeMetric(r, t.staticRps/float64(len(cdns)), rhoCdn, droppedCdn/float64(len(cdns)), latCdn)
		}
		cdnDeliveredStatic = served * offload
		originFetch := served - cdnDeliveredStatic
		if hasObj {
			objCapBase := 0.0
			for _, r := range objectStores {
				objCapBase += getTierSpec("object_storage", r.tier).CapacityRps * float64(r.replicas)
			}
			objCap := objCapBase * w.disruptionFactorFor(objectStores, "object_storage")
			objServed := math.Min(originFetch, objCap)
			objDropped := math.Max(0, originFetch-objCap)
			t.tickDropped += objDropped
			cdnDeliveredStatic += objServed
			originStaticLeak = 0
			rhoObj := 1.0
			if objCap > 0 {
				rhoObj = originFetch / objCap
			}
			for _, r := range objectStores {
				s.recordNodeMetric(r, originFetch/float64(len(objectStores)), rhoObj, objDropped/float64(len(objectStores)), 15)
			}
		} else {
			originStaticLeak = originFetch
		}
		if t.staticRps > 0 {
			t.tickLatencySum += latCdn * w.staticRatio
		}
	} else if len(objectStores) > 0 && s.isReachableFromType("client_ingress", "object_storage") {
		originStaticLeak = t.staticRps
	}
	_ = cdnDeliveredStatic

	// 2. Guardrail WAF bot defense.
	wafs := s.nodesOfType("guardrail_waf")
	passingBots := t.botRps
	if len(wafs) > 0 {
		wafCapBase := 0.0
		for _, r := range wafs {
			wafCapBase += getTierSpec("guardrail_waf", r.tier).CapacityRps * float64(r.replicas)
		}
		wafCap := wafCapBase * w.disruptionFactorFor(wafs, "guardrail_waf")
		wafDemand := t.dynamicTotalRps + originStaticLeak
		rhoWaf := 1.0
		if wafCap > 0 {
			rhoWaf = wafDemand / wafCap
		}
		latWaf := convexQueueLatencyMs(getTierSpec("guardrail_waf", wafs[0].tier).BaseLatencyMs, rhoWaf)
		t.tickLatencySum += latWaf
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoWaf)
		wafDrop := math.Max(0, wafDemand-wafCap)
		t.tickDropped += wafDrop * (t.legitDynamicRps / math.Max(1, wafDemand))
		blockRatio := 0.94
		if wafs[0].node.Config != nil && wafs[0].node.Config.BotBlockRatio != nil {
			blockRatio = *wafs[0].node.Config.BotBlockRatio
		}
		blockedBots := t.botRps * blockRatio
		passingBots = math.Max(0, t.botRps-blockedBots)
		for _, r := range wafs {
			s.recordNodeMetric(r, wafDemand/float64(len(wafs)), rhoWaf, wafDrop/float64(len(wafs)), latWaf)
		}
	} else if t.botRatio >= 0.25 && t.dynamicTotalRps > 150 {
		s.addCrash(CrashDiagnostic{
			ReasonCode: "BOT_FLOOD_UNMITIGATED", Severity: "degraded", Tick: s.globalTick, WaveID: w.waveID,
			NodeID: nil, Message: "High bot/prompt-flood traffic reaching origin without guardrail_waf",
			Metric: fp(t.botRps), Threshold: fp(0),
		})
	}

	// 3. API Gateway + Rate Limiter.
	gateways := s.nodesOfType("api_gateway")
	postEdgeDynamicRps := t.legitDynamicRps + passingBots + originStaticLeak
	if len(gateways) > 0 {
		gwCapBase := 0.0
		configuredLimit := 0.0
		for _, r := range gateways {
			gwCapBase += getTierSpec("api_gateway", r.tier).CapacityRps * float64(r.replicas)
			if r.node.Config != nil && r.node.Config.RateLimitRps != nil {
				configuredLimit += *r.node.Config.RateLimitRps
			}
		}
		gwCap := gwCapBase * w.disruptionFactorFor(gateways, "api_gateway")
		effectiveCap := gwCap
		if configuredLimit > 0 {
			effectiveCap = math.Min(gwCap, configuredLimit)
		}
		gwDemand := postEdgeDynamicRps
		rhoGw := 1.0
		if gwCap > 0 {
			rhoGw = math.Min(gwDemand, effectiveCap) / gwCap
		}
		latGw := convexQueueLatencyMs(getTierSpec("api_gateway", gateways[0].tier).BaseLatencyMs, rhoGw)
		t.tickLatencySum += latGw
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoGw)
		shed := math.Max(0, gwDemand-effectiveCap)
		if shed > 0 {
			legitShare := (t.legitDynamicRps + originStaticLeak) / math.Max(1, gwDemand)
			t.tickDropped += shed * legitShare
			postEdgeDynamicRps = effectiveCap
		}
		for _, r := range gateways {
			s.recordNodeMetric(r, gwDemand/float64(len(gateways)), rhoGw, shed/float64(len(gateways)), latGw)
		}
	}

	// 4. Load Balancer.
	lbs := s.nodesOfType("load_balancer")
	if len(lbs) > 0 {
		azFactor := w.azFactorFor(lbs, false)
		lbCapBase := 0.0
		for _, r := range lbs {
			lbCapBase += getTierSpec("load_balancer", r.tier).CapacityRps * float64(r.replicas)
		}
		lbCap := lbCapBase * azFactor * w.disruptionFactorFor(lbs, "load_balancer")
		lbDemand := postEdgeDynamicRps
		rhoLb := 10.0
		if lbCap > 0 {
			rhoLb = lbDemand / lbCap
		}
		latLb := convexQueueLatencyMs(getTierSpec("load_balancer", lbs[0].tier).BaseLatencyMs, rhoLb)
		t.tickLatencySum += latLb
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoLb)
		lbDrop := math.Max(0, lbDemand-lbCap)
		t.tickDropped += lbDrop
		postEdgeDynamicRps = math.Max(0, lbDemand-lbDrop)
		for _, r := range lbs {
			s.recordNodeMetric(r, lbDemand/float64(len(lbs)), rhoLb, lbDrop/float64(len(lbs)), latLb)
		}
	}

	// 5. App Server + Retry Storm Modeling.
	apps := s.nodesOfType("app_server")
	appPassingRps := postEdgeDynamicRps
	hasImmediateRetry := false
	hasCircuitBreaker := false
	hasBackoff := false
	for _, a := range apps {
		if a.node.Config != nil {
			if a.node.Config.RetryPolicy == "immediate" {
				hasImmediateRetry = true
			}
			if a.node.Config.CircuitBreaker != nil && *a.node.Config.CircuitBreaker {
				hasCircuitBreaker = true
			}
			if a.node.Config.RetryPolicy == "exponential_backoff" {
				hasBackoff = true
			}
		}
	}
	if len(apps) > 0 {
		azFactor := w.azFactorFor(apps, false)
		appCapBase := 0.0
		for _, r := range apps {
			appCapBase += getTierSpec("app_server", r.tier).CapacityRps * float64(r.replicas)
		}
		appCap := appCapBase * azFactor * w.disruptionFactorFor(apps, "app_server")
		amplifiedDemand := postEdgeDynamicRps * w.retryCarryFactor
		rhoApp := 10.0
		if appCap > 0 {
			rhoApp = amplifiedDemand / appCap
		}
		latApp := convexQueueLatencyMs(getTierSpec("app_server", apps[0].tier).BaseLatencyMs, rhoApp)
		t.tickLatencySum += latApp
		t.tickMaxUtil = math.Max(t.tickMaxUtil, rhoApp)
		appDrop := math.Max(0, amplifiedDemand-appCap)
		if appDrop > 0 {
			t.tickDropped += math.Min(postEdgeDynamicRps, appDrop)
			appPassingRps = math.Max(0, postEdgeDynamicRps-math.Min(postEdgeDynamicRps, appDrop))
		}
		for _, r := range apps {
			s.recordNodeMetric(r, amplifiedDemand/float64(len(apps)), rhoApp, appDrop/float64(len(apps)), latApp)
		}
	}

	unoffloadedStatic := 0.0
	if len(cdns) == 0 && w.staticRatio >= 0.4 && len(objectStores) == 0 {
		unoffloadedStatic = t.staticRps
	}
	if unoffloadedStatic > 0 && w.staticRatio >= 0.4 {
		t.tickLatencySum += 45 * (unoffloadedStatic / math.Max(1, t.incomingRps))
		if len(cdns) == 0 {
			var nodeID *string
			if len(apps) > 0 {
				nodeID = sp(apps[0].node.ID)
			}
			s.addCrash(CrashDiagnostic{
				ReasonCode: "ORIGIN_BANDWIDTH_EXHAUSTED", Severity: "degraded", Tick: s.globalTick, WaveID: w.waveID,
				NodeID: nodeID, Message: "Heavy static media traffic hitting origin without dns_cdn and object_storage",
				Metric: fp(unoffloadedStatic), Threshold: fp(0),
			})
		}
	}

	t.cdns = cdns
	t.apps = apps
	t.appPassingRps = appPassingRps
	t.hasImmediateRetry = hasImmediateRetry
	t.hasCircuitBreaker = hasCircuitBreaker
	t.hasBackoff = hasBackoff
}
