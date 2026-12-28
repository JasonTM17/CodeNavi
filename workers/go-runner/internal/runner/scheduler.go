// Package runner implements the local Go judge slot scheduler (Phase 47 / TC-47):
// bounded slots with introspection, separate compile/run weighted budgets,
// mode-fair weighted pull, lease-loss context cancellation via ErrLeaseLost,
// and SIGTERM/drain semantics. Stdlib only.
package runner

import (
	"context"
	"errors"
	"os"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

var (
	ErrLeaseLost         = errors.New("lease_lost")
	ErrJobCanceled       = errors.New("job canceled before or during execution")
	ErrSchedulerDraining = errors.New("scheduler draining: not claiming new jobs")
	ErrDrainTimeout      = errors.New("drain timed out")
)

// Job describes one claimed-or-pending unit of work.
type Job struct {
	ID   string
	Mode string
	// LeaseTicks optionally supplies external lease heartbeat ticks (deterministic
	// tests pass a channel). When nil and LeaseInterval > 0, a time.Ticker is used.
	LeaseTicks    <-chan time.Time
	LeaseInterval time.Duration
}

// RunFunc executes a job under ctx. Use rc.Compile / rc.Run to enter the
// phase-weighted budget gates. Return context.Cause(ctx) on cancellation.
type RunFunc func(ctx context.Context, rc *PhaseContext) error

type SchedulerConfig struct {
	Slots         int
	CompileBudget int64
	RunBudget     int64
	ModeWeights   map[string]int
	LeaseRenew    func(ctx context.Context, job Job) error
	OnDeregister  func()
}

type PhaseContext struct {
	sched *Scheduler
	lease *SlotLease
}

func (p *PhaseContext) Compile(ctx context.Context, weight int64, fn func(context.Context) error) error {
	return withPhaseBudget(ctx, p.sched.compileSem, weight, fn)
}

func (p *PhaseContext) Run(ctx context.Context, weight int64, fn func(context.Context) error) error {
	return withPhaseBudget(ctx, p.sched.runSem, weight, fn)
}

func withPhaseBudget(ctx context.Context, budget *WeightedSemaphore, weight int64, fn func(context.Context) error) error {
	if weight <= 0 {
		weight = 1
	}
	if err := budget.Acquire(ctx, weight); err != nil {
		return err
	}
	defer budget.Release(weight)
	return fn(ctx)
}

// QuarantineSlot permanently quarantines the slot backing the running job.
func (p *PhaseContext) QuarantineSlot() {
	p.lease.Quarantine()
}

// SlotLease represents one occupied slot. Release and Quarantine are idempotent
// and mutually exclusive (exactly one terminal transition per lease).
type SlotLease struct {
	sched *Scheduler
	index int
	once  sync.Once
}

func (l *SlotLease) Index() int { return l.index }

func (l *SlotLease) Release() {
	l.once.Do(func() {
		s := l.sched
		s.mu.Lock()
		if s.slotUsed[l.index] {
			s.slotUsed[l.index] = false
			s.inUse--
		}
		s.notifySlotsLocked()
		s.mu.Unlock()
	})
}

func (l *SlotLease) Quarantine() {
	l.once.Do(func() {
		s := l.sched
		s.mu.Lock()
		if !s.slotQuarantined[l.index] {
			s.slotQuarantined[l.index] = true
			s.quarantinedCount++
		}
		if s.slotUsed[l.index] {
			s.slotUsed[l.index] = false
			s.inUse--
		}
		s.notifySlotsLocked()
		s.mu.Unlock()
	})
}

type pendingJob struct {
	job         Job
	fn          RunFunc
	ctx         context.Context
	cancel      context.CancelCauseFunc
	started     chan struct{}
	done        chan struct{}
	startedFlag bool
	canceled    bool
	seq         int64
	err         error
	leaseOnce   sync.Once
}

// Handle tracks one submitted job.
type Handle struct {
	pj *pendingJob
	s  *Scheduler
}

func (h *Handle) ID() string { return h.pj.job.ID }

// Cancel cancels a waiting job (removing it from the queue so it NEVER starts)
// or signals cancellation to an already-running job via context cause.
func (h *Handle) Cancel() {
	s := h.s
	s.mu.Lock()
	defer s.mu.Unlock()
	if h.pj.doneClosedLocked() {
		return
	}
	if !h.pj.startedFlag {
		s.removePendingLocked(h.pj)
		h.pj.canceled = true
		h.pj.err = ErrJobCanceled
		h.pj.cancel(ErrJobCanceled)
		close(h.pj.done)
	} else {
		h.pj.cancel(ErrJobCanceled)
	}
}

func (pj *pendingJob) doneClosedLocked() bool {
	select {
	case <-pj.done:
		return true
	default:
		return false
	}
}

func (h *Handle) Done() <-chan struct{}    { return h.pj.done }
func (h *Handle) Started() <-chan struct{} { return h.pj.started }

func (h *Handle) StartSeq() int64 {
	h.s.mu.Lock()
	defer h.s.mu.Unlock()
	return h.pj.seq
}

func (h *Handle) Err() error {
	h.s.mu.Lock()
	defer h.s.mu.Unlock()
	return h.pj.err
}

func (h *Handle) StartedFlag() bool {
	h.s.mu.Lock()
	defer h.s.mu.Unlock()
	return h.pj.startedFlag
}

func (h *Handle) Wait(ctx context.Context) error {
	select {
	case <-h.pj.done:
		return h.Err()
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Scheduler is the local slot and queue coordinator.
type Scheduler struct {
	cfg        SchedulerConfig
	maxSlots   int
	compileSem *WeightedSemaphore
	runSem     *WeightedSemaphore

	mu               sync.Mutex
	slotUsed         []bool
	slotQuarantined  []bool
	inUse            int
	quarantinedCount int
	peakInUse        int
	slotNotify       chan struct{}

	buckets  map[string][]*pendingJob
	lastMode string
	quantum  map[string]int
	nextSeq  int64
	running  map[*pendingJob]struct{}
	draining bool
	stopped  bool

	wakeCh    chan struct{}
	stopCh    chan struct{}
	closeOnce sync.Once

	leaseLostCount atomic.Int64
	startedCount   atomic.Int64
	deregistered   bool
}

func NewScheduler(cfg SchedulerConfig) *Scheduler {
	if cfg.Slots <= 0 {
		cfg.Slots = 1
	}
	compileBudget := cfg.CompileBudget
	if compileBudget <= 0 {
		compileBudget = int64(cfg.Slots)
	}
	runBudget := cfg.RunBudget
	if runBudget <= 0 {
		runBudget = int64(cfg.Slots)
	}
	s := &Scheduler{
		cfg:             cfg,
		maxSlots:        cfg.Slots,
		compileSem:      NewWeightedSemaphore(compileBudget),
		runSem:          NewWeightedSemaphore(runBudget),
		slotUsed:        make([]bool, cfg.Slots),
		slotQuarantined: make([]bool, cfg.Slots),
		slotNotify:      make(chan struct{}),
		buckets:         make(map[string][]*pendingJob),
		quantum:         make(map[string]int),
		running:         make(map[*pendingJob]struct{}),
		wakeCh:          make(chan struct{}, 1),
		stopCh:          make(chan struct{}),
	}
	go s.dispatchLoop()
	return s
}

func (s *Scheduler) CompileSem() *WeightedSemaphore { return s.compileSem }
func (s *Scheduler) RunSem() *WeightedSemaphore     { return s.runSem }

func (s *Scheduler) notifySlotsLocked() {
	close(s.slotNotify)
	s.slotNotify = make(chan struct{})
	select {
	case s.wakeCh <- struct{}{}:
	default:
	}
}

func (s *Scheduler) freeSlotIndexLocked() int {
	for i := 0; i < s.maxSlots; i++ {
		if !s.slotUsed[i] && !s.slotQuarantined[i] {
			return i
		}
	}
	return -1
}

// AcquireSlot acquires a non-quarantined idle slot, blocking context-sensitively.
func (s *Scheduler) AcquireSlot(ctx context.Context) (*SlotLease, error) {
	for {
		s.mu.Lock()
		if s.draining || s.stopped {
			s.mu.Unlock()
			return nil, ErrSchedulerDraining
		}
		if idx := s.freeSlotIndexLocked(); idx >= 0 {
			l := s.acquireSlotAtLocked(idx)
			s.mu.Unlock()
			return l, nil
		}
		ch := s.slotNotify
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-ch:
		}
	}
}

func (s *Scheduler) acquireSlotAtLocked(idx int) *SlotLease {
	s.slotUsed[idx] = true
	s.inUse++
	if s.inUse > s.peakInUse {
		s.peakInUse = s.inUse
	}
	return &SlotLease{sched: s, index: idx}
}

func (s *Scheduler) weightOf(mode string) int {
	if w, ok := s.cfg.ModeWeights[mode]; ok && w > 0 {
		return w
	}
	return 1
}

func (s *Scheduler) modeOrderLocked() []string {
	modes := make([]string, 0, len(s.buckets))
	for m, q := range s.buckets {
		if len(q) > 0 {
			modes = append(modes, m)
		}
	}
	sort.Strings(modes)
	return modes
}

// pickFairLocked performs persistent-quantum weighted round-robin over active
// modes starting after lastMode. Every non-empty mode with remaining quantum
// gets a turn before quanta refill, so sysdesign cannot starve behind Java/C++
// or Patterns floods.
func (s *Scheduler) pickFairLocked() *pendingJob {
	modes := s.modeOrderLocked()
	if len(modes) == 0 {
		return nil
	}
	anyQuantum := false
	for _, m := range modes {
		if s.quantum[m] <= 0 {
			continue
		}
		if len(s.buckets[m]) > 0 {
			anyQuantum = true
		}
	}
	if !anyQuantum {
		for _, m := range modes {
			s.quantum[m] = s.weightOf(m)
		}
	}
	startIdx := 0
	for i, m := range modes {
		if m > s.lastMode {
			startIdx = i
			break
		}
	}
	for offset := 0; offset < len(modes); offset++ {
		m := modes[(startIdx+offset)%len(modes)]
		if len(s.buckets[m]) == 0 || s.quantum[m] <= 0 {
			continue
		}
		s.quantum[m]--
		q := s.buckets[m]
		pj := q[0]
		s.buckets[m] = q[1:]
		s.lastMode = m
		return pj
	}
	return nil
}

func (s *Scheduler) removePendingLocked(target *pendingJob) {
	q := s.buckets[target.job.Mode]
	for i, pj := range q {
		if pj == target {
			s.buckets[target.job.Mode] = append(q[:i], q[i+1:]...)
			return
		}
	}
}

func (s *Scheduler) PendingCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, q := range s.buckets {
		n += len(q)
	}
	return n
}

// Submit enqueues a job into the local pending queue. Claiming a slot happens
// asynchronously by the dispatcher and ONLY when a non-quarantined slot is free.
func (s *Scheduler) Submit(ctx context.Context, job Job, fn RunFunc) (*Handle, error) {
	if job.Mode == "" {
		job.Mode = "stdin_stdout"
	}
	jobCtx, cancel := context.WithCancelCause(ctx)
	pj := &pendingJob{
		job:     job,
		fn:      fn,
		ctx:     jobCtx,
		cancel:  cancel,
		started: make(chan struct{}),
		done:    make(chan struct{}),
	}
	s.mu.Lock()
	if s.draining || s.stopped {
		s.mu.Unlock()
		cancel(ErrSchedulerDraining)
		return nil, ErrSchedulerDraining
	}
	s.buckets[job.Mode] = append(s.buckets[job.Mode], pj)
	s.mu.Unlock()

	h := &Handle{pj: pj, s: s}
	select {
	case s.wakeCh <- struct{}{}:
	default:
	}
	go func() {
		select {
		case <-ctx.Done():
			h.Cancel()
		case <-pj.done:
		}
	}()
	return h, nil
}

func (s *Scheduler) dispatchLoop() {
	for {
		dispatched := false
		s.mu.Lock()
		for !s.draining && !s.stopped {
			if s.freeSlotIndexLocked() < 0 {
				break
			}
			pj := s.pickFairLocked()
			if pj == nil {
				break
			}
			if pj.canceled {
				continue
			}
			idx := s.freeSlotIndexLocked()
			lease := s.acquireSlotAtLocked(idx)
			pj.startedFlag = true
			s.nextSeq++
			pj.seq = s.nextSeq
			s.startedCount.Add(1)
			s.running[pj] = struct{}{}
			close(pj.started)
			go s.runJob(pj, lease)
			dispatched = true
		}
		s.mu.Unlock()
		if dispatched {
			continue
		}
		select {
		case <-s.wakeCh:
		case <-s.stopCh:
			return
		}
	}
}

func (s *Scheduler) runJob(pj *pendingJob, lease *SlotLease) {
	rc := &PhaseContext{sched: s, lease: lease}
	stopMonitor := make(chan struct{})
	monitorDone := make(chan struct{})
	go func() {
		defer close(monitorDone)
		if s.cfg.LeaseRenew == nil {
			return
		}
		if pj.job.LeaseTicks != nil {
			for {
				select {
				case <-stopMonitor:
					return
				case <-pj.ctx.Done():
					return
				case _, ok := <-pj.job.LeaseTicks:
					if !ok {
						return
					}
					s.runLeaseCheck(pj)
				}
			}
		}
		interval := pj.job.LeaseInterval
		if interval <= 0 {
			interval = time.Second
		}
		t := time.NewTicker(interval)
		defer t.Stop()
		for {
			select {
			case <-stopMonitor:
				return
			case <-pj.ctx.Done():
				return
			case <-t.C:
				s.runLeaseCheck(pj)
			}
		}
	}()

	err := pj.fn(pj.ctx, rc)
	close(stopMonitor)
	<-monitorDone
	lease.Release() // no-op if lease.Quarantine() was already called

	s.mu.Lock()
	pj.err = err
	delete(s.running, pj)
	s.notifySlotsLocked()
	s.mu.Unlock()
	pj.cancel(context.Canceled) // release context resources
	close(pj.done)
}

func (s *Scheduler) runLeaseCheck(pj *pendingJob) {
	if pj.ctx.Err() != nil {
		return
	}
	err := s.cfg.LeaseRenew(pj.ctx, pj.job)
	if err != nil && pj.ctx.Err() == nil {
		pj.leaseOnce.Do(func() {
			s.leaseLostCount.Add(1) // lease_lost emitted exactly once per job
			pj.cancel(ErrLeaseLost)
		})
	}
}

func (s *Scheduler) InUse() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.inUse
}

func (s *Scheduler) Quarantined() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.quarantinedCount
}

func (s *Scheduler) PeakInUse() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.peakInUse
}

func (s *Scheduler) FreeSlots() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for i := 0; i < s.maxSlots; i++ {
		if !s.slotUsed[i] && !s.slotQuarantined[i] {
			n++
		}
	}
	return n
}

func (s *Scheduler) TotalSlots() int { return s.maxSlots }

func (s *Scheduler) LeaseLostCount() int64 { return s.leaseLostCount.Load() }
func (s *Scheduler) StartedCount() int64   { return s.startedCount.Load() }

func (s *Scheduler) Deregistered() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.deregistered
}

// deregister performs heartbeat deregistration synchronously once.
func (s *Scheduler) deregister() {
	s.mu.Lock()
	already := s.deregistered
	s.deregistered = true
	cb := s.cfg.OnDeregister
	s.mu.Unlock()
	if !already && cb != nil {
		cb()
	}
}

// Shutdown implements SIGTERM/drain semantics: stop claiming/pulling new jobs
// immediately, cancel waiting pending jobs (never started), wait up to ctx
// deadline for running jobs to finish. On timeout cancels running jobs with
// ErrDrainTimeout, deregisters heartbeat, and returns ctx.Err().
func (s *Scheduler) Shutdown(ctx context.Context) error {
	s.mu.Lock()
	s.draining = true
	for m, q := range s.buckets {
		for _, pj := range q {
			if !pj.startedFlag {
				pj.canceled = true
				pj.err = ErrSchedulerDraining
				pj.cancel(ErrSchedulerDraining)
				close(pj.done)
			}
		}
		delete(s.buckets, m)
	}
	s.mu.Unlock()

	select {
	case s.wakeCh <- struct{}{}:
	default:
	}

	for {
		s.mu.Lock()
		if s.inUse == 0 {
			s.mu.Unlock()
			s.deregister()
			return nil
		}
		ch := s.slotNotify
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			s.mu.Lock()
			for pj := range s.running {
				pj.cancel(ErrDrainTimeout)
			}
			s.mu.Unlock()
			s.deregister()
			return ctx.Err()
		case <-ch:
		}
	}
}

// HandleSignals waits for a shutdown signal (e.g. syscall.SIGTERM) on sigCh or
// parent ctx cancellation, then performs bounded drain. Channel-driven so tests
// never send OS signals to the host test runner process.
func (s *Scheduler) HandleSignals(parent context.Context, sigCh <-chan os.Signal, drainTimeout time.Duration) error {
	select {
	case <-parent.Done():
		return parent.Err()
	case _, ok := <-sigCh:
		if !ok {
			return nil
		}
	}
	dctx, cancel := context.WithTimeout(context.Background(), drainTimeout)
	defer cancel()
	return s.Shutdown(dctx)
}

// Close stops the dispatcher goroutine after tests; does not cancel running jobs.
func (s *Scheduler) Close() {
	s.closeOnce.Do(func() {
		s.mu.Lock()
		s.stopped = true
		s.draining = true
		s.mu.Unlock()
		close(s.stopCh)
	})
}
