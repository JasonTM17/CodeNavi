package recovery

import (
	"sync"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

type slotState int

const (
	slotFree slotState = iota
	slotBusy
	slotQuarantined
)

// SlotPool models fixed local worker capacity. A slot is only returned to free
// after confirmed cleanup (or confirmed owner-process death via supervisor
// reaper); unconfirmed cleanup permanently quarantines it.
type SlotPool struct {
	mu               sync.Mutex
	states           []slotState
	owners           []string // workerID currently occupying slot
	cleanupUnconfirm int64    // codenavi_judge_cleanup_unconfirmed
	reclaimedDead    int      // slots reclaimed from confirmed-dead worker processes
}

func NewSlotPool(capacity int) *SlotPool {
	if capacity <= 0 {
		capacity = 4
	}
	return &SlotPool{states: make([]slotState, capacity), owners: make([]string, capacity)}
}

func (p *SlotPool) Total() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.states)
}

func (p *SlotPool) Free() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for _, s := range p.states {
		if s == slotFree {
			n++
		}
	}
	return n
}

func (p *SlotPool) Busy() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for _, s := range p.states {
		if s == slotBusy {
			n++
		}
	}
	return n
}

func (p *SlotPool) Quarantined() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for _, s := range p.states {
		if s == slotQuarantined {
			n++
		}
	}
	return n
}

// Acquire claims a free slot for workerID.
func (p *SlotPool) Acquire(workerID string) (int, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for i, s := range p.states {
		if s == slotFree {
			p.states[i] = slotBusy
			p.owners[i] = workerID
			return i, true
		}
	}
	return -1, false
}

// Release returns a busy slot to free. Quarantined slots are NEVER released
// (idempotent no-op so late cleanup goroutines cannot un-quarantine a slot).
func (p *SlotPool) Release(idx int) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if idx < 0 || idx >= len(p.states) || p.states[idx] != slotBusy {
		return false
	}
	p.states[idx] = slotFree
	p.owners[idx] = ""
	return true
}

// Quarantine marks a busy slot permanently quarantined and bumps the
// codenavi_judge_cleanup_unconfirmed counter exactly once per slot.
func (p *SlotPool) Quarantine(idx int) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if idx < 0 || idx >= len(p.states) || p.states[idx] != slotBusy {
		return false
	}
	p.states[idx] = slotQuarantined
	p.owners[idx] = ""
	p.cleanupUnconfirm++
	return true
}

// ReclaimDeadWorkerSlots reclaims busy slots owned by workerID ONLY after
// isProcessAlive(workerID) confirms the worker OS process is dead. This models
// container/PID exit detection (e.g. containerd exit event / reaped PID), never
// reclaiming slots of a merely slow or unresponsive live process.
func (p *SlotPool) ReclaimDeadWorkerSlots(workerID string, isProcessAlive func(string) bool) int {
	if isProcessAlive(workerID) {
		return 0
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for i := range p.states {
		if p.states[i] == slotBusy && p.owners[i] == workerID {
			p.states[i] = slotFree
			p.owners[i] = ""
			n++
		}
	}
	p.reclaimedDead += n
	return n
}

// ReclaimExpiredLeaseSlots reclaims busy slots for a specific generation whose
// server lease was reaped (supervisor confirms lease loss before local reuse).
func (p *SlotPool) ReclaimSlotsOwnedBy(workerID string) int {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for i := range p.states {
		if p.states[i] == slotBusy && p.owners[i] == workerID {
			p.states[i] = slotFree
			p.owners[i] = ""
			n++
		}
	}
	return n
}

// MetricsSnapshot returns the cleanup-unconfirmed metric using sandbox's name.
func (p *SlotPool) MetricsSnapshot() map[string]int64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	return map[string]int64{sandbox.MetricCleanupUnconfirmed: p.cleanupUnconfirm}
}

// ProcessRegistry models an OS process table for worker containers/PIDs.
type ProcessRegistry struct {
	mu    sync.Mutex
	alive map[string]bool
}

func NewProcessRegistry() *ProcessRegistry {
	return &ProcessRegistry{alive: make(map[string]bool)}
}

func (r *ProcessRegistry) Spawn(workerID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.alive[workerID] = true
}

// Kill marks the process dead immediately (SIGKILL semantics: no user-space
// cleanup runs).
func (r *ProcessRegistry) Kill(workerID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.alive[workerID] = false
}

func (r *ProcessRegistry) IsAlive(workerID string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.alive[workerID]
}
