package sysdesign

import (
	"fmt"
	"math"
	"sort"
)

func validationErrorResult(spec *Spec, err *ValidationError, purpose string) Result {
	totalWaves := len(spec.PublicWaves)
	if purpose != "run" {
		totalWaves += len(spec.HiddenWaves)
	}
	waves := make([]WavePreview, 0, len(spec.PublicWaves))
	for i, w := range spec.PublicWaves {
		waves = append(waves, WavePreview{WaveID: resolveWaveID(w, i), Visibility: "public", Passed: false, ReasonCode: err.Code})
	}
	firstWaveID := "wave-1"
	if len(spec.PublicWaves) > 0 {
		firstWaveID = resolveWaveID(spec.PublicWaves[0], 0)
	}
	return Result{
		Verdict:               "CE",
		ReasonCode:            err.Code,
		Stars:                 0,
		MonthlyCostUsd:        0,
		InferenceCostUsd:      0,
		InfrastructureCostUsd: 0,
		SloMet:                false,
		Passed:                0,
		Total:                 totalWaves,
		TimeMs:                1,
		MemoryKiB:             1024,
		SystemDesignPreview: Preview{
			Stars:            0,
			MonthlyCostUsd:   0,
			SloMet:           false,
			BottleneckNodeID: nil,
			NodeLoad:         []NodeLoad{},
			Summary:          Summary{P50LatencyMs: 0, P95LatencyMs: 0, P99LatencyMs: 0, ErrorRate: 1, Availability: 0, ThroughputRps: 0, DroppedRps: 0, CacheHitRate: 0, QueueDepthPeak: 0},
			Waves:            waves,
		},
		Crashes: []CrashDiagnostic{{
			ReasonCode: err.Code, Severity: "fatal", Tick: 0, WaveID: firstWaveID, NodeID: nil, Message: err.Message,
		}},
		NodeStats: map[string]NodeAggregateStats{},
	}
}

// Simulate parses and validates a clean SystemDesignSpec + topology JSON string
// and runs the deterministic simulation. It never panics on invalid input; all
// validation failures become CE results with the contract reason code.
func Simulate(specJSON []byte, topologyJSON string, purpose string) (Result, error) {
	if purpose == "" {
		purpose = "submit"
	}
	if purpose != "submit" && purpose != "run" && purpose != "validate" {
		return Result{}, fmt.Errorf("invalid purpose: %s", purpose)
	}
	spec, verr := parseSpec(specJSON)
	if verr != nil {
		return validationErrorResult(&Spec{}, verr, purpose), nil
	}
	topology, terr := validateTopology(topologyJSON, spec)
	if terr != nil {
		return validationErrorResult(spec, terr, purpose), nil
	}
	return simulateValidated(spec, topology, purpose), nil
}

// SimulateWithLimits applies the published per-problem limits before the
// deterministic simulation runs. Only the source byte budget is relevant here
// (the simulator never spawns a process), and a zero budget keeps the historic
// unbounded behaviour for direct callers and parity vectors.
func SimulateWithLimits(specJSON []byte, topologyJSON string, purpose string, maxSourceBytes int64) (Result, error) {
	if maxSourceBytes > 0 && int64(len(topologyJSON)) > maxSourceBytes {
		return validationErrorResult(&Spec{}, &ValidationError{
			Code:    "SOURCE_LIMIT_EXCEEDED",
			Field:   "source",
			Message: fmt.Sprintf("system design source exceeds maxSourceBytes=%d", maxSourceBytes),
		}, purpose), nil
	}
	return Simulate(specJSON, topologyJSON, purpose)
}

type simContext struct {
	spec                  *Spec
	topology              *Topology
	nodeMap               map[string]TopologyNode
	adj                   map[string][]string
	reachable             map[string]bool
	runtimeMap            map[string]*nodeRuntime
	runtimeOrder          []*nodeRuntime
	fallbackTargetIDs     map[string]bool
	infrastructureCostUsd float64
	globalFaults          []FaultInjection
	sla                   SLATargets
	maxP95Ms              float64
	maxP99Ms              float64
	maxErrorRate          float64
	minAvailability       float64
	crashes               []CrashDiagnostic
	wavePreviews          []WavePreview
	globalTick            int
	peakInferenceCostUsd  float64
	overallMaxP95         float64
	publicMaxP50          float64
	publicMaxP95          float64
	publicMaxP99          float64
	publicMaxErrorRate    float64
	publicMinAvailability float64
	publicThroughputRps   float64
	publicDroppedRps      float64
	publicCacheHitRateSum float64
	publicCacheTicks      int
	publicQueuePeak       float64
	passedWaveCount       int
	recordPublicMetrics   bool
}

func (s *simContext) nodesOfType(componentType string) []*nodeRuntime {
	out := []*nodeRuntime{}
	for _, n := range s.topology.Nodes {
		if n.Type == componentType && s.reachable[n.ID] {
			out = append(out, s.runtimeMap[n.ID])
		}
	}
	return out
}

func (s *simContext) hasEdgeBetweenTypes(fromType, toType string) bool {
	for _, e := range s.topology.Edges {
		if !s.reachable[e.From] || !s.reachable[e.To] {
			continue
		}
		if s.nodeMap[e.From].Type == fromType && s.nodeMap[e.To].Type == toType {
			return true
		}
	}
	return false
}

func (s *simContext) isReachableFromType(sourceType, targetType string) bool {
	starts := []string{}
	seen := map[string]bool{}
	for _, n := range s.topology.Nodes {
		if n.Type == sourceType && s.reachable[n.ID] {
			starts = append(starts, n.ID)
			seen[n.ID] = true
		}
	}
	q := append([]string{}, starts...)
	for len(q) > 0 {
		id := q[0]
		q = q[1:]
		if s.nodeMap[id].Type == targetType {
			return true
		}
		for _, nxt := range s.adj[id] {
			if !seen[nxt] {
				seen[nxt] = true
				q = append(q, nxt)
			}
		}
	}
	return false
}

func (s *simContext) addCrash(crash CrashDiagnostic) {
	for _, existing := range s.crashes {
		if existing.WaveID == crash.WaveID && existing.ReasonCode == crash.ReasonCode && sameNodeID(existing.NodeID, crash.NodeID) {
			return
		}
	}
	s.crashes = append(s.crashes, crash)
}

func (s *simContext) recordNodeMetric(r *nodeRuntime, rps, util, dropped, latencyMs float64) {
	r.peakRps = math.Max(r.peakRps, rps)
	r.peakUtilization = math.Max(r.peakUtilization, util)
	r.droppedRpsTotal += dropped
	r.peakLatencyMs = math.Max(r.peakLatencyMs, latencyMs)
	if s.recordPublicMetrics {
		r.publicPeakRps = math.Max(r.publicPeakRps, rps)
		r.publicPeakUtilization = math.Max(r.publicPeakUtilization, util)
		r.publicDroppedRpsTotal += dropped
		r.publicPeakLatencyMs = math.Max(r.publicPeakLatencyMs, latencyMs)
	}
}

func simulateValidated(spec *Spec, topology *Topology, purpose string) Result {
	p := purpose
	if p == "" {
		p = "submit"
	}
	// Reachability graph from client_ingress.
	nodeMap := map[string]TopologyNode{}
	adj := map[string][]string{}
	for _, n := range topology.Nodes {
		nodeMap[n.ID] = n
		adj[n.ID] = nil
	}
	for _, e := range topology.Edges {
		adj[e.From] = append(adj[e.From], e.To)
	}
	reachable := map[string]bool{}
	bfs := []string{}
	for _, n := range topology.Nodes {
		if n.Type == "client_ingress" {
			bfs = append(bfs, n.ID)
			reachable[n.ID] = true
		}
	}
	for len(bfs) > 0 {
		cur := bfs[0]
		bfs = bfs[1:]
		for _, nxt := range adj[cur] {
			if !reachable[nxt] {
				reachable[nxt] = true
				bfs = append(bfs, nxt)
			}
		}
	}

	runtimeMap := map[string]*nodeRuntime{}
	runtimeOrder := make([]*nodeRuntime, 0, len(topology.Nodes))
	infrastructureCostUsd := 0.0
	for _, n := range topology.Nodes {
		cost := computeNodeMonthlyCost(n)
		infrastructureCostUsd += cost
		tier := n.Tier
		if tier == "" {
			tier = "t1_starter"
		}
		replicas := n.Replicas
		if replicas == 0 {
			replicas = 1
		}
		r := &nodeRuntime{node: n, tier: tier, replicas: replicas, monthlyCostUsd: cost}
		runtimeMap[n.ID] = r
		runtimeOrder = append(runtimeOrder, r)
	}
	infrastructureCostUsd = round3(infrastructureCostUsd)

	fallbackTargetIDs := map[string]bool{}
	reachableTypeCounts := map[string]int{}
	for _, n := range topology.Nodes {
		if reachable[n.ID] {
			reachableTypeCounts[n.Type]++
		}
	}
	for _, e := range topology.Edges {
		if e.Kind != "fallback" || !reachable[e.From] || !reachable[e.To] {
			continue
		}
		target := nodeMap[e.To]
		if target.Type == "client_ingress" || computeNodeMonthlyCost(target) <= 0 {
			continue
		}
		if reachableTypeCounts[target.Type] < 2 {
			continue
		}
		fallbackTargetIDs[e.To] = true
	}

	publicWaves := make([]activeWave, 0, len(spec.PublicWaves))
	for i, w := range spec.PublicWaves {
		publicWaves = append(publicWaves, activeWave{wave: w, waveID: resolveWaveID(w, i), visibility: "public"})
	}
	hiddenWaves := []activeWave{}
	if p != "run" {
		for i, w := range spec.HiddenWaves {
			hiddenWaves = append(hiddenWaves, activeWave{wave: w, waveID: resolveWaveID(w, len(publicWaves)+i), visibility: "hidden"})
		}
	}
	activeWaves := append(append([]activeWave{}, publicWaves...), hiddenWaves...)

	globalFaults := append([]FaultInjection{}, spec.FaultSchedules...)
	if p != "run" {
		globalFaults = append(globalFaults, spec.HiddenFaultSchedules...)
	}

	sla := spec.SLA
	maxP95Ms := 0.0
	if sla.MaxP95Ms != nil {
		maxP95Ms = *sla.MaxP95Ms
	}
	maxErrorRate := 0.0
	if sla.MaxErrorRate != nil {
		maxErrorRate = *sla.MaxErrorRate
	}
	hardBudgetUsd := 1e9
	if sla.HardBudgetUsd != nil {
		hardBudgetUsd = *sla.HardBudgetUsd
	} else if sla.MaxMonthlyCostUsd != nil {
		hardBudgetUsd = *sla.MaxMonthlyCostUsd
	}
	silverBudgetUsd := hardBudgetUsd * 0.85
	if sla.SilverBudgetUsd != nil {
		silverBudgetUsd = *sla.SilverBudgetUsd
	}
	goldBudgetUsd := hardBudgetUsd * 0.65
	if sla.GoldBudgetUsd != nil {
		goldBudgetUsd = *sla.GoldBudgetUsd
	}
	maxP99Ms := maxP95Ms * 2.5
	if sla.MaxP99Ms != nil {
		maxP99Ms = *sla.MaxP99Ms
	}
	minAvailability := 1 - maxErrorRate
	if sla.MinAvailability != nil {
		minAvailability = *sla.MinAvailability
	}

	s := &simContext{
		spec:                  spec,
		topology:              topology,
		nodeMap:               nodeMap,
		adj:                   adj,
		reachable:             reachable,
		runtimeMap:            runtimeMap,
		runtimeOrder:          runtimeOrder,
		fallbackTargetIDs:     fallbackTargetIDs,
		infrastructureCostUsd: infrastructureCostUsd,
		globalFaults:          globalFaults,
		sla:                   sla,
		maxP95Ms:              maxP95Ms,
		maxP99Ms:              maxP99Ms,
		maxErrorRate:          maxErrorRate,
		minAvailability:       minAvailability,
		crashes:               []CrashDiagnostic{},
		wavePreviews:          []WavePreview{},
		publicMinAvailability: 1.0,
		recordPublicMetrics:   true,
	}

	for _, entry := range activeWaves {
		s.runWave(entry)
	}

	inferenceCostUsd := round3(s.peakInferenceCostUsd)
	monthlyCostUsd := round3(infrastructureCostUsd + inferenceCostUsd)
	budgetOk := monthlyCostUsd <= hardBudgetUsd
	var fatalCrash *CrashDiagnostic
	for i := range s.crashes {
		if s.crashes[i].Severity == "fatal" {
			fatalCrash = &s.crashes[i]
			break
		}
	}
	allWavesPassed := s.passedWaveCount == len(activeWaves) && fatalCrash == nil
	sloMet := allWavesPassed && budgetOk

	finalReasonCode := "SLO_AND_BUDGET_MET"
	if fatalCrash != nil {
		finalReasonCode = fatalCrash.ReasonCode
	} else if !budgetOk {
		finalReasonCode = "BUDGET_EXCEEDED"
		if inferenceCostUsd > infrastructureCostUsd*0.45 {
			finalReasonCode = "TOKEN_BUDGET_BLOWOUT"
		}
		lastWaveID := "wave-1"
		if len(activeWaves) > 0 {
			lastWaveID = activeWaves[len(activeWaves)-1].waveID
		}
		var nodeID *string
		if inferenceCostUsd > infrastructureCostUsd*0.45 {
			llms := s.nodesOfType("llm_router")
			if len(llms) > 0 {
				nodeID = sp(llms[0].node.ID)
			}
		}
		tick := s.globalTick - 1
		if tick < 0 {
			tick = 0
		}
		s.addCrash(CrashDiagnostic{
			ReasonCode: finalReasonCode, Severity: "fatal", Tick: tick, WaveID: lastWaveID, NodeID: nodeID,
			Message: fmt.Sprintf("Monthly cost $%s exceeded hard budget $%s", formatJSNumber(monthlyCostUsd), formatJSNumber(hardBudgetUsd)),
			Metric:  fp(monthlyCostUsd), Threshold: fp(hardBudgetUsd),
		})
	} else if !allWavesPassed {
		if len(s.crashes) > 0 {
			finalReasonCode = s.crashes[0].ReasonCode
		} else if s.overallMaxP95 > maxP95Ms {
			finalReasonCode = "SLA_LATENCY_EXCEEDED"
		} else {
			finalReasonCode = "SLA_ERROR_RATE_EXCEEDED"
		}
	}

	verdict := "WA"
	if sloMet {
		verdict = "AC"
	}
	stars := 0
	if verdict == "AC" {
		if monthlyCostUsd <= goldBudgetUsd {
			stars = 3
		} else if monthlyCostUsd <= silverBudgetUsd {
			stars = 2
		} else {
			stars = 1
		}
	}

	bottleneckNodeID := (*string)(nil)
	maxNodeUtil := -1.0
	nodeStats := map[string]NodeAggregateStats{}
	for _, r := range runtimeOrder {
		nodeStats[r.node.ID] = NodeAggregateStats{
			NodeID:          r.node.ID,
			Type:            r.node.Type,
			Tier:            r.tier,
			Replicas:        r.replicas,
			MonthlyCostUsd:  r.monthlyCostUsd,
			PeakRps:         round3(r.peakRps),
			PeakUtilization: round3(r.peakUtilization),
			DroppedRpsTotal: round3(r.droppedRpsTotal),
			PeakLatencyMs:   round3(r.peakLatencyMs),
		}
		if r.node.Type != "client_ingress" && r.publicPeakUtilization > maxNodeUtil {
			maxNodeUtil = r.publicPeakUtilization
			bottleneckNodeID = sp(r.node.ID)
		}
	}

	avgCacheHitRate := 0.0
	if s.publicCacheTicks > 0 {
		avgCacheHitRate = round3(s.publicCacheHitRateSum / float64(s.publicCacheTicks))
	}

	nodeLoad := make([]NodeLoad, 0, len(runtimeOrder))
	for _, r := range runtimeOrder {
		nodeLoad = append(nodeLoad, NodeLoad{
			NodeID:          r.node.ID,
			Type:            r.node.Type,
			Tier:            r.tier,
			PeakRps:         round3(r.publicPeakRps),
			CapacityRps:     round3(getTierSpec(r.node.Type, r.tier).CapacityRps * float64(r.replicas)),
			PeakUtilization: round3(r.publicPeakUtilization),
			DroppedRpsTotal: round3(r.publicDroppedRpsTotal),
			Overloaded:      r.publicPeakUtilization >= 1,
		})
	}
	sort.SliceStable(nodeLoad, func(i, j int) bool { return nodeLoad[i].NodeID < nodeLoad[j].NodeID })
	if len(nodeLoad) > 40 {
		nodeLoad = nodeLoad[:40]
	}

	summary := Summary{
		P50LatencyMs:   round3(s.publicMaxP50),
		P95LatencyMs:   round3(s.publicMaxP95),
		P99LatencyMs:   round3(s.publicMaxP99),
		ErrorRate:      round3(s.publicMaxErrorRate),
		Availability:   round3(s.publicMinAvailability),
		ThroughputRps:  round3(s.publicThroughputRps),
		DroppedRps:     round3(s.publicDroppedRps),
		CacheHitRate:   avgCacheHitRate,
		QueueDepthPeak: round3(s.publicQueuePeak),
	}

	timeMs := len(activeWaves) * 4
	if timeMs < 1 {
		timeMs = 1
	}
	if timeMs > 250 {
		timeMs = 250
	}
	return Result{
		Verdict:               verdict,
		ReasonCode:            finalReasonCode,
		Stars:                 stars,
		MonthlyCostUsd:        monthlyCostUsd,
		InferenceCostUsd:      inferenceCostUsd,
		InfrastructureCostUsd: infrastructureCostUsd,
		SloMet:                sloMet,
		Passed:                s.passedWaveCount,
		Total:                 len(activeWaves),
		TimeMs:                timeMs,
		MemoryKiB:             2048 + len(topology.Nodes)*64,
		SystemDesignPreview: Preview{
			Stars:            stars,
			MonthlyCostUsd:   monthlyCostUsd,
			SloMet:           sloMet,
			BottleneckNodeID: bottleneckNodeID,
			NodeLoad:         nodeLoad,
			Summary:          summary,
			Waves:            s.wavePreviews,
		},
		Crashes:   s.crashes,
		NodeStats: nodeStats,
	}
}
