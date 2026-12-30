package sandbox

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"
)

func slotLabel(i int) string { return fmt.Sprintf("slot-%d", i) }

// emitLocked appends one structured event to memory journal and JSONL file.
// Must only be called with r.mu held.
func (r *LifecycleRunner) emitLocked(ev ResourceEvent) {
	r.seq++
	ev.Seq = r.seq
	ev.EventID = fmt.Sprintf("rev-%06d", r.seq)
	if ev.TimestampUnixMs == 0 {
		ev.TimestampUnixMs = time.Now().UnixMilli()
	}
	r.events = append(r.events, ev)
	if r.journalFile != nil {
		b, err := json.Marshal(ev)
		if err == nil {
			b = append(b, '\n')
			_, _ = r.journalFile.Write(b)
		}
	}
	if r.onEvent != nil {
		r.onEvent(ev)
	}
}

func (r *LifecycleRunner) broadcastLocked() {
	close(r.notifyCh)
	r.notifyCh = make(chan struct{})
}

func (r *LifecycleRunner) freeSlotIndexLocked() int {
	for i, s := range r.slots {
		if s.State == SlotStateIdle {
			return i
		}
	}
	return -1
}

func (r *LifecycleRunner) acquireSlot(ctx context.Context, spec LifecycleSpec) (*lifecycleSlot, error) {
	for {
		r.mu.Lock()
		idx := r.freeSlotIndexLocked()
		if idx >= 0 {
			s := r.slots[idx]
			s.State = SlotStateLeased
			s.ActiveAttempt = spec.AttemptID
			r.emitLocked(ResourceEvent{
				Type: "slot_allocated", SlotID: slotLabel(s.Index), AttemptID: spec.AttemptID, JobID: spec.JobID,
			})
			r.mu.Unlock()
			return s, nil
		}
		ch := r.notifyCh
		r.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-ch:
		}
	}
}

func (r *LifecycleRunner) releaseSlot(slot *lifecycleSlot, spec LifecycleSpec, cleanupConfirmed bool, verdict, reason, infraCode string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	slot.State = SlotStateIdle
	slot.ActiveAttempt = ""
	r.emitLocked(ResourceEvent{
		Type: "slot_released", SlotID: slotLabel(slot.Index), AttemptID: spec.AttemptID, JobID: spec.JobID,
		Verdict: verdict, ReasonCode: reason, InfraErrorCode: infraCode, CleanupConfirmed: cleanupConfirmed,
	})
	r.broadcastLocked()
}

func (r *LifecycleRunner) quarantineSlot(slot *lifecycleSlot, spec LifecycleSpec, cleanupConfirmed bool, reason, infraCode string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if slot.State != SlotStateQuarantined {
		slot.State = SlotStateQuarantined
		slot.ActiveAttempt = spec.AttemptID
		slot.QuarantineCode = reason
		slot.QuarantineCnt++
	}
	r.cleanupUnconfirmed.Add(1)
	r.emitLocked(ResourceEvent{
		Type: "slot_quarantined", SlotID: slotLabel(slot.Index), AttemptID: spec.AttemptID, JobID: spec.JobID,
		ReasonCode: reason, InfraErrorCode: infraCode, CleanupConfirmed: cleanupConfirmed,
	})
	r.broadcastLocked()
}

func (r *LifecycleRunner) runCleanupConfirmed(parent context.Context, timeout time.Duration, ws string) error {
	cctx, cancel := context.WithTimeout(context.WithoutCancel(parent), timeout)
	defer cancel()
	type res struct{ err error }
	doneCh := make(chan res, 1)
	go func() {
		doneCh <- res{err: r.Sandbox.Cleanup(cctx, ws)}
	}()
	select {
	case res := <-doneCh:
		if res.err != nil {
			return res.err
		}
	case <-cctx.Done():
		return context.DeadlineExceeded
	}
	return verifyWorkspaceClean(ws)
}

func runPhaseOnSandbox(ctx context.Context, sb Sandbox, ws string, argv []string, maxBytes int64) (PhaseRunResult, error) {
	if prs, ok := sb.(phaseRunnerSandbox); ok {
		return prs.RunPhase(ctx, ws, argv, maxBytes)
	}
	// Generic fallback for non-LocalSandbox implementations.
	rr, err := sb.Run(ctx, ws, argv)
	res := PhaseRunResult{
		Stdout: rr.Stdout, Stderr: rr.Stderr, ExitCode: rr.ExitCode,
		ChildProcessExited: err == nil || ctx.Err() != nil,
	}
	if maxBytes > 0 && int64(len(rr.Stdout)) > maxBytes {
		res.OutputLimitExceeded = true
	}
	return res, err
}

// RunLifecycle executes create -> (compile if profile has compile argv) -> run -> cleanup.

func strValOrEmpty(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func sampleBounded(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen]
}

func SafeMustDir(root, id string) string {
	d, _ := SafeWorkspaceDir(root, id)
	return d
}

func okOrFailCode(err error) string {
	if err == nil {
		return "OK"
	}
	return "FAILED"
}

func compileReasonTag(r PhaseRunResult, err error, cctxErr error) string {
	if r.OutputLimitExceeded {
		return ReasonOutputLimitExceeded
	}
	if cctxErr == context.DeadlineExceeded {
		return "SANDBOX_TIMEOUT"
	}
	if err != nil || r.ExitCode != 0 {
		return ReasonCompileError
	}
	return "OK"
}

func runTagVerdict(r PhaseRunResult, err error) string {
	if r.OutputLimitExceeded {
		return "OLE"
	}
	if err != nil {
		return "SE"
	}
	if r.ExitCode != 0 {
		return "RE"
	}
	return "AC"
}

func runReasonTag(r PhaseRunResult, err error) string {
	if r.OutputLimitExceeded {
		return ReasonOutputLimitExceeded
	}
	if err != nil {
		return "RUN_ERROR"
	}
	if r.ExitCode != 0 {
		return "RUNTIME_ERROR"
	}
	return "OK"
}

// RunPhase implements bounded-output execution on LocalSandbox for one phase
// (compile or run). Process is killed immediately when combined stdout/stderr
// exceeds maxOutputBytes so flooding workloads cannot consume unbounded memory.

func (r *LifecycleRunner) InspectAndReturnSlot(ctx context.Context, slotID, priorAttemptID string, priorWorkspace string, check func(context.Context) (SlotInspectionReport, error)) (SlotReturnResult, error) {
	r.mu.Lock()
	var target *lifecycleSlot
	for _, s := range r.slots {
		if slotLabel(s.Index) == slotID {
			target = s
			break
		}
	}
	if target == nil {
		r.mu.Unlock()
		return SlotReturnResult{}, errors.New("unknown slotId")
	}
	if target.State != SlotStateQuarantined {
		st := target.State
		r.mu.Unlock()
		return SlotReturnResult{}, fmt.Errorf("slot is not quarantined (state=%s)", st)
	}
	target.State = SlotStateInspecting
	qCode := target.QuarantineCode
	r.emitLocked(ResourceEvent{
		Type: "slot_inspection_started", SlotID: slotID, AttemptID: priorAttemptID,
		ReasonCode: qCode, InspectorRole: "ops-runner",
	})
	r.mu.Unlock()

	ictx, cancel := context.WithTimeout(ctx, r.InspectTimeout)
	defer cancel()
	type cres struct {
		rep SlotInspectionReport
		err error
	}
	ch := make(chan cres, 1)
	go func() {
		rep, err := check(ictx)
		ch <- cres{rep: rep, err: err}
	}()

	var res cres
	select {
	case res = <-ch:
	case <-ictx.Done():
		res.err = ictx.Err()
	}

	// Confirm on the real filesystem regardless of what the hook reports.
	wsClean := verifyWorkspaceClean(priorWorkspace) == nil
	if priorWorkspace != "" {
		if _, err := os.Stat(priorWorkspace); os.IsNotExist(err) {
			wsClean = true
		}
	}
	passed := res.err == nil && wsClean && res.rep.WorkspaceRemoved && res.rep.ProbeExitCode == 0 && res.rep.InspectorRole != ""

	r.mu.Lock()
	defer r.mu.Unlock()
	if !passed {
		// Revert state to quarantined (never back to idle on failed check).
		target.State = SlotStateQuarantined
		r.emitLocked(ResourceEvent{
			Type: "slot_inspection_failed", SlotID: slotID, AttemptID: priorAttemptID,
			ReasonCode: "INSPECTION_CHECK_FAILED", CleanupConfirmed: wsClean, InspectorRole: "ops-runner",
		})
		r.broadcastLocked()
		return SlotReturnResult{
			Returned: false, SlotID: slotID, ReasonCode: "INSPECTION_CHECK_FAILED",
			QuarantineCode: qCode, WorkspaceCleaned: wsClean,
		}, nil
	}

	target.State = SlotStateIdle
	target.ActiveAttempt = ""
	target.ReturnCount++
	r.emitLocked(ResourceEvent{
		Type: "slot_inspection_passed", SlotID: slotID, AttemptID: priorAttemptID,
		ReasonCode: qCode, CleanupConfirmed: true, InspectorRole: res.rep.InspectorRole,
	})
	r.emitLocked(ResourceEvent{
		Type: "slot_returned_after_inspection", SlotID: slotID, AttemptID: priorAttemptID,
		ReasonCode: qCode, CleanupConfirmed: true, InspectorRole: res.rep.InspectorRole,
	})
	r.broadcastLocked()
	return SlotReturnResult{
		Returned: true, SlotID: slotID, ReasonCode: "RETURNED_AFTER_INSPECTION",
		QuarantineCode: qCode, WorkspaceCleaned: true,
	}, nil
}
