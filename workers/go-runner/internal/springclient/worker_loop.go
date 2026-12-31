package springclient

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"codenavi.dev/workers/go-runner/internal/runner"
)

// ErrSandboxCleanupUnconfirmed marks an attempt whose sandbox workspace removal
// could not be verified. The worker loop quarantines that slot and finalizes the
// task as an infra CLEANUP_FAILED so a dirty slot can never judge again.
var ErrSandboxCleanupUnconfirmed = errors.New("sandbox cleanup unconfirmed")

// WorkerLoop only claims from Spring AFTER admitting a task under a local
// slot, a host-wide RAM reservation and weighted run-budget capacity. It
// reports real free/total slot counts via Heartbeat, renews active leases,
// bounds each task with a deadline and cleanup timeout, quarantines slots whose
// cleanup does not confirm in time, and releases resources strictly once.
type WorkerLoop struct {
	client *Client
	exec   JobExecutor

	inUse     atomic.Int64
	peakInUse atomic.Int64

	scheduler *runner.Scheduler
	budget    *runner.HostBudget
	gate      *runner.HostGate
	initErr   error

	reservationSeq    atomic.Int64
	idempotentReplays atomic.Int64
	staleRejections   atomic.Int64
	wg                sync.WaitGroup
	// ownsScheduler is true for a standalone loop that built its own scheduler
	// and gate. A capability fleet shares one scheduler/gate across loops, so
	// only the fleet closes it.
	ownsScheduler bool
}

func NewWorkerLoop(client *Client, exec JobExecutor) *WorkerLoop {
	cfg := client.cfg
	sched := runner.NewScheduler(runner.SchedulerConfig{
		Slots:         cfg.TotalSlots,
		CompileBudget: int64(cfg.TotalSlots),
		RunBudget:     cfg.RunBudget,
	})
	budget := runner.NewHostBudget(cfg.HostMemoryLimitBytes)
	gate, err := runner.NewHostGate(runner.HostGateConfig{
		Scheduler:    sched,
		Budget:       budget,
		RunSemaphore: sched.RunSem(),
		TaskWeight:   cfg.TaskRunWeight,
	})
	w := &WorkerLoop{
		client:        client,
		exec:          exec,
		scheduler:     sched,
		budget:        budget,
		gate:          gate,
		ownsScheduler: true,
	}
	if err != nil {
		w.initErr = err
		sched.Close()
	}
	return w
}

// newWorkerLoopWithSharedGate builds a capability loop whose slot, host RAM and
// run-budget admission is the fleet-wide gate instead of a per-capability one,
// so N capability loops never admit more than the process-wide slot budget.
func newWorkerLoopWithSharedGate(client *Client, exec JobExecutor, sched *runner.Scheduler, gate *runner.HostGate) *WorkerLoop {
	return &WorkerLoop{
		client:    client,
		exec:      exec,
		scheduler: sched,
		gate:      gate,
	}
}

func (w *WorkerLoop) FreeSlots() int {
	if w.gate != nil {
		return w.gate.FreeSlots()
	}
	free := w.client.cfg.TotalSlots - int(w.inUse.Load())
	if free < 0 {
		return 0
	}
	return free
}

func (w *WorkerLoop) PeakInUse() int {
	return int(w.peakInUse.Load())
}

// QuarantinedSlots returns slots permanently removed from admission after
// unconfirmed cleanup.
func (w *WorkerLoop) QuarantinedSlots() int {
	if w.gate == nil {
		return 0
	}
	return w.gate.QuarantinedSlots()
}

// BudgetUsedBytes returns reserved host RAM bytes.
func (w *WorkerLoop) BudgetUsedBytes() int64 {
	if w.budget == nil {
		return 0
	}
	return w.budget.Used()
}

// BudgetPeakBytes returns peak reserved host RAM bytes.
func (w *WorkerLoop) BudgetPeakBytes() int64 {
	if w.budget == nil {
		return 0
	}
	return w.budget.Peak()
}

// BudgetRejected returns refused host RAM reservation attempts.
func (w *WorkerLoop) BudgetRejected() int {
	if w.budget == nil {
		return 0
	}
	return w.budget.Rejected()
}

// BudgetReleased returns successful host RAM reservations released.
func (w *WorkerLoop) BudgetReleased() int {
	if w.budget == nil {
		return 0
	}
	return w.budget.Released()
}

// IdempotentReplays returns result deliveries confirmed via IDEMPOTENT_REPLAY
// after a retry or duplicate POST.
func (w *WorkerLoop) IdempotentReplays() int64 {
	return w.idempotentReplays.Load()
}

// StaleRejections returns result deliveries rejected with STALE_REJECTED
// (for example, lease preemption or cancellation).
func (w *WorkerLoop) StaleRejections() int64 {
	return w.staleRejections.Load()
}

func (w *WorkerLoop) Run(ctx context.Context) (resultErr error) {
	if w.initErr != nil {
		return w.initErr
	}
	if w.ownsScheduler {
		defer w.scheduler.Close()
	}

	// Initial heartbeat before claiming anything.
	if err := w.client.Heartbeat(ctx, w.FreeSlots()); err != nil && !errors.Is(err, context.Canceled) {
		return err
	}
	ctx, stop := context.WithCancel(ctx)
	heartbeatDone := make(chan struct{})
	reportFailure := make(chan error, 1)
	go func() {
		defer close(heartbeatDone)
		ticker := time.NewTicker(time.Duration(w.client.cfg.HeartbeatTTL) * time.Second / 3)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_ = w.client.Heartbeat(ctx, w.FreeSlots())
			}
		}
	}()
	defer func() {
		stop()
		<-heartbeatDone
		w.wg.Wait()
		_ = w.client.Heartbeat(context.Background(), 0)
		select {
		case failure := <-reportFailure:
			resultErr = failure
		default:
		}
	}()

	for {
		if ctx.Err() != nil {
			return nil
		}
		reservationID := fmt.Sprintf("%s:reservation:%d", w.client.cfg.WorkerID, w.reservationSeq.Add(1))
		lease, err := w.gate.Acquire(ctx, reservationID, w.client.cfg.TaskMemoryBytes, w.client.cfg.TaskRunWeight)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			// Invalid/fail-closed gate configuration: never claim from Spring.
			w.wg.Wait()
			return err
		}
		if ctx.Err() != nil {
			lease.Release()
			return nil
		}

		task, err := w.client.Claim(ctx)
		if err != nil {
			lease.Release()
			if errors.Is(err, ErrUnauthorized) {
				return err
			}
			if ctx.Err() != nil {
				return nil
			}
			select {
			case <-ctx.Done():
				return nil
			case <-time.After(w.client.cfg.PollInterval):
			}
			continue
		}

		if task == nil {
			lease.Release()
			select {
			case <-ctx.Done():
				return nil
			case <-time.After(w.client.cfg.PollInterval):
			}
			continue
		}

		cur := w.inUse.Add(1)
		for {
			prev := w.peakInUse.Load()
			if cur <= prev || w.peakInUse.CompareAndSwap(prev, cur) {
				break
			}
		}
		_ = w.client.Heartbeat(ctx, w.FreeSlots())

		w.wg.Add(1)
		go w.runTask(ctx, *task, lease, reportFailure, stop)
	}
}

// ensureResultIdempotencyKey preserves a caller-supplied non-blank key (trimmed)
// or derives a deterministic "<taskId>:<attempt>" key matching Spring's
// idempotencyKey contract on POST /internal/judging/result.
func ensureResultIdempotencyKey(res ResultPayload) ResultPayload {
	key := strings.TrimSpace(res.IdempotencyKey)
	if key == "" && res.TaskID != "" && res.Attempt > 0 {
		key = fmt.Sprintf("%s:%d", res.TaskID, res.Attempt)
	}
	res.IdempotencyKey = key
	return res
}

// isRetryableReportErr returns true for transient transport/timeout/5xx errors.
// Per-request HTTPTimeout errors wrap context.DeadlineExceeded, so callers
// must pair this check with ctx.Err() == nil.
func isRetryableReportErr(err error) bool {
	return err != nil &&
		!errors.Is(err, ErrStaleRejected) &&
		!errors.Is(err, ErrResultConflict) &&
		!errors.Is(err, ErrInvalidGeneration) &&
		!errors.Is(err, ErrBadRequest) &&
		!errors.Is(err, ErrUnauthorized)
}

const (
	maxReportRetries     = 3
	maxReportBackoffTime = 2 * time.Second
	// completionHeartbeatBudget bounds the detached post-task slot-release
	// heartbeat so a cancelled or retiring worker still publishes its final
	// capacity without hanging shutdown on a slow Spring peer (BUG-01B).
	completionHeartbeatBudget = 500 * time.Millisecond
	// maxRenewTransientFailures bounds tolerated transient renew failures for a
	// single attempt. One 5xx/timeout must not abandon an otherwise healthy
	// lease, but a persistently unreachable Spring eventually loses the lease.
	maxRenewTransientFailures = 3
)

// reportOutcome delivers a judging result with a deterministic idempotencyKey
// so a retry after a lost ACK resolves as IDEMPOTENT_REPLAY rather than
// STALE_REJECTED. STALE_REJECTED (real preemption/cancellation) is returned
// explicitly rather than swallowed so callers never confuse it with replay.
func (w *WorkerLoop) reportOutcome(ctx context.Context, res ResultPayload) (ResultOutcome, error) {
	res = ensureResultIdempotencyKey(res)
	out, err := w.client.ReportResultOutcome(ctx, res)
	backoff := w.client.cfg.PollInterval
	if backoff <= 0 {
		backoff = 50 * time.Millisecond
	}
	for attempt := 0; attempt < maxReportRetries && isRetryableReportErr(err) && ctx.Err() == nil; attempt++ {
		if backoff > maxReportBackoffTime {
			backoff = maxReportBackoffTime
		}
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ResultOutcome{}, ctx.Err()
		case <-timer.C:
			out, err = w.client.ReportResultOutcome(ctx, res)
		}
		backoff *= 2
	}
	if err != nil {
		if errors.Is(err, ErrStaleRejected) {
			w.staleRejections.Add(1)
		}
		return ResultOutcome{}, err
	}
	if out.IdempotentReplay {
		w.idempotentReplays.Add(1)
	}
	if !out.Accepted {
		return out, fmt.Errorf("result not accepted: %s", out.Outcome)
	}
	return out, nil
}

// report delivers a judging result using reportOutcome and preserves
// ErrStaleRejected so callers can distinguish preemption from replay.
func (w *WorkerLoop) report(ctx context.Context, res ResultPayload) error {
	_, err := w.reportOutcome(ctx, res)
	return err
}

func (w *WorkerLoop) runTask(loopCtx context.Context, claimed ClaimedTask, lease *runner.HostGateLease, reportFailure chan<- error, stop context.CancelFunc) {
	defer w.wg.Done()

	markInactive := func() {
		w.inUse.Add(-1)
		// BUG-01B: a cancel() racing right after result delivery must never drop
		// the completion heartbeat. Detach from loop cancellation (keeping ctx
		// values) and bound the attempt so shutdown cannot hang on a slow peer.
		hbCtx, hbCancel := context.WithTimeout(context.WithoutCancel(loopCtx), completionHeartbeatBudget)
		defer hbCancel()
		_ = w.client.Heartbeat(hbCtx, w.FreeSlots())
	}

	execCtx, cancelExec := context.WithCancel(loopCtx)
	defer cancelExec()

	renewCtx, stopRenew := context.WithCancel(execCtx)
	defer stopRenew()
	renewDone := make(chan struct{})
	var leaseLost atomic.Bool
	go func() {
		defer close(renewDone)
		ticker := time.NewTicker(w.client.cfg.RenewInterval)
		defer ticker.Stop()
		transientFailures := 0
		for {
			select {
			case <-renewCtx.Done():
				return
			case <-ticker.C:
				if _, rErr := w.client.Renew(renewCtx, claimed.TaskID, claimed.Attempt, claimed.LeaseHash); rErr != nil {
					if errors.Is(rErr, context.Canceled) || execCtx.Err() != nil {
						return
					}
					// A single transient 5xx/timeout must not abandon an otherwise
					// healthy attempt: retry on the next tick before declaring the
					// lease lost.
					if isRetryableReportErr(rErr) && transientFailures < maxRenewTransientFailures {
						transientFailures++
						continue
					}
					leaseLost.Store(true)
					cancelExec()
					return
				}
				transientFailures = 0
			}
		}
	}()

	runCtx, cancelDeadline := context.WithTimeout(execCtx, w.client.cfg.TaskDeadline)
	defer cancelDeadline()

	type execResult struct {
		res ResultPayload
		err error
	}
	done := make(chan execResult, 1)
	go func() {
		var out execResult
		defer func() {
			if rec := recover(); rec != nil {
				out = execResult{err: fmt.Errorf("executor panic: %v", rec)}
			}
			done <- out
		}()
		out.res, out.err = w.exec(runCtx, claimed)
	}()

	var out execResult
	cleanupTimedOut := false
	select {
	case out = <-done:
	case <-runCtx.Done():
		timer := time.NewTimer(w.client.cfg.CleanupTimeout)
		select {
		case out = <-done:
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
		case <-timer.C:
			cleanupTimedOut = true
		}
	}

	stopRenew()
	<-renewDone
	leaseValid := execCtx.Err() == nil && !leaseLost.Load()
	cancelExec()

	reportInfraSE := func(infraCode string) {
		if loopCtx.Err() != nil || leaseLost.Load() {
			return
		}
		revisionID, _ := claimed.JobPayload["revisionId"].(string)
		se := ResultPayload{
			TaskID:         claimed.TaskID,
			Attempt:        claimed.Attempt,
			LeaseHash:      claimed.LeaseHash,
			Generation:     claimed.Generation,
			RevisionID:     revisionID,
			Verdict:        "SE",
			InfraErrorCode: infraCode,
			PublicResult:   map[string]any{"reasonCode": infraCode},
			PrivateResult:  map[string]any{},
		}
		if _, err := w.reportOutcome(loopCtx, se); err != nil && !errors.Is(err, ErrStaleRejected) && loopCtx.Err() == nil {
			select {
			case reportFailure <- fmt.Errorf("could not deliver judging infra SE (%s): %w", infraCode, err):
			default:
			}
			stop()
		}
	}

	if cleanupTimedOut {
		// Cleanup did not confirm in time: never reuse this slot. Keep RAM and
		// run-budget reservations held until the executor goroutine exits.
		lease.QuarantineSlot()
		if w.client.cfg.ReportInfraSEOnTimeout {
			reportInfraSE("CLEANUP_FAILED")
		}
		markInactive()
		go func() {
			<-done
			lease.Release()
		}()
		return
	}

	// A cleanup the executor could not confirm leaves an unusable workspace:
	// quarantine the slot permanently so a dirty sandbox never judges again.
	if out.err != nil && leaseValid && errors.Is(out.err, ErrSandboxCleanupUnconfirmed) {
		// The executor already returned, so no goroutine still owns the slot:
		// quarantine it and release the RAM/run-budget reservations with it.
		lease.Quarantine()
		if w.client.cfg.ReportInfraSEOnTimeout {
			reportInfraSE("CLEANUP_FAILED")
		}
		markInactive()
		return
	}

	if w.client.cfg.ReportInfraSEOnTimeout && out.err != nil && leaseValid &&
		(errors.Is(out.err, context.DeadlineExceeded) || errors.Is(runCtx.Err(), context.DeadlineExceeded)) {
		reportInfraSE("SANDBOX_TIMEOUT")
	}

	if out.err == nil && leaseValid {
		res := out.res
		if (res.TaskID == "" || res.TaskID == claimed.TaskID) &&
			(res.Attempt == 0 || res.Attempt == claimed.Attempt) &&
			(res.LeaseHash == "" || res.LeaseHash == claimed.LeaseHash) &&
			(res.Generation == 0 || res.Generation == claimed.Generation) {
			if res.TaskID == "" {
				res.TaskID = claimed.TaskID
			}
			if res.Attempt == 0 {
				res.Attempt = claimed.Attempt
			}
			if res.LeaseHash == "" {
				res.LeaseHash = claimed.LeaseHash
			}
			if res.Generation == 0 {
				res.Generation = claimed.Generation
			}
			// A single STALE_REJECTED (preemption/cancellation) is counted on
			// WorkerLoop.StaleRejections() without tearing down the worker loop.
			if _, err := w.reportOutcome(loopCtx, res); err != nil && !errors.Is(err, ErrStaleRejected) && loopCtx.Err() == nil {
				select {
				case reportFailure <- fmt.Errorf("could not deliver judging result: %w", err):
				default:
				}
				stop()
			}
		}
	}
	lease.Release()
	markInactive()
}
