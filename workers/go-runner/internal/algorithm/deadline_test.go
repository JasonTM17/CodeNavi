package algorithm

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A24: an expired sandbox deadline must surface the parent deadline error so the
// worker loop finalizes the attempt as SANDBOX_TIMEOUT, never as learner SE.
func TestParentDeadlineSurfacesTheSandboxTimeout(t *testing.T) {
	runner, err := NewRunner(t.TempDir())
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer cancel()
	res, runErr := runner.Run(ctx, JobSpec{
		JobID:      "deadline-surfaces",
		RuntimeID:  "python",
		Source:     "import time\ntime.sleep(5)\n",
		Comparison: Comparison{Kind: "tokens"},
		Testcases:  []Testcase{{ID: "case-1", Expected: "anything\n"}},
	})
	if runErr == nil || !errors.Is(runErr, context.DeadlineExceeded) {
		t.Fatalf("deadline must surface as context.DeadlineExceeded, got %v", runErr)
	}
	if res.Verdict != "SE" || res.ReasonCode != "CANCELLED" {
		t.Fatalf("deadline result must stay SE/CANCELLED, got %s/%s", res.Verdict, res.ReasonCode)
	}
}

// A24: countPYC must only scan this attempt's workspace, so a concurrent
// attempt's stray .pyc can never inflate this result.
func TestPYCScanIsScopedToTheAttemptWorkspace(t *testing.T) {
	root := t.TempDir()
	stray := filepath.Join(root, "attempt-other", "stray.pyc")
	if err := os.MkdirAll(filepath.Dir(stray), 0o700); err != nil {
		t.Fatalf("mkdir stray attempt: %v", err)
	}
	if err := os.WriteFile(stray, []byte("bytecode"), 0o600); err != nil {
		t.Fatalf("write stray pyc: %v", err)
	}
	runner, err := NewRunner(root)
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	res, runErr := runner.Run(context.Background(), JobSpec{
		JobID:      "pyc-scope",
		RuntimeID:  "python",
		Source:     "print(1)\n",
		Comparison: Comparison{Kind: "tokens"},
		Testcases:  []Testcase{{ID: "case-1", Expected: "1\n"}},
	})
	if runErr != nil {
		t.Fatalf("run: %v", runErr)
	}
	if res.PYCFileCount != 0 {
		t.Fatalf("PYCFileCount must ignore another attempt's workspace, got %d", res.PYCFileCount)
	}
	if res.Verdict != "AC" {
		t.Fatalf("expected AC, got %s/%s", res.Verdict, res.ReasonCode)
	}
}

// A31: learner-visible custom-run stderr must be redacted like compile stderr.
func TestCustomRunStderrDoesNotLeakHostPaths(t *testing.T) {
	root := t.TempDir()
	runner, err := NewRunner(root)
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	res, runErr := runner.Run(context.Background(), JobSpec{
		JobID:       "custom-redact",
		RuntimeID:   "python",
		Source:      "import os, sys\nsys.stderr.write(os.getcwd() + '\\n')\n",
		Comparison:  Comparison{Kind: "tokens"},
		CustomRun:   true,
		CustomInput: "",
	})
	if runErr != nil {
		t.Fatalf("run: %v", runErr)
	}
	if res.CustomOutput == nil {
		t.Fatalf("custom output missing")
	}
	stderr := res.CustomOutput.Stderr
	if strings.Contains(stderr, runner.Workspaces.Root) {
		t.Fatalf("custom stderr leaked the workspace root: %q", stderr)
	}
	if !strings.Contains(stderr, "<workspace>") {
		t.Fatalf("custom stderr must be redacted, got %q", stderr)
	}
	if res.CustomOutput.MemoryKiB < 0 {
		t.Fatalf("memoryKiB must never be negative, got %d", res.CustomOutput.MemoryKiB)
	}
}
