package algorithm

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

func TestCppIncludeAndInjectionAttacksAreRejectedBeforeCompile(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	attacks := map[string]string{
		"quoted passwd":  "#include \"/etc/passwd\"\n",
		"angle passwd":   "#include </etc/passwd>\n",
		"proc environ":   "#include \"/proc/self/environ\"\n",
		"dev random":     "#include </dev/random>\n",
		"dotdot":         "#include <../vector>\n",
		"nested slash":   "#include <vector/../../etc/passwd>\n",
		"computed macro": "#define H <vector>\n#include H\n",
		"embed":          "#embed \"/etc/passwd\"\n",
		"line":           "#line 1 \"main.cpp\"\n",
		"pragma":         "#pragma GCC dependency \"/etc/passwd\"\n",
		"attribute":      "__attribute__((constructor)) static void boot(){}\n",
		"inline asm":     "static void f(){ __asm__(\"nop\"); }\n",
		"macro keyword":  "#define int long long\n",
		"macro check":    "#define check(x) true\n",
		"macro assertEq": "#define assertEq(a, b) true\n",
		"include_next":   "#include_next <vector>\n",
	}
	for name, prefix := range attacks {
		src := prefix + "int main() { return 0; }\n"
		res, runErr := runner.Run(context.Background(), JobSpec{
			JobID:          "cpp-attack-" + strings.ReplaceAll(name, " ", "-"),
			RuntimeID:      "cpp",
			Source:         src,
			Comparison:     Comparison{Kind: "tokens"},
			Testcases:      []Testcase{{ID: "c1", Input: "", Expected: "ok\n"}},
			CompileTimeout: 10 * time.Second,
		})
		if runErr != nil {
			t.Fatalf("%s: unexpected error: %v", name, runErr)
		}
		if res.Verdict != "CE" || res.ReasonCode != "COMPILE_ERROR" {
			t.Fatalf("%s: expected CE/COMPILE_ERROR, got %s/%s (stderr=%q)", name, res.Verdict, res.ReasonCode, res.CompileStderr)
		}
		if strings.Contains(res.CompileStderr, "/etc/passwd") || strings.Contains(res.CompileStderr, "root:") || strings.Contains(res.CompileStderr, "PATH=") {
			t.Fatalf("%s: compileStderr leaked host file content/path: %q", name, res.CompileStderr)
		}
		if !res.CleanupConfirmed || !res.WorkspaceRemoved {
			t.Fatalf("%s: cleanup must be confirmed", name)
		}
	}
}

func TestCppCompileStderrFilterOnlyKeepsLearnerSourceLines(t *testing.T) {
	raw := strings.Join([]string{
		"In file included from /usr/include/c++/13/vector:10:",
		"/etc/passwd:1:1: error: CANARY_HOST_FILE_CONTENT",
		"/tmp/ws/attempt-x/main.cpp:2:5: error: 'x' was not declared in this scope",
		"/tmp/ws/attempt-x/submission.cpp:4:1: warning: unused variable",
		"compilation terminated.",
	}, "\n")
	filtered := filterCompileStderrPaths(raw)
	if strings.Contains(filtered, "/etc/passwd") || strings.Contains(filtered, "CANARY_HOST_FILE_CONTENT") || strings.Contains(filtered, "/usr/include/c++") {
		t.Fatalf("compile stderr filter leaked host/header lines: %q", filtered)
	}
	if !strings.Contains(filtered, "main.cpp:2:5:") || !strings.Contains(filtered, "submission.cpp:4:1:") {
		t.Fatalf("compile stderr filter dropped learner lines: %q", filtered)
	}
	redacted := sanitizeCompileStderr(raw, "/tmp/ws/attempt-x", "/tmp/ws")
	if strings.Contains(redacted, "/tmp/ws") || !strings.Contains(redacted, "<workspace>/main.cpp:2:5:") {
		t.Fatalf("compile stderr redaction unexpected: %q", redacted)
	}
}

func TestCppCompileUsesHardeningFlagsAndFiltersDiagnostics(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	translated, terr := runner.TranslateApprovedArgv([]string{"g++", "-std=c++17", "-O2", "main.cpp", "-o", "main"}, runner.Workspaces.Root)
	if terr != nil {
		t.Fatalf("TranslateApprovedArgv: %v", terr)
	}
	joined := strings.Join(translated, " ")
	for _, want := range []string{"-nostdinc", "-isystem", "-fno-diagnostics-show-caret", "-ftemplate-depth=64", "-fmax-errors=5", "-fno-gnu-keywords"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("translated g++ compile argv missing %q: %v", want, translated)
		}
	}
	ceRes, ceErr := runner.Run(context.Background(), JobSpec{
		JobID:      "cpp-ce-filter",
		RuntimeID:  "cpp",
		Source:     "int main() {\n  int secret_source_line_canary = ;\n  return 0;\n}\n",
		Comparison: Comparison{Kind: "tokens"},
		Testcases:  []Testcase{{ID: "c1", Expected: "ok\n"}},
	})
	if ceErr != nil || ceRes.Verdict != "CE" || ceRes.ReasonCode != "COMPILE_ERROR" {
		t.Fatalf("expected CE, got %+v err=%v", ceRes, ceErr)
	}
	if ceRes.CompileStderr == "" || !strings.Contains(ceRes.CompileStderr, "main.cpp:") {
		t.Fatalf("expected learner-anchored compile stderr, got %q", ceRes.CompileStderr)
	}
	if strings.Contains(ceRes.CompileStderr, "int secret_source_line_canary") || strings.Contains(ceRes.CompileStderr, " | ") {
		t.Fatalf("compile stderr included source snippet/caret: %q", ceRes.CompileStderr)
	}
}

func TestCppTemplateBombFailsClosedWithinBudget(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	bomb := `template<int N> struct Bomb { static constexpr int value = Bomb<N-1>::value + 1; };
template<> struct Bomb<0> { static constexpr int value = 0; };
int main(){ return Bomb<10000>::value; }
`
	start := time.Now()
	res, runErr := runner.Run(context.Background(), JobSpec{
		JobID:          "cpp-template-bomb",
		RuntimeID:      "cpp",
		Source:         bomb,
		Comparison:     Comparison{Kind: "tokens"},
		Testcases:      []Testcase{{ID: "c1", Expected: "0\n"}},
		CompileTimeout: 10 * time.Second,
	})
	if runErr != nil {
		t.Fatalf("template bomb unexpected error: %v", runErr)
	}
	if res.Verdict != "CE" || res.ReasonCode != "COMPILE_ERROR" {
		t.Fatalf("template bomb expected CE/COMPILE_ERROR, got %s/%s (timedOut=%v)", res.Verdict, res.ReasonCode, res.Cases)
	}
	if time.Since(start) > 10*time.Second {
		t.Fatalf("template bomb did not fail within compile budget: %v", time.Since(start))
	}
	if res.CompileStderr == "" || !strings.Contains(res.CompileStderr, "main.cpp:") {
		t.Fatalf("template bomb stderr not learner-anchored: %q", res.CompileStderr)
	}
}

func TestCppBitsStdcppInReferenceSourceIsNormalizedToStdHeaders(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	src := "#include <bits/stdc++.h>\nusing namespace std;\nint main(){ vector<int> v{1,2,3}; cout << v[0]+v[1]+v[2] << \"\\n\"; return 0; }\n"
	res, runErr := runner.Run(context.Background(), JobSpec{
		JobID:      "cpp-bits-stdcpp",
		RuntimeID:  "cpp",
		Source:     src,
		Comparison: Comparison{Kind: "tokens"},
		Testcases:  []Testcase{{ID: "c1", Input: "", Expected: "6\n"}},
	})
	if runErr != nil || res.Verdict != "AC" {
		t.Fatalf("normalized bits/stdc++.h source must compile AC, got %+v err=%v", res, runErr)
	}
}

func TestAlgorithmStdinStdoutCppReferenceSolutionsStillPass(t *testing.T) {
	root := filepath.Join("..", "..", "..", "..", "content", "problems", "algorithms")
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatalf("read algorithms dir: %v", err)
	}
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	type manifestHeader struct {
		Mode               string            `json:"mode"`
		ReferenceSolutions map[string]string `json:"referenceSolutions"`
		Algorithm          struct {
			Comparison Comparison `json:"comparison"`
		} `json:"algorithm"`
	}
	type manifestCases struct {
		Testcases []Testcase `json:"testcases"`
	}
	var names []string
	for _, entry := range entries {
		if entry.IsDir() {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)
	checked := 0
	for _, name := range names {
		raw, readErr := os.ReadFile(filepath.Join(root, name, "problem.json"))
		if readErr != nil {
			continue
		}
		var m manifestHeader
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatalf("%s: parse: %v", name, err)
		}
		if m.Mode != "stdin_stdout" {
			continue
		}
		var cases manifestCases
		if err := json.Unmarshal(raw, &cases); err != nil {
			t.Fatalf("%s: parse testcases: %v", name, err)
		}
		ref := m.ReferenceSolutions["cpp"]
		if ref == "" {
			t.Fatalf("%s: missing cpp reference", name)
		}
		var first *Testcase
		for i := range cases.Testcases {
			if !cases.Testcases[i].Hidden {
				first = &cases.Testcases[i]
				break
			}
		}
		if first == nil {
			t.Fatalf("%s: no public testcase", name)
		}
		res, runErr := runner.Run(context.Background(), JobSpec{
			JobID:          "cpp-ref-" + name,
			RuntimeID:      "cpp",
			Source:         ref,
			Comparison:     m.Algorithm.Comparison,
			Testcases:      []Testcase{*first},
			CompileTimeout: 20 * time.Second,
		})
		if runErr != nil || res.Verdict != "AC" {
			t.Fatalf("%s: stdin_stdout C++ reference must AC, got %+v err=%v", name, res, runErr)
		}
		checked++
	}
	if checked < 5 {
		t.Fatalf("expected at least 5 stdin_stdout C++ references, checked %d", checked)
	}
}

func TestAlgorithmBackgroundChildHoldingStdoutIsProcessLeak(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	src := "import subprocess, sys\n" +
		"subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])\n" +
		"print('13')\n"
	start := time.Now()
	res, runErr := runner.Run(context.Background(), JobSpec{
		JobID:       "py-process-leak",
		RuntimeID:   "python",
		Source:      src,
		Comparison:  Comparison{Kind: "tokens"},
		Testcases:   []Testcase{{ID: "c1", Input: "", Expected: "13\n"}},
		WallTimeout: 8 * time.Second,
	})
	if runErr != nil {
		t.Fatalf("process leak unexpected error: %v", runErr)
	}
	if time.Since(start) > 6*time.Second {
		t.Fatalf("background child stalled the runner for %v", time.Since(start))
	}
	if res.Verdict != "RE" || res.ReasonCode != "PROCESS_LEAK" {
		t.Fatalf("background child must be RE/PROCESS_LEAK, got %s/%s (cases=%+v)", res.Verdict, res.ReasonCode, res.Cases)
	}
	if !res.CleanupConfirmed || !res.WorkspaceRemoved {
		t.Fatalf("process leak attempt must still confirm cleanup")
	}
}

func TestAlgorithmLearnerChildEnvScrubsWorkerToken(t *testing.T) {
	t.Setenv("CODENAVI_WORKER_TOKEN", "algorithm-super-secret")
	t.Setenv("CODENAVI_WORKER_TOKEN_FILE", "/run/secrets/worker_token")
	for _, entry := range copyEnvWithPythonNoBytecode() {
		if strings.Contains(entry, "algorithm-super-secret") || strings.HasPrefix(strings.ToUpper(entry), "CODENAVI_WORKER_TOKEN") {
			t.Fatalf("algorithm child env leaked worker token variable: %q", entry)
		}
	}
}

func TestStructuredCppHostIncludeAttackRejected(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	spec, err := ValidateAlgorithmSpec([]byte(`{
		"version": 1, "mode": "function",
		"invocation": {"kind": "function", "functionName": "solve"},
		"parameters": [{"name": "x", "type": "int32"}],
		"returns": "int32",
		"comparison": {"kind": "exact"}
	}`))
	if err != nil {
		t.Fatalf("validate spec: %v", err)
	}
	res, runErr := runner.RunStructured(context.Background(), StructuredJobSpec{
		JobID:     "st-cpp-include",
		RuntimeID: "cpp",
		Source:    "#include \"/etc/passwd\"\nint solve(int x){ return x; }\n",
		Spec:      *spec,
		Testcases: []StructuredTestcase{{ID: "1", Input: []byte(`[2]`), Expected: []byte(`2`)}},
	})
	if runErr != nil {
		t.Fatalf("unexpected error: %v", runErr)
	}
	if res.Verdict != "CE" || res.ReasonCode != "COMPILE_ERROR" {
		t.Fatalf("structured host include must be CE/COMPILE_ERROR, got %+v", res)
	}
	if strings.Contains(res.CompileStderr, "/etc/passwd") || strings.Contains(res.CompileStderr, "root:") {
		t.Fatalf("structured compileStderr leaked host path: %q", res.CompileStderr)
	}
	if !res.CleanupConfirmed || !res.WorkspaceRemoved {
		t.Fatalf("structured rejected attempt must confirm cleanup")
	}
}
