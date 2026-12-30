package patterns

import (
	"context"
	"strings"
	"testing"
)

// V3-P1-T03 (design_pattern half) — Java is a fully executable pattern runtime:
// javac compiles Submission.java + Driver.java, java runs the generated harness
// with the shared bounded JVM flags, and structural/lifecycle verdicts match the
// other approved runtimes.
func TestJavaPatternRuntimeRealRuns(t *testing.T) {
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
	if runner.Toolchain.Javac == "" || runner.Toolchain.Java == "" {
		t.Skip("host JDK (javac/java) is not installed; Java pattern runtime stays NOT_RUN on this host")
	}
	javaRef := problem.ReferenceSolutions["java"]
	if strings.TrimSpace(javaRef) == "" {
		t.Fatalf("java reference solution missing from the published pattern manifest")
	}

	res, runErr := runner.Run(context.Background(), Job{
		JobID: "java-ref", RuntimeID: "java", Source: javaRef, Purpose: "submit", Spec: spec, Limits: limits,
	})
	if runErr != nil {
		t.Fatalf("java reference must execute: %v", runErr)
	}
	if res.Verdict != "AC" || res.ReasonCode != "ALL_PATTERN_CHECKS_PASSED" {
		t.Fatalf("java reference must be AC, got %s/%s (checks=%+v phases=%+v)", res.Verdict, res.ReasonCode, res.StructuralChecks, res.Phases)
	}
	if !res.StructuralPassed {
		t.Fatalf("java reference must pass structural analysis: %+v", res.StructuralChecks)
	}
	if !res.CompileAttempted || !res.RunAttempted {
		t.Fatalf("java reference must compile and run: compile=%t run=%t", res.CompileAttempted, res.RunAttempted)
	}
	assertPhase(t, res.Phases["phaseA"], true, 3, 3, "")
	assertPhase(t, res.Phases["phaseB"], true, 2, 2, "")
	assertPhase(t, res.Phases["phaseC"], true, 2, 2, "")
	if !res.CleanupConfirmed || !res.WorkspaceRemoved {
		t.Fatalf("java reference cleanup must be confirmed: confirmed=%t removed=%t", res.CleanupConfirmed, res.WorkspaceRemoved)
	}

	// Design Pattern `run` purpose executes A+B only (never the OCP probe).
	runRes, runErr := runner.Run(context.Background(), Job{
		JobID: "java-run", RuntimeID: "java", Source: javaRef, Purpose: "run", Spec: spec, Limits: limits,
	})
	if runErr != nil {
		t.Fatalf("java run purpose must execute: %v", runErr)
	}
	if runRes.Verdict != "AC" {
		t.Fatalf("java run purpose must be AC, got %s/%s", runRes.Verdict, runRes.ReasonCode)
	}
	if _, hasC := runRes.Phases["phaseC"]; hasC {
		t.Fatalf("java run purpose must not run the phase C OCP probe: %+v", runRes.Phases)
	}

	// Compile error is CE and never reaches the run phase.
	ceRes, ceErr := runner.Run(context.Background(), Job{
		JobID: "java-ce", RuntimeID: "java",
		Source:  javaRef + "\nclass Broken { void x( }\n",
		Purpose: "submit", Spec: spec, Limits: limits,
	})
	if ceErr != nil {
		t.Fatalf("java CE unexpected error: %v", ceErr)
	}
	if ceRes.Verdict != "CE" || ceRes.ReasonCode != "COMPILE_ERROR" {
		t.Fatalf("java CE expected COMPILE_ERROR, got %s/%s", ceRes.Verdict, ceRes.ReasonCode)
	}
	if ceRes.RunAttempted {
		t.Fatalf("java CE must not run")
	}
}
