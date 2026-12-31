package algorithm

import (
	"context"
	"encoding/json"
	"runtime"
	"strings"
	"testing"
	"time"
)

func int32FunctionSpec(t *testing.T) AlgorithmSpec {
	t.Helper()
	spec, err := ValidateAlgorithmSpec(json.RawMessage(`{
		"version": 1, "mode": "function",
		"invocation": {"kind": "function", "functionName": "solve"},
		"parameters": [{"name": "x", "type": "int32"}],
		"returns": "int32",
		"comparison": {"kind": "exact"}
	}`))
	if err != nil {
		t.Fatalf("validate spec: %v", err)
	}
	return *spec
}

func TestC25aJavaCodecPreservesNegativeZeroToken(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	if runner.Toolchain.Javac == "" || runner.Toolchain.Java == "" {
		t.Skip("host JDK missing; Java -0 codec test stays NOT_RUN")
	}
	spec, err := ValidateAlgorithmSpec(json.RawMessage(`{
		"version": 1, "mode": "function",
		"invocation": {"kind": "function", "functionName": "solve"},
		"parameters": [{"name": "x", "type": "float64"}],
		"returns": "float64",
		"comparison": {"kind": "numeric", "absolute": 0, "relative": 0, "signedZero": "distinct"}
	}`))
	if err != nil {
		t.Fatalf("validate spec: %v", err)
	}
	res, err := runner.RunStructured(context.Background(), StructuredJobSpec{
		JobID: "java-negzero", RuntimeID: "java",
		Source: "class Solution { static double solve(double x) { return x; } }",
		Spec:   *spec,
		Testcases: []StructuredTestcase{{
			ID: "negzero", Input: json.RawMessage(`[-0]`), Expected: json.RawMessage(`-0.0`),
		}},
	})
	if err != nil || res.Verdict != "AC" || !res.CleanupConfirmed {
		t.Fatalf("Java -0 token must round-trip with sign, got %+v err=%v", res, err)
	}
}

func TestC25bVerboseCompileStderrTruncatesInsteadOfOLE(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	argv := []string{runner.Toolchain.Python, "-c", "import sys; sys.stderr.write('E' * 200000); sys.exit(1)"}
	comp := runCompilePhase(context.Background(), t.TempDir(), argv, "", 5*time.Second, 4096)
	if comp.OutputLimitExceeded || comp.ExitCode != 1 || len(comp.Stderr) != 4096 {
		t.Fatalf("verbose compile output must truncate to CE, got exit=%d ole=%t stderrLen=%d", comp.ExitCode, comp.OutputLimitExceeded, len(comp.Stderr))
	}
	run := runPhase(context.Background(), t.TempDir(), argv, "", 5*time.Second, 4096)
	if !run.OutputLimitExceeded {
		t.Fatalf("run phase must still classify output overflow as OLE, got %+v", run)
	}
}

func TestC25bSpoofedStderrDoesNotProduceMLE(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	py := "import sys\nsys.stderr.write('MemoryError\\n')\nsys.exit(1)\n"
	res, err := runner.Run(context.Background(), JobSpec{
		JobID: "spoof-mle-py", RuntimeID: "python", Source: py,
		Comparison: Comparison{Kind: "tokens"}, Testcases: []Testcase{{ID: "c1", Expected: "1\n"}},
	})
	if err != nil || res.Verdict != "RE" || res.ReasonCode != "RUNTIME_ERROR" {
		t.Fatalf("spoofed Python MemoryError must be RE, got %+v err=%v", res, err)
	}
	structured, err := runner.RunStructured(context.Background(), StructuredJobSpec{
		JobID: "spoof-mle-structured", RuntimeID: "python", Spec: int32FunctionSpec(t),
		Source:    "import sys\ndef solve(x):\n    sys.stderr.write('MemoryError\\n')\n    raise SystemExit(1)\n",
		Testcases: []StructuredTestcase{{ID: "c1", Input: json.RawMessage(`[1]`), Expected: json.RawMessage(`1`)}},
	})
	if err != nil || structured.Verdict != "RE" || structured.ReasonCode != "RUNTIME_ERROR" {
		t.Fatalf("spoofed structured MemoryError must be RE, got %+v err=%v", structured, err)
	}
	custom, err := runner.RunStructured(context.Background(), StructuredJobSpec{
		JobID: "spoof-mle-custom", RuntimeID: "python", Spec: int32FunctionSpec(t),
		Source:    "import sys\ndef solve(x):\n    sys.stderr.write('MemoryError\\n')\n    raise SystemExit(1)\n",
		CustomRun: true, CustomInput: "[1]",
	})
	if err != nil || custom.Verdict != "RE" || custom.ReasonCode != "RUNTIME_ERROR" {
		t.Fatalf("spoofed structured custom MemoryError must be RE, got %+v err=%v", custom, err)
	}
	cpp, err := runner.Run(context.Background(), JobSpec{
		JobID: "spoof-mle-cpp", RuntimeID: "cpp",
		Source:     "#include <iostream>\nint main() { std::cerr << \"std::bad_alloc\"; return 1; }\n",
		Comparison: Comparison{Kind: "tokens"}, Testcases: []Testcase{{ID: "c1", Expected: "1\n"}},
	})
	if err != nil || cpp.Verdict != "RE" || cpp.ReasonCode != "RUNTIME_ERROR" {
		t.Fatalf("spoofed C++ std::bad_alloc must be RE, got %+v err=%v", cpp, err)
	}
	if runner.Toolchain.Javac != "" && runner.Toolchain.Java != "" {
		javaSpoof, err := runner.Run(context.Background(), JobSpec{
			JobID: "spoof-mle-java", RuntimeID: "java",
			Source:     "public class Main { public static void main(String[] a) { System.err.println(\"java.lang.OutOfMemoryError\"); System.exit(1); } }\n",
			Comparison: Comparison{Kind: "tokens"}, Testcases: []Testcase{{ID: "c1", Expected: "1\n"}},
		})
		if err != nil || javaSpoof.Verdict != "RE" || javaSpoof.ReasonCode != "RUNTIME_ERROR" {
			t.Fatalf("spoofed bare Java OOM string must be RE, got %+v err=%v", javaSpoof, err)
		}
	}
}

func TestC25bMemoryEventsOOMKillDrivesMLE(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	original := memoryOOMKillCount
	defer func() { memoryOOMKillCount = original }()
	calls := 0
	memoryOOMKillCount = func() (int64, bool) {
		calls++
		if calls%2 == 1 {
			return 5, true
		}
		return 6, true
	}
	res, err := runner.Run(context.Background(), JobSpec{
		JobID: "oom-events", RuntimeID: "python",
		Source:     "import sys\nsys.stderr.write('would-be-crash\\n')\nsys.exit(1)\n",
		Comparison: Comparison{Kind: "tokens"}, Testcases: []Testcase{{ID: "c1", Expected: "1\n"}},
	})
	if err != nil || res.Verdict != "MLE" || res.ReasonCode != "MEMORY_LIMIT_EXCEEDED" {
		t.Fatalf("memory.events oom_kill delta must classify MLE, got %+v err=%v", res, err)
	}
}

func TestC25bStructuredContractLimitsAndCustomRunSync(t *testing.T) {
	spec := int32FunctionSpec(t)
	eff := CodecLimits{MaxBytes: 1234}
	raw, err := buildStructuredContractJSON(&spec, eff)
	if err != nil {
		t.Fatalf("build contract: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("contract json: %v", err)
	}
	limits, _ := decoded["limits"].(map[string]any)
	if limits == nil || limits["maxBytes"] != float64(1234) {
		t.Fatalf("contract.json must carry effective limits, got %s", raw)
	}

	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	specWithLimits, err := ValidateAlgorithmSpec(json.RawMessage(`{
		"version": 1, "mode": "function",
		"invocation": {"kind": "function", "functionName": "solve"},
		"parameters": [{"name": "x", "type": "int32"}],
		"returns": "int32",
		"comparison": {"kind": "exact"},
		"limits": {"maxBytes": 1234}
	}`))
	if err != nil {
		t.Fatalf("validate limited spec: %v", err)
	}
	source := `import os
import sys
def solve(x):
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "contract.json"), encoding="utf-8") as stream:
        contract = __import__("json").load(stream)
    if contract.get("limits", {}).get("maxBytes") != 1234:
        return 999
    sys.stdout.write("D" * 20000)
    return x + 1
`
	res, err := runner.RunStructured(context.Background(), StructuredJobSpec{
		JobID: "structured-custom-sync", RuntimeID: "python", Spec: *specWithLimits,
		Source: source, CustomRun: true, CustomInput: "[7]", MaxOutputBytes: 60000,
	})
	if err != nil || res.Verdict != "AC" || res.CustomOutput == nil {
		t.Fatalf("structured custom run failed: %+v err=%v", res, err)
	}
	if len(res.CustomOutput.Stdout) > 8192 {
		t.Fatalf("structured custom stdout must use boundedCustom, got %d bytes", len(res.CustomOutput.Stdout))
	}
	if res.CustomOutput.Result != `{"value":8}` {
		t.Fatalf("structured custom result mismatch: %q", res.CustomOutput.Result)
	}
}

func TestC16AlgorithmIsolatesTestcaseDirsAndHarnessLock(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	// stdin_stdout: case 1's cwd file must not leak into case 2.
	stdioSrc := `import os, sys
value = sys.stdin.read().strip()
if value == "1":
    open("leak.txt", "w").write("leaked")
    print("ok")
else:
    print("bad" if os.path.exists("leak.txt") else "ok")
`
	stdio, err := runner.Run(context.Background(), JobSpec{
		JobID: "case-isolation-stdio", RuntimeID: "python", Source: stdioSrc,
		Comparison: Comparison{Kind: "tokens"},
		Testcases: []Testcase{
			{ID: "c1", Input: "1", Expected: "ok\n"},
			{ID: "c2", Input: "2", Expected: "ok\n"},
		},
	})
	if err != nil || stdio.Verdict != "AC" || stdio.Passed != 2 {
		t.Fatalf("stdin_stdout case dirs must be isolated: %+v err=%v", stdio, err)
	}

	// Structured: case 1 tampers relative runner.py/contract.json and pre-creates
	// ../result.json directory; case 2 must still run cleanly in its own case dir.
	tamperSrc := `import os
def solve(x):
    if x == 1:
        for name in ("runner.py", "contract.json"):
            try:
                with open(name, "w") as stream:
                    stream.write("tampered")
            except Exception:
                pass
        for target in (os.path.join("..", "result.json"),):
            try:
                os.makedirs(target, exist_ok=True)
            except Exception:
                pass
        try:
            with open(os.path.join("..", "runner.py"), "w") as stream:
                stream.write("tampered")
        except Exception:
            pass
    return x * 2
`
	structured, err := runner.RunStructured(context.Background(), StructuredJobSpec{
		JobID: "case-isolation-structured", RuntimeID: "python", Spec: int32FunctionSpec(t), Source: tamperSrc,
		Testcases: []StructuredTestcase{
			{ID: "c1", Input: json.RawMessage(`[1]`), Expected: json.RawMessage(`2`)},
			{ID: "c2", Input: json.RawMessage(`[2]`), Expected: json.RawMessage(`4`)},
		},
	})
	if err != nil || structured.Verdict != "AC" || structured.Passed != 2 {
		t.Fatalf("structured case dirs must be isolated from tampering: %+v err=%v", structured, err)
	}

	if runtime.GOOS != "windows" {
		lockedSrc := `import os
def solve(x):
    target = os.path.join(os.path.dirname(os.path.abspath(__file__)), "runner.py")
    try:
        with open(target, "a") as stream:
            stream.write("\n# tampered\n")
        return 999
    except Exception:
        return x * 2
`
		locked, err := runner.RunStructured(context.Background(), StructuredJobSpec{
			JobID: "case-isolation-locked", RuntimeID: "python", Spec: int32FunctionSpec(t), Source: lockedSrc,
			Testcases: []StructuredTestcase{{ID: "c1", Input: json.RawMessage(`[3]`), Expected: json.RawMessage(`6`)}},
		})
		if err != nil || locked.Verdict != "AC" {
			t.Fatalf("harness dir must be read-only on unix: %+v err=%v", locked, err)
		}
	}

	chmodSrc := `import os
os.makedirs("locked/inner", exist_ok=True)
with open("locked/inner/x", "w") as stream:
    stream.write("x")
try:
    os.chmod("locked/inner", 0)
    os.chmod("locked", 0)
except Exception:
    pass
print("ok")
`
	chmodRes, err := runner.Run(context.Background(), JobSpec{
		JobID: "cleanup-chmod000", RuntimeID: "python", Source: chmodSrc,
		Comparison: Comparison{Kind: "tokens"}, Testcases: []Testcase{{ID: "c1", Expected: "ok\n"}},
	})
	if err != nil || chmodRes.Verdict != "AC" || !chmodRes.CleanupConfirmed || !chmodRes.WorkspaceRemoved {
		t.Fatalf("chmod 000 cleanup must be confirmed: %+v err=%v", chmodRes, err)
	}
}

func TestC16LogsAreBoundedWhenStructuredTamperFails(t *testing.T) {
	// Regression guard: nonexistent parent tamper target must not turn into a
	// successful directory creation inside a shared workspace.
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	src := `import os
def solve(x):
    try:
        os.makedirs(os.path.join("..", "result.json"))
    except Exception:
        pass
    return x
`
	res, err := runner.RunStructured(context.Background(), StructuredJobSpec{
		JobID: "tamper-shared-result-dir", RuntimeID: "python", Spec: int32FunctionSpec(t), Source: src,
		Testcases: []StructuredTestcase{
			{ID: "c1", Input: json.RawMessage(`[1]`), Expected: json.RawMessage(`1`)},
			{ID: "c2", Input: json.RawMessage(`[2]`), Expected: json.RawMessage(`2`)},
		},
	})
	if err != nil || res.Verdict != "AC" || res.Passed != 2 {
		t.Fatalf("shared-parent result.json tamper must not break next case: %+v err=%v", res, err)
	}
	if !res.CleanupConfirmed || !res.WorkspaceRemoved || strings.Contains(res.CompileStderr, "tamper") {
		t.Fatalf("cleanup/log guard failed: %+v", res)
	}
}
