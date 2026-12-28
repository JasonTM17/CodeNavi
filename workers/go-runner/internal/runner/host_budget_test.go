package runner

import (
	"context"
	"errors"
	"math"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestHostBudgetFailClosedOverflowAndConcurrency(t *testing.T) {
	t.Run("invalid and duplicate reservations fail closed", func(t *testing.T) {
		for _, limit := range []int64{0, -1} {
			b := NewHostBudget(limit)
			if b.TryReserve("task", 1) {
				t.Fatalf("non-positive limit %d admitted a reservation", limit)
			}
			if b.Used() != 0 || b.Rejected() != 1 {
				t.Fatalf("failed reservation mutated accounting: used=%d rejected=%d", b.Used(), b.Rejected())
			}
		}

		b := NewHostBudget(100)
		for _, tc := range []struct {
			id    string
			bytes int64
		}{
			{"", 10}, {"zero", 0}, {"negative", -1}, {"too-big", 101},
		} {
			if b.TryReserve(tc.id, tc.bytes) {
				t.Fatalf("invalid reservation id=%q bytes=%d admitted", tc.id, tc.bytes)
			}
		}
		if !b.TryReserve("a", 60) {
			t.Fatal("first valid reservation rejected")
		}
		if b.TryReserve("a", 10) {
			t.Fatal("duplicate active key admitted")
		}
		if b.TryReserve("b", 60) {
			t.Fatal("over-limit reservation admitted")
		}
		if !b.TryReserve("b", 40) {
			t.Fatal("exact remaining reservation rejected")
		}
		if b.TryReserve("c", 1) {
			t.Fatal("reservation above exact limit admitted")
		}
		if b.Used() != 100 || b.Peak() != 100 || b.ActiveCount() != 2 {
			t.Fatalf("accounting mismatch: used=%d peak=%d active=%d", b.Used(), b.Peak(), b.ActiveCount())
		}
		if !b.Release("a") || b.Release("a") || b.Release("unknown") {
			t.Fatal("release idempotency contract violated")
		}
		if b.Used() != 40 || b.Released() != 1 || b.ActiveCount() != 1 {
			t.Fatalf("release accounting mismatch: used=%d released=%d active=%d", b.Used(), b.Released(), b.ActiveCount())
		}
		if !b.Release("b") || b.Used() != 0 || b.ActiveCount() != 0 {
			t.Fatalf("second release failed: used=%d active=%d", b.Used(), b.ActiveCount())
		}
	})

	t.Run("overflow-safe limit accounting", func(t *testing.T) {
		b := NewHostBudget(math.MaxInt64)
		if !b.TryReserve("big", math.MaxInt64-10) {
			t.Fatal("reservation within MaxInt64 rejected")
		}
		if b.TryReserve("overflow", math.MaxInt64) {
			t.Fatal("overflowing reservation admitted")
		}
		if b.TryReserve("sum-overflow", 11) {
			t.Fatal("sum crossing MaxInt64 admitted")
		}
		if !b.TryReserve("fit", 10) {
			t.Fatal("reservation reaching exact MaxInt64 rejected")
		}
		if b.Used() != math.MaxInt64 || b.Peak() != math.MaxInt64 {
			t.Fatalf("unexpected MaxInt64 accounting: used=%d peak=%d", b.Used(), b.Peak())
		}
		if b.TryReserve("one-more", 1) {
			t.Fatal("reservation at full MaxInt64 admitted")
		}
		if !b.Release("big") || !b.Release("fit") || b.Used() != 0 {
			t.Fatalf("overflow release failed: used=%d", b.Used())
		}
		b2 := NewHostBudget(math.MaxInt64)
		if !b2.TryReserve("all", math.MaxInt64) || b2.TryReserve("more", 1) || b2.Used() != math.MaxInt64 {
			t.Fatal("full-limit reservation accounting failed")
		}
		if !b2.Release("all") || b2.Used() != 0 {
			t.Fatal("full-limit release failed")
		}
	})

	t.Run("concurrent reservations never exceed limit", func(t *testing.T) {
		const limit int64 = 100 << 20
		const reservation int64 = 60 << 20
		const workers = 24
		b := NewHostBudget(limit)
		start := make(chan struct{})
		var wg sync.WaitGroup
		var accepted atomic.Int64
		var activeNow atomic.Int64
		var maxActive atomic.Int64
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func(id int) {
				defer wg.Done()
				<-start
				for attempt := 0; attempt < 3; attempt++ {
					key := "concurrent-" + string(rune('a'+id)) + "-" + string(rune('0'+attempt))
					if !b.TryReserve(key, reservation) {
						continue
					}
					accepted.Add(1)
					cur := activeNow.Add(1)
					for {
						prev := maxActive.Load()
						if cur <= prev || maxActive.CompareAndSwap(prev, cur) {
							break
						}
					}
					time.Sleep(2 * time.Millisecond)
					activeNow.Add(-1)
					if !b.Release(key) {
						t.Errorf("release failed for %s", key)
					}
					if b.Release(key) {
						t.Errorf("double release succeeded for %s", key)
					}
				}
			}(i)
		}
		close(start)
		wg.Wait()
		if b.Peak() > limit || b.Used() != 0 || b.ActiveCount() != 0 {
			t.Fatalf("budget invariant broken: peak=%d used=%d active=%d", b.Peak(), b.Used(), b.ActiveCount())
		}
		if maxActive.Load() > 1 || b.Peak() > reservation {
			t.Fatalf("two 60MiB reservations coexisted under 100MiB limit: maxActive=%d peak=%d", maxActive.Load(), b.Peak())
		}
		if accepted.Load() < 1 || b.Released() != int(accepted.Load()) {
			t.Fatalf("accepted=%d released=%d", accepted.Load(), b.Released())
		}
	})
}

func TestHostGateEnforcesSlotMemoryRunBudgetAndQuarantine(t *testing.T) {
	t.Run("invalid config and reservations fail closed", func(t *testing.T) {
		if _, err := NewHostGate(HostGateConfig{}); !errors.Is(err, ErrInvalidHostGate) {
			t.Fatalf("empty config error=%v, want ErrInvalidHostGate", err)
		}
		sched := NewScheduler(SchedulerConfig{Slots: 1, RunBudget: 2})
		defer sched.Close()
		budget := NewHostBudget(100)
		if _, err := NewHostGate(HostGateConfig{Scheduler: sched, Budget: budget, RunSemaphore: sched.RunSem(), TaskWeight: 3}); !errors.Is(err, ErrInvalidHostGate) {
			t.Fatalf("weight over run budget error=%v, want ErrInvalidHostGate", err)
		}
		gate, err := NewHostGate(HostGateConfig{Scheduler: sched, Budget: budget, RunSemaphore: sched.RunSem(), TaskWeight: 1})
		if err != nil {
			t.Fatal(err)
		}
		ctx := context.Background()
		for _, tc := range []struct {
			id    string
			bytes int64
		}{{"", 10}, {"zero", 0}, {"negative", -1}, {"too-big", 101}} {
			if _, err := gate.Acquire(ctx, tc.id, tc.bytes, 1); !errors.Is(err, ErrInvalidReservation) {
				t.Fatalf("Acquire(%q,%d) err=%v, want ErrInvalidReservation", tc.id, tc.bytes, err)
			}
		}
		if _, err := gate.Acquire(ctx, "over-weight", 10, 3); !errors.Is(err, ErrInvalidHostGate) {
			t.Fatalf("over-weight acquire err=%v, want ErrInvalidHostGate", err)
		}
		if budget.Used() != 0 || sched.InUse() != 0 || sched.FreeSlots() != 1 || sched.RunSem().Used() != 0 {
			t.Fatalf("failed acquire leaked resources: used=%d inUse=%d free=%d runUsed=%d",
				budget.Used(), sched.InUse(), sched.FreeSlots(), sched.RunSem().Used())
		}
	})

	t.Run("coupled admission blocks over-limit tasks and releases exactly once", func(t *testing.T) {
		sched := NewScheduler(SchedulerConfig{Slots: 3, RunBudget: 2})
		defer sched.Close()
		budget := NewHostBudget(100)
		runSem := sched.RunSem()
		gate, err := NewHostGate(HostGateConfig{Scheduler: sched, Budget: budget, RunSemaphore: runSem, TaskWeight: 1})
		if err != nil {
			t.Fatal(err)
		}

		a, err := gate.Acquire(context.Background(), "a", 60, 1)
		if err != nil {
			t.Fatal(err)
		}
		if budget.Used() != 60 || gate.FreeSlots() != 2 || runSem.Used() != 1 {
			t.Fatalf("unexpected after A: used=%d free=%d run=%d", budget.Used(), gate.FreeSlots(), runSem.Used())
		}
		blockedCtx, cancelBlocked := context.WithTimeout(context.Background(), 30*time.Millisecond)
		if _, err := gate.Acquire(blockedCtx, "b", 60, 1); !errors.Is(err, context.DeadlineExceeded) {
			cancelBlocked()
			t.Fatalf("over-memory acquire err=%v, want DeadlineExceeded", err)
		}
		cancelBlocked()
		if budget.Used() != 60 || gate.FreeSlots() != 2 || runSem.Used() != 1 || budget.Rejected() < 1 {
			t.Fatalf("rejected acquire leaked resources: used=%d free=%d run=%d rejected=%d",
				budget.Used(), gate.FreeSlots(), runSem.Used(), budget.Rejected())
		}

		c, err := gate.Acquire(context.Background(), "c", 40, 1)
		if err != nil {
			t.Fatal(err)
		}
		if budget.Used() != 100 || runSem.Used() != 2 || gate.FreeSlots() != 1 {
			t.Fatalf("unexpected after C: used=%d run=%d free=%d", budget.Used(), runSem.Used(), gate.FreeSlots())
		}
		fullCtx, cancelFull := context.WithTimeout(context.Background(), 30*time.Millisecond)
		if _, err := gate.Acquire(fullCtx, "d", 1, 1); !errors.Is(err, context.DeadlineExceeded) {
			cancelFull()
			t.Fatalf("full gate acquire err=%v, want DeadlineExceeded", err)
		}
		cancelFull()
		if budget.Used() != 100 || runSem.Used() != 2 || gate.FreeSlots() != 1 {
			t.Fatalf("full-gate rejection leaked resources: used=%d run=%d free=%d", budget.Used(), runSem.Used(), gate.FreeSlots())
		}

		a.Release()
		a.Release()
		a.Quarantine()
		if budget.Used() != 40 || gate.BudgetReleased() != 1 || runSem.Used() != 1 || gate.FreeSlots() != 2 || gate.QuarantinedSlots() != 0 {
			t.Fatalf("double release leaked or quarantined: used=%d released=%d run=%d free=%d q=%d",
				budget.Used(), gate.BudgetReleased(), runSem.Used(), gate.FreeSlots(), gate.QuarantinedSlots())
		}

		e, err := gate.Acquire(context.Background(), "e", 40, 1)
		if err != nil {
			t.Fatal(err)
		}
		if budget.Peak() > 100 || budget.Used() != 80 || runSem.Used() != 2 || gate.FreeSlots() != 1 {
			t.Fatalf("post-release admission wrong: peak=%d used=%d run=%d free=%d", budget.Peak(), budget.Used(), runSem.Used(), gate.FreeSlots())
		}
		c.Release()
		c.Release()
		e.Release()
		e.Release()
		if budget.Used() != 0 || budget.ActiveCount() != 0 || gate.BudgetReleased() != 3 || runSem.Used() != 0 || gate.FreeSlots() != 3 {
			t.Fatalf("final accounting wrong: used=%d active=%d released=%d run=%d free=%d",
				budget.Used(), budget.ActiveCount(), gate.BudgetReleased(), runSem.Used(), gate.FreeSlots())
		}
	})

	t.Run("quarantine removes slot while retaining budget until release", func(t *testing.T) {
		sched := NewScheduler(SchedulerConfig{Slots: 3, RunBudget: 2})
		defer sched.Close()
		budget := NewHostBudget(100)
		runSem := sched.RunSem()
		gate, err := NewHostGate(HostGateConfig{Scheduler: sched, Budget: budget, RunSemaphore: runSem, TaskWeight: 1})
		if err != nil {
			t.Fatal(err)
		}
		q, err := gate.Acquire(context.Background(), "q", 30, 1)
		if err != nil {
			t.Fatal(err)
		}
		q.QuarantineSlot()
		if gate.QuarantinedSlots() != 1 || gate.FreeSlots() != 2 || budget.Used() != 30 || runSem.Used() != 1 {
			t.Fatalf("quarantine slot state wrong: q=%d free=%d used=%d run=%d",
				gate.QuarantinedSlots(), gate.FreeSlots(), budget.Used(), runSem.Used())
		}
		q.Release()
		q.Release()
		if gate.QuarantinedSlots() != 1 || gate.FreeSlots() != 2 || budget.Used() != 0 || runSem.Used() != 0 || budget.Released() != 1 {
			t.Fatalf("post-quarantine release wrong: q=%d free=%d used=%d run=%d released=%d",
				gate.QuarantinedSlots(), gate.FreeSlots(), budget.Used(), runSem.Used(), budget.Released())
		}
		r, err := gate.Acquire(context.Background(), "r", 30, 1)
		if err != nil {
			t.Fatalf("remaining slots unavailable after quarantine: %v", err)
		}
		r.Quarantine()
		r.Release()
		if gate.QuarantinedSlots() != 2 || gate.FreeSlots() != 1 || budget.Used() != 0 || runSem.Used() != 0 {
			t.Fatalf("second quarantine wrong: q=%d free=%d used=%d run=%d",
				gate.QuarantinedSlots(), gate.FreeSlots(), budget.Used(), runSem.Used())
		}
	})

	t.Run("blocked acquire cancellation leaks nothing", func(t *testing.T) {
		sched := NewScheduler(SchedulerConfig{Slots: 2, RunBudget: 2})
		defer sched.Close()
		budget := NewHostBudget(100)
		runSem := sched.RunSem()
		gate, err := NewHostGate(HostGateConfig{Scheduler: sched, Budget: budget, RunSemaphore: runSem, TaskWeight: 1})
		if err != nil {
			t.Fatal(err)
		}
		held, err := gate.Acquire(context.Background(), "held", 60, 1)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		result := make(chan error, 1)
		go func() {
			_, err := gate.Acquire(ctx, "blocked", 60, 1)
			result <- err
		}()
		deadline := time.Now().Add(time.Second)
		for budget.Rejected() < 1 && time.Now().Before(deadline) {
			time.Sleep(time.Millisecond)
		}
		if budget.Rejected() < 1 {
			t.Fatal("blocked acquire did not attempt reservation")
		}
		cancel()
		select {
		case err := <-result:
			if !errors.Is(err, context.Canceled) {
				t.Fatalf("blocked acquire err=%v, want context.Canceled", err)
			}
		case <-time.After(time.Second):
			t.Fatal("blocked acquire did not observe cancellation")
		}
		if budget.Used() != 60 || gate.FreeSlots() != 1 || runSem.Used() != 1 {
			t.Fatalf("blocked cancellation leaked: used=%d free=%d run=%d", budget.Used(), gate.FreeSlots(), runSem.Used())
		}
		held.Release()
		if budget.Used() != 0 || gate.FreeSlots() != 2 || runSem.Used() != 0 {
			t.Fatalf("final cleanup wrong: used=%d free=%d run=%d", budget.Used(), gate.FreeSlots(), runSem.Used())
		}
	})
}
