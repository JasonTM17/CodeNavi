package runner

import (
	"context"
	"errors"
	"fmt"
	"sync"
)

var (
	// ErrInvalidHostGate means a host admission gate was configured with an
	// unusable scheduler, budget, semaphore or task weight. Callers fail closed.
	ErrInvalidHostGate = errors.New("runner: invalid host gate configuration")
	// ErrInvalidReservation means a reservation request can never be admitted
	// (empty id, non-positive bytes or bytes larger than the whole host limit).
	ErrInvalidReservation = errors.New("runner: invalid host memory reservation")
)

// HostBudget tracks host-wide task memory reservations against a fixed limit.
// All admission is fail-closed: invalid limits, invalid bytes, duplicate active
// keys, corrupt accounting and any request that would exceed the limit are
// rejected. Release is idempotent so a double release can never free another
// task's reservation or push usage below zero.
type HostBudget struct {
	mu       sync.Mutex
	limit    int64
	used     int64
	peak     int64
	active   map[string]int64
	rejected int
	released int
}

// NewHostBudget creates a fail-closed host-wide reservation budget. A
// non-positive limit yields a budget that rejects every reservation.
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
// reservation and the sum of active reservations stays within the limit. The
// limit check uses subtraction (bytes > limit-used) so it cannot overflow.
func (b *HostBudget) TryReserve(taskID string, bytes int64) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if taskID == "" || bytes <= 0 || b.limit <= 0 || b.used < 0 || b.used > b.limit {
		b.rejected++
		return false
	}
	if _, exists := b.active[taskID]; exists {
		b.rejected++
		return false
	}
	if bytes > b.limit-b.used {
		b.rejected++
		return false
	}
	b.active[taskID] = bytes
	// Safe: bytes <= limit-used and both are positive, so used+bytes <= limit.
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

// ActiveCount returns the number of currently reserved keys.
func (b *HostBudget) ActiveCount() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.active)
}

// HostGateConfig wires the local slot scheduler, host RAM budget and weighted
// run-budget semaphore into one admission gate.
type HostGateConfig struct {
	Scheduler    *Scheduler
	Budget       *HostBudget
	RunSemaphore *WeightedSemaphore
	TaskWeight   int64
}

// HostGate admits a claim only after a local slot, a host RAM reservation and
// weighted run budget capacity are all held. If any resource is unavailable it
// releases everything it acquired and waits for a release notification; no
// caller can claim from Spring while over slot, RAM or run-budget limits.
type HostGate struct {
	scheduler *Scheduler
	budget    *HostBudget
	runSem    *WeightedSemaphore
	weight    int64

	mu     sync.Mutex
	notify chan struct{}
}

// NewHostGate validates and constructs a host admission gate. It fails closed
// on nil dependencies or a task weight that can never fit the run budget.
func NewHostGate(cfg HostGateConfig) (*HostGate, error) {
	if cfg.Scheduler == nil || cfg.Budget == nil || cfg.RunSemaphore == nil {
		return nil, ErrInvalidHostGate
	}
	weight := cfg.TaskWeight
	if weight <= 0 {
		weight = 1
	}
	if weight > cfg.RunSemaphore.Capacity() {
		return nil, fmt.Errorf("%w: task weight %d exceeds run budget %d", ErrInvalidHostGate, weight, cfg.RunSemaphore.Capacity())
	}
	return &HostGate{
		scheduler: cfg.Scheduler,
		budget:    cfg.Budget,
		runSem:    cfg.RunSemaphore,
		weight:    weight,
		notify:    make(chan struct{}),
	}, nil
}

// HostGateLease holds one admitted task's slot, RAM reservation and run-budget
// weight. Release/Quarantine are idempotent and mutually exclusive for
// resources; QuarantineSlot may be called first when cleanup is unconfirmed so
// the slot cannot be reused while RAM and run-budget reservations stay held
// until the executor actually exits and Release is called.
type HostGateLease struct {
	gate          *HostGate
	slot          *SlotLease
	reservationID string
	weight        int64
	once          sync.Once
}

// Acquire blocks until a local slot, a host RAM reservation and run-budget
// weight are simultaneously held or ctx is done. Invalid reservation/weight
// requests are rejected immediately rather than waited on.
func (g *HostGate) Acquire(ctx context.Context, reservationID string, bytes int64, weight int64) (*HostGateLease, error) {
	if reservationID == "" || bytes <= 0 || bytes > g.budget.Limit() {
		return nil, ErrInvalidReservation
	}
	if weight <= 0 {
		weight = g.weight
	}
	capacity := g.runSem.Capacity()
	if weight > capacity {
		return nil, fmt.Errorf("%w: task weight %d exceeds run budget %d", ErrInvalidHostGate, weight, capacity)
	}
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// Capture the notification channel before checking resources so a
		// release racing this attempt cannot be lost.
		g.mu.Lock()
		waitCh := g.notify
		g.mu.Unlock()

		slotLease, err := g.scheduler.AcquireSlot(ctx)
		if err != nil {
			return nil, err
		}
		if err := ctx.Err(); err != nil {
			slotLease.Release()
			return nil, err
		}
		if !g.budget.TryReserve(reservationID, bytes) {
			slotLease.Release()
			if err := waitGate(ctx, waitCh); err != nil {
				return nil, err
			}
			continue
		}
		if !g.runSem.TryAcquire(weight) {
			g.budget.Release(reservationID)
			slotLease.Release()
			if err := waitGate(ctx, waitCh); err != nil {
				return nil, err
			}
			continue
		}
		return &HostGateLease{
			gate:          g,
			slot:          slotLease,
			reservationID: reservationID,
			weight:        weight,
		}, nil
	}
}

func waitGate(ctx context.Context, ch <-chan struct{}) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-ch:
		return nil
	}
}

func (g *HostGate) notifyWaiters() {
	g.mu.Lock()
	close(g.notify)
	g.notify = make(chan struct{})
	g.mu.Unlock()
}

// FreeSlots returns locally available non-quarantined slots.
func (g *HostGate) FreeSlots() int { return g.scheduler.FreeSlots() }

// QuarantinedSlots returns the number of permanently quarantined slots.
func (g *HostGate) QuarantinedSlots() int { return g.scheduler.Quarantined() }

// BudgetUsed returns reserved host RAM bytes.
func (g *HostGate) BudgetUsed() int64 { return g.budget.Used() }

// BudgetPeak returns the maximum host RAM reserved.
func (g *HostGate) BudgetPeak() int64 { return g.budget.Peak() }

// BudgetRejected returns the number of rejected RAM reservations.
func (g *HostGate) BudgetRejected() int { return g.budget.Rejected() }

// BudgetReleased returns the number of successful RAM releases.
func (g *HostGate) BudgetReleased() int { return g.budget.Released() }

// Release returns the slot cleanly and frees the RAM reservation and
// run-budget weight exactly once.
func (l *HostGateLease) Release() {
	l.once.Do(func() {
		l.gate.budget.Release(l.reservationID)
		l.gate.runSem.Release(l.weight)
		l.slot.Release()
		l.gate.notifyWaiters()
	})
}

// Quarantine permanently removes the slot from future admission and releases
// RAM and run-budget reservations exactly once.
func (l *HostGateLease) Quarantine() {
	l.once.Do(func() {
		l.gate.budget.Release(l.reservationID)
		l.gate.runSem.Release(l.weight)
		l.slot.Quarantine()
		l.gate.notifyWaiters()
	})
}

// QuarantineSlot permanently removes the slot from future admission while
// retaining the RAM and run-budget reservations until Release is called after
// the executor exits. It is idempotent and safe before or after Release.
func (l *HostGateLease) QuarantineSlot() {
	l.slot.Quarantine()
	l.gate.notifyWaiters()
}
