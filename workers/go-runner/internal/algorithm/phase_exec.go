package algorithm

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

// runPhase executes one bounded child-process phase. Compile/syntax phases use
// runCompilePhase so verbose diagnostics are truncated (CE) instead of being
// misclassified as a learner output-limit violation (OLE).
func runPhase(parent context.Context, ws string, argv []string, stdin string, timeout time.Duration, maxOutputBytes int64) phaseOutcome {
	return execPhase(parent, ws, argv, stdin, timeout, maxOutputBytes, false)
}

func runCompilePhase(parent context.Context, ws string, argv []string, stdin string, timeout time.Duration, maxOutputBytes int64) phaseOutcome {
	return execPhase(parent, ws, argv, stdin, timeout, maxOutputBytes, true)
}

func execPhase(parent context.Context, ws string, argv []string, stdin string, timeout time.Duration, maxOutputBytes int64, truncateOutput bool) phaseOutcome {
	if timeout <= 0 {
		timeout = DefaultWallTimeout
	}
	if maxOutputBytes <= 0 {
		maxOutputBytes = DefaultMaxOutputBytes
	}
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()

	var onLimit func()
	if !truncateOutput {
		onLimit = cancel
	}
	budget := sandbox.NewSharedOutputBudget(maxOutputBytes, onLimit)
	outBuf := budget.NewWriter()
	errBuf := budget.NewWriter()

	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = ws
	cmd.Env = copyEnvWithPythonNoBytecode()
	cmd.Stdin = strings.NewReader(stdin)
	cmd.Stdout = outBuf
	cmd.Stderr = errBuf
	limits := sandbox.DefaultLimitsForMode("stdin_stdout")
	sandbox.ConfigureProcessGroup(cmd, &limits)

	var beforeOOM oomKillSnapshot
	if !truncateOutput {
		beforeOOM = takeOOMKillSnapshot()
	}
	var runErr error
	if startErr := sandbox.StartCommand(cmd); startErr != nil {
		runErr = startErr
	} else {
		runErr = sandbox.WaitCommand(cmd)
	}
	oomKilled := false
	if !truncateOutput {
		oomKilled = takeOOMKillSnapshot().killedAfter(beforeOOM)
	}

	exited := cmd.ProcessState != nil
	outputExceeded := budget.Exceeded() && !truncateOutput
	cancelled := !outputExceeded && parent.Err() != nil
	timedOut := !outputExceeded && !cancelled && errors.Is(ctx.Err(), context.DeadlineExceeded)
	processLeak := errors.Is(runErr, exec.ErrWaitDelay)

	code := 0
	if cmd.ProcessState != nil {
		code = cmd.ProcessState.ExitCode()
	} else if runErr != nil {
		code = -1
	}

	var spawnErr error
	if runErr != nil && !timedOut && !cancelled && !outputExceeded && !processLeak {
		var exitErr *exec.ExitError
		if !errors.As(runErr, &exitErr) {
			spawnErr = runErr
		}
	}

	return phaseOutcome{
		ExitCode:            code,
		Stdout:              outBuf.String(),
		Stderr:              errBuf.String(),
		OutputLimitExceeded: outputExceeded,
		TimedOut:            timedOut,
		Cancelled:           cancelled,
		ProcessLeak:         processLeak,
		OOMKilled:           oomKilled,
		ChildProcessExited:  exited,
		SpawnErr:            spawnErr,
		State:               cmd.ProcessState,
	}
}
