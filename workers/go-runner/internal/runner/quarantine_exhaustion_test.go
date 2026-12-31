package runner

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"
)

// A31: once every slot is permanently quarantined the gate can never admit
// another attempt, so it must fail closed with ErrAllSlotsQuarantined instead of
// blocking until the caller's deadline (the orchestrator restarts the worker).
func TestHostGateFailsClosedWhenEverySlotIsQuarantined(t *testing.T) {
	sched := NewScheduler(SchedulerConfig{Slots: 2, RunBudget: 2})
	defer sched.Close()
	budget := NewHostBudget(100)
	gate, err := NewHostGate(HostGateConfig{
		Scheduler: sched, Budget: budget, RunSemaphore: sched.RunSem(), TaskWeight: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		lease, err := gate.Acquire(context.Background(), fmt.Sprintf("q-%d", i), 10, 1)
		if err != nil {
			t.Fatalf("acquire %d: %v", i, err)
		}
		lease.Quarantine()
	}
	if gate.FreeSlots() != 0 || gate.QuarantinedSlots() != 2 {
		t.Fatalf("expected both slots quarantined, free=%d quarantined=%d", gate.FreeSlots(), gate.QuarantinedSlots())
	}
	if budget.Used() != 0 {
		t.Fatalf("quarantine must release RAM reservations, used=%d", budget.Used())
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	started := time.Now()
	_, err = gate.Acquire(ctx, "after-quarantine", 10, 1)
	if !errors.Is(err, ErrAllSlotsQuarantined) {
		t.Fatalf("acquire on a fully quarantined gate err=%v, want ErrAllSlotsQuarantined", err)
	}
	if ctx.Err() != nil {
		t.Fatalf("the gate blocked until the caller deadline (%v) instead of failing closed", time.Since(started))
	}
}
