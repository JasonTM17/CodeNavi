// Package sysdesign implements a Go-native simulator for System Design mode
// (sysdesign_sim). It ports the clean judge-sysdesign contract validation,
// traffic-wave physics over the component catalog (edge/CDN/WAF/gateway/LB/
// app, cache stampede, async queue/worker, pgbouncer/replica/search, primary
// and sharded DB, vector DB and LLM router), retry/circuit behavior, SLA,
// crash diagnostics, cost/budget and star grading. Scenario 01 golden values
// are asserted against the clean TypeScript reference in tests.
package sysdesign

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
)

const (
	ScopeLabel = "go-native-sysdesign-simulator-clean-judge-sysdesign-physics-parity"

	maxTopologyNodes = 40
	maxTopologyEdges = 80
	maxNodeReplicas  = 100
	maxReplicaLagMs  = 10000

	monthlyAIPeakSeconds      = 2000.0
	frontierUsdPer1MTokens    = 3.0
	tieredUsdPer1MTokens      = 0.95
	tieredRoutingTokenDemand  = 0.7
	defaultAvgTokensPerReq    = 1500.0
)

// ValidationError mirrors SysDesignValidationError codes.
type ValidationError struct {
	Code    string
	Field   string
	Message string
}

func (e *ValidationError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return e.Code + ": " + e.Field
}

func vErr(code, field, message string) *ValidationError {
	return &ValidationError{Code: code, Field: field, Message: message}
}

type NodeConfig struct {
	RateLimitRps       *float64 `json:"rateLimitRps"`
	BotBlockRatio      *float64 `json:"botBlockRatio"`
	StaticOffloadRatio *float64 `json:"staticOffloadRatio"`
	TtlSeconds         *float64 `json:"ttlSeconds"`
	SingleflightLock   *bool    `json:"singleflightLock"`
	DbPoolSize         *float64 `json:"dbPoolSize"`
	RetryPolicy        string   `json:"retryPolicy"`
	CircuitBreaker     *bool    `json:"circuitBreaker"`
	StandbyMultiAz     *bool    `json:"standbyMultiAz"`
	ShardCount         *float64 `json:"shardCount"`
	ShardKeyQuality    string   `json:"shardKeyQuality"`
	SemanticCache      *bool    `json:"semanticCache"`
	TieredRouting      *bool    `json:"tieredRouting"`
	MaxTokensPerReq    *float64 `json:"maxTokensPerReq"`
	QueueMaxDepth      *float64 `json:"queueMaxDepth"`
	BatchSize          *float64 `json:"batchSize"`
	ReadReplicaRatio   *float64 `json:"readReplicaRatio"`
	ReplicaLagMs       *float64 `json:"replicaLagMs"`
	CacheHitRatio      *float64 `json:"cacheHitRatio"`
}

type TopologyNode struct {
	ID       string      `json:"id"`
	Type     string      `json:"type"`
	Tier     string      `json:"tier"`
	Replicas int         `json:"replicas"`
	Config   *NodeConfig `json:"config"`
}

type TopologyEdge struct {
	From   string   `json:"from"`
	To     string   `json:"to"`
	Kind   string   `json:"kind"`
	Weight *float64 `json:"weight"`
}

type Topology struct {
	Nodes []TopologyNode `json:"nodes"`
	Edges []TopologyEdge `json:"edges"`
}

type FaultInjection struct {
	Kind       string `json:"kind"`
	WaveID     string `json:"waveId"`
	StartTick  *int   `json:"startTick"`
	EndTick    *int   `json:"endTick"`
	TargetType string `json:"targetType"`
	Severity   *float64 `json:"severity"`
	Hidden     *bool  `json:"hidden"`
}

type FaultList []FaultInjection

func (f *FaultList) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "" || trimmed == "null" {
		*f = nil
		return nil
	}
	if strings.HasPrefix(trimmed, "[") {
		var list []FaultInjection
		if err := json.Unmarshal(data, &list); err != nil {
			return err
		}
		*f = list
		return nil
	}
	var one FaultInjection
	if err := json.Unmarshal(data, &one); err != nil {
		return err
	}
	*f = FaultList{one}
	return nil
}

type TrafficWave struct {
	ID              string     `json:"id"`
	WaveID          string     `json:"waveId"`
	Title           string     `json:"title"`
	Visibility      string     `json:"visibility"`
	DurationTicks   *int       `json:"durationTicks"`
	Rps             float64    `json:"rps"`
	ReadRatio       *float64   `json:"readRatio"`
	WriteRatio      *float64   `json:"writeRatio"`
	StaticRatio     *float64   `json:"staticRatio"`
	BotRatio        *float64   `json:"botRatio"`
	AiRatio         *float64   `json:"aiRatio"`
	HotKeySkew      *float64   `json:"hotKeySkew"`
	AvgTokensPerReq *float64   `json:"avgTokensPerReq"`
	CacheBustTick   *int       `json:"cacheBustTick"`
	Fault           *FaultInjection `json:"fault"`
	FaultSchedule   FaultList  `json:"faultSchedule"`
}

type SLATargets struct {
	MaxP95Ms          *float64 `json:"maxP95Ms"`
	MaxP99Ms          *float64 `json:"maxP99Ms"`
	MaxErrorRate      *float64 `json:"maxErrorRate"`
	MinAvailability   *float64 `json:"minAvailability"`
	HardBudgetUsd     *float64 `json:"hardBudgetUsd"`
	SilverBudgetUsd   *float64 `json:"silverBudgetUsd"`
	GoldBudgetUsd     *float64 `json:"goldBudgetUsd"`
	MaxMonthlyCostUsd *float64 `json:"maxMonthlyCostUsd"`
	MinThroughputRps  *float64 `json:"minThroughputRps"`
}

type Spec struct {
	Version              int               `json:"version"`
	World                string            `json:"world"`
	WorldTitle           string            `json:"worldTitle"`
	ScenarioBrief        string            `json:"scenarioBrief"`
	SLA                  SLATargets        `json:"sla"`
	AllowedComponents    []json.RawMessage `json:"allowedComponents"`
	PublicWaves          []TrafficWave     `json:"publicWaves"`
	HiddenWaves          []TrafficWave     `json:"hiddenWaves"`
	StarterTopology      json.RawMessage   `json:"starterTopology"`
	FaultSchedules       []FaultInjection  `json:"faultSchedules"`
	HiddenFaultSchedules []FaultInjection  `json:"hiddenFaultSchedules"`
}

// Deterministic result structures (no wall ms, temp paths, ports or timestamps).

type CrashDiagnostic struct {
	ReasonCode string   `json:"reasonCode"`
	Severity   string   `json:"severity"`
	Tick       int      `json:"tick"`
	WaveID     string   `json:"waveId"`
	NodeID     *string  `json:"nodeId"`
	Message    string   `json:"message"`
	Metric     *float64 `json:"metric,omitempty"`
	Threshold  *float64 `json:"threshold,omitempty"`
}

type NodeAggregateStats struct {
	NodeID           string  `json:"nodeId"`
	Type             string  `json:"type"`
	Tier             string  `json:"tier"`
	Replicas         int     `json:"replicas"`
	MonthlyCostUsd   float64 `json:"monthlyCostUsd"`
	PeakRps          float64 `json:"peakRps"`
	PeakUtilization  float64 `json:"peakUtilization"`
	DroppedRpsTotal  float64 `json:"droppedRpsTotal"`
	PeakLatencyMs    float64 `json:"peakLatencyMs"`
}

type Summary struct {
	P50LatencyMs  float64 `json:"p50LatencyMs"`
	P95LatencyMs  float64 `json:"p95LatencyMs"`
	P99LatencyMs  float64 `json:"p99LatencyMs"`
	ErrorRate     float64 `json:"errorRate"`
	Availability  float64 `json:"availability"`
	ThroughputRps float64 `json:"throughputRps"`
	DroppedRps    float64 `json:"droppedRps"`
	CacheHitRate  float64 `json:"cacheHitRate"`
	QueueDepthPeak float64 `json:"queueDepthPeak"`
}

type NodeLoad struct {
	NodeID           string  `json:"nodeId"`
	Type             string  `json:"type"`
	Tier             string  `json:"tier"`
	PeakRps          float64 `json:"peakRps"`
	CapacityRps      float64 `json:"capacityRps"`
	PeakUtilization  float64 `json:"peakUtilization"`
	DroppedRpsTotal  float64 `json:"droppedRpsTotal"`
	Overloaded       bool    `json:"overloaded"`
}

type WavePreview struct {
	WaveID          string   `json:"waveId"`
	Title           string   `json:"title,omitempty"`
	Visibility      string   `json:"visibility"`
	Passed          bool     `json:"passed"`
	ReasonCode      string   `json:"reasonCode"`
	P95LatencyMs    *float64 `json:"p95LatencyMs,omitempty"`
	P99LatencyMs    *float64 `json:"p99LatencyMs,omitempty"`
	ErrorRate       *float64 `json:"errorRate,omitempty"`
	Availability    *float64 `json:"availability,omitempty"`
	ThroughputRps   *float64 `json:"throughputRps,omitempty"`
	MonthlyCostUsd  *float64 `json:"monthlyCostUsd,omitempty"`
}

type Preview struct {
	Stars            int          `json:"stars"`
	MonthlyCostUsd   float64      `json:"monthlyCostUsd"`
	SloMet           bool         `json:"sloMet"`
	BottleneckNodeID *string      `json:"bottleneckNodeId"`
	NodeLoad         []NodeLoad   `json:"nodeLoad,omitempty"`
	Summary          Summary      `json:"summary"`
	Waves            []WavePreview `json:"waves"`
}

type Result struct {
	Verdict              string                        `json:"verdict"`
	ReasonCode           string                        `json:"reasonCode"`
	Stars                int                           `json:"stars"`
	MonthlyCostUsd       float64                       `json:"monthlyCostUsd"`
	InferenceCostUsd     float64                       `json:"inferenceCostUsd"`
	InfrastructureCostUsd float64                      `json:"infrastructureCostUsd"`
	SloMet               bool                          `json:"sloMet"`
	Passed               int                           `json:"passed"`
	Total                int                           `json:"total"`
	TimeMs               int                           `json:"timeMs"`
	MemoryKiB            int                           `json:"memoryKiB"`
	SystemDesignPreview  Preview                       `json:"systemDesignPreview"`
	Crashes              []CrashDiagnostic             `json:"crashes"`
	NodeStats            map[string]NodeAggregateStats `json:"nodeStats"`
}

func fp(v float64) *float64 { return &v }
func sp(s string) *string   { return &s }

func round3(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	r := math.Floor(v*1000+0.5) / 1000
	if r == 0 {
		return 0
	}
	return r
}

func clamp(v, min, max float64) float64 {
	return math.Min(max, math.Max(min, v))
}

func convexQueueLatencyMs(baseLatencyMs, utilisationRho float64) float64 {
	rho := math.Max(0, utilisationRho)
	denom := 2 * (1 - math.Min(rho, 0.995))
	return baseLatencyMs * (1 + (rho*rho)/denom)
}

func computeNodeMonthlyCost(node TopologyNode) float64 {
	tier := node.Tier
	if tier == "" {
		tier = "t1_starter"
	}
	replicas := node.Replicas
	if replicas == 0 {
		replicas = 1
	}
	spec := getTierSpec(node.Type, tier)
	base := spec.MonthlyCostUsd * float64(replicas)
	if node.Type == "sharded_db" {
		shards := 4.0
		if node.Config != nil && node.Config.ShardCount != nil {
			shards = math.Max(1, *node.Config.ShardCount)
		}
		base = spec.MonthlyCostUsd * shards * float64(replicas)
	}
	if node.Config != nil && node.Config.StandbyMultiAz != nil && *node.Config.StandbyMultiAz {
		mult := 0.65
		if node.Type == "primary_db" || node.Type == "sharded_db" {
			mult = 0.9
		}
		base += spec.MonthlyCostUsd * float64(replicas) * mult
	}
	if node.Type == "redis_cache" && node.Config != nil && node.Config.SemanticCache != nil && *node.Config.SemanticCache {
		base += 45
	}
	return round3(base)
}

func resolveWaveID(wave TrafficWave, index int) string {
	if wave.ID != "" {
		return wave.ID
	}
	if wave.WaveID != "" {
		return wave.WaveID
	}
	return fmt.Sprintf("wave-%d", index+1)
}

func collectActiveFaults(wave TrafficWave, waveID string, tick int, globalFaults []FaultInjection) []FaultInjection {
	all := make([]FaultInjection, 0, len(wave.FaultSchedule)+len(globalFaults)+1)
	if wave.Fault != nil {
		all = append(all, *wave.Fault)
	}
	all = append(all, wave.FaultSchedule...)
	for _, f := range globalFaults {
		if f.WaveID == "" || f.WaveID == waveID {
			all = append(all, f)
		}
	}
	out := make([]FaultInjection, 0, len(all))
	for _, f := range all {
		start := 0
		if f.StartTick != nil {
			start = *f.StartTick
		}
		end := 1000000
		if f.EndTick != nil {
			end = *f.EndTick
		}
		if tick >= start && tick <= end {
			out = append(out, f)
		}
	}
	return out
}

func resolveRequiredAvgTokens(avg *float64) float64 {
	if avg != nil && *avg > 0 {
		return *avg
	}
	return defaultAvgTokensPerReq
}

func resolveEffectiveTokensPerReq(required float64, tiered bool) float64 {
	if tiered {
		return required * tieredRoutingTokenDemand
	}
	return required
}

func resolveLlmPriceUsdPer1M(tiered bool) float64 {
	if tiered {
		return tieredUsdPer1MTokens
	}
	return frontierUsdPer1MTokens
}

func computeTickInferenceCostUsd(ragRps, requiredAvgTokens, usdPer1M float64) float64 {
	return (ragRps * monthlyAIPeakSeconds * requiredAvgTokens / 1000000) * usdPer1M
}

func formatJSNumber(v float64) string {
	return strconv.FormatFloat(v, 'f', -1, 64)
}

func isValidFaultKind(kind string) bool {
	switch kind {
	case "az_outage", "primary_failover", "cache_flush", "bot_flood", "hot_tenant_spike",
		"token_flood", "downstream_slowdown", "node_unhealthy", "deploy_rollout":
		return true
	}
	return false
}

func validateFiniteRange(v *float64, field string, min, max float64) *ValidationError {
	if v == nil || math.IsNaN(*v) || math.IsInf(*v, 0) || *v < min || *v > max {
		return vErr("INVALID_CONFIG", field, "Expected finite number in ["+formatJSNumber(min)+", "+formatJSNumber(max)+"] at "+field)
	}
	return nil
}

func validateConfig(cfg *NodeConfig, nodeField string) *ValidationError {
	if cfg == nil {
		return nil
	}
	check := func(v *float64, key string, min, max float64) *ValidationError {
		if v == nil {
			return nil
		}
		return validateFiniteRange(v, nodeField+".config."+key, min, max)
	}
	if err := check(cfg.RateLimitRps, "rateLimitRps", 0, 1e8); err != nil {
		return err
	}
	if err := check(cfg.BotBlockRatio, "botBlockRatio", 0, 1); err != nil {
		return err
	}
	if err := check(cfg.StaticOffloadRatio, "staticOffloadRatio", 0, 1); err != nil {
		return err
	}
	if err := check(cfg.TtlSeconds, "ttlSeconds", 0, 86400*30); err != nil {
		return err
	}
	if err := check(cfg.DbPoolSize, "dbPoolSize", 1, 10000); err != nil {
		return err
	}
	if cfg.RetryPolicy != "" && cfg.RetryPolicy != "none" && cfg.RetryPolicy != "exponential_backoff" && cfg.RetryPolicy != "immediate" {
		return vErr("INVALID_CONFIG", nodeField+".config.retryPolicy", "")
	}
	if err := check(cfg.ShardCount, "shardCount", 1, 128); err != nil {
		return err
	}
	if cfg.ShardCount != nil && *cfg.ShardCount != math.Trunc(*cfg.ShardCount) {
		return vErr("INVALID_CONFIG", nodeField+".config.shardCount", "")
	}
	if cfg.ShardKeyQuality != "" && cfg.ShardKeyQuality != "balanced" && cfg.ShardKeyQuality != "poor_hot_key" {
		return vErr("INVALID_CONFIG", nodeField+".config.shardKeyQuality", "")
	}
	if err := check(cfg.MaxTokensPerReq, "maxTokensPerReq", 1, 1000000); err != nil {
		return err
	}
	if err := check(cfg.QueueMaxDepth, "queueMaxDepth", 1, 1e9); err != nil {
		return err
	}
	if err := check(cfg.BatchSize, "batchSize", 1, 10000); err != nil {
		return err
	}
	if err := check(cfg.ReadReplicaRatio, "readReplicaRatio", 0, 1); err != nil {
		return err
	}
	if err := check(cfg.ReplicaLagMs, "replicaLagMs", 0, maxReplicaLagMs); err != nil {
		return err
	}
	if err := check(cfg.CacheHitRatio, "cacheHitRatio", 0, 1); err != nil {
		return err
	}
	return nil
}

func parseSpec(raw []byte) (*Spec, *ValidationError) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign", "")
	}
	var known map[string]json.RawMessage
	if err := json.Unmarshal(raw, &known); err != nil {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign", "")
	}
	allowedKeys := map[string]bool{
		"version": true, "world": true, "worldTitle": true, "scenarioBrief": true, "sla": true,
		"allowedComponents": true, "publicWaves": true, "hiddenWaves": true, "starterTopology": true,
		"hiddenFaultSchedules": true, "faultSchedules": true,
	}
	for key := range known {
		if !allowedKeys[key] {
			return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign."+key, "")
		}
	}
	var spec Spec
	if err := json.Unmarshal(raw, &spec); err != nil {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign", "")
	}
	if spec.Version != 1 {
		return nil, vErr("INVALID_SYSTEM_DESIGN_VERSION", "systemDesign.version", "")
	}
	if spec.World == "" {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign.world", "")
	}
	if spec.WorldTitle == "" {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign.worldTitle", "")
	}
	if spec.ScenarioBrief == "" {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SPEC", "systemDesign.scenarioBrief", "")
	}
	if _, ok := known["sla"]; !ok {
		return nil, vErr("INVALID_SYSTEM_DESIGN_SLA", "systemDesign.sla", "")
	}
	if err := validateFiniteRange(spec.SLA.MaxP95Ms, "systemDesign.sla.maxP95Ms", 1, 1e6); err != nil {
		return nil, err
	}
	if err := validateFiniteRange(spec.SLA.MaxErrorRate, "systemDesign.sla.maxErrorRate", 0, 1); err != nil {
		return nil, err
	}
	hardBudget := spec.SLA.HardBudgetUsd
	if hardBudget == nil {
		hardBudget = spec.SLA.MaxMonthlyCostUsd
	}
	if hardBudget != nil {
		if err := validateFiniteRange(hardBudget, "systemDesign.sla.hardBudgetUsd", 0, 1e9); err != nil {
			return nil, err
		}
	}
	if len(spec.AllowedComponents) == 0 || len(spec.AllowedComponents) > 64 {
		return nil, vErr("INVALID_SYSTEM_DESIGN_COMPONENTS", "systemDesign.allowedComponents", "")
	}
	if len(spec.PublicWaves) == 0 || len(spec.PublicWaves) > 20 {
		return nil, vErr("INVALID_SYSTEM_DESIGN_WAVES", "systemDesign.publicWaves", "")
	}
	if len(spec.HiddenWaves) > 50 {
		return nil, vErr("INVALID_SYSTEM_DESIGN_WAVES", "systemDesign.hiddenWaves", "")
	}
	if len(strings.TrimSpace(string(spec.StarterTopology))) == 0 || strings.TrimSpace(string(spec.StarterTopology)) == "null" {
		return nil, vErr("INVALID_SYSTEM_DESIGN_TOPOLOGY", "systemDesign.starterTopology", "")
	}
	if err := validateWaveFaults(spec.PublicWaves, "systemDesign.publicWaves"); err != nil {
		return nil, err
	}
	if err := validateWaveFaults(spec.HiddenWaves, "systemDesign.hiddenWaves"); err != nil {
		return nil, err
	}
	for _, group := range []struct {
		list []FaultInjection
		key  string
	}{{spec.FaultSchedules, "faultSchedules"}, {spec.HiddenFaultSchedules, "hiddenFaultSchedules"}} {
		if len(group.list) > 100 {
			return nil, vErr("INVALID_FAULT_SCHEDULES", "systemDesign."+group.key, "")
		}
		for i, f := range group.list {
			if !isValidFaultKind(f.Kind) {
				return nil, vErr("INVALID_FAULT_KIND", fmt.Sprintf("systemDesign.%s[%d].kind", group.key, i), "")
			}
			if f.TargetType != "" && !hasComponentType(f.TargetType) {
				return nil, vErr("INVALID_FAULT_TARGET", fmt.Sprintf("systemDesign.%s[%d].targetType", group.key, i), "")
			}
		}
	}
	return &spec, nil
}

func validateWaveFaults(waves []TrafficWave, prefix string) *ValidationError {
	check := func(f *FaultInjection, field string) *ValidationError {
		if f == nil {
			return nil
		}
		if !isValidFaultKind(f.Kind) {
			return vErr("INVALID_FAULT_KIND", field+".kind", "")
		}
		if f.TargetType != "" && !hasComponentType(f.TargetType) {
			return vErr("INVALID_FAULT_TARGET", field+".targetType", "")
		}
		return nil
	}
	for i, wave := range waves {
		field := fmt.Sprintf("%s[%d]", prefix, i)
		if err := check(wave.Fault, field+".fault"); err != nil {
			return err
		}
		for j := range wave.FaultSchedule {
			if err := check(&wave.FaultSchedule[j], fmt.Sprintf("%s.faultSchedule[%d]", field, j)); err != nil {
				return err
			}
		}
	}
	return nil
}

func extractAllowedComponentTypes(raw []json.RawMessage) map[string]bool {
	if len(raw) == 0 {
		out := map[string]bool{}
		for k := range componentCatalog {
			out[k] = true
		}
		return out
	}
	set := map[string]bool{}
	for _, entry := range raw {
		trimmed := strings.TrimSpace(string(entry))
		if strings.HasPrefix(trimmed, "\"") {
			var s string
			if json.Unmarshal(entry, &s) == nil && hasComponentType(s) {
				set[s] = true
			}
			continue
		}
		var obj struct {
			Type string `json:"type"`
			ID   string `json:"id"`
			Kind string `json:"kind"`
		}
		if json.Unmarshal(entry, &obj) == nil {
			t := obj.Type
			if t == "" {
				t = obj.Kind
			}
			if t == "" {
				t = obj.ID
			}
			if hasComponentType(t) {
				set[t] = true
			}
		}
	}
	return set
}

func validateTopology(topologyJSON string, spec *Spec) (*Topology, *ValidationError) {
	if strings.TrimSpace(topologyJSON) == "" || len(topologyJSON) > 262144 {
		return nil, vErr("INVALID_TOPOLOGY_JSON", "source", "Topology JSON must be non-empty and <= 256 KiB")
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal([]byte(topologyJSON), &raw); err != nil {
		return nil, vErr("INVALID_TOPOLOGY_JSON", "source", "Malformed topology JSON")
	}
	if raw == nil {
		return nil, vErr("INVALID_TOPOLOGY_JSON", "topology", "Topology must be a JSON object")
	}
	for key := range raw {
		if key != "nodes" && key != "edges" {
			return nil, vErr("INVALID_TOPOLOGY_SCHEMA", "topology."+key, "Unexpected topology key "+key)
		}
	}
	nodesRaw, hasNodes := raw["nodes"]
	edgesRaw, hasEdges := raw["edges"]
	if !hasNodes || !hasEdges {
		return nil, vErr("INVALID_TOPOLOGY_SCHEMA", "topology", "Topology requires nodes and edges arrays")
	}
	var rawNodes []json.RawMessage
	var rawEdges []json.RawMessage
	if json.Unmarshal(nodesRaw, &rawNodes) != nil || json.Unmarshal(edgesRaw, &rawEdges) != nil {
		return nil, vErr("INVALID_TOPOLOGY_SCHEMA", "topology", "Topology requires nodes and edges arrays")
	}
	if len(rawNodes) < 1 || len(rawNodes) > maxTopologyNodes {
		return nil, vErr("NODE_LIMIT_EXCEEDED", "topology.nodes", "Node count must be between 1 and 40")
	}
	if len(rawEdges) > maxTopologyEdges {
		return nil, vErr("EDGE_LIMIT_EXCEEDED", "topology.edges", "Edge count must be <= 80")
	}
	allowed := extractAllowedComponentTypes(spec.AllowedComponents)
	nodeIDs := map[string]bool{}
	nodes := make([]TopologyNode, 0, len(rawNodes))
	for i, rawNode := range rawNodes {
		nf := fmt.Sprintf("topology.nodes[%d]", i)
		var node map[string]json.RawMessage
		if json.Unmarshal(rawNode, &node) != nil || node == nil {
			return nil, vErr("INVALID_NODE", nf, "")
		}
		for key := range node {
			if key != "id" && key != "type" && key != "tier" && key != "replicas" && key != "config" {
				return nil, vErr("INVALID_NODE", nf+"."+key, "")
			}
		}
		var id string
		if rawID, ok := node["id"]; !ok || json.Unmarshal(rawID, &id) != nil || !validIdent(id) {
			return nil, vErr("INVALID_NODE_ID", nf+".id", "")
		}
		if nodeIDs[id] {
			return nil, vErr("DUPLICATE_NODE_ID", nf+".id", "")
		}
		nodeIDs[id] = true
		var typ string
		if rawType, ok := node["type"]; !ok || json.Unmarshal(rawType, &typ) != nil || !hasComponentType(typ) {
			return nil, vErr("UNKNOWN_COMPONENT", nf+".type", "")
		}
		if !allowed[typ] {
			return nil, vErr("DISALLOWED_COMPONENT", nf+".type", "Component "+typ+" is not allowed in this scenario")
		}
		tier := "t1_starter"
		if rawTier, ok := node["tier"]; ok {
			if json.Unmarshal(rawTier, &tier) != nil || !isValidTier(tier) {
				return nil, vErr("INVALID_TIER", nf+".tier", "")
			}
		}
		replicas := 1
		if rawReplicas, ok := node["replicas"]; ok {
			var rf float64
			if json.Unmarshal(rawReplicas, &rf) != nil || rf != math.Trunc(rf) || rf < 1 || rf > maxNodeReplicas {
				return nil, vErr("INVALID_REPLICAS", nf+".replicas", "")
			}
			replicas = int(rf)
		}
		var cfg *NodeConfig
		if rawConfig, ok := node["config"]; ok {
			if strings.TrimSpace(string(rawConfig)) != "null" {
				var knownCfg map[string]json.RawMessage
				if json.Unmarshal(rawConfig, &knownCfg) != nil || knownCfg == nil {
					return nil, vErr("INVALID_CONFIG", nf+".config", "")
				}
				allowedCfg := map[string]bool{
					"rateLimitRps": true, "botBlockRatio": true, "staticOffloadRatio": true, "ttlSeconds": true,
					"singleflightLock": true, "dbPoolSize": true, "retryPolicy": true, "circuitBreaker": true,
					"standbyMultiAz": true, "shardCount": true, "shardKeyQuality": true, "semanticCache": true,
					"tieredRouting": true, "maxTokensPerReq": true, "queueMaxDepth": true, "batchSize": true,
					"readReplicaRatio": true, "replicaLagMs": true, "cacheHitRatio": true,
				}
				for key := range knownCfg {
					if !allowedCfg[key] {
						return nil, vErr("INVALID_CONFIG", nf+".config."+key, "Unknown config key "+key)
					}
				}
				cfg = &NodeConfig{}
				if err := json.Unmarshal(rawConfig, cfg); err != nil {
					return nil, vErr("INVALID_CONFIG", nf+".config", "")
				}
				if rawBool, ok := knownCfg["singleflightLock"]; ok {
					b := (*bool)(nil)
					if json.Unmarshal(rawBool, &b) != nil || b == nil {
						return nil, vErr("INVALID_CONFIG", nf+".config.singleflightLock", "")
					}
					cfg.SingleflightLock = b
				}
				if rawBool, ok := knownCfg["circuitBreaker"]; ok {
					b := (*bool)(nil)
					if json.Unmarshal(rawBool, &b) != nil || b == nil {
						return nil, vErr("INVALID_CONFIG", nf+".config.circuitBreaker", "")
					}
					cfg.CircuitBreaker = b
				}
				if rawBool, ok := knownCfg["standbyMultiAz"]; ok {
					b := (*bool)(nil)
					if json.Unmarshal(rawBool, &b) != nil || b == nil {
						return nil, vErr("INVALID_CONFIG", nf+".config.standbyMultiAz", "")
					}
					cfg.StandbyMultiAz = b
				}
				if rawBool, ok := knownCfg["semanticCache"]; ok {
					b := (*bool)(nil)
					if json.Unmarshal(rawBool, &b) != nil || b == nil {
						return nil, vErr("INVALID_CONFIG", nf+".config.semanticCache", "")
					}
					cfg.SemanticCache = b
				}
				if rawBool, ok := knownCfg["tieredRouting"]; ok {
					b := (*bool)(nil)
					if json.Unmarshal(rawBool, &b) != nil || b == nil {
						return nil, vErr("INVALID_CONFIG", nf+".config.tieredRouting", "")
					}
					cfg.TieredRouting = b
				}
				if err := validateConfig(cfg, nf); err != nil {
					return nil, err
				}
			}
		}
		nodes = append(nodes, TopologyNode{ID: id, Type: typ, Tier: tier, Replicas: replicas, Config: cfg})
	}
	adj := map[string][]string{}
	indegree := map[string]int{}
	for _, n := range nodes {
		adj[n.ID] = nil
		indegree[n.ID] = 0
	}
	edgeKeys := map[string]bool{}
	edges := make([]TopologyEdge, 0, len(rawEdges))
	for i, rawEdge := range rawEdges {
		ef := fmt.Sprintf("topology.edges[%d]", i)
		var edge map[string]json.RawMessage
		if json.Unmarshal(rawEdge, &edge) != nil || edge == nil {
			return nil, vErr("INVALID_EDGE", ef, "")
		}
		for key := range edge {
			if key != "from" && key != "to" && key != "kind" && key != "weight" {
				return nil, vErr("INVALID_EDGE", ef+"."+key, "")
			}
		}
		var from, to string
		if rawFrom, ok := edge["from"]; !ok || json.Unmarshal(rawFrom, &from) != nil || !nodeIDs[from] {
			return nil, vErr("INVALID_EDGE_ENDPOINT", ef+".from", "")
		}
		if rawTo, ok := edge["to"]; !ok || json.Unmarshal(rawTo, &to) != nil || !nodeIDs[to] {
			return nil, vErr("INVALID_EDGE_ENDPOINT", ef+".to", "")
		}
		if from == to {
			return nil, vErr("SELF_LOOP_FORBIDDEN", ef, "")
		}
		kind := "sync"
		if rawKind, ok := edge["kind"]; ok {
			if json.Unmarshal(rawKind, &kind) != nil {
				return nil, vErr("INVALID_EDGE_KIND", ef+".kind", "")
			}
		}
		switch kind {
		case "sync", "async", "read", "write", "static", "fallback":
		default:
			return nil, vErr("INVALID_EDGE_KIND", ef+".kind", "")
		}
		var weight *float64
		if rawWeight, ok := edge["weight"]; ok {
			var w float64
			if json.Unmarshal(rawWeight, &w) != nil || math.IsNaN(w) || w < 0.01 || w > 100 {
				return nil, vErr("INVALID_CONFIG", ef+".weight", "")
			}
			weight = &w
		}
		sig := from + "->" + to + ":" + kind
		if edgeKeys[sig] {
			return nil, vErr("DUPLICATE_EDGE", ef, "")
		}
		edgeKeys[sig] = true
		edges = append(edges, TopologyEdge{From: from, To: to, Kind: kind, Weight: weight})
		adj[from] = append(adj[from], to)
		indegree[to]++
	}
	// Cycle check via Kahn's algorithm.
	queue := []string{}
	for _, n := range nodes {
		if indegree[n.ID] == 0 {
			queue = append(queue, n.ID)
		}
	}
	visited := 0
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		visited++
		for _, next := range adj[cur] {
			indegree[next]--
			if indegree[next] == 0 {
				queue = append(queue, next)
			}
		}
	}
	if visited != len(nodes) {
		return nil, vErr("TOPOLOGY_CYCLE_DETECTED", "topology.edges", "Topology graph must be a DAG")
	}
	ingress := []string{}
	nodeTypeByID := map[string]string{}
	for _, n := range nodes {
		nodeTypeByID[n.ID] = n.Type
		if n.Type == "client_ingress" {
			ingress = append(ingress, n.ID)
		}
	}
	if len(ingress) == 0 {
		return nil, vErr("MISSING_INGRESS", "topology.nodes", "Topology must include at least one client_ingress node")
	}
	reachable := map[string]bool{}
	bfs := append([]string{}, ingress...)
	for _, id := range bfs {
		reachable[id] = true
	}
	for len(bfs) > 0 {
		cur := bfs[0]
		bfs = bfs[1:]
		for _, next := range adj[cur] {
			if !reachable[next] {
				reachable[next] = true
				bfs = append(bfs, next)
			}
		}
	}
	hasService := false
	for id := range reachable {
		t := nodeTypeByID[id]
		if t == "app_server" || t == "worker_pool" || t == "llm_router" {
			hasService = true
			break
		}
	}
	if !hasService {
		return nil, vErr("NO_SERVICE_REACHABILITY", "topology.edges", "client_ingress must have a directed path to at least one service node (app_server, worker_pool, or llm_router)")
	}
	return &Topology{Nodes: nodes, Edges: edges}, nil
}

func validIdent(id string) bool {
	if len(id) < 1 || len(id) > 64 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		ok := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-'
		if !ok {
			return false
		}
	}
	return true
}

type activeWave struct {
	wave       TrafficWave
	waveID     string
	visibility string
}

type nodeRuntime struct {
	node                     TopologyNode
	tier                     string
	replicas                 int
	monthlyCostUsd           float64
	peakRps                  float64
	peakUtilization          float64
	droppedRpsTotal          float64
	peakLatencyMs            float64
	publicPeakRps            float64
	publicPeakUtilization    float64
	publicDroppedRpsTotal    float64
	publicPeakLatencyMs      float64
}

func sameNodeID(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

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
		Verdict:              "CE",
		ReasonCode:           err.Code,
		Stars:                0,
		MonthlyCostUsd:       0,
		InferenceCostUsd:     0,
		InfrastructureCostUsd: 0,
		SloMet:               false,
		Passed:               0,
		Total:                totalWaves,
		TimeMs:               1,
		MemoryKiB:            1024,
		SystemDesignPreview: Preview{
			Stars:          0,
			MonthlyCostUsd: 0,
			SloMet:         false,
			BottleneckNodeID: nil,
			NodeLoad:       []NodeLoad{},
			Summary:        Summary{P50LatencyMs: 0, P95LatencyMs: 0, P99LatencyMs: 0, ErrorRate: 1, Availability: 0, ThroughputRps: 0, DroppedRps: 0, CacheHitRate: 0, QueueDepthPeak: 0},
			Waves:          waves,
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
		// Minimal spec fallback for result shape.
		return validationErrorResult(&Spec{}, verr, purpose), nil
	}
	topology, terr := validateTopology(topologyJSON, spec)
	if terr != nil {
		return validationErrorResult(spec, terr, purpose), nil
	}
	return simulateValidated(spec, topology, purpose), nil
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
	for _, e := range topology.Edges {
		if e.Kind == "fallback" && reachable[e.From] && reachable[e.To] {
			fallbackTargetIDs[e.To] = true
		}
	}

	nodesOfType := func(componentType string) []*nodeRuntime {
		out := []*nodeRuntime{}
		for _, n := range topology.Nodes {
			if n.Type == componentType && reachable[n.ID] {
				out = append(out, runtimeMap[n.ID])
			}
		}
		return out
	}
	hasEdgeBetweenTypes := func(fromType, toType string) bool {
		for _, e := range topology.Edges {
			if !reachable[e.From] || !reachable[e.To] {
				continue
			}
			if nodeMap[e.From].Type == fromType && nodeMap[e.To].Type == toType {
				return true
			}
		}
		return false
	}
	isReachableFromType := func(sourceType, targetType string) bool {
		starts := []string{}
		seen := map[string]bool{}
		for _, n := range topology.Nodes {
			if n.Type == sourceType && reachable[n.ID] {
				starts = append(starts, n.ID)
				seen[n.ID] = true
			}
		}
		q := append([]string{}, starts...)
		for len(q) > 0 {
			id := q[0]
			q = q[1:]
			if nodeMap[id].Type == targetType {
				return true
			}
			for _, nxt := range adj[id] {
				if !seen[nxt] {
					seen[nxt] = true
					q = append(q, nxt)
				}
			}
		}
		return false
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

	crashes := []CrashDiagnostic{}
	wavePreviews := []WavePreview{}
	globalTick := 0
	peakInferenceCostUsd := 0.0
	overallMaxP95 := 0.0
	publicMaxP50 := 0.0
	publicMaxP95 := 0.0
	publicMaxP99 := 0.0
	publicMaxErrorRate := 0.0
	publicMinAvailability := 1.0
	publicThroughputRps := 0.0
	publicDroppedRps := 0.0
	publicCacheHitRateSum := 0.0
	publicCacheTicks := 0
	publicQueuePeak := 0.0
	passedWaveCount := 0
	recordPublicMetrics := true

	addCrash := func(crash CrashDiagnostic) {
		for _, existing := range crashes {
			if existing.WaveID == crash.WaveID && existing.ReasonCode == crash.ReasonCode && sameNodeID(existing.NodeID, crash.NodeID) {
				return
			}
		}
		crashes = append(crashes, crash)
	}
	recordNodeMetric := func(r *nodeRuntime, rps, util, dropped, latencyMs float64) {
		r.peakRps = math.Max(r.peakRps, rps)
		r.peakUtilization = math.Max(r.peakUtilization, util)
		r.droppedRpsTotal += dropped
		r.peakLatencyMs = math.Max(r.peakLatencyMs, latencyMs)
		if recordPublicMetrics {
			r.publicPeakRps = math.Max(r.publicPeakRps, rps)
			r.publicPeakUtilization = math.Max(r.publicPeakUtilization, util)
			r.publicDroppedRpsTotal += dropped
			r.publicPeakLatencyMs = math.Max(r.publicPeakLatencyMs, latencyMs)
		}
	}

	for _, entry := range activeWaves {
		wave := entry.wave
		waveID := entry.waveID
		visibility := entry.visibility
		recordPublicMetrics = visibility == "public"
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
		queueDepth := 0.0
		retryCarryFactor := 1.0
		circuitOpenTicks := 0
		waveMaxP95 := 0.0
		waveMaxP99 := 0.0
		waveTotalDemand := 0.0
		waveTotalDelivered := 0.0
		waveTotalDropped := 0.0
		waveMaxInferenceCost := 0.0
		waveCrashesBefore := len(crashes)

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

		// azFactorFor and disruptionFactorFor close over per-tick fault state.
		var azFaultActive bool
		var disruptionActive bool
		var disruptionFaults []FaultInjection

		azFactorFor := func(nodes []*nodeRuntime, isPrimaryDb bool) float64 {
			if !azFaultActive || len(nodes) == 0 {
				return 1.0
			}
			hasFallbackTarget := false
			for _, n := range nodes {
				if fallbackTargetIDs[n.node.ID] {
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
					addCrash(CrashDiagnostic{
						ReasonCode: "SPOF_DURING_FAILOVER", Severity: "fatal", Tick: globalTick, WaveID: waveID,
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
				addCrash(CrashDiagnostic{
					ReasonCode: "SPOF_DURING_FAILOVER", Severity: "fatal", Tick: globalTick, WaveID: waveID,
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
		disruptionFactorFor := func(nodes []*nodeRuntime, componentType string) float64 {
			if !disruptionActive || len(nodes) == 0 {
				return 1.0
			}
			matches := func(f FaultInjection, kind string) bool {
				target := f.TargetType
				if target == "" {
					target = "app_server"
				}
				return f.Kind == kind && target == componentType
			}
			unhealthy := false
			rollout := false
			for _, f := range disruptionFaults {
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
				addCrash(CrashDiagnostic{
					ReasonCode: reasonCode, Severity: "fatal", Tick: globalTick, WaveID: waveID,
					NodeID: sp(nodes[0].node.ID), Message: message,
					Metric: fp(float64(totalReplicas)), Threshold: fp(2),
				})
				return 0
			}
			return float64(totalReplicas-1) / float64(totalReplicas)
		}

		for localTick := 0; localTick < duration; localTick++ {
			faults := collectActiveFaults(wave, waveID, localTick, globalFaults)
			hasFault := func(kind string) bool {
				for _, f := range faults {
					if f.Kind == kind {
						return true
					}
				}
				return false
			}
			azFaultActive = hasFault("az_outage") || hasFault("primary_failover")
			cacheFlushActive := hasFault("cache_flush") || (wave.CacheBustTick != nil && localTick == *wave.CacheBustTick)
			botFloodActive := hasFault("bot_flood")
			hotSpikeActive := hasFault("hot_tenant_spike")
			tokenFloodActive := hasFault("token_flood")
			slowdownActive := hasFault("downstream_slowdown")
			disruptionFaults = []FaultInjection{}
			for _, f := range faults {
				if f.Kind == "node_unhealthy" || f.Kind == "deploy_rollout" {
					disruptionFaults = append(disruptionFaults, f)
				}
			}
			disruptionActive = len(disruptionFaults) > 0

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

			tickLatencySum := 2.0
			tickDropped := 0.0
			tickMaxUtil := 0.0

			// 1. DNS / CDN & Object Storage static offload.
			cdns := nodesOfType("dns_cdn")
			objectStores := nodesOfType("object_storage")
			originStaticLeak := staticRps
			cdnDeliveredStatic := 0.0
			if len(cdns) > 0 {
				cdnCap := 0.0
				for _, r := range cdns {
					cdnCap += getTierSpec("dns_cdn", r.tier).CapacityRps * float64(r.replicas)
				}
				hasObj := len(objectStores) > 0 && isReachableFromType("dns_cdn", "object_storage")
				offload := 0.75
				if hasObj {
					offload = 0.93
				}
				if cdns[0].node.Config != nil && cdns[0].node.Config.StaticOffloadRatio != nil {
					offload = *cdns[0].node.Config.StaticOffloadRatio
				}
				served := math.Min(staticRps, cdnCap)
				droppedCdn := math.Max(0, staticRps-cdnCap)
				tickDropped += droppedCdn
				rhoCdn := 1.0
				if cdnCap > 0 {
					rhoCdn = staticRps / cdnCap
				}
				latCdn := convexQueueLatencyMs(getTierSpec("dns_cdn", cdns[0].tier).BaseLatencyMs, rhoCdn)
				tickMaxUtil = math.Max(tickMaxUtil, rhoCdn)
				for _, r := range cdns {
					recordNodeMetric(r, staticRps/float64(len(cdns)), rhoCdn, droppedCdn/float64(len(cdns)), latCdn)
				}
				cdnDeliveredStatic = served * offload
				originFetch := served - cdnDeliveredStatic
				if hasObj {
					objCapBase := 0.0
					for _, r := range objectStores {
						objCapBase += getTierSpec("object_storage", r.tier).CapacityRps * float64(r.replicas)
					}
					objCap := objCapBase * disruptionFactorFor(objectStores, "object_storage")
					objServed := math.Min(originFetch, objCap)
					objDropped := math.Max(0, originFetch-objCap)
					tickDropped += objDropped
					cdnDeliveredStatic += objServed
					originStaticLeak = 0
					rhoObj := 1.0
					if objCap > 0 {
						rhoObj = originFetch / objCap
					}
					for _, r := range objectStores {
						recordNodeMetric(r, originFetch/float64(len(objectStores)), rhoObj, objDropped/float64(len(objectStores)), 15)
					}
				} else {
					originStaticLeak = originFetch
				}
				if staticRps > 0 {
					tickLatencySum += latCdn * staticRatio
				}
			} else if len(objectStores) > 0 && isReachableFromType("client_ingress", "object_storage") {
				originStaticLeak = staticRps
			}
			_ = cdnDeliveredStatic

			// 2. Guardrail WAF bot defense.
			wafs := nodesOfType("guardrail_waf")
			passingBots := botRps
			if len(wafs) > 0 {
				wafCapBase := 0.0
				for _, r := range wafs {
					wafCapBase += getTierSpec("guardrail_waf", r.tier).CapacityRps * float64(r.replicas)
				}
				wafCap := wafCapBase * disruptionFactorFor(wafs, "guardrail_waf")
				wafDemand := dynamicTotalRps + originStaticLeak
				rhoWaf := 1.0
				if wafCap > 0 {
					rhoWaf = wafDemand / wafCap
				}
				latWaf := convexQueueLatencyMs(getTierSpec("guardrail_waf", wafs[0].tier).BaseLatencyMs, rhoWaf)
				tickLatencySum += latWaf
				tickMaxUtil = math.Max(tickMaxUtil, rhoWaf)
				wafDrop := math.Max(0, wafDemand-wafCap)
				tickDropped += wafDrop * (legitDynamicRps / math.Max(1, wafDemand))
				blockRatio := 0.94
				if wafs[0].node.Config != nil && wafs[0].node.Config.BotBlockRatio != nil {
					blockRatio = *wafs[0].node.Config.BotBlockRatio
				}
				blockedBots := botRps * blockRatio
				passingBots = math.Max(0, botRps-blockedBots)
				for _, r := range wafs {
					recordNodeMetric(r, wafDemand/float64(len(wafs)), rhoWaf, wafDrop/float64(len(wafs)), latWaf)
				}
			} else if botRatio >= 0.25 && dynamicTotalRps > 150 {
				addCrash(CrashDiagnostic{
					ReasonCode: "BOT_FLOOD_UNMITIGATED", Severity: "degraded", Tick: globalTick, WaveID: waveID,
					NodeID: nil, Message: "High bot/prompt-flood traffic reaching origin without guardrail_waf",
					Metric: fp(botRps), Threshold: fp(0),
				})
			}

			// 3. API Gateway + Rate Limiter.
			gateways := nodesOfType("api_gateway")
			postEdgeDynamicRps := legitDynamicRps + passingBots + originStaticLeak
			if len(gateways) > 0 {
				gwCapBase := 0.0
				configuredLimit := 0.0
				for _, r := range gateways {
					gwCapBase += getTierSpec("api_gateway", r.tier).CapacityRps * float64(r.replicas)
					if r.node.Config != nil && r.node.Config.RateLimitRps != nil {
						configuredLimit += *r.node.Config.RateLimitRps
					}
				}
				gwCap := gwCapBase * disruptionFactorFor(gateways, "api_gateway")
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
				tickLatencySum += latGw
				tickMaxUtil = math.Max(tickMaxUtil, rhoGw)
				shed := math.Max(0, gwDemand-effectiveCap)
				if shed > 0 {
					legitShare := legitDynamicRps / math.Max(1, gwDemand)
					tickDropped += shed * legitShare
					postEdgeDynamicRps = effectiveCap
				}
				for _, r := range gateways {
					recordNodeMetric(r, gwDemand/float64(len(gateways)), rhoGw, shed/float64(len(gateways)), latGw)
				}
			}

			// 4. Load Balancer.
			lbs := nodesOfType("load_balancer")
			if len(lbs) > 0 {
				azFactor := azFactorFor(lbs, false)
				lbCapBase := 0.0
				for _, r := range lbs {
					lbCapBase += getTierSpec("load_balancer", r.tier).CapacityRps * float64(r.replicas)
				}
				lbCap := lbCapBase * azFactor * disruptionFactorFor(lbs, "load_balancer")
				rhoLb := 10.0
				if lbCap > 0 {
					rhoLb = postEdgeDynamicRps / lbCap
				}
				latLb := convexQueueLatencyMs(getTierSpec("load_balancer", lbs[0].tier).BaseLatencyMs, rhoLb)
				tickLatencySum += latLb
				tickMaxUtil = math.Max(tickMaxUtil, rhoLb)
				lbDrop := math.Max(0, postEdgeDynamicRps-lbCap)
				tickDropped += lbDrop
				postEdgeDynamicRps = math.Max(0, postEdgeDynamicRps-lbDrop)
				for _, r := range lbs {
					recordNodeMetric(r, postEdgeDynamicRps/float64(len(lbs)), rhoLb, lbDrop/float64(len(lbs)), latLb)
				}
			}

			// 5. App Server + Retry Storm Modeling.
			apps := nodesOfType("app_server")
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
				azFactor := azFactorFor(apps, false)
				appCapBase := 0.0
				for _, r := range apps {
					appCapBase += getTierSpec("app_server", r.tier).CapacityRps * float64(r.replicas)
				}
				appCap := appCapBase * azFactor * disruptionFactorFor(apps, "app_server")
				amplifiedDemand := postEdgeDynamicRps * retryCarryFactor
				rhoApp := 10.0
				if appCap > 0 {
					rhoApp = amplifiedDemand / appCap
				}
				latApp := convexQueueLatencyMs(getTierSpec("app_server", apps[0].tier).BaseLatencyMs, rhoApp)
				tickLatencySum += latApp
				tickMaxUtil = math.Max(tickMaxUtil, rhoApp)
				appDrop := math.Max(0, amplifiedDemand-appCap)
				if appDrop > 0 {
					tickDropped += math.Min(postEdgeDynamicRps, appDrop)
					appPassingRps = math.Max(0, postEdgeDynamicRps-math.Min(postEdgeDynamicRps, appDrop))
				}
				for _, r := range apps {
					recordNodeMetric(r, amplifiedDemand/float64(len(apps)), rhoApp, appDrop/float64(len(apps)), latApp)
				}
			}

			unoffloadedStatic := 0.0
			if len(cdns) == 0 && staticRatio >= 0.4 && len(objectStores) == 0 {
				unoffloadedStatic = staticRps
			}
			if unoffloadedStatic > 0 && staticRatio >= 0.4 {
				tickLatencySum += 45 * (unoffloadedStatic / math.Max(1, incomingRps))
				if len(cdns) == 0 {
					var nodeID *string
					if len(apps) > 0 {
						nodeID = sp(apps[0].node.ID)
					}
					addCrash(CrashDiagnostic{
						ReasonCode: "ORIGIN_BANDWIDTH_EXHAUSTED", Severity: "degraded", Tick: globalTick, WaveID: waveID,
						NodeID: nodeID, Message: "Heavy static media traffic hitting origin without dns_cdn and object_storage",
						Metric: fp(unoffloadedStatic), Threshold: fp(0),
					})
				}
			}

			// 6. Cache (Redis) + Stampede Physics.
			caches := nodesOfType("redis_cache")
			dynamicReadRps := appPassingRps * readRatio * (1 - aiRatio*0.5)
			dynamicWriteRps := appPassingRps * writeRatio
			dbReadRps := dynamicReadRps
			tickCacheHitRate := 0.0
			if len(caches) > 0 && isReachableFromType("client_ingress", "redis_cache") {
				azFactor := azFactorFor(caches, false)
				cacheCapBase := 0.0
				for _, r := range caches {
					cacheCapBase += getTierSpec("redis_cache", r.tier).CapacityRps * float64(r.replicas)
				}
				cacheCap := cacheCapBase * azFactor * disruptionFactorFor(caches, "redis_cache")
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
				ttlExpiryStampede := ttl > 0 && ttl <= 30 && localTick > 0 && localTick%5 == 0 && dynamicReadRps > 1200
				if cacheFlushActive || ttlExpiryStampede {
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
				tickLatencySum += latCache
				tickMaxUtil = math.Max(tickMaxUtil, rhoCache)
				cacheDrop := math.Max(0, dynamicReadRps-cacheCap)
				tickDropped += cacheDrop
				tickCacheHitRate = effectiveHit
				dbReadRps = math.Max(0, dynamicReadRps-cacheDrop) * (1 - effectiveHit) * stampedeMult
				if stampedeMult > 1.5 {
					addCrash(CrashDiagnostic{
						ReasonCode: "CACHE_STAMPEDE_OVERLOAD", Severity: "fatal", Tick: globalTick, WaveID: waveID,
						NodeID: sp(caches[0].node.ID),
						Message: "Cache flush/TTL expiry triggered thundering herd without singleflightLock: true",
						Metric: fp(dbReadRps), Threshold: fp(dynamicReadRps * (1 - baseHit)),
					})
				}
				for _, r := range caches {
					recordNodeMetric(r, dynamicReadRps/float64(len(caches)), rhoCache, cacheDrop/float64(len(caches)), latCache)
				}
			}

			// 7. Async Queue + Worker Pool Buffering.
			queues := nodesOfType("message_queue")
			workers := nodesOfType("worker_pool")
			dbWriteRps := dynamicWriteRps
			hasAsyncWritePath := len(queues) > 0 && (hasEdgeBetweenTypes("app_server", "message_queue") || isReachableFromType("app_server", "message_queue"))
			if hasAsyncWritePath && dynamicWriteRps > 0 {
				azFactorQ := azFactorFor(queues, false)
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
				qCap := qCapBase * azFactorQ * disruptionFactorFor(queues, "message_queue")
				rhoQ := 10.0
				if qCap > 0 {
					rhoQ = dynamicWriteRps / qCap
				}
				latQ := convexQueueLatencyMs(getTierSpec("message_queue", queues[0].tier).BaseLatencyMs, rhoQ)
				tickLatencySum += latQ * writeRatio
				tickMaxUtil = math.Max(tickMaxUtil, rhoQ)
				queueDepth += dynamicWriteRps
				if queueDepth > maxDepth {
					overflow := queueDepth - maxDepth
					queueDepth = maxDepth
					tickDropped += overflow
					addCrash(CrashDiagnostic{
						ReasonCode: "QUEUE_BACKLOG_OVERFLOW", Severity: "fatal", Tick: globalTick, WaveID: waveID,
						NodeID: sp(queues[0].node.ID),
						Message: "Message queue backlog exceeded maxDepth due to missing or under-provisioned worker_pool",
						Metric: fp(queueDepth + overflow), Threshold: fp(maxDepth),
					})
				}
				if len(workers) > 0 && isReachableFromType("message_queue", "worker_pool") {
					azFactorW := azFactorFor(workers, false)
					workerCapBase := 0.0
					for _, r := range workers {
						workerCapBase += getTierSpec("worker_pool", r.tier).CapacityRps * float64(r.replicas)
					}
					workerCap := workerCapBase * azFactorW * disruptionFactorFor(workers, "worker_pool")
					drained := math.Min(queueDepth, workerCap)
					queueDepth -= drained
					dbWriteRps = drained
					rhoW := 1.0
					if workerCap > 0 {
						rhoW = drained / workerCap
					}
					for _, r := range workers {
						recordNodeMetric(r, drained/float64(len(workers)), rhoW, 0, getTierSpec("worker_pool", r.tier).BaseLatencyMs)
					}
				} else {
					dbWriteRps = 0
					if localTick == duration-1 && queueDepth > 0 {
						addCrash(CrashDiagnostic{
							ReasonCode: "QUEUE_BACKLOG_OVERFLOW", Severity: "fatal", Tick: globalTick, WaveID: waveID,
							NodeID: sp(queues[0].node.ID),
							Message: "message_queue has no downstream worker_pool draining queued writes",
							Metric: fp(queueDepth), Threshold: fp(0),
						})
					}
				}
				if visibility == "public" {
					publicQueuePeak = math.Max(publicQueuePeak, queueDepth)
				}
				for _, r := range queues {
					recordNodeMetric(r, dynamicWriteRps/float64(len(queues)), rhoQ, 0, latQ)
				}
			}

			// 8. Connection Pool Demand & PgBouncer + Read Replica / Search / Primary / Sharded DB.
			primaryDbs := nodesOfType("primary_db")
			shardedDbs := nodesOfType("sharded_db")
			readReplicas := nodesOfType("read_replica")
			searchIndexes := nodesOfType("search_index")
			pgbouncers := nodesOfType("pgbouncer_pooler")

			outboundConns := 0.0
			for _, a := range apps {
				pool := 20.0
				if a.node.Config != nil && a.node.Config.DbPoolSize != nil {
					pool = *a.node.Config.DbPoolSize
				}
				outboundConns += float64(a.replicas) * pool
			}
			for _, w := range workers {
				pool := 10.0
				if w.node.Config != nil && w.node.Config.DbPoolSize != nil {
					pool = *w.node.Config.DbPoolSize
				}
				outboundConns += float64(w.replicas) * pool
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
				tickLatencySum += latPgb
				for _, r := range pgbouncers {
					recordNodeMetric(r, pgbDemand/float64(len(pgbouncers)), rhoPgb, 0, latPgb)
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
					addCrash(CrashDiagnostic{
						ReasonCode: "REPLICA_LAG_STALE_READS", Severity: "degraded", Tick: globalTick, WaveID: waveID,
						NodeID: sp(readReplicas[0].node.ID),
						Message: fmt.Sprintf("replicaLagMs=%s routes %d%% of replica reads back to primary", formatJSNumber(replicaLagMs), int(pct)),
						Metric: fp(replicaLagMs), Threshold: fp(200),
					})
				}
				rrDisruption := disruptionFactorFor(readReplicas, "read_replica")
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
				tickLatencySum += latRr * readRatio
				tickMaxUtil = math.Max(tickMaxUtil, rhoRr)
				rrDrop := math.Max(0, rrDemand-effCap)
				tickDropped += rrDrop
				primaryReadRps = dbReadRps - rrDemand
				for _, r := range readReplicas {
					recordNodeMetric(r, rrDemand/float64(len(readReplicas)), rhoRr, rrDrop/float64(len(readReplicas)), latRr)
				}
			}

			if len(searchIndexes) > 0 && primaryReadRps > 0 {
				searchDemand := primaryReadRps * 0.45
				searchCapBase := 0.0
				for _, r := range searchIndexes {
					searchCapBase += getTierSpec("search_index", r.tier).CapacityRps * float64(r.replicas)
				}
				searchCap := searchCapBase * disruptionFactorFor(searchIndexes, "search_index")
				rhoSearch := 10.0
				if searchCap > 0 {
					rhoSearch = searchDemand / searchCap
				}
				latSearch := convexQueueLatencyMs(getTierSpec("search_index", searchIndexes[0].tier).BaseLatencyMs, rhoSearch)
				tickLatencySum += latSearch * 0.35
				tickMaxUtil = math.Max(tickMaxUtil, rhoSearch)
				searchDrop := math.Max(0, searchDemand-searchCap)
				tickDropped += searchDrop
				primaryReadRps -= searchDemand
				for _, r := range searchIndexes {
					recordNodeMetric(r, searchDemand/float64(len(searchIndexes)), rhoSearch, searchDrop/float64(len(searchIndexes)), latSearch)
				}
			}

			downstreamErrorRps := 0.0
			slowdownPenalty := 1.0
			if slowdownActive {
				slowdownPenalty = 1.65
			}

			if len(shardedDbs) > 0 {
				azFactor := azFactorFor(shardedDbs, true)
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
				sdbDisruption := disruptionFactorFor(shardedDbs, "sharded_db")
				maxConns := sdbTier.MaxConnections * shards * replicas * sdbDisruption
				if dbIncomingConns > maxConns {
					addCrash(CrashDiagnostic{
						ReasonCode: "CONN_POOL_EXHAUSTED", Severity: "fatal", Tick: globalTick, WaveID: waveID,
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
				totalSdbDemand := (primaryReadRps + dbWriteRps) * retryCarryFactor
				totalSdbCapBase := sdbTier.CapacityRps * shards * replicas
				totalSdbCap := totalSdbCapBase * azFactor * sdbDisruption
				singleShardCap := sdbTier.CapacityRps * replicas * azFactor * sdbDisruption
				rhoSdb := 10.0
				if totalSdbCap > 0 {
					rhoSdb = totalSdbDemand / totalSdbCap
				}
				if quality == "poor_hot_key" {
					hotShare := math.Max(0.75, hotKeySkew)
					hotShardDemand := totalSdbDemand * hotShare
					hotRho := 10.0
					if singleShardCap > 0 {
						hotRho = hotShardDemand / singleShardCap
					}
					rhoSdb = math.Max(rhoSdb, hotRho)
					if hotShardDemand > singleShardCap {
						addCrash(CrashDiagnostic{
							ReasonCode: "HOT_SHARD_SKEW", Severity: "fatal", Tick: globalTick, WaveID: waveID,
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
				if azFaultActive && azFactor > 0 {
					latSdb += 15
				}
				tickLatencySum += latSdb
				tickMaxUtil = math.Max(tickMaxUtil, rhoSdb)
				for _, r := range shardedDbs {
					recordNodeMetric(r, totalSdbDemand/float64(len(shardedDbs)), rhoSdb, downstreamErrorRps/float64(len(shardedDbs)), latSdb)
				}
			}

			if len(primaryDbs) > 0 {
				azFactor := azFactorFor(primaryDbs, true)
				pdb := primaryDbs[0]
				pdbTier := getTierSpec("primary_db", pdb.tier)
				totalReplicas := 0
				for _, r := range primaryDbs {
					totalReplicas += r.replicas
				}
				pdbDisruption := disruptionFactorFor(primaryDbs, "primary_db")
				maxConns := pdbTier.MaxConnections * float64(totalReplicas) * pdbDisruption
				if dbIncomingConns > maxConns {
					addCrash(CrashDiagnostic{
						ReasonCode: "CONN_POOL_EXHAUSTED", Severity: "fatal", Tick: globalTick, WaveID: waveID,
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
				effWriteDemand := dbWriteRps * primaryShare * retryCarryFactor
				effReadDemand := primaryReadRps * primaryShare * retryCarryFactor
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
					addCrash(CrashDiagnostic{
						ReasonCode: "DB_WRITE_IOPS_SATURATED", Severity: "fatal", Tick: globalTick, WaveID: waveID,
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
				if azFaultActive && azFactor > 0 {
					latDb += 18
				}
				tickLatencySum += latDb
				tickMaxUtil = math.Max(tickMaxUtil, rhoDb)
				for _, r := range primaryDbs {
					recordNodeMetric(r, (effWriteDemand+effReadDemand)/float64(len(primaryDbs)), rhoDb, downstreamErrorRps/float64(len(primaryDbs)), latDb)
				}
			}

			// 9. World 4 AI / RAG (Vector DB & LLM Router).
			vectorDbs := nodesOfType("vector_db")
			llmRouters := nodesOfType("llm_router")
			if aiRatio > 0 {
				aiRps := appPassingRps * aiRatio
				hasSemanticCache := false
				for _, c := range caches {
					if c.node.Config != nil && c.node.Config.SemanticCache != nil && *c.node.Config.SemanticCache {
						hasSemanticCache = true
						break
					}
				}
				semHit := 0.0
				if hasSemanticCache {
					semHit = 0.52
					effectiveExactHit := tickCacheHitRate
					semanticHit := clamp(semHit*aiRatio, 0, 1)
					tickCacheHitRate = clamp(1-(1-effectiveExactHit)*(1-semanticHit), 0, 1)
				}
				ragRps := aiRps * (1 - semHit)
				if len(vectorDbs) > 0 {
					azFactorV := azFactorFor(vectorDbs, false)
					vecCapBase := 0.0
					for _, r := range vectorDbs {
						vecCapBase += getTierSpec("vector_db", r.tier).CapacityRps * float64(r.replicas)
					}
					vecCap := vecCapBase * azFactorV * disruptionFactorFor(vectorDbs, "vector_db")
					rhoVec := 10.0
					if vecCap > 0 {
						rhoVec = ragRps / vecCap
					}
					latVec := convexQueueLatencyMs(getTierSpec("vector_db", vectorDbs[0].tier).BaseLatencyMs, rhoVec)
					tickLatencySum += latVec * aiRatio
					tickMaxUtil = math.Max(tickMaxUtil, rhoVec)
					vecDrop := math.Max(0, ragRps-vecCap)
					downstreamErrorRps += vecDrop
					for _, r := range vectorDbs {
						recordNodeMetric(r, ragRps/float64(len(vectorDbs)), rhoVec, vecDrop/float64(len(vectorDbs)), latVec)
					}
				} else {
					tickLatencySum += 140 * aiRatio
					addCrash(CrashDiagnostic{
						ReasonCode: "VECTOR_INDEX_MISSING", Severity: "degraded", Tick: globalTick, WaveID: waveID,
						NodeID: nil, Message: "RAG workload executed without vector_db",
					})
				}
				if len(llmRouters) > 0 {
					azFactorL := azFactorFor(llmRouters, false)
					llmLiveFactor := azFactorL * disruptionFactorFor(llmRouters, "llm_router")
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
					requiredAvgTokens := resolveRequiredAvgTokens(wave.AvgTokensPerReq)
					for _, r := range llmRouters {
						if r.node.Config != nil && r.node.Config.MaxTokensPerReq != nil && *r.node.Config.MaxTokensPerReq < requiredAvgTokens {
							addCrash(CrashDiagnostic{
								ReasonCode: "CONTEXT_BUDGET_TRUNCATED", Severity: "fatal", Tick: globalTick, WaveID: waveID,
								NodeID: sp(r.node.ID),
								Message: fmt.Sprintf("llm_router maxTokensPerReq (%s) truncates context below the wave's required average of %s tokens/request", formatJSNumber(*r.node.Config.MaxTokensPerReq), formatJSNumber(requiredAvgTokens)),
								Metric: fp(*r.node.Config.MaxTokensPerReq), Threshold: fp(requiredAvgTokens),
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
					llmDemand := ragRps * retryCarryFactor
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
					latLlm := convexQueueLatencyMs(baseLlmLat*slowdownPenalty, rhoLlm)
					tickLatencySum += latLlm * aiRatio
					tickMaxUtil = math.Max(tickMaxUtil, rhoLlm)
					llmDrop := math.Max(0, llmDemand-effectiveLlmCap)
					downstreamErrorRps += llmDrop
					if tokenSaturated {
						addCrash(CrashDiagnostic{
							ReasonCode: "TOKEN_CAPACITY_SATURATED", Severity: "fatal", Tick: globalTick, WaveID: waveID,
							NodeID: sp(llmRouters[0].node.ID),
							Message: fmt.Sprintf("Token demand (%s tok/s) exceeded llm_router token throughput (%s tok/s)", formatJSNumber(round3(tokenDemand)), formatJSNumber(round3(llmTokenCap))),
							Metric: fp(round3(tokenDemand)), Threshold: fp(round3(llmTokenCap)),
						})
					}
					usdPer1M := resolveLlmPriceUsdPer1M(tiered)
					tickInferenceCost := computeTickInferenceCostUsd(ragRps, requiredAvgTokens, usdPer1M)
					waveMaxInferenceCost = math.Max(waveMaxInferenceCost, tickInferenceCost)
					peakInferenceCostUsd = math.Max(peakInferenceCostUsd, tickInferenceCost)
					for _, r := range llmRouters {
						recordNodeMetric(r, llmDemand/float64(len(llmRouters)), rhoLlm, llmDrop/float64(len(llmRouters)), latLlm)
					}
				} else {
					addCrash(CrashDiagnostic{
						ReasonCode: "LLM_ROUTER_MISSING", Severity: "fatal", Tick: globalTick, WaveID: waveID,
						NodeID: nil, Message: "AI workload requires a reachable llm_router node",
					})
					downstreamErrorRps += ragRps
				}
			}

			// 10. Downstream drop accounting & Retry Storm Cascade update.
			totalTickDownstreamDrop := math.Min(appPassingRps, downstreamErrorRps)
			tickDropped += totalTickDownstreamDrop
			downstreamErrRatio := 0.0
			if appPassingRps > 0 {
				downstreamErrRatio = totalTickDownstreamDrop / appPassingRps
			}
			if hasCircuitBreaker && downstreamErrRatio > 0.35 {
				circuitOpenTicks++
				retryCarryFactor = 1.0
			} else if hasImmediateRetry && (downstreamErrRatio > 0.02 || tickMaxUtil > 0.96) {
				retryCarryFactor = 2.4
				var nodeID *string
				if len(apps) > 0 {
					nodeID = sp(apps[0].node.ID)
				}
				addCrash(CrashDiagnostic{
					ReasonCode: "RETRY_STORM_CASCADE", Severity: "fatal", Tick: globalTick, WaveID: waveID,
					NodeID: nodeID,
					Message: "retryPolicy === \"immediate\" amplified downstream drops by 2.4x causing a retry storm cascade",
					Metric: fp(2.4), Threshold: fp(1.2),
				})
			} else if hasBackoff && downstreamErrRatio > 0.02 {
				retryCarryFactor = 1.08
			} else {
				retryCarryFactor = 1.0
			}

			expectedServiceRps := math.Max(1, staticRps+legitDynamicRps)
			effectiveDrop := math.Min(expectedServiceRps, tickDropped)
			deliveredRps := math.Max(0, expectedServiceRps-effectiveDrop)
			tickErrorRate := clamp(effectiveDrop/expectedServiceRps, 0, 1)
			tickP50 := round3(tickLatencySum * 0.85)
			tickP95 := round3(tickLatencySum * 1.35)
			tickP99 := round3(tickLatencySum * 1.85)

			waveMaxP95 = math.Max(waveMaxP95, tickP95)
			waveMaxP99 = math.Max(waveMaxP99, tickP99)
			waveTotalDemand += expectedServiceRps
			waveTotalDelivered += deliveredRps
			waveTotalDropped += effectiveDrop

			overallMaxP95 = math.Max(overallMaxP95, tickP95)
			if visibility == "public" {
				publicMaxP50 = math.Max(publicMaxP50, tickP50)
				publicMaxP95 = math.Max(publicMaxP95, tickP95)
				publicMaxP99 = math.Max(publicMaxP99, tickP99)
				publicMaxErrorRate = math.Max(publicMaxErrorRate, tickErrorRate)
				publicMinAvailability = math.Min(publicMinAvailability, 1-tickErrorRate)
				publicThroughputRps = math.Max(publicThroughputRps, deliveredRps)
				publicDroppedRps += effectiveDrop
				if len(caches) > 0 || len(cdns) > 0 {
					publicCacheHitRateSum += tickCacheHitRate
					publicCacheTicks++
				}
			}
			_ = circuitOpenTicks
			globalTick++
		}

		waveErrorRate := 0.0
		if waveTotalDemand > 0 {
			waveErrorRate = clamp(waveTotalDropped/waveTotalDemand, 0, 1)
		}
		waveAvailability := round3(1 - waveErrorRate)
		waveThroughput := round3(waveTotalDelivered / float64(duration))
		waveNewCrashes := crashes[waveCrashesBefore:]
		var waveFatal *CrashDiagnostic
		for i := range waveNewCrashes {
			if waveNewCrashes[i].Severity == "fatal" {
				waveFatal = &waveNewCrashes[i]
				break
			}
		}
		waveMonthlyCost := round3(infrastructureCostUsd + waveMaxInferenceCost)

		waveReasonCode := "SLO_MET"
		wavePassed := true
		if waveFatal != nil {
			wavePassed = false
			waveReasonCode = waveFatal.ReasonCode
		} else if waveMaxP95 > maxP95Ms || waveMaxP99 > maxP99Ms {
			wavePassed = false
			if len(waveNewCrashes) > 0 {
				waveReasonCode = waveNewCrashes[0].ReasonCode
			} else {
				waveReasonCode = "SLA_LATENCY_EXCEEDED"
			}
		} else if waveErrorRate > maxErrorRate || waveAvailability < minAvailability {
			wavePassed = false
			if len(waveNewCrashes) > 0 {
				waveReasonCode = waveNewCrashes[0].ReasonCode
			} else {
				waveReasonCode = "SLA_ERROR_RATE_EXCEEDED"
			}
		} else if sla.MinThroughputRps != nil && waveThroughput < *sla.MinThroughputRps {
			wavePassed = false
			waveReasonCode = "SLA_THROUGHPUT_BELOW_TARGET"
		}
		if wavePassed {
			passedWaveCount++
		}
		if visibility == "public" {
			wavePreviews = append(wavePreviews, WavePreview{
				WaveID:         waveID,
				Title:          wave.Title,
				Visibility:     "public",
				Passed:         wavePassed,
				ReasonCode:     waveReasonCode,
				P95LatencyMs:   fp(round3(waveMaxP95)),
				P99LatencyMs:   fp(round3(waveMaxP99)),
				ErrorRate:      fp(round3(waveErrorRate)),
				Availability:   fp(waveAvailability),
				ThroughputRps:  fp(waveThroughput),
				MonthlyCostUsd: fp(waveMonthlyCost),
			})
		}
	}

	inferenceCostUsd := round3(peakInferenceCostUsd)
	monthlyCostUsd := round3(infrastructureCostUsd + inferenceCostUsd)
	budgetOk := monthlyCostUsd <= hardBudgetUsd
	var fatalCrash *CrashDiagnostic
	for i := range crashes {
		if crashes[i].Severity == "fatal" {
			fatalCrash = &crashes[i]
			break
		}
	}
	allWavesPassed := passedWaveCount == len(activeWaves) && fatalCrash == nil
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
			llms := nodesOfType("llm_router")
			if len(llms) > 0 {
				nodeID = sp(llms[0].node.ID)
			}
		}
		tick := globalTick - 1
		if tick < 0 {
			tick = 0
		}
		addCrash(CrashDiagnostic{
			ReasonCode: finalReasonCode, Severity: "fatal", Tick: tick, WaveID: lastWaveID, NodeID: nodeID,
			Message: fmt.Sprintf("Monthly cost $%s exceeded hard budget $%s", formatJSNumber(monthlyCostUsd), formatJSNumber(hardBudgetUsd)),
			Metric: fp(monthlyCostUsd), Threshold: fp(hardBudgetUsd),
		})
	} else if !allWavesPassed {
		if len(crashes) > 0 {
			finalReasonCode = crashes[0].ReasonCode
		} else if overallMaxP95 > maxP95Ms {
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
	if publicCacheTicks > 0 {
		avgCacheHitRate = round3(publicCacheHitRateSum / float64(publicCacheTicks))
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
		P50LatencyMs:   round3(publicMaxP50),
		P95LatencyMs:   round3(publicMaxP95),
		P99LatencyMs:   round3(publicMaxP99),
		ErrorRate:      round3(publicMaxErrorRate),
		Availability:   round3(publicMinAvailability),
		ThroughputRps:  round3(publicThroughputRps),
		DroppedRps:     round3(publicDroppedRps),
		CacheHitRate:   avgCacheHitRate,
		QueueDepthPeak: round3(publicQueuePeak),
	}

	timeMs := len(activeWaves) * 4
	if timeMs < 1 {
		timeMs = 1
	}
	if timeMs > 250 {
		timeMs = 250
	}
	return Result{
		Verdict:              verdict,
		ReasonCode:           finalReasonCode,
		Stars:                stars,
		MonthlyCostUsd:       monthlyCostUsd,
		InferenceCostUsd:     inferenceCostUsd,
		InfrastructureCostUsd: infrastructureCostUsd,
		SloMet:               sloMet,
		Passed:               passedWaveCount,
		Total:                len(activeWaves),
		TimeMs:               timeMs,
		MemoryKiB:            2048 + len(topology.Nodes)*64,
		SystemDesignPreview: Preview{
			Stars:            stars,
			MonthlyCostUsd:   monthlyCostUsd,
			SloMet:           sloMet,
			BottleneckNodeID: bottleneckNodeID,
			NodeLoad:         nodeLoad,
			Summary:          summary,
			Waves:            wavePreviews,
		},
		Crashes:   crashes,
		NodeStats: nodeStats,
	}
}
