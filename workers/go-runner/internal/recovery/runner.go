package recovery

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

// RunnerConfig configures simulated timing and fault hooks for WorkerRunner.
type RunnerConfig struct {
	ExecDuration    time.Duration // virtual run time consumed by execution
	ExecTimeout     time.Duration // monotonic execution deadline (0 -> 10s)
	CleanupDeadline time.Duration // monotonic cleanup deadline (0 -> 5s)
	Verdict         string
	ReasonCode      string
	// CleanupHang blocks cleanup on cleanupRelease until it is closed by test teardown.
	CleanupHang   bool
	CleanupHoldCh chan struct{}
	// MaxRetries overrides default max network retries (0 -> default 3).
	MaxRetries int
	// CleanupBeforeSubmit runs bounded cleanup BEFORE result POST (matching
	// internal/sandbox/attempt.go where cleanup precedes returning the result).
	// On cleanup failure with no result sent yet, emits SE CLEANUP_FAILED.
	CleanupBeforeSubmit bool
}

// Hooks provides deterministic channel barriers at exact lifecycle positions.
type Hooks struct {
	AfterClaimBarrier <-chan struct{} // stop point (i): after claim before result
	AfterExecBarrier  <-chan struct{} // stop point (ii): after exec before result send
	AfterSendBarrier  <-chan struct{} // stop point (iii): after result send before cleanup
	Signals           chan<- string
	OnRetryBackoff    chan<- RetryNotice
}

type RetryNotice struct {
	RetryIndex int
	Delay      time.Duration
}

// WorkerRunner models one worker process using monotonic lease/exec/cleanup
// deadlines and the shared local SlotPool.
type WorkerRunner struct {
	ID     string
	Clk    *VirtualClock
	Pool   *SlotPool
	Cfg    RunnerConfig
	Hooks  Hooks
	KillCh <-chan struct{} // closing simulates immediate SIGKILL (no cleanup)
}

type SubmitReport struct {
	Outcome  string // accepted | rejected_stale | network_exhausted
	Code     string
	Attempts int
	Err      error
}

type RunOutcome struct {
	Claim               *Claim
	SlotIndex           int
	ExecCompleted       bool
	ExecTimedOut        bool
	Result              contract.ResultEnvelopeV1
	InfraResult         *contract.ResultEnvelopeV1
	InfraResultAccepted bool
	ResultSubmitted     bool
	Submit              SubmitReport
	CleanupConfirmed    bool
	SlotReleased        bool
	SlotQuarantined     bool
	Killed              bool
	LeaseReturnedToQ    bool
}

func (r *WorkerRunner) signal(s string) {
	if r.Hooks.Signals != nil {
		r.Hooks.Signals <- s
	}
}

func (r *WorkerRunner) ctxDone() <-chan struct{} { return r.KillCh }

func (r *WorkerRunner) waitBarrier(barrier <-chan struct{}) bool {
	if barrier == nil {
		return true
	}
	select {
	case <-barrier:
		return true
	case <-r.ctxDone():
		return false
	}
}

// ExecuteClaim runs one already-claimed job through execution, result POST and
// bounded cleanup on the virtual clock. Lease ownership checks use monotonic
// elapsed time (clk.Monotonic()), never skewed wall-clock comparisons.
func (r *WorkerRunner) ExecuteClaim(ctx context.Context, transport Transport, orch *FakeOrchestrator, claim *Claim) RunOutcome {
	execTimeout := r.Cfg.ExecTimeout
	if execTimeout <= 0 {
		execTimeout = 10 * time.Second
	}
	cleanupDeadline := r.Cfg.CleanupDeadline
	if cleanupDeadline <= 0 {
		cleanupDeadline = 5 * time.Second
	}
	verdict := r.Cfg.Verdict
	if verdict == "" {
		verdict = "AC"
	}
	reason := r.Cfg.ReasonCode
	if reason == "" {
		reason = "ALL_TESTS_MATCH"
	}
	maxRetries := r.Cfg.MaxRetries
	if maxRetries <= 0 {
		maxRetries = 3
	}

	out := RunOutcome{Claim: claim, SlotIndex: -1}
	slotIdx, ok := r.Pool.Acquire(r.ID)
	if !ok {
		r.signal("no_slot")
		return out
	}
	out.SlotIndex = slotIdx
	r.signal("slot_acquired")

	// Stop point (i): after claim before result.
	if r.Hooks.AfterClaimBarrier != nil {
		r.signal("paused_after_claim")
	}
	if !r.waitBarrier(r.Hooks.AfterClaimBarrier) {
		out.Killed = true
		r.signal("killed")
		return out
	}

	execStartMono := r.Clk.Monotonic()
	execDeadlineMono := execStartMono + execTimeout

	execDur := r.Cfg.ExecDuration
	if execDur < 0 {
		execDur = 0
	}
	// Register timer BEFORE emitting signal so a test advancing on "exec_started"
	// can never advance before this timer's deadline is recorded on the hub.
	execTimer := r.Clk.NewTimer(execDur)
	r.signal("exec_started")
	select {
	case <-execTimer.C():
	case <-r.ctxDone():
		execTimer.Stop()
		out.Killed = true
		r.signal("killed")
		return out
	case <-ctx.Done():
		execTimer.Stop()
		out.Killed = true
		return out
	}
	if r.Clk.Monotonic() > execDeadlineMono {
		out.ExecTimedOut = true
		out.Killed = true
		r.signal("exec_timed_out")
		// Lease expired mid-run -> release local slot back to pool after confirming
		// nothing ran longer (slot not leaked); orchestrator will reap lease.
		r.Pool.Release(slotIdx)
		out.SlotReleased = true
		return out
	}
	out.ExecCompleted = true
	r.signal("exec_done")

	res := ResultForClaim(claim, verdict, reason, nil, float64(execDur.Milliseconds()))
	out.Result = res

	// Stop point (ii): after execution before result send.
	if r.Hooks.AfterExecBarrier != nil {
		r.signal("paused_after_exec")
	}
	if !r.waitBarrier(r.Hooks.AfterExecBarrier) {
		out.Killed = true
		r.signal("killed")
		return out
	}

	if r.Cfg.CleanupBeforeSubmit {
		// Match sandbox.AttemptRunner: cleanup confirmed before normal result return.
		cleanOK := r.cleanupSlot(cleanupDeadline, slotIdx)
		out.CleanupConfirmed = cleanOK
		if !cleanOK {
			out.SlotQuarantined = true
			infra := "CLEANUP_FAILED"
			infraRes := ResultForClaim(claim, "SE", "CLEANUP_FAILED", &infra, float64(execDur.Milliseconds()+cleanupDeadline.Milliseconds()))
			infraRes.PhaseTimingsMs.Run = floatPtr(float64(execDur.Milliseconds()))
			infraRes.PhaseTimingsMs.Cleanup = floatPtr(float64(cleanupDeadline.Milliseconds()))
			out.InfraResult = &infraRes
			if validateResultEnvelope(infraRes) {
				acc, code := r.sendOne(ctx, transport, requestForResult(r.ID, claim, infraRes))
				out.InfraResultAccepted = acc
				r.signal("infra_result_sent:" + code)
			}
		} else {
			out.SlotReleased = true
			sub := r.SubmitWithRetry(ctx, transport, requestForResult(r.ID, claim, res), maxRetries, time.Second)
			out.Submit = sub
			out.ResultSubmitted = sub.Outcome == "accepted"
		}
		r.signal("exited")
		return out
	}

	req := requestForResult(r.ID, claim, res)
	sub := r.SubmitWithRetry(ctx, transport, req, maxRetries, time.Second)
	out.Submit = sub
	if sub.Outcome == "accepted" {
		out.ResultSubmitted = true
	}
	r.signal("result_processed")

	// Stop point (iii): after result send before cleanup.
	if r.Hooks.AfterSendBarrier != nil {
		r.signal("paused_after_send")
	}
	if !r.waitBarrier(r.Hooks.AfterSendBarrier) {
		out.Killed = true
		r.signal("killed")
		return out
	}

	if sub.Outcome == "network_exhausted" && orch != nil {
		// Return job to queue for a future attempt (never mark learner WA), then
		// clean up and release local slot.
		if orch.ReleaseClaimToQueue(r.ID, claim.JobID, claim.Generation, claim.LeaseToken) {
			out.LeaseReturnedToQ = true
		}
	}

	cleanOK := r.cleanupSlot(cleanupDeadline, slotIdx)
	out.CleanupConfirmed = cleanOK
	if !cleanOK {
		out.SlotQuarantined = true
		if !out.ResultSubmitted {
			// Result not settled yet -> emit infra SE result CLEANUP_FAILED.
			infra := "CLEANUP_FAILED"
			infraRes := ResultForClaim(claim, "SE", "CLEANUP_FAILED", &infra, float64(execDur.Milliseconds()+cleanupDeadline.Milliseconds()))
			infraRes.PhaseTimingsMs.Run = floatPtr(float64(execDur.Milliseconds()))
			infraRes.PhaseTimingsMs.Cleanup = floatPtr(float64(cleanupDeadline.Milliseconds()))
			out.InfraResult = &infraRes
			if validateResultEnvelope(infraRes) {
				acc, code := r.sendOne(ctx, transport, requestForResult(r.ID, claim, infraRes))
				out.InfraResultAccepted = acc
				r.signal("infra_result_sent:" + code)
			}
		} else {
			r.signal("cleanup_quarantined_after_result")
		}
	} else {
		out.SlotReleased = true
	}
	r.signal("exited")
	return out
}

func floatPtr(f float64) *float64 { return &f }

func validateResultEnvelope(res contract.ResultEnvelopeV1) bool {
	raw, err := json.Marshal(res)
	if err != nil {
		return false
	}
	_, code := contract.ValidateResult(raw)
	return code == contract.CodeOK
}

func (r *WorkerRunner) sendOne(ctx context.Context, transport Transport, req ResultRequest) (bool, string) {
	rep, err := transport.PostResult(ctx, req)
	if err != nil {
		return false, "TRANSPORT_ERROR"
	}
	return rep.Accepted, rep.Code
}

// cleanupSlot runs cleanup under a virtual deadline. A hung cleanup past
// deadline permanently quarantines the slot and NEVER returns it to free pool.
func (r *WorkerRunner) cleanupSlot(cleanupDeadline time.Duration, slotIdx int) bool {
	timer := r.Clk.NewTimer(cleanupDeadline)
	defer timer.Stop()
	// Signal AFTER timer is registered on hub so hub.Advance cannot miss it.
	r.signal("cleanup_started")
	done := make(chan struct{}, 1)
	var hold <-chan struct{}
	if r.Cfg.CleanupHang {
		hold = r.Cfg.CleanupHoldCh
		if hold == nil {
			ch := make(chan struct{})
			r.Cfg.CleanupHoldCh = ch
			hold = ch
		}
	}
	go func() {
		if hold != nil {
			<-hold
		}
		done <- struct{}{}
	}()
	confirmed := false
	select {
	case <-done:
		confirmed = true
	case <-timer.C():
		confirmed = false
	}
	if !confirmed {
		r.Pool.Quarantine(slotIdx)
		r.signal("slot_quarantined")
		return false
	}
	r.Pool.Release(slotIdx)
	return true
}

// SubmitWithRetry performs bounded retries with exponential backoff on the
// virtual clock for transport errors ONLY. Retry preserves the exact same
// attemptId + generation + leaseToken and idempotency key.
func (r *WorkerRunner) SubmitWithRetry(ctx context.Context, transport Transport, req ResultRequest, maxRetries int, baseBackoff time.Duration) SubmitReport {
	var lastErr error
	for attempt := 0; attempt <= maxRetries; attempt++ {
		resp, err := transport.PostResult(ctx, req)
		if err == nil {
			if resp.Accepted {
				return SubmitReport{Outcome: "accepted", Code: resp.Code, Attempts: attempt + 1}
			}
			return SubmitReport{Outcome: "rejected_stale", Code: resp.Code, Attempts: attempt + 1}
		}
		lastErr = err
		if attempt == maxRetries {
			break
		}
		delay := baseBackoff << attempt
		timer := r.Clk.NewTimer(delay) // register timer BEFORE backoff signal
		if r.Hooks.OnRetryBackoff != nil {
			r.Hooks.OnRetryBackoff <- RetryNotice{RetryIndex: attempt + 1, Delay: delay}
		}
		r.signal(fmt.Sprintf("retry_backoff:%d", attempt+1))
		select {
		case <-timer.C():
		case <-r.ctxDone():
			timer.Stop()
			return SubmitReport{Outcome: "network_exhausted", Attempts: attempt + 1, Err: lastErr}
		case <-ctx.Done():
			timer.Stop()
			return SubmitReport{Outcome: "network_exhausted", Attempts: attempt + 1, Err: ctx.Err()}
		}
	}
	return SubmitReport{Outcome: "network_exhausted", Attempts: maxRetries + 1, Err: lastErr}
}
