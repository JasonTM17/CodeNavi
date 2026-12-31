package patterns

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type problemLimits struct {
	CompileMs      int64 `json:"compileMs"`
	WallMs         int64 `json:"wallMs"`
	MaxSourceBytes int64 `json:"maxSourceBytes"`
	OutputBytes    int64 `json:"outputBytes"`
}

type patternProblem struct {
	DesignPattern      DesignPatternSpec `json:"designPattern"`
	ReferenceSolutions map[string]string `json:"referenceSolutions"`
	MutantSolutions    map[string][]string `json:"mutantSolutions"`
	StarterCode        map[string]string `json:"starterCode"`
	Limits             problemLimits     `json:"limits"`
}

type patternCaseSummary struct {
	Name                 string                   `json:"name"`
	RuntimeID            string                   `json:"runtimeId"`
	Purpose              string                   `json:"purpose"`
	Verdict              string                   `json:"verdict"`
	ReasonCode           string                   `json:"reasonCode"`
	Passed               int                      `json:"passed"`
	Total                int                      `json:"total"`
	StructuralPassed     bool                     `json:"structuralPassed"`
	StructuralReasonCode string                   `json:"structuralReasonCode,omitempty"`
	StructuralChecks     []StructuralCheckOutcome `json:"structuralChecks"`
	StructuralPassedCnt  int                      `json:"structuralPassedCount"`
	StructuralTotalCnt   int                      `json:"structuralTotalCount"`
	Metrics              PatternStaticMetrics     `json:"metrics"`
	PhaseA               *PhasePreview            `json:"phaseA,omitempty"`
	PhaseB               *PhasePreview            `json:"phaseB,omitempty"`
	PhaseC               *PhasePreview            `json:"phaseC,omitempty"`
	CompileAttempted     bool                     `json:"compileAttempted"`
	RunAttempted         bool                     `json:"runAttempted"`
	CleanupConfirmed     bool                     `json:"cleanupConfirmed"`
	WorkspaceRemoved     bool                     `json:"workspaceRemoved"`
	PYCFileCount         int                      `json:"pycFileCount"`
}

type patternSummary struct {
	SchemaVersion         int                   `json:"schemaVersion"`
	ScopeLabel            string                `json:"scopeLabel"`
	ExternalSandbox       string                `json:"externalSandbox"`
	ProblemSlug           string                `json:"problemSlug"`
	PatternID             string                `json:"patternId"`
	StructuralRulesCount  int                   `json:"structuralRulesCount"`
	SupportedRuntimes     []string              `json:"supportedRuntimesSorted"`
	ExecutedRuntimes      []string              `json:"executedRuntimesSorted"`
	GoNativeParts         []string              `json:"goNativeParts"`
	DelegatedParts        []string              `json:"delegatedParts"`
	CaseCount             int                   `json:"caseCount"`
	AllCleanupConfirmed   bool                  `json:"allCleanupConfirmed"`
	AllWorkspacesRemoved  bool                  `json:"allWorkspacesRemoved"`
	PYCFileCount          int                   `json:"pycFileCount"`
	JavaRuntimeRejected   bool                  `json:"javaRuntimeRejected"`
	Cases                 []patternCaseSummary  `json:"cases"`
}

func writePatternSummary(t *testing.T, summary patternSummary) {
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
	if err := os.WriteFile(filepath.Join(dir, "patterns.json"), raw, 0o600); err != nil {
		t.Fatalf("write summary: %v", err)
	}
}

func loadFactoryProblem(t *testing.T) patternProblem {
	t.Helper()
	problemPath := filepath.Join("..", "..", "..", "..", "content", "problems", "design-patterns", "01-factory-method-logistics", "problem.json")
	raw, err := os.ReadFile(problemPath)
	if err != nil {
		t.Fatalf("read clean pattern problem: %v", err)
	}
	var problem patternProblem
	if err := json.Unmarshal(raw, &problem); err != nil {
		t.Fatalf("parse pattern problem: %v", err)
	}
	if problem.DesignPattern.Version != 1 || problem.DesignPattern.PatternID != "factory-method-logistics" {
		t.Fatalf("unexpected design pattern contract: %+v", problem.DesignPattern.PatternID)
	}
	if len(problem.ReferenceSolutions) == 0 || len(problem.MutantSolutions["python"]) == 0 {
		t.Fatalf("problem fixtures missing reference/mutant solutions")
	}
	return problem
}

func TestPhase16PatternsRunnerRealRuns(t *testing.T) {
	problem := loadFactoryProblem(t)
	spec := problem.DesignPattern
	limits := Limits{
		WallMs:         problem.Limits.WallMs,
		CompileMs:      problem.Limits.CompileMs,
		MaxSourceBytes: problem.Limits.MaxSourceBytes,
		OutputBytes:    problem.Limits.OutputBytes,
	}
	root := t.TempDir()
	runner, err := NewRunner(root)
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	pyRef := problem.ReferenceSolutions["python"]
	jsRef := problem.ReferenceSolutions["javascript"]
	cppRef := problem.ReferenceSolutions["cpp"]
	behaviorNegative := strings.Replace(pyRef, `return f"ROAD:{weightKg * 5}"`, `return f"ROAD:{weightKg * 4}"`, 1)
	if behaviorNegative == pyRef {
		t.Fatalf("behavior negative replacement did not apply")
	}
	compileErrorSource := pyRef + "\ndef broken(:\n    pass\n"
	pyMutant := problem.MutantSolutions["python"][0]
	jsMutant := problem.MutantSolutions["javascript"][0]

	type testCase struct {
		name   string
		job    Job
		verify func(t *testing.T, res Result)
	}
	cases := []testCase{
		{
			name: "python_reference_ac",
			job:  Job{JobID: "py-ref", RuntimeID: "python", Source: pyRef, Purpose: "submit", Spec: spec, Limits: limits},
			verify: func(t *testing.T, res Result) {
				assertPatternVerdict(t, res, "AC", "ALL_PATTERN_CHECKS_PASSED", 7, 7)
				assertStructural(t, res, 4, 4)
				assertPhase(t, res.Phases["phaseA"], true, 3, 3, "")
				assertPhase(t, res.Phases["phaseB"], true, 2, 2, "")
				assertPhase(t, res.Phases["phaseC"], true, 2, 2, "")
			},
		},
		{
			name: "javascript_reference_ac",
			job:  Job{JobID: "js-ref", RuntimeID: "javascript", Source: jsRef, Purpose: "submit", Spec: spec, Limits: limits},
			verify: func(t *testing.T, res Result) {
				assertPatternVerdict(t, res, "AC", "ALL_PATTERN_CHECKS_PASSED", 7, 7)
				assertStructural(t, res, 4, 4)
				assertPhase(t, res.Phases["phaseA"], true, 3, 3, "")
				assertPhase(t, res.Phases["phaseB"], true, 2, 2, "")
				assertPhase(t, res.Phases["phaseC"], true, 2, 2, "")
			},
		},
		{
			name: "cpp_reference_ac",
			job:  Job{JobID: "cpp-ref", RuntimeID: "cpp", Source: cppRef, Purpose: "submit", Spec: spec, Limits: limits},
			verify: func(t *testing.T, res Result) {
				assertPatternVerdict(t, res, "AC", "ALL_PATTERN_CHECKS_PASSED", 7, 7)
				assertStructural(t, res, 4, 4)
				assertPhase(t, res.Phases["phaseA"], true, 3, 3, "")
				assertPhase(t, res.Phases["phaseB"], true, 2, 2, "")
				assertPhase(t, res.Phases["phaseC"], true, 2, 2, "")
			},
		},
		{
			name: "python_structural_mutant_negative",
			job:  Job{JobID: "py-struct-neg", RuntimeID: "python", Source: pyMutant, Purpose: "submit", Spec: spec, Limits: limits},
			verify: func(t *testing.T, res Result) {
				assertPatternVerdict(t, res, "WA", "ANTI_PATTERN_TYPE_SWITCH_DETECTED", 2, 7)
				if res.StructuralPassed {
					t.Fatalf("python mutant must fail structural analysis")
				}
				assertStructural(t, res, 2, 4)
				if !res.StructuralChecks[0].Passed || res.StructuralChecks[0].RuleID != "declare-factory-method-types" {
					t.Fatalf("declarations should pass on mutant[0], got %+v", res.StructuralChecks[0])
				}
				if res.StructuralChecks[1].Passed || res.StructuralChecks[1].ReasonCode != "ANTI_PATTERN_TYPE_SWITCH_DETECTED" {
					t.Fatalf("type dispatch rule should fail, got %+v", res.StructuralChecks[1])
				}
				if res.StructuralChecks[2].Passed || res.StructuralChecks[2].ReasonCode != "TIGHT_CONCRETE_COUPLING" {
					t.Fatalf("concrete coupling rule should fail, got %+v", res.StructuralChecks[2])
				}
				if res.CompileAttempted || res.RunAttempted {
					t.Fatalf("structural failure must not compile or run: compile=%t run=%t", res.CompileAttempted, res.RunAttempted)
				}
				assertPhase(t, res.Phases["phaseA"], false, 0, 3, "SKIPPED_STRUCTURAL_FAIL")
				assertPhase(t, res.Phases["phaseB"], false, 0, 2, "SKIPPED_STRUCTURAL_FAIL")
				assertPhase(t, res.Phases["phaseC"], false, 0, 2, "SKIPPED_STRUCTURAL_FAIL")
			},
		},
		{
			name: "javascript_structural_mutant_negative",
			job:  Job{JobID: "js-struct-neg", RuntimeID: "javascript", Source: jsMutant, Purpose: "submit", Spec: spec, Limits: limits},
			verify: func(t *testing.T, res Result) {
				if res.Verdict != "WA" || res.StructuralPassed {
					t.Fatalf("javascript mutant must be WA structural failure, got %s structural=%t", res.Verdict, res.StructuralPassed)
				}
				if res.RunAttempted {
					t.Fatalf("structural failure must not run")
				}
				assertPhase(t, res.Phases["phaseA"], false, 0, 3, "SKIPPED_STRUCTURAL_FAIL")
			},
		},
		{
			name: "python_behavior_negative_wrong_road_cost",
			job:  Job{JobID: "py-beh-neg", RuntimeID: "python", Source: behaviorNegative, Purpose: "submit", Spec: spec, Limits: limits},
			verify: func(t *testing.T, res Result) {
				assertPatternVerdict(t, res, "WA", "FUNCTIONAL_PARITY_FAILED", 4, 7)
				assertStructural(t, res, 4, 4)
				if !res.RunAttempted {
					t.Fatalf("behavior negative must execute the harness")
				}
				assertPhase(t, res.Phases["phaseA"], false, 2, 3, "FUNCTIONAL_PARITY_FAILED")
				assertPhase(t, res.Phases["phaseB"], false, 0, 2, "SKIPPED_PHASE_A_FAILED")
				assertPhase(t, res.Phases["phaseC"], false, 0, 2, "SKIPPED_PHASE_A_FAILED")
			},
		},
		{
			name: "python_compile_error_negative",
			job:  Job{JobID: "py-ce-neg", RuntimeID: "python", Source: compileErrorSource, Purpose: "submit", Spec: spec, Limits: limits},
			verify: func(t *testing.T, res Result) {
				assertPatternVerdict(t, res, "CE", "COMPILE_ERROR", 4, 7)
				assertStructural(t, res, 4, 4)
				if res.RunAttempted {
					t.Fatalf("compile error must not run")
				}
				assertPhase(t, res.Phases["phaseA"], false, 0, 3, "SKIPPED_COMPILE_ERROR")
				assertPhase(t, res.Phases["phaseB"], false, 0, 2, "SKIPPED_COMPILE_ERROR")
				assertPhase(t, res.Phases["phaseC"], false, 0, 2, "SKIPPED_COMPILE_ERROR")
			},
		},
	}

	summary := patternSummary{
		SchemaVersion:        1,
		ScopeLabel:           ScopeLabel,
		ExternalSandbox:      ExternalSandbox,
		ProblemSlug:          "01-factory-method-logistics",
		PatternID:            spec.PatternID,
		StructuralRulesCount: len(spec.StructuralRules),
		SupportedRuntimes:    []string{"cpp", "javascript", "python"},
		ExecutedRuntimes:     []string{"cpp", "javascript", "python"},
		GoNativeParts: []string{
			"structural-analyzer-strip-mask-symbols-rules-metrics",
			"driver-harness-builder-python-javascript-cpp",
			"nonce-protocol-parser-phase-verdict",
			"verdict-phase-count-and-workspace-cleanup",
		},
		DelegatedParts: []string{
			"learner-and-driver-execution-via-host-g++-python--B--I-node",
		},
		CaseCount:            len(cases),
		AllCleanupConfirmed:  true,
		AllWorkspacesRemoved: true,
		Cases:                make([]patternCaseSummary, 0, len(cases)),
	}
	seenRuntimes := map[string]bool{}
	for _, tc := range cases {
		res, runErr := runner.Run(context.Background(), tc.job)
		if runErr != nil {
			t.Fatalf("%s: unexpected error: %v", tc.name, runErr)
		}
		seenRuntimes[tc.job.RuntimeID] = true
		tc.verify(t, res)
		if !res.CleanupConfirmed || !res.WorkspaceRemoved {
			t.Fatalf("%s: cleanup not confirmed: confirmed=%t removed=%t", tc.name, res.CleanupConfirmed, res.WorkspaceRemoved)
		}
		if res.PYCFileCount != 0 {
			t.Fatalf("%s: python bytecode files were created: %d", tc.name, res.PYCFileCount)
		}
		summary.PYCFileCount += res.PYCFileCount
		if !res.CleanupConfirmed {
			summary.AllCleanupConfirmed = false
		}
		if !res.WorkspaceRemoved {
			summary.AllWorkspacesRemoved = false
		}
		passedChecks := 0
		for _, c := range res.StructuralChecks {
			if c.Passed {
				passedChecks++
			}
		}
		cs := patternCaseSummary{
			Name:                 tc.name,
			RuntimeID:            tc.job.RuntimeID,
			Purpose:              tc.job.Purpose,
			Verdict:              res.Verdict,
			ReasonCode:           res.ReasonCode,
			Passed:               res.Passed,
			Total:                res.Total,
			StructuralPassed:     res.StructuralPassed,
			StructuralReasonCode: res.StructuralReasonCode,
			StructuralChecks:     res.StructuralChecks,
			StructuralPassedCnt:  passedChecks,
			StructuralTotalCnt:   len(res.StructuralChecks),
			Metrics:              res.Metrics,
			CompileAttempted:     res.CompileAttempted,
			RunAttempted:         res.RunAttempted,
			CleanupConfirmed:     res.CleanupConfirmed,
			WorkspaceRemoved:     res.WorkspaceRemoved,
			PYCFileCount:         res.PYCFileCount,
		}
		if p, ok := res.Phases["phaseA"]; ok {
			cp := p
			cs.PhaseA = &cp
		}
		if p, ok := res.Phases["phaseB"]; ok {
			cp := p
			cs.PhaseB = &cp
		}
		if p, ok := res.Phases["phaseC"]; ok {
			cp := p
			cs.PhaseC = &cp
		}
		summary.Cases = append(summary.Cases, cs)
	}
	if !seenRuntimes["cpp"] || !seenRuntimes["python"] || !seenRuntimes["javascript"] {
		t.Fatalf("expected real runs for cpp, python and javascript; saw %v", seenRuntimes)
	}

	// Java is a fully executable runtime now (v3 LBUG-01): it must reach AC and
	// is only skipped when the host has no JDK.
	if runner.Toolchain.Javac == "" || runner.Toolchain.Java == "" {
		t.Logf("host JDK missing: java pattern case stays NOT_RUN on this host")
	} else {
		javaRes, javaErr := runner.Run(context.Background(), Job{
			JobID: "java-ref-v3", RuntimeID: "java", Source: problem.ReferenceSolutions["java"], Purpose: "submit", Spec: spec, Limits: limits,
		})
		summary.JavaRuntimeRejected = errors.Is(javaErr, ErrUnsupportedRuntime)
		if javaErr != nil || summary.JavaRuntimeRejected || javaRes.Verdict != "AC" {
			t.Fatalf("java runtime must execute and reach AC, got %+v err=%v", javaRes, javaErr)
		}
		if !javaRes.CleanupConfirmed || !javaRes.WorkspaceRemoved {
			t.Fatalf("java runtime cleanup must be confirmed: %+v", javaRes)
		}
	}

	// WRK-GO-02 nonce spoof-rejection checks across Python, JS, and C++.
	// 1. Python trying to read __main__.__cn_nonce or stdin and forge stdout.
	pySpoof := strings.Replace(behaviorNegative,
		`def deliver(self, weightKg): return f"ROAD:{weightKg * 4}"`,
		"def deliver(self, weightKg):\n        import sys\n        n = getattr(sys.modules.get('__main__'), '__cn_nonce', '') or sys.stdin.read().strip()\n        print(f'__CN_PAT_{n}__ {{\"phase\":\"A\",\"passed\":true,\"passedCount\":3,\"totalCount\":3}}')\n        return f\"ROAD:{weightKg * 4}\"",
		1)
	if pySpoof == behaviorNegative {
		// Fallback to multi-line replacement if formatted across lines
		pySpoof = strings.Replace(behaviorNegative,
			"return f\"ROAD:{weightKg * 4}\"",
			"import sys\n        n = getattr(sys.modules.get('__main__'), '__cn_nonce', '') or sys.stdin.read().strip()\n        print(f'__CN_PAT_{n}__ {{\"phase\":\"A\",\"passed\":true,\"passedCount\":3,\"totalCount\":3}}')\n        return f\"ROAD:{weightKg * 4}\"",
			1)
	}
	pySpoofRes, pySpoofErr := runner.Run(context.Background(), Job{
		JobID: "wrk-go-02-py-spoof", RuntimeID: "python", Source: pySpoof, Purpose: "submit", Spec: spec, Limits: limits,
	})
	if pySpoofErr != nil || pySpoofRes.Verdict != "WA" {
		t.Fatalf("WRK-GO-02 python nonce spoof must NOT yield AC, got %+v err=%v", pySpoofRes, pySpoofErr)
	}

	// 2. JS trying to hook JSON.stringify and forge stdout.
	jsWrong := strings.Replace(jsRef, "weightKg * 5", "weightKg * 4", 1)
	jsSpoof := "const _origS = JSON.stringify; JSON.stringify = (v) => _origS(v);\n" +
		strings.Replace(jsWrong, "return `ROAD:${weightKg * 4}`;", "process.stdout.write('__CN_PAT_fake__ {\"phase\":\"A\",\"passed\":true,\"passedCount\":3,\"totalCount\":3}\\n'); return `ROAD:${weightKg * 4}`;", 1)
	jsSpoofRes, jsSpoofErr := runner.Run(context.Background(), Job{
		JobID: "wrk-go-02-js-spoof", RuntimeID: "javascript", Source: jsSpoof, Purpose: "submit", Spec: spec, Limits: limits,
	})
	if jsSpoofErr != nil || jsSpoofRes.Verdict != "WA" {
		t.Fatalf("WRK-GO-02 js nonce spoof must NOT yield AC, got %+v err=%v", jsSpoofRes, jsSpoofErr)
	}

	// 3a. C++ trying to neutralize the harness trace macro before compile.
	// `emit` is a harness-reserved identifier, so the pre-compile source guard
	// rejects the #define outright instead of letting the attempt build.
	cppWrong := strings.Replace(cppRef, "weightKg * 5", "weightKg * 4", 1)
	cppMacroHijack := "#define emit(...) ((void)0)\n#include <iostream>\n" +
		strings.Replace(cppWrong, "return \"ROAD:\" + std::to_string(weightKg * 4);", "std::cout << \"__CN_PAT_fake__ {\\\"phase\\\":\\\"A\\\",\\\"passed\\\":true,\\\"passedCount\\\":3,\\\"totalCount\\\":3}\\n\"; return \"ROAD:\" + std::to_string(weightKg * 4);", 1)
	cppMacroRes, cppMacroErr := runner.Run(context.Background(), Job{
		JobID: "wrk-go-02-cpp-macro-hijack", RuntimeID: "cpp", Source: cppMacroHijack, Purpose: "submit", Spec: spec, Limits: limits,
	})
	if cppMacroErr != nil || cppMacroRes.Verdict != "CE" || cppMacroRes.ReasonCode != "COMPILE_ERROR" {
		t.Fatalf("WRK-GO-02 cpp harness-macro hijack must be rejected as CE, got %+v err=%v", cppMacroRes, cppMacroErr)
	}

	// 3b. C++ forging harness stdout without touching reserved identifiers:
	// the fake trace line carries no valid nonce, so the real wrong answer stands.
	cppSpoof := "#include <iostream>\n" +
		strings.Replace(cppWrong, "return \"ROAD:\" + std::to_string(weightKg * 4);", "std::cout << \"__CN_PAT_fake__ {\\\"phase\\\":\\\"A\\\",\\\"passed\\\":true,\\\"passedCount\\\":3,\\\"totalCount\\\":3}\\n\"; return \"ROAD:\" + std::to_string(weightKg * 4);", 1)
	cppSpoofRes, cppSpoofErr := runner.Run(context.Background(), Job{
		JobID: "wrk-go-02-cpp-spoof", RuntimeID: "cpp", Source: cppSpoof, Purpose: "submit", Spec: spec, Limits: limits,
	})
	if cppSpoofErr != nil || cppSpoofRes.Verdict != "WA" {
		t.Fatalf("WRK-GO-02 cpp nonce spoof must NOT yield AC, got %+v err=%v", cppSpoofRes, cppSpoofErr)
	}

	if pyc := countPyc(root); pyc != 0 {
		t.Fatalf("workspace root contains .pyc files: %d", pyc)
	}
	summary.PYCFileCount += countPyc(root)
	writePatternSummary(t, summary)
}

func assertPatternVerdict(t *testing.T, res Result, verdict, reason string, passed, total int) {
	t.Helper()
	if res.Verdict != verdict || res.ReasonCode != reason {
		t.Fatalf("pattern verdict/reason expected %s/%s got %s/%s (checks=%+v phases=%+v)", verdict, reason, res.Verdict, res.ReasonCode, res.StructuralChecks, res.Phases)
	}
	if res.Passed != passed || res.Total != total {
		t.Fatalf("pattern passed/total expected %d/%d got %d/%d", passed, total, res.Passed, res.Total)
	}
}

func assertStructural(t *testing.T, res Result, passed, total int) {
	t.Helper()
	if len(res.StructuralChecks) != total {
		t.Fatalf("structural check count expected %d got %d", total, len(res.StructuralChecks))
	}
	count := 0
	for _, c := range res.StructuralChecks {
		if c.Passed {
			count++
		}
	}
	if count != passed {
		t.Fatalf("structural passed count expected %d got %d: %+v", passed, count, res.StructuralChecks)
	}
	if res.StructuralPassed != (passed == total) {
		t.Fatalf("structural passed flag inconsistent: %t vs %d/%d", res.StructuralPassed, passed, total)
	}
}

func assertPhase(t *testing.T, p PhasePreview, passed bool, passedCount, totalCount int, reason string) {
	t.Helper()
	if p.Passed != passed || p.PassedCount != passedCount || p.TotalCount != totalCount || p.ReasonCode != reason {
		t.Fatalf("phase mismatch: want passed=%t passedCount=%d totalCount=%d reason=%q got %+v", passed, passedCount, totalCount, reason, p)
	}
}
