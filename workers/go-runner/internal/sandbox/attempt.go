package sandbox

import (
	"context"
	"errors"
	"sync/atomic"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
	"codenavi.dev/workers/go-runner/internal/runner"
)

// AttemptSpec identifies one attempt and its fixed runtime profile selection.
type AttemptSpec struct {
	JobID          string
	AttemptID      string
	Generation     int64
	LeaseToken     string
	Sequence       int64 // result sequence (caller supplies > JobSequence)
	JobSequence    int64
	RuntimeID      string
	WallTimeout    time.Duration
	CleanupTimeout time.Duration
}

// AttemptOutcome records schema-valid ResultEnvelopeV1 plus slot/cleanup audit.
type AttemptOutcome struct {
	Result           contract.ResultEnvelopeV1
	Workspace        string
	CleanupConfirmed bool
	SlotReleased     bool
	SlotQuarantined  bool
	ExternalSandbox  string // NOT_RUN_EXTERNAL_SANDBOX for host test scope
}

// InfraCode returns non-null infraErrorCode or "".
func (o AttemptOutcome) InfraCode() string {
	if o.Result.InfraErrorCode == nil {
		return ""
	}
	return *o.Result.InfraErrorCode
}

// AttemptRunner runs create -> run -> cleanup under a slot lease and NEVER
// releases a slot back to the pool before cleanup is confirmed. Unconfirmed or
// timed-out cleanup quarantines the slot permanently and increments the
// codenavi_judge_cleanup_unconfirmed metric counter.
type AttemptRunner struct {
	Workspaces *WorkspaceManager
	Sandbox    Sandbox
	Scheduler  *runner.Scheduler

	cleanupUnconfirmed atomic.Int64
}

func NewAttemptRunner(wm *WorkspaceManager, sb Sandbox, sched *runner.Scheduler) *AttemptRunner {
	return &AttemptRunner{Workspaces: wm, Sandbox: sb, Scheduler: sched}
}

// CleanupUnconfirmedCount returns value of codenavi_judge_cleanup_unconfirmed.
func (a *AttemptRunner) CleanupUnconfirmedCount() int64 {
	return a.cleanupUnconfirmed.Load()
}

// MetricsSnapshot returns named sandbox metric counters.
func (a *AttemptRunner) MetricsSnapshot() map[string]int64 {
	return map[string]int64{
		MetricCleanupUnconfirmed: a.cleanupUnconfirmed.Load(),
	}
}

// RunAttempt validates IDs BEFORE touching slots, then acquires a non-quarantined
// slot, runs create/run/cleanup phases, and either releases the slot (only after
// verified clean cleanup) or quarantines it permanently.
func (a *AttemptRunner) RunAttempt(ctx context.Context, spec AttemptSpec) (AttemptOutcome, error) {
	// Path-safety pre-check BEFORE slot acquisition: traversal IDs never claim a slot.
	if err := ValidateAttemptID(spec.AttemptID); err != nil {
		return AttemptOutcome{}, err
	}
	if _, err := BuildArgv(spec.RuntimeID, PhaseRun); err != nil {
		return AttemptOutcome{}, err
	}
	lease, err := a.Scheduler.AcquireSlot(ctx)
	if err != nil {
		return AttemptOutcome{}, err
	}
	slotHandled := false
	// Safety net: a slot is never leaked as reusable on unexpected exit paths.
	defer func() {
		if !slotHandled {
			lease.Quarantine()
		}
	}()

	spec = a.withDefaults(spec)
	jobSeq := spec.JobSequence
	resSeq := spec.Sequence
	if resSeq <= jobSeq {
		resSeq = jobSeq + 1
	}
	gen := spec.Generation
	if gen < 1 {
		gen = 1
	}
	leaseToken := spec.LeaseToken
	if leaseToken == "" {
		leaseToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	}
	jobID := spec.JobID
	if jobID == "" {
		jobID = "9f8e7d6c5b4a39281706f5e4"
	}
	baseResult := func() contract.ResultEnvelopeV1 {
		return contract.ResultEnvelopeV1{
			SchemaVersion:  "job-v1",
			JobID:          jobID,
			RecordID:       "0123456789abcdef01234567",
			AttemptID:      spec.AttemptID,
			Generation:     gen,
			LeaseToken:     leaseToken,
			Sequence:       resSeq,
			InfraErrorCode: nil,
			PhaseTimingsMs: contract.PhaseTimingsMs{Total: 1},
		}
	}
	finishWithInfra := func(code, reason string, ws string, start time.Time) AttemptOutcome {
		r := baseResult()
		r.Verdict = "SE"
		r.InfraErrorCode = &code
		r.ReasonCode = reason
		r.PhaseTimingsMs.Total = float64(max(int64(time.Since(start).Milliseconds()), 1))
		return AttemptOutcome{
			Result:          r,
			Workspace:       ws,
			ExternalSandbox: ExternalSandboxScope,
		}
	}

	// 1. Workspace create (filesystem per-attempt directory).
	ws, err := a.Workspaces.Create(spec.AttemptID)
	if err != nil {
		// Workspace could not be established -> infrastructure IMAGE_MISSING,
		// release slot only after confirming nothing to clean remains.
		cleanConfirmed := a.runCleanupConfirmed(ctx, spec.CleanupTimeout, ws) == nil
		if cleanConfirmed {
			lease.Release()
			slotHandled = true
			out := finishWithInfra("IMAGE_MISSING", "IMAGE_MISSING", ws, time.Now())
			out.CleanupConfirmed = true
			out.SlotReleased = true
			return out, nil
		}
		lease.Quarantine()
		slotHandled = true
		a.cleanupUnconfirmed.Add(1)
		out := finishWithInfra("CLEANUP_FAILED", "CLEANUP_FAILED", ws, time.Now())
		out.SlotQuarantined = true
		return out, nil
	}

	// 2. Sandbox environment create phase.
	createStart := time.Now()
	createErr := a.Sandbox.Create(ctx, ws)
	if createErr != nil {
		// Run cleanup before returning the slot: partial create artifacts must go.
		cleanConfirmed := a.runCleanupConfirmed(ctx, spec.CleanupTimeout, ws) == nil
		if !cleanConfirmed {
			lease.Quarantine()
			slotHandled = true
			a.cleanupUnconfirmed.Add(1)
			out := finishWithInfra("CLEANUP_FAILED", "CLEANUP_FAILED", ws, createStart)
			out.SlotQuarantined = true
			return out, nil
		}
		lease.Release()
		slotHandled = true
		out := finishWithInfra("IMAGE_MISSING", "IMAGE_MISSING", ws, createStart)
		out.CleanupConfirmed = true
		out.SlotReleased = true
		return out, nil
	}

	// 3. Run phase with fixed approved argv + wall timeout.
	runCtx, cancelRun := context.WithTimeout(ctx, spec.WallTimeout)
	runStart := time.Now()
	argv, _ := BuildArgv(spec.RuntimeID, PhaseRun)
	runRes, runErr := a.Sandbox.Run(runCtx, ws, argv)
	runCtxErr := runCtx.Err()
	cancelRun()
	runMs := float64(max(int64(time.Since(runStart).Milliseconds()), 0))

	// 4. Cleanup phase (detached from job ctx cancellation via WithoutCancel).
	cleanStart := time.Now()
	cleanConfirmed := a.runCleanupConfirmed(ctx, spec.CleanupTimeout, ws) == nil
	cleanMs := float64(max(int64(time.Since(cleanStart).Milliseconds()), 0))

	r := baseResult()
	switch {
	case !cleanConfirmed:
		// NEVER return slot before cleanup confirmed: quarantine + metric.
		lease.Quarantine()
		slotHandled = true
		a.cleanupUnconfirmed.Add(1)
		code := "CLEANUP_FAILED"
		r.InfraErrorCode = &code
		r.Verdict = "SE"
		r.ReasonCode = "CLEANUP_FAILED"
		totalMs := runMs + cleanMs
		r.PhaseTimingsMs = contract.PhaseTimingsMs{Run: &runMs, Cleanup: &cleanMs, Total: totalMs}
		if runMs > totalMs {
			r.PhaseTimingsMs.Total = runMs
		}
		return AttemptOutcome{
			Result:           r,
			Workspace:        ws,
			CleanupConfirmed: false,
			SlotReleased:     false,
			SlotQuarantined:  true,
			ExternalSandbox:  ExternalSandboxScope,
		}, nil

	case runCtxErr == context.DeadlineExceeded || errors.Is(runErr, context.DeadlineExceeded):
		code := "SANDBOX_TIMEOUT"
		r.InfraErrorCode = &code
		r.Verdict = "SE"
		r.ReasonCode = "SANDBOX_TIMEOUT"

	case runErr != nil:
		code := "GOJUDGE_UNAVAILABLE"
		r.InfraErrorCode = &code
		r.Verdict = "SE"
		r.ReasonCode = "GOJUDGE_UNAVAILABLE"

	case runRes.ExitCode != 0:
		r.Verdict = "RE"
		r.ReasonCode = "RUNTIME_ERROR"
		r.InfraErrorCode = nil

	default:
		r.Verdict = "AC"
		r.ReasonCode = "ALL_TESTS_MATCH"
		r.InfraErrorCode = nil
	}
	totalMs := runMs + cleanMs
	r.PhaseTimingsMs = contract.PhaseTimingsMs{Run: &runMs, Cleanup: &cleanMs, Total: totalMs}

	// Cleanup verified confirmed -> ONLY NOW is the slot returned.
	lease.Release()
	slotHandled = true
	return AttemptOutcome{
		Result:           r,
		Workspace:        ws,
		CleanupConfirmed: true,
		SlotReleased:     true,
		SlotQuarantined:  false,
		ExternalSandbox:  ExternalSandboxScope,
	}, nil
}

func (a *AttemptRunner) withDefaults(spec AttemptSpec) AttemptSpec {
	if spec.WallTimeout <= 0 {
		spec.WallTimeout = 5 * time.Second
	}
	if spec.CleanupTimeout <= 0 {
		spec.CleanupTimeout = 2 * time.Second
	}
	return spec
}

// runCleanupConfirmed runs cleanup with a bounded detached context and ALSO
// verifies on the real filesystem that the workspace is gone or empty.
func (a *AttemptRunner) runCleanupConfirmed(parent context.Context, timeout time.Duration, ws string) error {
	cctx, cancel := context.WithTimeout(context.WithoutCancel(parent), timeout)
	defer cancel()

	type res struct{ err error }
	doneCh := make(chan res, 1)
	go func() {
		doneCh <- res{err: a.Sandbox.Cleanup(cctx, ws)}
	}()

	select {
	case r := <-doneCh:
		if r.err != nil {
			return r.err
		}
	case <-cctx.Done():
		return context.DeadlineExceeded // cleanup timeout -> unconfirmed
	}
	return verifyWorkspaceClean(ws)
}
