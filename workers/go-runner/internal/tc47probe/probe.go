// Package tc47probe contains Phase 47 verification probes that connect the real
// Go springclient worker loop to a live local Spring Boot + PostgreSQL 17 queue.
//
// It is an additive probe package: production go-runner code is not modified.
// Host-wide RAM budgeting here is explicitly a probe-level budget policy applied
// by the extra AdmissionGate before a Spring claim; production host RAM
// enforcement remains NOT_RUN until HostBudget is wired into production workers.
package tc47probe

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"codenavi.dev/workers/go-runner/internal/runner"
	"codenavi.dev/workers/go-runner/internal/sandbox"
)

const (
	// HostMemoryLimitBytes is the probe-level host-wide RAM reservation ceiling.
	HostMemoryLimitBytes int64 = 100 << 20
	// TaskReservationBytes is the per-task memory reservation used by the probe.
	TaskReservationBytes int64 = 60 << 20

	// SchedulerSlots is the local slot limit configured for the probe scheduler.
	SchedulerSlots = 2
	// RunBudgetWeightCap is the weighted run-budget capacity for the probe.
	RunBudgetWeightCap int64 = 2

	// DeadlineProfile is the per-task deadline profile exercised by the probe.
	DeadlineProfile = 80 * time.Millisecond
	// CleanupBudgetProfile is the cleanup timeout profile for the clean path.
	CleanupBudgetProfile = 400 * time.Millisecond
	// CleanupHangProfile is the cleanup timeout profile for the hanging cleanup path.
	CleanupHangProfile = 120 * time.Millisecond
)

// HostBudget tracks host-wide task memory reservations against a fixed limit.
// TryReserve is fail-closed: it rejects any reservation that would exceed the
// limit. Release is idempotent so a double release can never free another task's
// reservation or push usage below zero.
type HostBudget struct {
	mu       sync.Mutex
	limit    int64
	used     int64
	peak     int64
	active   map[string]int64
	rejected int
	released int
}

// NewHostBudget creates a fail-closed host-wide reservation budget.
func NewHostBudget(limitBytes int64) *HostBudget {
	return &HostBudget{
		limit:  limitBytes,
		active: make(map[string]int64),
	}
}

// Limit returns the configured total memory ceiling in bytes.
func (b *HostBudget) Limit() int64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.limit
}

// TryReserve reserves bytes for taskID if and only if the task has no active
// reservation and the sum of active reservations stays within the limit.
func (b *HostBudget) TryReserve(taskID string, bytes int64) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if bytes <= 0 || b.limit <= 0 {
		b.rejected++
		return false
	}
	if _, exists := b.active[taskID]; exists {
		b.rejected++
		return false
	}
	if b.used+bytes > b.limit {
		b.rejected++
		return false
	}
	b.active[taskID] = bytes
	b.used += bytes
	if b.used > b.peak {
		b.peak = b.used
	}
	return true
}

// Release frees taskID's reservation exactly once. It returns true only for the
// first release of an active reservation.
func (b *HostBudget) Release(taskID string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	bytes, ok := b.active[taskID]
	if !ok {
		return false
	}
	delete(b.active, taskID)
	if bytes > b.used {
		b.used = 0
	} else {
		b.used -= bytes
	}
	b.released++
	return true
}

// Used returns the total reserved bytes across active tasks.
func (b *HostBudget) Used() int64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.used
}

// Peak returns the maximum total reserved bytes observed.
func (b *HostBudget) Peak() int64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.peak
}

// Rejected returns the number of refused reservation attempts.
func (b *HostBudget) Rejected() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.rejected
}

// Released returns the number of successful releases.
func (b *HostBudget) Released() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.released
}

// AdmissionGate couples a local runner.Scheduler slot with a host-wide memory
// reservation. A caller only proceeds to claim from Spring after holding both a
// local slot lease and a memory reservation. If memory is exhausted the slot is
// released immediately and the caller waits for a release notification before
// retrying, so no Spring claim happens while over budget.
type AdmissionGate struct {
	scheduler *runner.Scheduler
	budget    *HostBudget

	mu     sync.Mutex
	notify chan struct{}
}

// NewAdmissionGate creates a slot + memory admission gate.
func NewAdmissionGate(scheduler *runner.Scheduler, budget *HostBudget) *AdmissionGate {
	return &AdmissionGate{
		scheduler: scheduler,
		budget:    budget,
		notify:    make(chan struct{}),
	}
}

// Acquire blocks until both a local slot and a memory reservation are held.
// The returned release function releases both exactly once.
func (g *AdmissionGate) Acquire(ctx context.Context, taskID string, bytes int64) (*runner.SlotLease, func(), error) {
	for {
		lease, err := g.scheduler.AcquireSlot(ctx)
		if err != nil {
			return nil, nil, err
		}
		if g.budget.TryReserve(taskID, bytes) {
			var once sync.Once
			release := func() {
				once.Do(func() {
					g.budget.Release(taskID)
					lease.Release()
					g.notifyWaiters()
				})
			}
			return lease, release, nil
		}
		// Memory is full: do not hold a slot while waiting for budget.
		lease.Release()
		g.mu.Lock()
		wait := g.notify
		g.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, nil, ctx.Err()
		case <-wait:
		}
	}
}

func (g *AdmissionGate) notifyWaiters() {
	g.mu.Lock()
	close(g.notify)
	g.notify = make(chan struct{})
	g.mu.Unlock()
}

// PolicyReport captures deterministic probe-level policy measurements.
type PolicyReport struct {
	Budget    BudgetPolicyReport    `json:"budget"`
	Scheduler SchedulerPolicyReport `json:"scheduler"`
	Cleanup   CleanupPolicyReport   `json:"cleanup"`
}

// BudgetPolicyReport is the pure HostBudget measurement.
type BudgetPolicyReport struct {
	HostMemoryLimitBytes    int64 `json:"hostMemoryLimitBytes"`
	TaskReservationBytes    int64 `json:"taskReservationBytes"`
	PeakReservedBytes       int64 `json:"peakReservedBytes"`
	ReservationsAccepted    int   `json:"reservationsAccepted"`
	ReservationsRejected    int   `json:"reservationsRejected"`
	TwoTaskAdmissionBlocked bool  `json:"twoTaskAdmissionBlocked"`
	UsedReturnedToZero      bool  `json:"usedReturnedToZero"`
	DoubleReleaseIgnored    bool  `json:"doubleReleaseIgnored"`
	UsedNeverExceededLimit  bool  `json:"usedNeverExceededLimit"`
}

// SchedulerPolicyReport measures weighted run budget and per-task deadline on
// the real runner.Scheduler.
type SchedulerPolicyReport struct {
	Slots                         int   `json:"slots"`
	RunBudgetWeightCap            int64 `json:"runBudgetWeightCap"`
	WithinBudgetWeightAccepted    bool  `json:"withinBudgetWeightAccepted"`
	OverBudgetWeightRejected      bool  `json:"overBudgetWeightRejected"`
	DeadlineJobExpired            bool  `json:"deadlineJobExpired"`
	DeadlineErrIsDeadlineExceeded bool  `json:"deadlineErrIsDeadlineExceeded"`
	SlotReleasedAfterDeadline     bool  `json:"slotReleasedAfterDeadline"`
	NextJobAfterDeadlineCompleted bool  `json:"nextJobAfterDeadlineCompleted"`
	InUseAtEnd                    int   `json:"inUseAtEnd"`
	PeakInUse                     int   `json:"peakInUse"`
}

// CleanupPolicyReport measures bounded cleanup and slot release on the real
// sandbox.LifecycleRunner.
type CleanupPolicyReport struct {
	CleanCleanupConfirmed     bool `json:"cleanCleanupConfirmed"`
	CleanSlotReleased         bool `json:"cleanSlotReleased"`
	CleanSlotQuarantined      bool `json:"cleanSlotQuarantined"`
	CleanSlotReleasedEvents   int  `json:"cleanSlotReleasedEvents"`
	CleanWorkspaceRemoved     bool `json:"cleanWorkspaceRemoved"`
	HangCleanupConfirmed      bool `json:"hangCleanupConfirmed"`
	HangSlotReleased          bool `json:"hangSlotReleased"`
	HangSlotQuarantined       bool `json:"hangSlotQuarantined"`
	HangSlotReleasedEvents    int  `json:"hangSlotReleasedEvents"`
	HangQuarantinedEvents     int  `json:"hangQuarantinedEvents"`
	QuarantinedSlots          int  `json:"quarantinedSlots"`
	SlotReusedAfterQuarantine bool `json:"slotReusedAfterQuarantine"`
	SlotReleasedExactlyOnce   bool `json:"slotReleasedExactlyOnce"`
}

// MeasurePolicy runs the deterministic probe-level budget, scheduler and
// cleanup policy checks without touching Spring or external services.
func MeasurePolicy() (PolicyReport, error) {
	budget, err := measureBudgetPolicy()
	if err != nil {
		return PolicyReport{}, err
	}
	scheduler, err := measureSchedulerPolicy()
	if err != nil {
		return PolicyReport{}, err
	}
	cleanup, err := measureCleanupPolicy()
	if err != nil {
		return PolicyReport{}, err
	}
	return PolicyReport{Budget: budget, Scheduler: scheduler, Cleanup: cleanup}, nil
}

func measureBudgetPolicy() (BudgetPolicyReport, error) {
	limit := HostMemoryLimitBytes
	res := TaskReservationBytes
	b := NewHostBudget(limit)
	withinLimit := true
	observe := func() {
		if b.Used() > limit || b.Peak() > limit {
			withinLimit = false
		}
	}

	first := b.TryReserve("task-a", res)  // 60 MB
	second := b.TryReserve("task-b", res) // rejected: 120 MB > 100 MB
	observe()
	third := b.TryReserve("task-c", limit-res) // 40 MB => exactly 100 MB
	b.TryReserve("task-d", 1)                  // rejected: over limit
	observe()
	peak := b.Peak()
	releaseA := b.Release("task-a")
	releaseADup := b.Release("task-a")
	observe()
	fifth := b.TryReserve("task-d", 1) // accepted after release
	observe()
	b.Release("task-c")
	b.Release("task-d")
	usedZero := b.Used() == 0

	accepted := 0
	for _, ok := range []bool{first, third, fifth} {
		if ok {
			accepted++
		}
	}
	return BudgetPolicyReport{
		HostMemoryLimitBytes:    limit,
		TaskReservationBytes:    res,
		PeakReservedBytes:       peak,
		ReservationsAccepted:    accepted,
		ReservationsRejected:    b.Rejected(),
		TwoTaskAdmissionBlocked: first && !second,
		UsedReturnedToZero:      usedZero,
		DoubleReleaseIgnored:    releaseA && !releaseADup,
		UsedNeverExceededLimit:  withinLimit && peak <= limit,
	}, nil
}

func waitHandle(h *runner.Handle, timeout time.Duration) error {
	select {
	case <-h.Done():
		return h.Err()
	case <-time.After(timeout):
		return errors.New("scheduler job did not finish in time")
	}
}

func measureSchedulerPolicy() (SchedulerPolicyReport, error) {
	sched := runner.NewScheduler(runner.SchedulerConfig{
		Slots:         SchedulerSlots,
		CompileBudget: 4,
		RunBudget:     RunBudgetWeightCap,
	})
	defer sched.Close()

	// 1. Per-task deadline: job exits on its own deadline, slot is released.
	h1, err := sched.Submit(context.Background(), runner.Job{ID: "probe-deadline"}, func(ctx context.Context, _ *runner.PhaseContext) error {
		dctx, cancel := context.WithTimeout(ctx, DeadlineProfile)
		defer cancel()
		select {
		case <-dctx.Done():
			return dctx.Err()
		case <-time.After(2 * time.Second):
			return nil
		}
	})
	if err != nil {
		return SchedulerPolicyReport{}, err
	}
	err1 := waitHandle(h1, 3*time.Second)
	deadlineExpired := errors.Is(err1, context.DeadlineExceeded)
	slotReleased := sched.InUse() == 0

	// 2. Weighted run budget accepts a within-cap weight.
	h2, err := sched.Submit(context.Background(), runner.Job{ID: "probe-run-budget-ok"}, func(ctx context.Context, rc *runner.PhaseContext) error {
		rctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		defer cancel()
		return rc.Run(rctx, RunBudgetWeightCap, func(context.Context) error { return nil })
	})
	if err != nil {
		return SchedulerPolicyReport{}, err
	}
	within := waitHandle(h2, 3*time.Second) == nil

	// 3. Weighted run budget rejects a weight above capacity (blocks then times out).
	h3, err := sched.Submit(context.Background(), runner.Job{ID: "probe-run-budget-over"}, func(ctx context.Context, rc *runner.PhaseContext) error {
		rctx, cancel := context.WithTimeout(ctx, DeadlineProfile)
		defer cancel()
		return rc.Run(rctx, RunBudgetWeightCap+1, func(context.Context) error { return nil })
	})
	if err != nil {
		return SchedulerPolicyReport{}, err
	}
	err3 := waitHandle(h3, 3*time.Second)
	overRejected := err3 != nil

	// 4. After a deadline-expired job, a fresh job still runs on a released slot.
	h4, err := sched.Submit(context.Background(), runner.Job{ID: "probe-after-deadline"}, func(ctx context.Context, _ *runner.PhaseContext) error {
		return ctx.Err()
	})
	if err != nil {
		return SchedulerPolicyReport{}, err
	}
	nextCompleted := waitHandle(h4, 3*time.Second) == nil

	return SchedulerPolicyReport{
		Slots:                         SchedulerSlots,
		RunBudgetWeightCap:            RunBudgetWeightCap,
		WithinBudgetWeightAccepted:    within,
		OverBudgetWeightRejected:      overRejected,
		DeadlineJobExpired:            deadlineExpired,
		DeadlineErrIsDeadlineExceeded: deadlineExpired,
		SlotReleasedAfterDeadline:     slotReleased,
		NextJobAfterDeadlineCompleted: nextCompleted,
		InUseAtEnd:                    sched.InUse(),
		PeakInUse:                     sched.PeakInUse(),
	}, nil
}

type probeSandbox struct {
	hangCleanup  atomic.Bool
	cleanupCalls atomic.Int64
}

func (p *probeSandbox) Create(ctx context.Context, workspace string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return os.MkdirAll(workspace, 0o700)
}

func (p *probeSandbox) Run(ctx context.Context, workspace string, _ []string) (sandbox.RunResult, error) {
	if err := ctx.Err(); err != nil {
		return sandbox.RunResult{}, err
	}
	if err := os.WriteFile(filepath.Join(workspace, "output.txt"), []byte("ok\n"), 0o600); err != nil {
		return sandbox.RunResult{}, err
	}
	return sandbox.RunResult{Stdout: "ok\n", ExitCode: 0}, nil
}

func (p *probeSandbox) Cleanup(ctx context.Context, workspace string) error {
	p.cleanupCalls.Add(1)
	if p.hangCleanup.Load() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
			return nil
		}
	}
	return os.RemoveAll(workspace)
}

func countResourceEvents(events []sandbox.ResourceEvent, eventType, attemptID string) int {
	n := 0
	for _, ev := range events {
		if ev.Type == eventType && ev.AttemptID == attemptID {
			n++
		}
	}
	return n
}

func measureCleanupPolicy() (CleanupPolicyReport, error) {
	tmp, err := os.MkdirTemp("", "tc47probe-cleanup-*")
	if err != nil {
		return CleanupPolicyReport{}, err
	}
	defer os.RemoveAll(tmp)

	wm, err := sandbox.NewWorkspaceManager(tmp)
	if err != nil {
		return CleanupPolicyReport{}, err
	}
	sb := &probeSandbox{}
	lr, err := sandbox.NewLifecycleRunner(wm, sb, 2, "")
	if err != nil {
		return CleanupPolicyReport{}, err
	}
	defer lr.Close()

	spec := func(attemptID string, cleanupTimeout time.Duration) sandbox.LifecycleSpec {
		return sandbox.LifecycleSpec{
			JobID:          "job-" + attemptID,
			AttemptID:      attemptID,
			RuntimeID:      "python",
			WallTimeout:    2 * time.Second,
			CompileTimeout: time.Second,
			CleanupTimeout: cleanupTimeout,
			MaxOutputBytes: 64 * 1024,
		}
	}

	outClean, err := lr.RunLifecycle(context.Background(), spec("probe-clean-ok", CleanupBudgetProfile))
	if err != nil {
		return CleanupPolicyReport{}, err
	}
	_, statErr := os.Stat(sandbox.SafeMustDir(tmp, "probe-clean-ok"))
	workspaceRemoved := os.IsNotExist(statErr)

	sb.hangCleanup.Store(true)
	outHang, err := lr.RunLifecycle(context.Background(), spec("probe-hang", CleanupHangProfile))
	if err != nil {
		return CleanupPolicyReport{}, err
	}
	sb.hangCleanup.Store(false)
	// Let the cancelled cleanup goroutine finish before reusing the runner.
	time.Sleep(30 * time.Millisecond)

	outAfter, err := lr.RunLifecycle(context.Background(), spec("probe-after-hang", CleanupBudgetProfile))
	if err != nil {
		return CleanupPolicyReport{}, err
	}

	events := lr.EventsSnapshot()
	cleanReleased := countResourceEvents(events, "slot_released", "probe-clean-ok")
	hangReleased := countResourceEvents(events, "slot_released", "probe-hang")
	hangQuarantined := countResourceEvents(events, "slot_quarantined", "probe-hang")
	afterReleased := countResourceEvents(events, "slot_released", "probe-after-hang")

	return CleanupPolicyReport{
		CleanCleanupConfirmed:     outClean.CleanupConfirmed,
		CleanSlotReleased:         outClean.SlotReleased,
		CleanSlotQuarantined:      outClean.SlotQuarantined,
		CleanSlotReleasedEvents:   cleanReleased,
		CleanWorkspaceRemoved:     workspaceRemoved,
		HangCleanupConfirmed:      outHang.CleanupConfirmed,
		HangSlotReleased:          outHang.SlotReleased,
		HangSlotQuarantined:       outHang.SlotQuarantined,
		HangSlotReleasedEvents:    hangReleased,
		HangQuarantinedEvents:     hangQuarantined,
		QuarantinedSlots:          len(lr.QuarantinedSlots()),
		SlotReusedAfterQuarantine: outAfter.CleanupConfirmed && outAfter.SlotReleased && !outAfter.SlotQuarantined,
		SlotReleasedExactlyOnce:   cleanReleased == 1 && afterReleased == 1 && hangReleased == 0,
	}, nil
}
