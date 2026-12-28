package sysdesign

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"testing"
)

// Phase 52/04: run the Go simulator over every published system-design
// problem (reference submit, reference run-purpose, starter and all mutants)
// and check its decisions against tests/sysdesign/golden-vectors.json. The
// result file lets the Phase 52 live audit compare the same decisions with the
// Node simulator inside a Linux container.

type phase52Problem struct {
	SystemDesign       json.RawMessage     `json:"systemDesign"`
	ReferenceSolutions map[string]string   `json:"referenceSolutions"`
	StarterCode        map[string]string   `json:"starterCode"`
	MutantSolutions    map[string][]string `json:"mutantSolutions"`
}

type phase52Crash struct {
	ReasonCode string   `json:"reasonCode"`
	NodeID     *string  `json:"nodeId"`
	Metric     *float64 `json:"metric,omitempty"`
	Threshold  *float64 `json:"threshold,omitempty"`
}

type phase52Decision struct {
	Verdict         string        `json:"verdict"`
	ReasonCode      string        `json:"reasonCode"`
	Stars           int           `json:"stars"`
	MonthlyCostUsd  float64       `json:"monthlyCostUsd"`
	SloMet          bool          `json:"sloMet"`
	NodeCount       int           `json:"nodeCount"`
	OverloadedCount int           `json:"overloadedCount"`
	FirstCrash      *phase52Crash `json:"firstCrash"`
	Purpose         string        `json:"purpose"`
}

type phase52GoldenDecision struct {
	Verdict         string        `json:"verdict"`
	ReasonCode      string        `json:"reasonCode"`
	Stars           int           `json:"stars"`
	MonthlyCostUsd  float64       `json:"monthlyCostUsd"`
	SloMet          bool          `json:"sloMet"`
	NodeCount       int           `json:"nodeCount"`
	OverloadedCount int           `json:"overloadedCount"`
	FirstCrash      *phase52Crash `json:"firstCrash"`
	Purpose         string        `json:"purpose"`
}

type phase52GoldenVector struct {
	Slug                string                  `json:"slug"`
	Reference           phase52GoldenDecision   `json:"reference"`
	ReferenceRunPurpose phase52GoldenDecision   `json:"referenceRunPurpose"`
	Starter             phase52GoldenDecision   `json:"starter"`
	Mutants             []phase52GoldenDecision `json:"mutants"`
}

type phase52GoldenFile struct {
	Vectors []phase52GoldenVector `json:"vectors"`
}

type phase52ProblemResult struct {
	Slug                string            `json:"slug"`
	Reference           phase52Decision   `json:"reference"`
	ReferenceRunPurpose phase52Decision   `json:"referenceRunPurpose"`
	Starter             phase52Decision   `json:"starter"`
	Mutants             []phase52Decision `json:"mutants"`
	GoldenMatches       bool              `json:"goldenMatches"`
}

type phase52Summary struct {
	SchemaVersion      int                    `json:"schemaVersion"`
	ProblemCount       int                    `json:"problemCount"`
	GoldenVectorSource string                 `json:"goldenVectorSource"`
	AllGoldenMatches   bool                   `json:"allGoldenMatches"`
	Problems           []phase52ProblemResult `json:"problems"`
}

func phase52DecisionOf(res Result, purpose string) phase52Decision {
	overloaded := 0
	for _, node := range res.SystemDesignPreview.NodeLoad {
		if node.Overloaded {
			overloaded++
		}
	}
	var firstCrash *phase52Crash
	if len(res.Crashes) > 0 {
		c := res.Crashes[0]
		firstCrash = &phase52Crash{ReasonCode: c.ReasonCode, NodeID: c.NodeID}
		if c.Metric != nil {
			v := *c.Metric
			firstCrash.Metric = &v
		}
		if c.Threshold != nil {
			v := *c.Threshold
			firstCrash.Threshold = &v
		}
	}
	return phase52Decision{
		Verdict:         res.Verdict,
		ReasonCode:      res.ReasonCode,
		Stars:           res.Stars,
		MonthlyCostUsd:  res.MonthlyCostUsd,
		SloMet:          res.SloMet,
		NodeCount:       len(res.SystemDesignPreview.NodeLoad),
		OverloadedCount: overloaded,
		FirstCrash:      firstCrash,
		Purpose:         purpose,
	}
}

func phase52SameStringPtr(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func phase52SameFloatPtr(a, b *float64) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func phase52SameCrash(a, b *phase52Crash) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return a.ReasonCode == b.ReasonCode &&
		phase52SameStringPtr(a.NodeID, b.NodeID) &&
		phase52SameFloatPtr(a.Metric, b.Metric) &&
		phase52SameFloatPtr(a.Threshold, b.Threshold)
}

func phase52MatchesGolden(actual phase52Decision, expected phase52GoldenDecision) bool {
	return actual.Verdict == expected.Verdict &&
		actual.ReasonCode == expected.ReasonCode &&
		actual.Stars == expected.Stars &&
		actual.MonthlyCostUsd == expected.MonthlyCostUsd &&
		actual.SloMet == expected.SloMet &&
		actual.NodeCount == expected.NodeCount &&
		actual.OverloadedCount == expected.OverloadedCount &&
		actual.Purpose == expected.Purpose &&
		phase52SameCrash(actual.FirstCrash, expected.FirstCrash)
}

func TestPhase52SysdesignAllPublishedProblemsParity(t *testing.T) {
	root := filepath.Join("..", "..", "..", "..")
	contentDir := filepath.Join(root, "content", "problems", "system-design")
	entries, err := os.ReadDir(contentDir)
	if err != nil {
		t.Fatalf("read system-design content dir: %v", err)
	}
	slugs := make([]string, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() || len(entry.Name()) < 3 || entry.Name()[2] != '-' {
			continue
		}
		if _, err := os.Stat(filepath.Join(contentDir, entry.Name(), "problem.json")); err != nil {
			continue
		}
		slugs = append(slugs, entry.Name())
	}
	sort.Strings(slugs)
	if len(slugs) == 0 {
		t.Fatal("no published system-design problems found")
	}

	goldenPath := filepath.Join(root, "tests", "sysdesign", "golden-vectors.json")
	goldenRaw, err := os.ReadFile(goldenPath)
	if err != nil {
		t.Fatalf("read golden vectors: %v", err)
	}
	var golden phase52GoldenFile
	if err := json.Unmarshal(goldenRaw, &golden); err != nil {
		t.Fatalf("parse golden vectors: %v", err)
	}
	vectorsBySlug := make(map[string]phase52GoldenVector, len(golden.Vectors))
	for _, vector := range golden.Vectors {
		vectorsBySlug[vector.Slug] = vector
	}

	summary := phase52Summary{
		SchemaVersion:      52,
		ProblemCount:       len(slugs),
		GoldenVectorSource: "tests/sysdesign/golden-vectors.json",
		AllGoldenMatches:   true,
		Problems:           make([]phase52ProblemResult, 0, len(slugs)),
	}
	if len(golden.Vectors) != len(slugs) {
		t.Fatalf("golden vector count %d does not match published problem count %d", len(golden.Vectors), len(slugs))
	}

	for _, slug := range slugs {
		raw, err := os.ReadFile(filepath.Join(contentDir, slug, "problem.json"))
		if err != nil {
			t.Fatalf("%s: read problem.json: %v", slug, err)
		}
		var problem phase52Problem
		if err := json.Unmarshal(raw, &problem); err != nil {
			t.Fatalf("%s: parse problem.json: %v", slug, err)
		}
		vector, ok := vectorsBySlug[slug]
		if !ok {
			t.Errorf("%s: missing golden vector", slug)
			summary.AllGoldenMatches = false
			continue
		}
		specRaw := []byte(problem.SystemDesign)
		run := func(topology, purpose string) phase52Decision {
			res, err := Simulate(specRaw, topology, purpose)
			if err != nil {
				t.Fatalf("%s: Simulate(%s) error: %v", slug, purpose, err)
			}
			return phase52DecisionOf(res, purpose)
		}
		reference := run(problem.ReferenceSolutions["sysdesign_sim"], "submit")
		referenceRun := run(problem.ReferenceSolutions["sysdesign_sim"], "run")
		starter := run(problem.StarterCode["sysdesign_sim"], "submit")
		mutants := make([]phase52Decision, 0, len(problem.MutantSolutions["sysdesign_sim"]))
		for _, topology := range problem.MutantSolutions["sysdesign_sim"] {
			mutants = append(mutants, run(topology, "submit"))
		}

		matches := true
		if !phase52MatchesGolden(reference, vector.Reference) {
			t.Errorf("%s: reference drifted from golden vector: got %+v want %+v", slug, reference, vector.Reference)
			matches = false
		}
		if !phase52MatchesGolden(referenceRun, vector.ReferenceRunPurpose) {
			t.Errorf("%s: referenceRunPurpose drifted from golden vector: got %+v want %+v", slug, referenceRun, vector.ReferenceRunPurpose)
			matches = false
		}
		if !phase52MatchesGolden(starter, vector.Starter) {
			t.Errorf("%s: starter drifted from golden vector: got %+v want %+v", slug, starter, vector.Starter)
			matches = false
		}
		if len(mutants) != len(vector.Mutants) {
			t.Errorf("%s: mutant count %d != golden %d", slug, len(mutants), len(vector.Mutants))
			matches = false
		} else {
			for i := range mutants {
				if !phase52MatchesGolden(mutants[i], vector.Mutants[i]) {
					t.Errorf("%s: mutant %d drifted from golden vector: got %+v want %+v", slug, i, mutants[i], vector.Mutants[i])
					matches = false
				}
			}
		}
		if !matches {
			summary.AllGoldenMatches = false
		}
		summary.Problems = append(summary.Problems, phase52ProblemResult{
			Slug:                slug,
			Reference:           reference,
			ReferenceRunPurpose: referenceRun,
			Starter:             starter,
			Mutants:             mutants,
			GoldenMatches:       matches,
		})
	}

	dir := os.Getenv("CODENAVI_P16M_SUMMARY_DIR")
	if dir != "" {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatalf("mkdir summary dir: %v", err)
		}
		out, err := json.MarshalIndent(summary, "", "  ")
		if err != nil {
			t.Fatalf("marshal phase52 summary: %v", err)
		}
		out = append(out, '\n')
		if err := os.WriteFile(filepath.Join(dir, "sysdesign-phase52.json"), out, 0o600); err != nil {
			t.Fatalf("write phase52 summary: %v", err)
		}
	}
}
