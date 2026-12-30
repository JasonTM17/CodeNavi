package algorithm

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type caseSummary struct {
	Name                string   `json:"name"`
	RuntimeID           string   `json:"runtimeId"`
	Comparator          string   `json:"comparator"`
	Verdict             string   `json:"verdict"`
	ReasonCode          string   `json:"reasonCode"`
	Passed              int      `json:"passed"`
	Total               int      `json:"total"`
	CompileAttempted    bool     `json:"compileAttempted"`
	SyntaxChecked       bool     `json:"syntaxChecked"`
	RunAttempted        bool     `json:"runAttempted"`
	CleanupConfirmed    bool     `json:"cleanupConfirmed"`
	WorkspaceRemoved    bool     `json:"workspaceRemoved"`
	PYCFileCount        int      `json:"pycFileCount"`
	CaseVerdicts        []string `json:"caseVerdicts"`
	CaseReasons         []string `json:"caseReasons"`
	CaseExitCodes       []int    `json:"caseExitCodes"`
	CaseOutputLimit     []bool   `json:"caseOutputLimitExceeded"`
	CaseTimedOut        []bool   `json:"caseTimedOut"`
	ActualBoundedSample []string `json:"actualBoundedSample"`
}

type algorithmSummary struct {
	SchemaVersion              int           `json:"schemaVersion"`
	ScopeLabel                 string        `json:"scopeLabel"`
	ExternalSandbox            string        `json:"externalSandbox"`
	SupportedRuntimesSorted    []string      `json:"supportedRuntimesSorted"`
	ComparatorsSorted          []string      `json:"comparatorsSorted"`
	ExecutedRuntimesSorted     []string      `json:"executedRuntimesSorted"`
	CaseCount                  int           `json:"caseCount"`
	AllCleanupConfirmed        bool          `json:"allCleanupConfirmed"`
	AllWorkspacesRemoved       bool          `json:"allWorkspacesRemoved"`
	PYCFileCount               int           `json:"pycFileCount"`
	InvalidRuntimeRejected     bool          `json:"invalidRuntimeRejected"`
	InvalidComparatorRejected  bool          `json:"invalidComparatorRejected"`
	UnknownRuntimeIsErrUnknown bool          `json:"unknownRuntimeRejected"`
	Cases                      []caseSummary `json:"cases"`
}

func writeAlgorithmSummary(t *testing.T, summary algorithmSummary) {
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
	if err := os.WriteFile(filepath.Join(dir, "algorithm.json"), raw, 0o600); err != nil {
		t.Fatalf("write summary: %v", err)
	}
}

func TestPhase16AlgorithmRunnerRealRuns(t *testing.T) {
	root := t.TempDir()
	runner, err := NewRunner(root)
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}

	cppSum := `#include <iostream>
int main() {
    long long n = 0;
    if (!(std::cin >> n)) return 0;
    long long total = 0;
    for (long long i = 0; i < n; i++) {
        long long v = 0;
        std::cin >> v;
        total += v;
    }
    std::cout << total << "\n";
    return 0;
}
`
	pySum := `import sys
data = list(map(int, sys.stdin.read().split()))
n = data[0] if data else 0
print(sum(data[1:1 + n]))
`
	jsSum := `const fs = require('node:fs');
const data = fs.readFileSync(0, 'utf8').trim().split(/\s+/).filter(Boolean).map(BigInt);
const n = data.length ? Number(data[0]) : 0;
let total = 0n;
for (let i = 1; i <= n; i++) total += data[i];
process.stdout.write(String(total) + '\n');
`
	tokensCases := []Testcase{
		{ID: "sample", Input: "4\n7 -3 0 9\n", Expected: "13\n"},
		{ID: "zero", Input: "0\n", Expected: "0\n"},
		{ID: "negative", Input: "3\n-7 -4 -1\n", Expected: "-12\n"},
		{ID: "int64", Input: "10\n1000000000000 1000000000000 1000000000000 1000000000000 1000000000000 1000000000000 1000000000000 1000000000000 1000000000000 1000000000000\n", Expected: "10000000000000\n"},
	}
	tokensCmp := Comparison{Kind: "tokens"}

	type spec struct {
		name   string
		job    JobSpec
		verify func(t *testing.T, res Result)
	}
	specs := []spec{
		{
			name: "cpp_ac",
			job:  JobSpec{JobID: "cpp-ac", RuntimeID: "cpp", Source: cppSum, Comparison: tokensCmp, Testcases: tokensCases},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "AC", "ALL_TESTS_MATCH", 4, 4)
				if !res.CompileAttempted || res.SyntaxChecked || !res.RunAttempted {
					t.Fatalf("cpp phase flags unexpected: compile=%t syntax=%t run=%t", res.CompileAttempted, res.SyntaxChecked, res.RunAttempted)
				}
			},
		},
		{
			name: "python_ac",
			job:  JobSpec{JobID: "python-ac", RuntimeID: "python", Source: pySum, Comparison: tokensCmp, Testcases: tokensCases},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "AC", "ALL_TESTS_MATCH", 4, 4)
				if res.CompileAttempted || !res.SyntaxChecked || !res.RunAttempted {
					t.Fatalf("python phase flags unexpected: compile=%t syntax=%t run=%t", res.CompileAttempted, res.SyntaxChecked, res.RunAttempted)
				}
			},
		},
		{
			name: "javascript_ac",
			job:  JobSpec{JobID: "javascript-ac", RuntimeID: "javascript", Source: jsSum, Comparison: tokensCmp, Testcases: tokensCases},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "AC", "ALL_TESTS_MATCH", 4, 4)
				if res.CompileAttempted || !res.SyntaxChecked || !res.RunAttempted {
					t.Fatalf("javascript phase flags unexpected: compile=%t syntax=%t run=%t", res.CompileAttempted, res.SyntaxChecked, res.RunAttempted)
				}
			},
		},
		{
			name: "python_wa_token_mismatch",
			job: JobSpec{
				JobID: "python-wa", RuntimeID: "python", Source: "print(12)\n", Comparison: tokensCmp,
				Testcases: []Testcase{{ID: "sample", Input: "4\n7 -3 0 9\n", Expected: "13\n"}},
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "WA", "TOKEN_MISMATCH", 0, 1)
			},
		},
		{
			name: "javascript_wa_token_count",
			job: JobSpec{
				JobID: "js-wa-count", RuntimeID: "javascript", Source: "process.stdout.write('1 2 3\\n');\n", Comparison: tokensCmp,
				Testcases: []Testcase{{ID: "one-token", Input: "", Expected: "1\n"}},
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "WA", "TOKEN_COUNT_MISMATCH", 0, 1)
			},
		},
		{
			name: "python_exact_mismatch",
			job: JobSpec{
				JobID: "py-exact-wa", RuntimeID: "python", Source: "import sys\nsys.stdout.buffer.write(b'12\\n')\n", Comparison: Comparison{Kind: "exact"},
				Testcases: []Testcase{{ID: "exact", Input: "", Expected: "13\n"}},
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "WA", "TEXT_MISMATCH", 0, 1)
			},
		},
		{
			name: "python_exact_match",
			job: JobSpec{
				JobID: "py-exact-ac", RuntimeID: "python", Source: "import sys\nsys.stdout.buffer.write(b'13\\n')\n", Comparison: Comparison{Kind: "exact"},
				Testcases: []Testcase{{ID: "exact", Input: "", Expected: "13\n"}},
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "AC", "ALL_TESTS_MATCH", 1, 1)
				if len(res.Cases) != 1 || res.Cases[0].ReasonCode != "MATCH" {
					t.Fatalf("exact case reason unexpected: %+v", res.Cases)
				}
			},
		},
		{
			name: "python_numeric_within",
			job: JobSpec{
				JobID: "py-num-ac", RuntimeID: "python", Source: "print('0.3004')\n",
				Comparison: Comparison{Kind: "numeric", Absolute: 0.001, Relative: 0},
				Testcases:  []Testcase{{ID: "near", Input: "", Expected: "0.3000\n"}},
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "AC", "ALL_TESTS_MATCH", 1, 1)
			},
		},
		{
			name: "python_numeric_outside",
			job: JobSpec{
				JobID: "py-num-wa", RuntimeID: "python", Source: "print('0.3020')\n",
				Comparison: Comparison{Kind: "numeric", Absolute: 0.001, Relative: 0},
				Testcases:  []Testcase{{ID: "far", Input: "", Expected: "0.3000\n"}},
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "WA", "TOKEN_MISMATCH", 0, 1)
			},
		},
		{
			name: "python_bag_unordered",
			job: JobSpec{
				JobID: "py-bag-ac", RuntimeID: "python", Source: "print('c a b')\n", Comparison: Comparison{Kind: "bag"},
				Testcases: []Testcase{{ID: "bag", Input: "", Expected: "a b c\n"}},
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "AC", "ALL_TESTS_MATCH", 1, 1)
			},
		},
		{
			name: "cpp_ce",
			job: JobSpec{
				JobID: "cpp-ce", RuntimeID: "cpp", Source: "int main( { syntax error\n", Comparison: tokensCmp,
				Testcases: tokensCases[:1],
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "CE", "COMPILE_ERROR", 0, 0)
				if !res.CompileAttempted || res.RunAttempted {
					t.Fatalf("cpp CE phase flags unexpected: compile=%t run=%t", res.CompileAttempted, res.RunAttempted)
				}
			},
		},
		{
			name: "python_ce",
			job: JobSpec{
				JobID: "py-ce", RuntimeID: "python", Source: "def broken(:\n    pass\n", Comparison: tokensCmp,
				Testcases: tokensCases[:1],
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "CE", "COMPILE_ERROR", 0, 0)
				if !res.SyntaxChecked || res.RunAttempted {
					t.Fatalf("python CE flags unexpected: syntax=%t run=%t", res.SyntaxChecked, res.RunAttempted)
				}
			},
		},
		{
			name: "javascript_ce",
			job: JobSpec{
				JobID: "js-ce", RuntimeID: "javascript", Source: "function broken( { return 1; }\n", Comparison: tokensCmp,
				Testcases: tokensCases[:1],
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "CE", "COMPILE_ERROR", 0, 0)
			},
		},
		{
			name: "python_re",
			job: JobSpec{
				JobID: "py-re", RuntimeID: "python", Source: "raise SystemExit(3)\n", Comparison: tokensCmp,
				Testcases: tokensCases[:1],
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "RE", "RUNTIME_ERROR", 0, 1)
				if len(res.Cases) != 1 || res.Cases[0].ExitCode != 3 {
					t.Fatalf("python RE exit code unexpected: %+v", res.Cases)
				}
			},
		},
		{
			name: "python_tle",
			job: JobSpec{
				JobID: "py-tle", RuntimeID: "python", Source: "import time\ntime.sleep(3)\n", Comparison: tokensCmp,
				Testcases: tokensCases[:1], WallTimeout: 300 * time.Millisecond,
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "TLE", "TIME_LIMIT_EXCEEDED", 0, 1)
				if len(res.Cases) != 1 || !res.Cases[0].TimedOut {
					t.Fatalf("python TLE flag unexpected: %+v", res.Cases)
				}
			},
		},
		{
			name: "python_ole",
			job: JobSpec{
				JobID: "py-ole", RuntimeID: "python", Source: "import sys\nsys.stdout.write('x' * 200000)\n", Comparison: tokensCmp,
				Testcases: tokensCases[:1], MaxOutputBytes: 512,
			},
			verify: func(t *testing.T, res Result) {
				assertVerdict(t, res, "OLE", "OUTPUT_LIMIT_EXCEEDED", 0, 1)
				if len(res.Cases) != 1 || !res.Cases[0].OutputLimitExceeded {
					t.Fatalf("python OLE flag unexpected: %+v", res.Cases)
				}
			},
		},
	}

	summary := algorithmSummary{
		SchemaVersion:           1,
		ScopeLabel:              ScopeLabel,
		ExternalSandbox:         ExternalSandbox,
		SupportedRuntimesSorted: []string{"cpp", "javascript", "python"},
		ComparatorsSorted:       []string{"bag", "exact", "numeric", "tokens"},
		ExecutedRuntimesSorted:  []string{"cpp", "javascript", "python"},
		CaseCount:               len(specs),
		AllCleanupConfirmed:     true,
		AllWorkspacesRemoved:    true,
		Cases:                   make([]caseSummary, 0, len(specs)),
	}

	seenRuntimes := map[string]bool{}
	for _, sc := range specs {
		res, runErr := runner.Run(context.Background(), sc.job)
		if runErr != nil {
			t.Fatalf("%s: unexpected error: %v", sc.name, runErr)
		}
		seenRuntimes[sc.job.RuntimeID] = true
		sc.verify(t, res)
		if !res.CleanupConfirmed || !res.WorkspaceRemoved {
			t.Fatalf("%s: cleanup not confirmed: confirmed=%t removed=%t", sc.name, res.CleanupConfirmed, res.WorkspaceRemoved)
		}
		if res.PYCFileCount != 0 {
			t.Fatalf("%s: python bytecode files were created: %d", sc.name, res.PYCFileCount)
		}
		if res.ExternalSandbox != ExternalSandbox {
			t.Fatalf("%s: external sandbox label unexpected: %s", sc.name, res.ExternalSandbox)
		}
		summary.PYCFileCount += res.PYCFileCount
		if !res.CleanupConfirmed {
			summary.AllCleanupConfirmed = false
		}
		if !res.WorkspaceRemoved {
			summary.AllWorkspacesRemoved = false
		}
		cs := caseSummary{
			Name:                sc.name,
			RuntimeID:           sc.job.RuntimeID,
			Comparator:          sc.job.Comparison.Kind,
			Verdict:             res.Verdict,
			ReasonCode:          res.ReasonCode,
			Passed:              res.Passed,
			Total:               res.Total,
			CompileAttempted:    res.CompileAttempted,
			SyntaxChecked:       res.SyntaxChecked,
			RunAttempted:        res.RunAttempted,
			CleanupConfirmed:    res.CleanupConfirmed,
			WorkspaceRemoved:    res.WorkspaceRemoved,
			PYCFileCount:        res.PYCFileCount,
			CaseVerdicts:        make([]string, 0, len(res.Cases)),
			CaseReasons:         make([]string, 0, len(res.Cases)),
			CaseExitCodes:       make([]int, 0, len(res.Cases)),
			CaseOutputLimit:     make([]bool, 0, len(res.Cases)),
			CaseTimedOut:        make([]bool, 0, len(res.Cases)),
			ActualBoundedSample: make([]string, 0, len(res.Cases)),
		}
		for _, c := range res.Cases {
			cs.CaseVerdicts = append(cs.CaseVerdicts, c.Verdict)
			cs.CaseReasons = append(cs.CaseReasons, c.ReasonCode)
			cs.CaseExitCodes = append(cs.CaseExitCodes, c.ExitCode)
			cs.CaseOutputLimit = append(cs.CaseOutputLimit, c.OutputLimitExceeded)
			cs.CaseTimedOut = append(cs.CaseTimedOut, c.TimedOut)
			cs.ActualBoundedSample = append(cs.ActualBoundedSample, c.ActualBounded)
		}
		summary.Cases = append(summary.Cases, cs)
	}

	if !seenRuntimes["cpp"] || !seenRuntimes["python"] || !seenRuntimes["javascript"] {
		t.Fatalf("expected real runs for cpp, python and javascript; saw %v", seenRuntimes)
	}

	// Negative validation controls.
	_, badRuntimeErr := runner.Run(context.Background(), JobSpec{
		JobID: "bad-runtime", RuntimeID: "postgresql", Source: "print(1)\n", Comparison: tokensCmp,
		Testcases: tokensCases[:1],
	})
	summary.UnknownRuntimeIsErrUnknown = errors.Is(badRuntimeErr, ErrUnknownRuntime)
	summary.InvalidRuntimeRejected = badRuntimeErr != nil
	if !summary.UnknownRuntimeIsErrUnknown {
		t.Fatalf("unknown runtime must be rejected with ErrUnknownRuntime, got %v", badRuntimeErr)
	}

	_, badCmpErr := runner.Run(context.Background(), JobSpec{
		JobID: "bad-cmp", RuntimeID: "python", Source: "print(1)\n", Comparison: Comparison{Kind: "fuzzy"},
		Testcases: tokensCases[:1],
	})
	summary.InvalidComparatorRejected = errors.Is(badCmpErr, ErrInvalidComparator)
	if !summary.InvalidComparatorRejected {
		t.Fatalf("invalid comparator must be rejected, got %v", badCmpErr)
	}

	// Direct comparator edge cases (signed zero policy, whitespace tokens).
	if v, r := CompareStdout("-0", "0", Comparison{Kind: "numeric", Absolute: 0, Relative: 0, SignedZero: "distinct"}); v != "WA" || r != "TOKEN_MISMATCH" {
		t.Fatalf("signed zero distinct unexpected: %s %s", v, r)
	}
	if v, r := CompareStdout("0.0", "-0", Comparison{Kind: "numeric", Absolute: 0, Relative: 0, SignedZero: "equal"}); v != "AC" || r != "MATCH" {
		t.Fatalf("signed zero equal unexpected: %s %s", v, r)
	}
	if v, r := CompareStdout("1 2", "3 4", Comparison{Kind: "numeric", Absolute: 0, Relative: 0}); v != "WA" {
		t.Fatalf("numeric mismatch unexpected: %s %s", v, r)
	}
	if v, r := CompareStdout("4", "not-a-number", Comparison{Kind: "numeric", Absolute: 0, Relative: 0}); v != "SE" || r != "INVALID_EXPECTED_NUMBER" {
		t.Fatalf("invalid expected number unexpected: %s %s", v, r)
	}

	// WRK-GO-05 hardening checks:
	// 1. External cancel during run classifies as SE/CANCELLED (never RE/CE).
	cancelCtx, cancelFn := context.WithCancel(context.Background())
	cancelFn()
	cancelRes, cancelErr := runner.Run(cancelCtx, JobSpec{
		JobID: "wrk-go-05-cancel", RuntimeID: "python", Source: "import time\ntime.sleep(2)\n",
		Comparison: tokensCmp, Testcases: tokensCases[:1],
	})
	if cancelErr != nil || cancelRes.Verdict != "SE" || cancelRes.ReasonCode != "CANCELLED" {
		t.Fatalf("WRK-GO-05 cancel expected SE/CANCELLED, got %+v err=%v", cancelRes, cancelErr)
	}
	// 2. Combined stdout+stderr output cap (1x MaxOutputBytes, not 2x).
	oleRes, oleErr := runner.Run(context.Background(), JobSpec{
		JobID: "wrk-go-05-ole-comb", RuntimeID: "python",
		Source:         "import sys\nsys.stdout.write('a'*300)\nsys.stderr.write('b'*300)\n",
		Comparison:     tokensCmp,
		Testcases:      tokensCases[:1],
		MaxOutputBytes: 400,
	})
	if oleErr != nil || oleRes.Verdict != "OLE" || oleRes.ReasonCode != "OUTPUT_LIMIT_EXCEEDED" {
		t.Fatalf("WRK-GO-05 combined stdout+stderr OLE expected, got %+v err=%v", oleRes, oleErr)
	}
	// 3. CE populates bounded redacted CompileStderr without leaking workspace root.
	ceRes, ceErr := runner.Run(context.Background(), JobSpec{
		JobID: "wrk-go-05-ce-stderr", RuntimeID: "cpp", Source: "int main( { broken\n",
		Comparison: tokensCmp, Testcases: tokensCases[:1],
	})
	if ceErr != nil || ceRes.Verdict != "CE" || ceRes.CompileStderr == "" {
		t.Fatalf("WRK-GO-05 CE expected non-empty CompileStderr, got %+v err=%v", ceRes, ceErr)
	}
	if len(ceRes.CompileStderr) > 2048 {
		t.Fatalf("WRK-GO-05 CompileStderr exceeded 2048 bytes: %d", len(ceRes.CompileStderr))
	}
	// 4. Hidden testcase hides Expected and ActualBounded.
	hidRes, hidErr := runner.Run(context.Background(), JobSpec{
		JobID: "wrk-go-05-hidden", RuntimeID: "python", Source: "print(999)\n",
		Comparison: tokensCmp,
		Testcases:  []Testcase{{ID: "hid-1", Input: "", Expected: "SECRET_EXPECTED\n", Hidden: true}},
	})
	if hidErr != nil || hidRes.Verdict != "WA" || len(hidRes.Cases) != 1 || hidRes.Cases[0].Expected != "" || hidRes.Cases[0].ActualBounded != "" {
		t.Fatalf("WRK-GO-05 hidden testcase leaked Expected/ActualBounded: %+v err=%v", hidRes, hidErr)
	}

	// Verify zero .pyc anywhere under the runner workspace root after cleanup.
	if pyc := countPYC(root); pyc != 0 {
		t.Fatalf("workspace root contains .pyc files: %d", pyc)
	}
	summary.PYCFileCount += countPYC(root)
	writeAlgorithmSummary(t, summary)
}

func assertVerdict(t *testing.T, res Result, verdict, reason string, passed, total int) {
	t.Helper()
	if res.Verdict != verdict || res.ReasonCode != reason {
		t.Fatalf("verdict/reason expected %s/%s got %s/%s (cases=%+v)", verdict, reason, res.Verdict, res.ReasonCode, res.Cases)
	}
	if res.Passed != passed || res.Total != total {
		t.Fatalf("passed/total expected %d/%d got %d/%d", passed, total, res.Passed, res.Total)
	}
	if res.Cases == nil {
		t.Fatalf("result cases must be non-nil (deterministic JSON array)")
	}
}
