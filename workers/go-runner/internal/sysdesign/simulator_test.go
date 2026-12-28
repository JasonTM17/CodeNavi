package sysdesign

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type sysProblem struct {
	SystemDesign       json.RawMessage     `json:"systemDesign"`
	ReferenceSolutions map[string]string   `json:"referenceSolutions"`
	StarterCode        map[string]string   `json:"starterCode"`
	MutantSolutions    map[string][]string `json:"mutantSolutions"`
}

type sysCaseSummary struct {
	Name                 string                        `json:"name"`
	Purpose              string                        `json:"purpose"`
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

type sysdesignSummary struct {
	SchemaVersion           int              `json:"schemaVersion"`
	ScopeLabel              string           `json:"scopeLabel"`
	ScenarioSlug            string           `json:"scenarioSlug"`
	GoldenVectorSource      string           `json:"goldenVectorSource"`
	PortedComponentTypes    []string         `json:"portedComponentTypesSorted"`
	PortedComponentCount    int              `json:"portedComponentCount"`
	CaseCount               int              `json:"caseCount"`
	ReferenceMatchesGolden  bool             `json:"referenceMatchesGolden"`
	StarterMatchesGolden    bool             `json:"starterMatchesGolden"`
	MutantsMatchGolden      bool             `json:"mutantsMatchGolden"`
	MissingIngressRejected  bool             `json:"missingIngressRejected"`
	DisallowedComponentRejected bool         `json:"disallowedComponentRejected"`
	OverloadNegativeDetected bool            `json:"overloadNegativeDetected"`
	Cases                   []sysCaseSummary `json:"cases"`
}

func writeSysdesignSummary(t *testing.T, summary sysdesignSummary) {
	t.Helper()
	dir := os.Getenv("CODENAVI_P16M_SUMMARY_DIR")
	if dir == "" {
		return
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatalf("mkdir summary dir: %v", err)
	}
	raw, err := json.MarshalIndent(summary, "", "  ")
	if err != nil {
		t.Fatalf("marshal summary: %v", err)
	}
	raw = append(raw, '\n')
	if err := os.WriteFile(filepath.Join(dir, "sysdesign.json"), raw, 0o600); err != nil {
		t.Fatalf("write summary: %v", err)
	}
}

func loadViralBlogProblem(t *testing.T) sysProblem {
	t.Helper()
	problemPath := filepath.Join("..", "..", "..", "..", "content", "problems", "system-design", "01-viral-blog-launch", "problem.json")
	raw, err := os.ReadFile(problemPath)
	if err != nil {
		t.Fatalf("read clean sysdesign problem: %v", err)
	}
	var problem sysProblem
	if err := json.Unmarshal(raw, &problem); err != nil {
		t.Fatalf("parse sysdesign problem: %v", err)
	}
	if len(problem.SystemDesign) == 0 || problem.ReferenceSolutions["sysdesign_sim"] == "" || len(problem.MutantSolutions["sysdesign_sim"]) != 3 {
		t.Fatalf("sysdesign problem fixtures missing")
	}
	return problem
}

func mustSimulate(t *testing.T, specJSON []byte, topology, purpose string) Result {
	t.Helper()
	res, err := Simulate(specJSON, topology, purpose)
	if err != nil {
		t.Fatalf("Simulate error: %v", err)
	}
	return res
}

func TestPhase16SysdesignSimulatorCleanScenarioParityAndNegatives(t *testing.T) {
	problem := loadViralBlogProblem(t)
	specRaw := []byte(problem.SystemDesign)
	ref := problem.ReferenceSolutions["sysdesign_sim"]
	starter := problem.StarterCode["sysdesign_sim"]
	mutants := problem.MutantSolutions["sysdesign_sim"]

	type testCase struct {
		name    string
		topo    string
		purpose string
		verify  func(t *testing.T, res Result)
	}
	cases := []testCase{
		{
			name: "reference_submit", topo: ref, purpose: "submit",
			verify: func(t *testing.T, res Result) {
				assertSys(t, res, "AC", "SLO_AND_BUDGET_MET", 3, 253, true)
				if res.Passed != 2 || res.Total != 2 {
					t.Fatalf("reference waves passed/total expected 2/2 got %d/%d", res.Passed, res.Total)
				}
				if len(res.SystemDesignPreview.NodeLoad) != 6 || countOverloaded(res) != 0 {
					t.Fatalf("reference nodeLoad expected 6/0 overloaded, got %d/%d", len(res.SystemDesignPreview.NodeLoad), countOverloaded(res))
				}
				if len(res.Crashes) != 0 {
					t.Fatalf("reference expected 0 crashes, got %+v", res.Crashes)
				}
				if res.SystemDesignPreview.Summary.P50LatencyMs != 23.688 || res.SystemDesignPreview.Summary.P95LatencyMs != 37.622 || res.SystemDesignPreview.Summary.P99LatencyMs != 51.556 {
					t.Fatalf("reference latency summary drifted: %+v", res.SystemDesignPreview.Summary)
				}
				if res.SystemDesignPreview.Summary.CacheHitRate != 0.86 || res.SystemDesignPreview.Summary.ThroughputRps != 1800 {
					t.Fatalf("reference cache/throughput summary drifted: %+v", res.SystemDesignPreview.Summary)
				}
				if res.SystemDesignPreview.BottleneckNodeID == nil || *res.SystemDesignPreview.BottleneckNodeID != "db" {
					t.Fatalf("reference bottleneck expected db, got %v", res.SystemDesignPreview.BottleneckNodeID)
				}
				if len(res.SystemDesignPreview.Waves) != 1 || !res.SystemDesignPreview.Waves[0].Passed || res.SystemDesignPreview.Waves[0].ReasonCode != "SLO_MET" {
					t.Fatalf("reference public wave preview unexpected: %+v", res.SystemDesignPreview.Waves)
				}
				if res.NodeStats["db"].PeakUtilization != 0.859 || res.NodeStats["db"].PeakRps != 601.344 || res.NodeStats["app"].PeakRps != 2880 || res.NodeStats["app"].PeakUtilization != 0.655 {
					t.Fatalf("reference nodeStats unexpected: db=%+v app=%+v", res.NodeStats["db"], res.NodeStats["app"])
				}
			},
		},
		{
			name: "reference_run_public_only", topo: ref, purpose: "run",
			verify: func(t *testing.T, res Result) {
				assertSys(t, res, "AC", "SLO_AND_BUDGET_MET", 3, 253, true)
				if res.Passed != 1 || res.Total != 1 {
					t.Fatalf("run purpose must exclude hidden wave: passed=%d total=%d", res.Passed, res.Total)
				}
				if len(res.SystemDesignPreview.NodeLoad) != 6 || countOverloaded(res) != 0 {
					t.Fatalf("run purpose nodeLoad unexpected")
				}
			},
		},
		{
			name: "starter_submit", topo: starter, purpose: "submit",
			verify: func(t *testing.T, res Result) {
				assertSys(t, res, "WA", "ORIGIN_BANDWIDTH_EXHAUSTED", 0, 70, false)
				if len(res.SystemDesignPreview.NodeLoad) != 3 || countOverloaded(res) != 1 {
					t.Fatalf("starter nodeLoad expected 3/1, got %d/%d", len(res.SystemDesignPreview.NodeLoad), countOverloaded(res))
				}
				if len(res.Crashes) == 0 {
					t.Fatalf("starter must produce crash diagnostics")
				}
				c := res.Crashes[0]
				if c.ReasonCode != "ORIGIN_BANDWIDTH_EXHAUSTED" || c.NodeID == nil || *c.NodeID != "app" || c.Metric == nil || *c.Metric != 720 || c.Threshold == nil || *c.Threshold != 0 || c.Tick != 0 || c.WaveID != "wave-launch-baseline" {
					t.Fatalf("starter first crash unexpected: %+v", c)
				}
			},
		},
		{
			name: "mutant0_no_cdn_cache", topo: mutants[0], purpose: "submit",
			verify: func(t *testing.T, res Result) {
				assertSys(t, res, "WA", "DB_WRITE_IOPS_SATURATED", 0, 190, false)
				if len(res.SystemDesignPreview.NodeLoad) != 3 || countOverloaded(res) != 1 {
					t.Fatalf("mutant0 nodeLoad expected 3/1")
				}
				if len(res.Crashes) == 0 || res.Crashes[0].ReasonCode != "ORIGIN_BANDWIDTH_EXHAUSTED" || res.Crashes[0].NodeID == nil || *res.Crashes[0].NodeID != "app" {
					t.Fatalf("mutant0 first crash unexpected: %+v", res.Crashes)
				}
			},
		},
		{
			name: "mutant1_cdn_without_read_cache", topo: mutants[1], purpose: "submit",
			verify: func(t *testing.T, res Result) {
				assertSys(t, res, "WA", "SLA_LATENCY_EXCEEDED", 0, 210, false)
				if len(res.SystemDesignPreview.NodeLoad) != 4 || countOverloaded(res) != 1 {
					t.Fatalf("mutant1 nodeLoad expected 4/1")
				}
				if len(res.Crashes) != 0 {
					t.Fatalf("mutant1 expected latency-only failure without crashes, got %+v", res.Crashes)
				}
			},
		},
		{
			name: "mutant2_overprovisioned_budget", topo: mutants[2], purpose: "submit",
			verify: func(t *testing.T, res Result) {
				assertSys(t, res, "WA", "BUDGET_EXCEEDED", 0, 640, false)
				if len(res.SystemDesignPreview.NodeLoad) != 4 || countOverloaded(res) != 0 {
					t.Fatalf("mutant2 nodeLoad expected 4/0")
				}
				if len(res.Crashes) == 0 || res.Crashes[0].ReasonCode != "BUDGET_EXCEEDED" || res.Crashes[0].NodeID != nil || res.Crashes[0].Metric == nil || *res.Crashes[0].Metric != 640 || res.Crashes[0].Threshold == nil || *res.Crashes[0].Threshold != 350 {
					t.Fatalf("mutant2 budget crash unexpected: %+v", res.Crashes)
				}
			},
		},
		{
			name: "negative_missing_ingress", topo: `{"nodes":[{"id":"app","type":"app_server","tier":"t1_starter","replicas":1},{"id":"db","type":"primary_db","tier":"t1_starter","replicas":1}],"edges":[{"from":"app","to":"db"}]}`, purpose: "submit",
			verify: func(t *testing.T, res Result) {
				if res.Verdict != "CE" || res.ReasonCode != "MISSING_INGRESS" || res.Stars != 0 || res.SloMet || res.Total != 2 || res.Passed != 0 {
					t.Fatalf("missing ingress unexpected: %+v", res)
				}
				if len(res.Crashes) != 1 || res.Crashes[0].ReasonCode != "MISSING_INGRESS" || res.Crashes[0].WaveID != "wave-launch-baseline" || res.Crashes[0].NodeID != nil {
					t.Fatalf("missing ingress crash unexpected: %+v", res.Crashes)
				}
				if len(res.SystemDesignPreview.Waves) != 1 || res.SystemDesignPreview.Waves[0].ReasonCode != "MISSING_INGRESS" || res.SystemDesignPreview.Waves[0].Passed {
					t.Fatalf("missing ingress wave preview unexpected: %+v", res.SystemDesignPreview.Waves)
				}
			},
		},
		{
			name: "negative_disallowed_component", topo: strings.Replace(ref, `"type": "dns_cdn"`, `"type": "guardrail_waf"`, 1), purpose: "submit",
			verify: func(t *testing.T, res Result) {
				if res.Verdict != "CE" || res.ReasonCode != "DISALLOWED_COMPONENT" || res.Total != 2 {
					t.Fatalf("disallowed component unexpected: %s/%s", res.Verdict, res.ReasonCode)
				}
			},
		},
		{
			name: "negative_overload_undersized_app_and_db", topo: `{"nodes":[{"id":"ingress","type":"client_ingress"},{"id":"cdn","type":"dns_cdn","tier":"t1_starter","replicas":1,"config":{"staticOffloadRatio":0.9}},{"id":"lb","type":"load_balancer","tier":"t1_starter","replicas":1},{"id":"app","type":"app_server","tier":"t1_starter","replicas":1,"config":{"dbPoolSize":20}},{"id":"cache","type":"redis_cache","tier":"t1_starter","replicas":1,"config":{"ttlSeconds":120,"singleflightLock":true}},{"id":"db","type":"primary_db","tier":"t1_starter","replicas":1}],"edges":[{"from":"ingress","to":"cdn"},{"from":"cdn","to":"lb"},{"from":"lb","to":"app"},{"from":"app","to":"cache"},{"from":"app","to":"db"}]}`, purpose: "submit",
			verify: func(t *testing.T, res Result) {
				if res.Verdict != "WA" || res.SloMet || res.Stars != 0 {
					t.Fatalf("overload negative expected WA/not SLO, got %s slo=%t stars=%d reason=%s", res.Verdict, res.SloMet, res.Stars, res.ReasonCode)
				}
				if countOverloaded(res) < 1 {
					t.Fatalf("overload negative expected at least one overloaded node, got %+v", res.SystemDesignPreview.NodeLoad)
				}
			},
		},
	}

	summary := sysdesignSummary{
		SchemaVersion:        1,
		ScopeLabel:           ScopeLabel,
		ScenarioSlug:         "01-viral-blog-launch",
		GoldenVectorSource:   "tests/sysdesign/golden-vectors.json",
		PortedComponentTypes: sortedComponentTypes(),
		PortedComponentCount: len(componentCatalog),
		CaseCount:            len(cases),
		Cases:                make([]sysCaseSummary, 0, len(cases)),
	}
	resultsByName := map[string]Result{}
	for _, tc := range cases {
		res := mustSimulate(t, specRaw, tc.topo, tc.purpose)
		resultsByName[tc.name] = res
		tc.verify(t, res)
		summary.Cases = append(summary.Cases, sysCaseSummary{
			Name:                 tc.name,
			Purpose:              tc.purpose,
			Verdict:              res.Verdict,
			ReasonCode:           res.ReasonCode,
			Stars:                res.Stars,
			MonthlyCostUsd:       res.MonthlyCostUsd,
			InferenceCostUsd:     res.InferenceCostUsd,
			InfrastructureCostUsd: res.InfrastructureCostUsd,
			SloMet:               res.SloMet,
			Passed:               res.Passed,
			Total:                res.Total,
			TimeMs:               res.TimeMs,
			MemoryKiB:            res.MemoryKiB,
			SystemDesignPreview:  res.SystemDesignPreview,
			Crashes:              res.Crashes,
			NodeStats:            res.NodeStats,
		})
	}
	summary.ReferenceMatchesGolden = resultsByName["reference_submit"].Verdict == "AC" && resultsByName["reference_submit"].MonthlyCostUsd == 253 && resultsByName["reference_submit"].Stars == 3
	summary.StarterMatchesGolden = resultsByName["starter_submit"].Verdict == "WA" && resultsByName["starter_submit"].ReasonCode == "ORIGIN_BANDWIDTH_EXHAUSTED" && resultsByName["starter_submit"].MonthlyCostUsd == 70
	summary.MutantsMatchGolden = resultsByName["mutant0_no_cdn_cache"].ReasonCode == "DB_WRITE_IOPS_SATURATED" &&
		resultsByName["mutant1_cdn_without_read_cache"].ReasonCode == "SLA_LATENCY_EXCEEDED" &&
		resultsByName["mutant2_overprovisioned_budget"].ReasonCode == "BUDGET_EXCEEDED"
	summary.MissingIngressRejected = resultsByName["negative_missing_ingress"].Verdict == "CE" && resultsByName["negative_missing_ingress"].ReasonCode == "MISSING_INGRESS"
	summary.DisallowedComponentRejected = resultsByName["negative_disallowed_component"].Verdict == "CE" && resultsByName["negative_disallowed_component"].ReasonCode == "DISALLOWED_COMPONENT"
	summary.OverloadNegativeDetected = resultsByName["negative_overload_undersized_app_and_db"].Verdict == "WA" && countOverloaded(resultsByName["negative_overload_undersized_app_and_db"]) >= 1

	// Determinism: repeat run yields identical result.
	repeat := mustSimulate(t, specRaw, ref, "submit")
	first := resultsByName["reference_submit"]
	firstJSON, _ := json.Marshal(first)
	repeatJSON, _ := json.Marshal(repeat)
	if string(firstJSON) != string(repeatJSON) {
		t.Fatalf("simulator is not deterministic across repeated runs")
	}

	// Malformed topology JSON negative.
	bad := mustSimulate(t, specRaw, "{not-json", "submit")
	if bad.Verdict != "CE" || bad.ReasonCode != "INVALID_TOPOLOGY_JSON" {
		t.Fatalf("malformed topology expected CE INVALID_TOPOLOGY_JSON, got %s/%s", bad.Verdict, bad.ReasonCode)
	}

	writeSysdesignSummary(t, summary)
}

func assertSys(t *testing.T, res Result, verdict, reason string, stars int, monthly float64, sloMet bool) {
	t.Helper()
	if res.Verdict != verdict || res.ReasonCode != reason || res.Stars != stars || res.MonthlyCostUsd != monthly || res.SloMet != sloMet {
		t.Fatalf("sysdesign expected %s/%s stars=%d monthly=%v sloMet=%t got %s/%s stars=%d monthly=%v sloMet=%t", verdict, reason, stars, monthly, sloMet, res.Verdict, res.ReasonCode, res.Stars, res.MonthlyCostUsd, res.SloMet)
	}
}

func countOverloaded(res Result) int {
	n := 0
	for _, node := range res.SystemDesignPreview.NodeLoad {
		if node.Overloaded {
			n++
		}
	}
	return n
}

func sortedComponentTypes() []string {
	types := make([]string, 0, len(componentCatalog))
	for k := range componentCatalog {
		types = append(types, k)
	}
	// deterministic lexicographic order
	for i := 1; i < len(types); i++ {
		for j := i; j > 0 && types[j-1] > types[j]; j-- {
			types[j-1], types[j] = types[j], types[j-1]
		}
	}
	return types
}
