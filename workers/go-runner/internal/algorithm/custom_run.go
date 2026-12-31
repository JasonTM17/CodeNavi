package algorithm

import (
	"context"
	"time"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

// runCustomExecution executes exactly ONE learner-input invocation (`run`
// purpose) and records its bounded observables. It NEVER awards score/stars, so
// an arbitrary custom execution can never reach a leaderboard.
func runCustomExecution(
	parent context.Context,
	ws string,
	root string,
	hostRunArgv []string,
	job JobSpec,
	wallTimeout time.Duration,
	maxOutput int64,
	out *Result,
) {
	started := time.Now()
	caseDir, err := prepareCaseDir(ws, "custom")
	if err != nil {
		out.Verdict = "SE"
		out.ReasonCode = "IMAGE_MISSING"
		return
	}
	phase := runPhase(parent, caseDir, hostRunArgv, job.CustomInput, wallTimeout, maxOutput)
	elapsed := float64(time.Since(started).Microseconds()) / 1000.0
	out.Total = 1
	cr := CaseResult{
		CaseID:              "custom",
		ExitCode:            phase.ExitCode,
		OutputLimitExceeded: phase.OutputLimitExceeded,
		TimedOut:            phase.TimedOut,
	}
	switch {
	case phase.OutputLimitExceeded:
		cr.Verdict, cr.ReasonCode = "OLE", "OUTPUT_LIMIT_EXCEEDED"
	case phase.Cancelled:
		cr.Verdict, cr.ReasonCode = "SE", "CANCELLED"
	case phase.TimedOut:
		cr.Verdict, cr.ReasonCode = "TLE", "TIME_LIMIT_EXCEEDED"
	case phase.ProcessLeak:
		cr.Verdict, cr.ReasonCode = "RE", "PROCESS_LEAK"
	case phase.SpawnErr != nil:
		cr.Verdict, cr.ReasonCode = "SE", "GOJUDGE_UNAVAILABLE"
	case phase.ExitCode != 0 && memoryExhaustedForRuntime(job.RuntimeID, phase):
		cr.Verdict, cr.ReasonCode = "MLE", "MEMORY_LIMIT_EXCEEDED"
	case phase.ExitCode != 0:
		cr.Verdict, cr.ReasonCode = "RE", "RUNTIME_ERROR"
	default:
		cr.Verdict, cr.ReasonCode = "AC", "CUSTOM_RUN_EXECUTED"
	}
	out.Cases = []CaseResult{cr}
	out.Verdict, out.ReasonCode = cr.Verdict, cr.ReasonCode
	out.Passed = 0
	out.CustomOutput = &CustomOutput{
		Stdout:              boundedCustom(phase.Stdout),
		Stderr:              redactCompileStderr(phase.Stderr, ws, root),
		ExitCode:            phase.ExitCode,
		TimedOut:            phase.TimedOut,
		OutputLimitExceeded: phase.OutputLimitExceeded,
		TimeMs:              elapsed,
		MemoryKiB:           sandbox.PeakMemoryKiB(phase.State),
	}
}
