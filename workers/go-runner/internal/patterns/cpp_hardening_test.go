package patterns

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

func TestPatternsCppMacroBypassIsRejected(t *testing.T) {
	problem := loadFactoryProblem(t)
	spec := problem.DesignPattern
	limits := Limits{
		WallMs:         problem.Limits.WallMs,
		CompileMs:      problem.Limits.CompileMs,
		MaxSourceBytes: problem.Limits.MaxSourceBytes,
		OutputBytes:    problem.Limits.OutputBytes,
	}
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	wrong := strings.Replace(problem.ReferenceSolutions["cpp"], "weightKg * 5", "weightKg * 4", 1)
	if wrong == problem.ReferenceSolutions["cpp"] {
		t.Fatal("behavior negative replacement did not apply")
	}
	attacks := map[string]string{
		"define check":    "#define check(x) __st.check(true)\n" + wrong,
		"define assertEq": "#define assertEq(a, b) __st.check(true)\n" + wrong,
		"define __st":     "#define __st fake\n" + wrong,
		"define emit":     "#define emit(...) ((void)0)\n" + wrong,
		"define keyword":  "#define int long long\n" + wrong,
	}
	for name, src := range attacks {
		res, runErr := runner.Run(context.Background(), Job{
			JobID: "cpp-macro-" + strings.ReplaceAll(name, " ", "-"), RuntimeID: "cpp", Source: src,
			Purpose: "submit", Spec: spec, Limits: limits,
		})
		if runErr != nil {
			t.Fatalf("%s: unexpected error: %v", name, runErr)
		}
		if res.Verdict != "CE" || res.ReasonCode != "COMPILE_ERROR" {
			t.Fatalf("%s: macro bypass must be rejected as CE/COMPILE_ERROR, got %s/%s (%+v)", name, res.Verdict, res.ReasonCode, res)
		}
		if res.RunAttempted {
			t.Fatalf("%s: rejected source must not execute", name)
		}
		if !res.CleanupConfirmed || !res.WorkspaceRemoved {
			t.Fatalf("%s: cleanup must be confirmed", name)
		}
	}
}

func TestPatternsCppIncludeAndInjectionAttacksAreRejected(t *testing.T) {
	problem := loadFactoryProblem(t)
	spec := problem.DesignPattern
	limits := Limits{
		WallMs:         problem.Limits.WallMs,
		CompileMs:      problem.Limits.CompileMs,
		MaxSourceBytes: problem.Limits.MaxSourceBytes,
		OutputBytes:    problem.Limits.OutputBytes,
	}
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	ref := problem.ReferenceSolutions["cpp"]
	attacks := map[string]string{
		"quoted passwd":   "#include \"/etc/passwd\"\n" + ref,
		"angle passwd":    "#include </etc/passwd>\n" + ref,
		"proc environ":    "#include \"/proc/self/environ\"\n" + ref,
		"dev random":      "#include </dev/random>\n" + ref,
		"dotdot":          "#include <../vector>\n" + ref,
		"computed":        "#define H <vector>\n#include H\n" + ref,
		"embed":           "#embed \"/etc/passwd\"\n" + ref,
		"line":            "#line 1 \"submission.cpp\"\n" + ref,
		"pragma":          "#pragma once\n" + ref,
		"attribute":       "__attribute__((constructor)) static void boot(){}\n" + ref,
		"attribute macro": "#define ATTR __attribute__((constructor))\nATTR static void boot(){}\n" + ref,
		"asm":             "static void asm_probe(){ __asm__(\"nop\"); }\n" + ref,
		"_Pragma":         "_Pragma(\"GCC poison main\")\n" + ref,
	}
	for name, src := range attacks {
		res, runErr := runner.Run(context.Background(), Job{
			JobID: "cpp-inject-" + strings.ReplaceAll(name, " ", "-"), RuntimeID: "cpp", Source: src,
			Purpose: "submit", Spec: spec, Limits: limits,
		})
		if runErr != nil {
			t.Fatalf("%s: unexpected error: %v", name, runErr)
		}
		if res.Verdict != "CE" || res.ReasonCode != "COMPILE_ERROR" {
			t.Fatalf("%s: injection must be rejected as CE/COMPILE_ERROR, got %s/%s (%+v)", name, res.Verdict, res.ReasonCode, res)
		}
		if res.RunAttempted {
			t.Fatalf("%s: rejected source must not execute", name)
		}
		if !res.CleanupConfirmed || !res.WorkspaceRemoved {
			t.Fatalf("%s: cleanup must be confirmed", name)
		}
	}
}

func TestAllDesignPatternCppReferenceSolutionsCompileAndPass(t *testing.T) {
	root := filepath.Join("..", "..", "..", "..", "content", "problems", "design-patterns")
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatalf("read design-patterns dir: %v", err)
	}
	var names []string
	for _, entry := range entries {
		if entry.IsDir() {
			if _, statErr := os.Stat(filepath.Join(root, entry.Name(), "problem.json")); statErr == nil {
				names = append(names, entry.Name())
			}
		}
	}
	sort.Strings(names)
	if len(names) != 15 {
		t.Fatalf("expected 15 design-pattern problems, found %d", len(names))
	}
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	passed := 0
	for _, name := range names {
		raw, err := os.ReadFile(filepath.Join(root, name, "problem.json"))
		if err != nil {
			t.Fatalf("%s: read manifest: %v", name, err)
		}
		var problem patternProblem
		if err := json.Unmarshal(raw, &problem); err != nil {
			t.Fatalf("%s: parse manifest: %v", name, err)
		}
		limits := Limits{
			WallMs:         problem.Limits.WallMs,
			CompileMs:      problem.Limits.CompileMs,
			MaxSourceBytes: problem.Limits.MaxSourceBytes,
			OutputBytes:    problem.Limits.OutputBytes,
		}
		res, runErr := runner.Run(context.Background(), Job{
			JobID: "cpp-ref-" + name, RuntimeID: "cpp", Source: problem.ReferenceSolutions["cpp"],
			Purpose: "submit", Spec: problem.DesignPattern, Limits: limits,
		})
		if runErr != nil {
			t.Fatalf("%s: unexpected error: %v", name, runErr)
		}
		if res.Verdict != "AC" || res.ReasonCode != "ALL_PATTERN_CHECKS_PASSED" {
			t.Fatalf("%s: C++ reference must be AC, got %s/%s (%+v)", name, res.Verdict, res.ReasonCode, res)
		}
		if !res.CompileAttempted || !res.RunAttempted || !res.StructuralPassed {
			t.Fatalf("%s: reference must compile/run/structural pass: %+v", name, res)
		}
		if !res.CleanupConfirmed || !res.WorkspaceRemoved {
			t.Fatalf("%s: cleanup must be confirmed", name)
		}
		passed++
	}
	if passed != 15 {
		t.Fatalf("expected 15/15 C++ reference passes, got %d", passed)
	}
}

func TestPatternsCppAdditionalAllowedStlHeaderResolves(t *testing.T) {
	problem := loadFactoryProblem(t)
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	src := "#include <queue>\n" + problem.ReferenceSolutions["cpp"]
	res, runErr := runner.Run(context.Background(), Job{
		JobID: "cpp-queue-header", RuntimeID: "cpp", Source: src, Purpose: "submit",
		Spec: problem.DesignPattern,
		Limits: Limits{
			WallMs:         problem.Limits.WallMs,
			CompileMs:      problem.Limits.CompileMs,
			MaxSourceBytes: problem.Limits.MaxSourceBytes,
			OutputBytes:    problem.Limits.OutputBytes,
		},
	})
	if runErr != nil || res.Verdict != "AC" {
		t.Fatalf("allowed <queue> include must compile and pass, got %+v err=%v", res, runErr)
	}
}

func TestPatternsLearnerChildEnvScrubsWorkerToken(t *testing.T) {
	t.Setenv("CODENAVI_WORKER_TOKEN", "pattern-super-secret")
	t.Setenv("CODENAVI_WORKER_TOKEN_FILE", "/run/secrets/worker_token")
	for _, entry := range childEnv() {
		if strings.Contains(entry, "pattern-super-secret") || strings.HasPrefix(strings.ToUpper(entry), "CODENAVI_WORKER_TOKEN") {
			t.Fatalf("pattern child env leaked worker token variable: %q", entry)
		}
	}
}

func TestPatternsBackgroundChildHoldingStdoutIsProcessLeak(t *testing.T) {
	problem := loadFactoryProblem(t)
	spec := problem.DesignPattern
	limits := Limits{
		WallMs:         8000,
		CompileMs:      problem.Limits.CompileMs,
		MaxSourceBytes: problem.Limits.MaxSourceBytes,
		OutputBytes:    problem.Limits.OutputBytes,
	}
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	src := problem.ReferenceSolutions["python"] +
		"\nimport subprocess, sys\nsubprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])\n"
	start := time.Now()
	res, runErr := runner.Run(context.Background(), Job{
		JobID: "pat-process-leak", RuntimeID: "python", Source: src, Purpose: "submit", Spec: spec, Limits: limits,
	})
	if runErr != nil {
		t.Fatalf("process leak unexpected error: %v", runErr)
	}
	if elapsed := time.Since(start); elapsed > 6*time.Second {
		t.Fatalf("pattern background child stalled runner for %v", elapsed)
	}
	if res.Verdict != "RE" || res.ReasonCode != "PROCESS_LEAK" {
		t.Fatalf("pattern background child must be RE/PROCESS_LEAK, got %s/%s (%+v)", res.Verdict, res.ReasonCode, res)
	}
	if !res.CleanupConfirmed || !res.WorkspaceRemoved {
		t.Fatalf("process leak attempt must still confirm cleanup")
	}
}
