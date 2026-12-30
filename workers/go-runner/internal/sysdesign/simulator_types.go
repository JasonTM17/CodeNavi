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
	"strconv"
	"strings"
)

const (
	ScopeLabel = "go-native-sysdesign-simulator-clean-judge-sysdesign-physics-parity"

	maxTopologyNodes = 40
	maxTopologyEdges = 80
	maxNodeReplicas  = 100
	maxReplicaLagMs  = 10000

	monthlyAIPeakSeconds     = 2000.0
	frontierUsdPer1MTokens   = 3.0
	tieredUsdPer1MTokens     = 0.95
	tieredRoutingTokenDemand = 0.7
	defaultAvgTokensPerReq   = 1500.0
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
	Kind       string   `json:"kind"`
	WaveID     string   `json:"waveId"`
	StartTick  *int     `json:"startTick"`
	EndTick    *int     `json:"endTick"`
	TargetType string   `json:"targetType"`
	Severity   *float64 `json:"severity"`
	Hidden     *bool    `json:"hidden"`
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
	ID              string          `json:"id"`
	WaveID          string          `json:"waveId"`
	Title           string          `json:"title"`
	Visibility      string          `json:"visibility"`
	DurationTicks   *int            `json:"durationTicks"`
	Rps             float64         `json:"rps"`
	ReadRatio       *float64        `json:"readRatio"`
	WriteRatio      *float64        `json:"writeRatio"`
	StaticRatio     *float64        `json:"staticRatio"`
	BotRatio        *float64        `json:"botRatio"`
	AiRatio         *float64        `json:"aiRatio"`
	HotKeySkew      *float64        `json:"hotKeySkew"`
	AvgTokensPerReq *float64        `json:"avgTokensPerReq"`
	CacheBustTick   *int            `json:"cacheBustTick"`
	Fault           *FaultInjection `json:"fault"`
	FaultSchedule   FaultList       `json:"faultSchedule"`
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
	NodeID          string  `json:"nodeId"`
	Type            string  `json:"type"`
	Tier            string  `json:"tier"`
	Replicas        int     `json:"replicas"`
	MonthlyCostUsd  float64 `json:"monthlyCostUsd"`
	PeakRps         float64 `json:"peakRps"`
	PeakUtilization float64 `json:"peakUtilization"`
	DroppedRpsTotal float64 `json:"droppedRpsTotal"`
	PeakLatencyMs   float64 `json:"peakLatencyMs"`
}

type Summary struct {
	P50LatencyMs   float64 `json:"p50LatencyMs"`
	P95LatencyMs   float64 `json:"p95LatencyMs"`
	P99LatencyMs   float64 `json:"p99LatencyMs"`
	ErrorRate      float64 `json:"errorRate"`
	Availability   float64 `json:"availability"`
	ThroughputRps  float64 `json:"throughputRps"`
	DroppedRps     float64 `json:"droppedRps"`
	CacheHitRate   float64 `json:"cacheHitRate"`
	QueueDepthPeak float64 `json:"queueDepthPeak"`
}

type NodeLoad struct {
	NodeID          string  `json:"nodeId"`
	Type            string  `json:"type"`
	Tier            string  `json:"tier"`
	PeakRps         float64 `json:"peakRps"`
	CapacityRps     float64 `json:"capacityRps"`
	PeakUtilization float64 `json:"peakUtilization"`
	DroppedRpsTotal float64 `json:"droppedRpsTotal"`
	Overloaded      bool    `json:"overloaded"`
}

type WavePreview struct {
	WaveID         string   `json:"waveId"`
	Title          string   `json:"title,omitempty"`
	Visibility     string   `json:"visibility"`
	Passed         bool     `json:"passed"`
	ReasonCode     string   `json:"reasonCode"`
	P95LatencyMs   *float64 `json:"p95LatencyMs,omitempty"`
	P99LatencyMs   *float64 `json:"p99LatencyMs,omitempty"`
	ErrorRate      *float64 `json:"errorRate,omitempty"`
	Availability   *float64 `json:"availability,omitempty"`
	ThroughputRps  *float64 `json:"throughputRps,omitempty"`
	MonthlyCostUsd *float64 `json:"monthlyCostUsd,omitempty"`
}

type Preview struct {
	Stars            int           `json:"stars"`
	MonthlyCostUsd   float64       `json:"monthlyCostUsd"`
	SloMet           bool          `json:"sloMet"`
	BottleneckNodeID *string       `json:"bottleneckNodeId"`
	NodeLoad         []NodeLoad    `json:"nodeLoad,omitempty"`
	Summary          Summary       `json:"summary"`
	Waves            []WavePreview `json:"waves"`
}

type Result struct {
	Verdict               string                        `json:"verdict"`
	ReasonCode            string                        `json:"reasonCode"`
	Stars                 int                           `json:"stars"`
	MonthlyCostUsd        float64                       `json:"monthlyCostUsd"`
	InferenceCostUsd      float64                       `json:"inferenceCostUsd"`
	InfrastructureCostUsd float64                       `json:"infrastructureCostUsd"`
	SloMet                bool                          `json:"sloMet"`
	Passed                int                           `json:"passed"`
	Total                 int                           `json:"total"`
	TimeMs                int                           `json:"timeMs"`
	MemoryKiB             int                           `json:"memoryKiB"`
	SystemDesignPreview   Preview                       `json:"systemDesignPreview"`
	Crashes               []CrashDiagnostic             `json:"crashes"`
	NodeStats             map[string]NodeAggregateStats `json:"nodeStats"`
}

type activeWave struct {
	wave       TrafficWave
	waveID     string
	visibility string
}

type nodeRuntime struct {
	node                  TopologyNode
	tier                  string
	replicas              int
	monthlyCostUsd        float64
	peakRps               float64
	peakUtilization       float64
	droppedRpsTotal       float64
	peakLatencyMs         float64
	publicPeakRps         float64
	publicPeakUtilization float64
	publicDroppedRpsTotal float64
	publicPeakLatencyMs   float64
}

func fp(v float64) *float64 { return &v }
func sp(s string) *string   { return &s }

func sameNodeID(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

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
