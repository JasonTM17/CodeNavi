//go:build audit

package recoveryaudit

import (
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestPhase51RealProcessDeterministicSummary(t *testing.T) {
	workDir := t.TempDir()
	timingsPath := ""
	if out := os.Getenv("CODENAVI_P51_TIMINGS_OUT"); out != "" {
		timingsPath = out
	}
	start := time.Now()
	sum, err := RunP51RealProcessAudit(workDir, timingsPath)
	if err != nil {
		t.Fatalf("RunP51RealProcessAudit failed after %v: %v", time.Since(start), err)
	}
	t.Logf("real-process audit wall=%v scope=%s killedWorkers=%d settled=%d requeues=%d staleRejected=%d",
		time.Since(start).Round(time.Millisecond), sum.ScopeLabel, sum.TotalWorkerOSProcessesKilled,
		sum.OrchFinalStats.SettledCount, sum.OrchFinalStats.RequeueCount, sum.OrchFinalStats.StaleRejected)

	if !sum.RuntimeOrderMatchesForwardAndReverse {
		t.Fatalf("runtime order forward/reversed mismatch")
	}
	if len(sum.TimingGroups) != 6 {
		t.Fatalf("expected 6 timing groups (3 runtimes x 2 conditions), got %d", len(sum.TimingGroups))
	}
	for _, g := range sum.TimingGroups {
		if g.SampleCount != 30 || g.ProblemCounts["sum_mod"] != 15 || g.ProblemCounts["max_subarray"] != 15 {
			t.Fatalf("sample count / problem ratio not balanced: %+v", g)
		}
		if g.CompileExitZeroCount != 30 || g.RunExitZeroCount != 30 || g.CheckPassCount != 30 {
			t.Fatalf("not all compile/run/check passed on benign fixtures: %+v", g)
		}
	}
	if !sum.MeanColdTotalMsExceedsWarmMeanPerRuntime || !sum.AllMeasuredTimingsPositive {
		t.Fatalf("expected cold mean total > warm mean total per runtime and positive timings (coldMeanExceeds=%v positive=%v) — check toolchain/machine",
			sum.MeanColdTotalMsExceedsWarmMeanPerRuntime, sum.AllMeasuredTimingsPositive)
	}
	if !sum.AllInvariantsPass {
		b, _ := json.MarshalIndent(sum, "", "  ")
		t.Fatalf("AllInvariantsPass=false summary:\n%s", string(b))
	}
	if sum.TotalWorkerOSProcessesKilled != 18 {
		t.Fatalf("expected 18 real OS worker kills, got %d", sum.TotalWorkerOSProcessesKilled)
	}
	if sum.PerLanguageLoss[0].Language != "cpp" || sum.PerLanguageLoss[1].Language != "python" || sum.PerLanguageLoss[2].Language != "javascript" {
		t.Fatalf("deterministic language order changed: %+v", sum.PerLanguageLoss)
	}

	outBytes, err := json.MarshalIndent(sum, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if p := os.Getenv("CODENAVI_P51_SUMMARY_OUT"); p != "" {
		if err := os.WriteFile(p, append(outBytes, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}
