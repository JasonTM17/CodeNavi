package patterns

import (
	"context"
	"errors"
	"testing"
	"time"
)

// A24: a patterns sandbox whose parent deadline expires must surface the deadline
// so the worker loop reports SANDBOX_TIMEOUT instead of a learner SE/CANCELLED.
func TestPatternParentDeadlineSurfacesTheSandboxTimeout(t *testing.T) {
	problem := loadFactoryProblem(t)
	spec := problem.DesignPattern
	limits := Limits{
		WallMs:         12000,
		CompileMs:      problem.Limits.CompileMs,
		MaxSourceBytes: problem.Limits.MaxSourceBytes,
		OutputBytes:    problem.Limits.OutputBytes,
	}
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	hangingSource := "import time\n" + problem.ReferenceSolutions["python"] + "\n"
	ctx, cancel := context.WithTimeout(context.Background(), 900*time.Millisecond)
	defer cancel()
	res, runErr := runner.Run(ctx, Job{
		JobID:     "py-deadline",
		RuntimeID: "python",
		Source:    hangingSource + "\ntime.sleep(30)\n",
		Purpose:   "submit",
		Spec:      spec,
		Limits:    limits,
	})
	if runErr == nil || !errors.Is(runErr, context.DeadlineExceeded) {
		t.Fatalf("pattern deadline must surface as context.DeadlineExceeded, got %v (verdict %s/%s)", runErr, res.Verdict, res.ReasonCode)
	}
	if res.Verdict != "SE" || res.ReasonCode != "CANCELLED" {
		t.Fatalf("pattern deadline result must stay SE/CANCELLED, got %s/%s", res.Verdict, res.ReasonCode)
	}
	if !res.CleanupConfirmed {
		t.Fatalf("a timed-out pattern attempt must still confirm workspace cleanup")
	}
}
