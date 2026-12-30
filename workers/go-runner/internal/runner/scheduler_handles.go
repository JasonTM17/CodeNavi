package runner

import (
	"context"
	"sync"
)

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
