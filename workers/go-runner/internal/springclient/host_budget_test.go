package springclient

import (
	"context"
	"errors"
	"sort"
	"sync/atomic"
	"testing"
	"time"
)

func pollUntil(t *testing.T, timeout time.Duration, desc string, fn func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if fn() {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", desc)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func enqueueFake(f *fakeSpringServer, tasks ...ClaimedTask) {
	f.mu.Lock()
	f.queue = append(f.queue, tasks...)
	f.mu.Unlock()
}

func resultIDs(f *fakeSpringServer) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, 0, len(f.results))
	for _, r := range f.results {
		out = append(out, r.TaskID)
	}
	sort.Strings(out)
	return out
}

func updateMax(max *atomic.Int64, cur int64) {
	for {
		prev := max.Load()
		if cur <= prev || max.CompareAndSwap(prev, cur) {
			return
		}
	}
}

func newBudgetTestClient(t *testing.T, baseURL string, mutate func(*Config)) *Client {
	t.Helper()
	cfg := Config{
		BaseURL:       baseURL,
		Token:         "secret-token",
		WorkerID:      "go-budget-w1",
		CapabilityKey: "algo:cpp",
		TotalSlots:    2,
		PollInterval:  5 * time.Millisecond,
		RenewInterval: 100 * time.Millisecond,
	}
	if mutate != nil {
		mutate(&cfg)
	}
	client, err := NewClient(cfg)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	return client
}

func TestHostBudgetConfigFailClosedAndDefaults(t *testing.T) {
	defaults, err := NewClient(Config{
		BaseURL:       "http://127.0.0.1:1",
		Token:         "tok",
		WorkerID:      "w",
		CapabilityKey: "cap",
		TotalSlots:    3,
	})
	if err != nil {
		t.Fatalf("default config rejected: %v", err)
	}
	if defaults.cfg.HostMemoryLimitBytes != DefaultHostMemoryLimitBytes ||
		defaults.cfg.TaskMemoryBytes != DefaultTaskMemoryBytes ||
		defaults.cfg.RunBudget != 3 || defaults.cfg.TaskRunWeight != 1 ||
		defaults.cfg.TaskDeadline != DefaultTaskDeadline ||
		defaults.cfg.CleanupTimeout != DefaultCleanupTimeout {
		t.Fatalf("unexpected default host budget config: %+v", defaults.cfg)
	}

	base := Config{
		BaseURL:       "http://127.0.0.1:1",
		Token:         "tok",
		WorkerID:      "w",
		CapabilityKey: "cap",
		TotalSlots:    2,
	}
	bad := []struct {
		name string
		mut  func(*Config)
	}{
		{"negative host limit", func(c *Config) { c.HostMemoryLimitBytes = -1 }},
		{"negative task memory", func(c *Config) { c.TaskMemoryBytes = -1 }},
		{"negative run budget", func(c *Config) { c.RunBudget = -1 }},
		{"negative task weight", func(c *Config) { c.TaskRunWeight = -1 }},
		{"negative deadline", func(c *Config) { c.TaskDeadline = -time.Second }},
		{"negative cleanup timeout", func(c *Config) { c.CleanupTimeout = -time.Second }},
		{"task memory over host limit", func(c *Config) {
			c.HostMemoryLimitBytes = 100 << 20
			c.TaskMemoryBytes = 101 << 20
		}},
		{"task weight over run budget", func(c *Config) {
			c.RunBudget = 2
			c.TaskRunWeight = 3
		}},
	}
	for _, tc := range bad {
		cfg := base
		tc.mut(&cfg)
		if _, err := NewClient(cfg); err == nil {
			t.Fatalf("%s: NewClient unexpectedly succeeded", tc.name)
		}
	}
}

func TestWorkerLoopGatesClaimsOnHostRAMAndRunBudget(t *testing.T) {
	t.Run("RAM budget blocks claim before reaching Spring", func(t *testing.T) {
		fake := newFakeSpringServer("secret-token")
		defer fake.srv.Close()
		enqueueFake(fake,
			ClaimedTask{TaskID: "ram-1", Attempt: 1, LeaseHash: "h1"},
			ClaimedTask{TaskID: "ram-2", Attempt: 1, LeaseHash: "h2"},
			ClaimedTask{TaskID: "ram-3", Attempt: 1, LeaseHash: "h3"},
		)
		client := newBudgetTestClient(t, fake.srv.URL, func(c *Config) {
			c.TotalSlots = 2
			c.HostMemoryLimitBytes = 100 << 20
			c.TaskMemoryBytes = 60 << 20
			c.RunBudget = 2
			c.TaskRunWeight = 1
		})
		started := make(chan string, 3)
		releaseFirst := make(chan struct{})
		var active, maxActive, completed atomic.Int64
		loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
			cur := active.Add(1)
			updateMax(&maxActive, cur)
			defer active.Add(-1)
			if task.TaskID == "ram-1" {
				started <- task.TaskID
				select {
				case <-releaseFirst:
				case <-ctx.Done():
					return ResultPayload{}, ctx.Err()
				}
			}
			completed.Add(1)
			return ResultPayload{RevisionID: "rev", Verdict: "AC", PublicResult: map[string]any{"ok": true}, PrivateResult: map[string]any{}}, nil
		})
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- loop.Run(ctx) }()

		select {
		case id := <-started:
			if id != "ram-1" {
				t.Fatalf("first started task = %s, want ram-1", id)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("first task did not start")
		}
		pollUntil(t, 2*time.Second, "RAM budget rejection", func() bool {
			return loop.BudgetRejected() >= 1
		})
		claimsWhileFull := fake.claimRequests.Load()
		if claimsWhileFull != 1 {
			t.Fatalf("claims while RAM full = %d, want 1", claimsWhileFull)
		}
		time.Sleep(80 * time.Millisecond)
		if got := fake.claimRequests.Load(); got != claimsWhileFull {
			t.Fatalf("worker claimed while RAM budget full: got %d claims, want %d", got, claimsWhileFull)
		}
		if loop.PeakInUse() != 1 || loop.BudgetUsedBytes() != 60<<20 || loop.BudgetPeakBytes() > 100<<20 {
			t.Fatalf("busy state wrong: peakInUse=%d used=%d peakBudget=%d",
				loop.PeakInUse(), loop.BudgetUsedBytes(), loop.BudgetPeakBytes())
		}
		if ids := resultIDs(fake); len(ids) != 0 {
			t.Fatalf("unexpected results while blocked: %v", ids)
		}

		close(releaseFirst)
		pollUntil(t, 3*time.Second, "three completed results", func() bool {
			return completed.Load() == 3 && len(resultIDs(fake)) == 3
		})
		cancel()
		if err := <-done; err != nil {
			t.Fatalf("clean drain error: %v", err)
		}
		if ids := resultIDs(fake); len(ids) != 3 || ids[0] != "ram-1" || ids[1] != "ram-2" || ids[2] != "ram-3" {
			t.Fatalf("unexpected accepted results: %v", ids)
		}
		if maxActive.Load() > 2 || loop.PeakInUse() > 2 {
			t.Fatalf("slot cap exceeded: maxActive=%d peakInUse=%d", maxActive.Load(), loop.PeakInUse())
		}
		if loop.BudgetUsedBytes() != 0 || loop.FreeSlots() != 2 || loop.QuarantinedSlots() != 0 || loop.BudgetPeakBytes() > 100<<20 {
			t.Fatalf("final state wrong: used=%d free=%d quarantined=%d peak=%d",
				loop.BudgetUsedBytes(), loop.FreeSlots(), loop.QuarantinedSlots(), loop.BudgetPeakBytes())
		}
		if loop.BudgetReleased() < 3 {
			t.Fatalf("expected at least 3 released reservations, got %d", loop.BudgetReleased())
		}
	})

	t.Run("run budget blocks claim while slot and RAM remain free", func(t *testing.T) {
		fake := newFakeSpringServer("secret-token")
		defer fake.srv.Close()
		enqueueFake(fake,
			ClaimedTask{TaskID: "run-1", Attempt: 1, LeaseHash: "h1"},
			ClaimedTask{TaskID: "run-2", Attempt: 1, LeaseHash: "h2"},
			ClaimedTask{TaskID: "run-3", Attempt: 1, LeaseHash: "h3"},
		)
		client := newBudgetTestClient(t, fake.srv.URL, func(c *Config) {
			c.TotalSlots = 2
			c.HostMemoryLimitBytes = 1 << 30
			c.TaskMemoryBytes = 60 << 20
			c.RunBudget = 1
			c.TaskRunWeight = 1
		})
		started := make(chan string, 3)
		releaseFirst := make(chan struct{})
		var active, maxActive, completed atomic.Int64
		loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
			cur := active.Add(1)
			updateMax(&maxActive, cur)
			defer active.Add(-1)
			if task.TaskID == "run-1" {
				started <- task.TaskID
				select {
				case <-releaseFirst:
				case <-ctx.Done():
					return ResultPayload{}, ctx.Err()
				}
			}
			completed.Add(1)
			return ResultPayload{RevisionID: "rev", Verdict: "AC", PublicResult: map[string]any{"ok": true}, PrivateResult: map[string]any{}}, nil
		})
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- loop.Run(ctx) }()

		select {
		case id := <-started:
			if id != "run-1" {
				t.Fatalf("first started task = %s, want run-1", id)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("first task did not start")
		}
		time.Sleep(80 * time.Millisecond)
		if got := fake.claimRequests.Load(); got != 1 {
			t.Fatalf("worker claimed beyond run budget: claims=%d, want 1", got)
		}
		if loop.PeakInUse() != 1 || maxActive.Load() != 1 {
			t.Fatalf("run budget over-admitted: peakInUse=%d maxActive=%d", loop.PeakInUse(), maxActive.Load())
		}
		close(releaseFirst)
		pollUntil(t, 3*time.Second, "three completed results", func() bool {
			return completed.Load() == 3 && len(resultIDs(fake)) == 3
		})
		cancel()
		if err := <-done; err != nil {
			t.Fatalf("clean drain error: %v", err)
		}
		if maxActive.Load() != 1 || loop.PeakInUse() != 1 {
			t.Fatalf("run budget admitted two concurrent tasks: maxActive=%d peakInUse=%d", maxActive.Load(), loop.PeakInUse())
		}
		if loop.BudgetUsedBytes() != 0 || loop.FreeSlots() != 2 || loop.QuarantinedSlots() != 0 {
			t.Fatalf("final state wrong: used=%d free=%d quarantined=%d",
				loop.BudgetUsedBytes(), loop.FreeSlots(), loop.QuarantinedSlots())
		}
	})
}

func TestWorkerLoopDeadlineLeaseLossAndCancellationReleaseResources(t *testing.T) {
	t.Run("deadline cancels executor and releases slot and reservation", func(t *testing.T) {
		fake := newFakeSpringServer("secret-token")
		defer fake.srv.Close()
		enqueueFake(fake, ClaimedTask{TaskID: "deadline-1", Attempt: 1, LeaseHash: "h1"})
		client := newBudgetTestClient(t, fake.srv.URL, func(c *Config) {
			c.TotalSlots = 1
			c.HostMemoryLimitBytes = 100 << 20
			c.TaskMemoryBytes = 60 << 20
			c.RunBudget = 1
			c.TaskDeadline = 30 * time.Millisecond
			c.CleanupTimeout = 400 * time.Millisecond
		})
		started := make(chan struct{}, 1)
		ctxErrCh := make(chan error, 1)
		loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
			if task.TaskID == "deadline-1" {
				started <- struct{}{}
				<-ctx.Done()
				ctxErrCh <- ctx.Err()
				return ResultPayload{}, ctx.Err()
			}
			return ResultPayload{RevisionID: "rev", Verdict: "AC", PublicResult: map[string]any{"ok": true}, PrivateResult: map[string]any{}}, nil
		})
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- loop.Run(ctx) }()

		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Fatal("deadline task did not start")
		}
		select {
		case err := <-ctxErrCh:
			if !errors.Is(err, context.DeadlineExceeded) {
				t.Fatalf("executor context error=%v, want DeadlineExceeded", err)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("deadline did not cancel executor")
		}
		pollUntil(t, 2*time.Second, "resources released after deadline", func() bool {
			return loop.BudgetReleased() >= 1
		})
		if ids := resultIDs(fake); len(ids) != 0 {
			t.Fatalf("deadline task reported result: %v", ids)
		}
		if loop.QuarantinedSlots() != 0 || loop.BudgetPeakBytes() > 100<<20 {
			t.Fatalf("deadline state wrong: quarantined=%d peak=%d", loop.QuarantinedSlots(), loop.BudgetPeakBytes())
		}
		enqueueFake(fake, ClaimedTask{TaskID: "deadline-2", Attempt: 1, LeaseHash: "h2"})
		pollUntil(t, 2*time.Second, "next task result", func() bool {
			return len(resultIDs(fake)) == 1
		})
		cancel()
		if err := <-done; err != nil {
			t.Fatalf("clean drain error: %v", err)
		}
		if ids := resultIDs(fake); len(ids) != 1 || ids[0] != "deadline-2" {
			t.Fatalf("unexpected results after deadline: %v", ids)
		}
		if loop.BudgetUsedBytes() != 0 || loop.FreeSlots() != 1 {
			t.Fatalf("post-deadline leak: used=%d free=%d", loop.BudgetUsedBytes(), loop.FreeSlots())
		}
	})

	t.Run("lease loss cancels executor, suppresses stale result and releases resources", func(t *testing.T) {
		fake := newFakeSpringServer("secret-token")
		defer fake.srv.Close()
		enqueueFake(fake,
			ClaimedTask{TaskID: "lease-lost", Attempt: 1, LeaseHash: "h-lost"},
			ClaimedTask{TaskID: "lease-next", Attempt: 1, LeaseHash: "h-next"},
		)
		fake.renewFailTaskIDs["lease-lost"] = true
		client := newBudgetTestClient(t, fake.srv.URL, func(c *Config) {
			c.TotalSlots = 1
			c.HostMemoryLimitBytes = 100 << 20
			c.TaskMemoryBytes = 60 << 20
			c.RunBudget = 1
			c.TaskDeadline = 5 * time.Second
			c.CleanupTimeout = 400 * time.Millisecond
			c.RenewInterval = 10 * time.Millisecond
		})
		lostStarted := make(chan struct{}, 1)
		nextStarted := make(chan struct{}, 1)
		loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
			switch task.TaskID {
			case "lease-lost":
				lostStarted <- struct{}{}
				<-ctx.Done()
				// Even if the executor returns a success-looking payload after
				// lease loss, WorkerLoop must not report it.
				return ResultPayload{RevisionID: "rev-lost", Verdict: "AC", PublicResult: map[string]any{"ok": true}, PrivateResult: map[string]any{}}, nil
			default:
				nextStarted <- struct{}{}
				return ResultPayload{RevisionID: "rev", Verdict: "AC", PublicResult: map[string]any{"ok": true}, PrivateResult: map[string]any{}}, nil
			}
		})
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- loop.Run(ctx) }()

		select {
		case <-lostStarted:
		case <-time.After(2 * time.Second):
			t.Fatal("lease-lost task did not start")
		}
		select {
		case <-nextStarted:
		case <-time.After(2 * time.Second):
			t.Fatal("lease-lost cancellation did not free slot for next task")
		}
		pollUntil(t, 2*time.Second, "lease-next result", func() bool {
			return len(resultIDs(fake)) == 1
		})
		cancel()
		if err := <-done; err != nil {
			t.Fatalf("clean drain error: %v", err)
		}
		if fake.renewCount.Load() == 0 {
			t.Fatal("expected lease renewal attempt")
		}
		if ids := resultIDs(fake); len(ids) != 1 || ids[0] != "lease-next" {
			t.Fatalf("stale result leaked or next task missing: %v", ids)
		}
		if loop.BudgetUsedBytes() != 0 || loop.FreeSlots() != 1 || loop.QuarantinedSlots() != 0 {
			t.Fatalf("lease-loss final state wrong: used=%d free=%d quarantined=%d",
				loop.BudgetUsedBytes(), loop.FreeSlots(), loop.QuarantinedSlots())
		}
	})

	t.Run("loop cancellation cancels running task and drains cleanly", func(t *testing.T) {
		fake := newFakeSpringServer("secret-token")
		defer fake.srv.Close()
		enqueueFake(fake, ClaimedTask{TaskID: "cancel-1", Attempt: 1, LeaseHash: "h1"})
		client := newBudgetTestClient(t, fake.srv.URL, func(c *Config) {
			c.TotalSlots = 1
			c.HostMemoryLimitBytes = 100 << 20
			c.TaskMemoryBytes = 60 << 20
			c.RunBudget = 1
			c.TaskDeadline = 5 * time.Second
			c.CleanupTimeout = 400 * time.Millisecond
		})
		started := make(chan struct{}, 1)
		loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
			started <- struct{}{}
			<-ctx.Done()
			return ResultPayload{}, ctx.Err()
		})
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan error, 1)
		go func() { done <- loop.Run(ctx) }()
		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Fatal("cancel task did not start")
		}
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Fatalf("cancellation drain error: %v", err)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("worker loop did not drain after cancellation")
		}
		if ids := resultIDs(fake); len(ids) != 0 {
			t.Fatalf("cancelled task reported result: %v", ids)
		}
		if loop.BudgetUsedBytes() != 0 || loop.FreeSlots() != 1 || loop.QuarantinedSlots() != 0 {
			t.Fatalf("cancel final state wrong: used=%d free=%d quarantined=%d",
				loop.BudgetUsedBytes(), loop.FreeSlots(), loop.QuarantinedSlots())
		}
	})
}

func TestWorkerLoopCleanupTimeoutQuarantinesSlotAndHoldsBudgetUntilExit(t *testing.T) {
	fake := newFakeSpringServer("secret-token")
	defer fake.srv.Close()
	enqueueFake(fake, ClaimedTask{TaskID: "cleanup-hang", Attempt: 1, LeaseHash: "h1"})
	client := newBudgetTestClient(t, fake.srv.URL, func(c *Config) {
		c.TotalSlots = 2
		c.HostMemoryLimitBytes = 200 << 20
		c.TaskMemoryBytes = 40 << 20
		c.RunBudget = 2
		c.TaskDeadline = 30 * time.Millisecond
		c.CleanupTimeout = 60 * time.Millisecond
		// The immediate heartbeat can race the next claim reservation.
		// Observe periodic heartbeats within the two-second assertion window.
		c.HeartbeatTTL = 1
	})
	hangStarted := make(chan struct{}, 1)
	releaseHang := make(chan struct{})
	loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
		if task.TaskID == "cleanup-hang" {
			hangStarted <- struct{}{}
			<-releaseHang
			return ResultPayload{}, errors.New("hang released after cleanup timeout")
		}
		return ResultPayload{RevisionID: "rev", Verdict: "AC", PublicResult: map[string]any{"ok": true}, PrivateResult: map[string]any{}}, nil
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- loop.Run(ctx) }()

	select {
	case <-hangStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("cleanup-hang task did not start")
	}
	pollUntil(t, 2*time.Second, "slot quarantine after cleanup timeout", func() bool {
		return loop.QuarantinedSlots() == 1
	})
	if loop.FreeSlots() > 1 {
		t.Fatalf("quarantined slot still advertised free: free=%d", loop.FreeSlots())
	}
	if loop.BudgetUsedBytes() < 40<<20 || loop.BudgetUsedBytes() > 200<<20 {
		t.Fatalf("cleanup-timeout reservation not retained or over limit: used=%d", loop.BudgetUsedBytes())
	}

	enqueueFake(fake, ClaimedTask{TaskID: "cleanup-after", Attempt: 1, LeaseHash: "h2"})
	pollUntil(t, 2*time.Second, "cleanup-after result on remaining slot", func() bool {
		return len(resultIDs(fake)) == 1
	})
	pollUntil(t, 2*time.Second, "active quarantine heartbeat after cleanup-after settles", func() bool {
		fake.mu.Lock()
		defer fake.mu.Unlock()
		if len(fake.heartbeats) == 0 {
			return false
		}
		last := fake.heartbeats[len(fake.heartbeats)-1]
		return int(last["freeSlots"].(float64)) == 1 && int(last["totalSlots"].(float64)) == 2
	})
	if ids := resultIDs(fake); len(ids) != 1 || ids[0] != "cleanup-after" {
		t.Fatalf("unexpected results before hang exit: %v", ids)
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("cleanup timeout drain error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("worker loop did not drain after cleanup timeout")
	}
	// Loop is stopped: the hung executor still holds its RAM reservation.
	if loop.BudgetUsedBytes() != 40<<20 || loop.QuarantinedSlots() != 1 || loop.FreeSlots() != 1 {
		t.Fatalf("reservation not held until executor exit: used=%d quarantined=%d free=%d",
			loop.BudgetUsedBytes(), loop.QuarantinedSlots(), loop.FreeSlots())
	}
	releasedBefore := loop.BudgetReleased()
	close(releaseHang)
	pollUntil(t, 2*time.Second, "reservation released after hung executor exits", func() bool {
		return loop.BudgetUsedBytes() == 0 && loop.BudgetReleased() > releasedBefore
	})
	if loop.QuarantinedSlots() != 1 || loop.FreeSlots() != 1 || loop.BudgetPeakBytes() > 200<<20 {
		t.Fatalf("final quarantine state wrong: quarantined=%d free=%d peak=%d",
			loop.QuarantinedSlots(), loop.FreeSlots(), loop.BudgetPeakBytes())
	}
	fake.mu.Lock()
	if len(fake.heartbeats) < 2 {
		fake.mu.Unlock()
		t.Fatalf("expected active quarantine heartbeat and retired heartbeat, got %d", len(fake.heartbeats))
	}
	activeHB := fake.heartbeats[len(fake.heartbeats)-2]
	lastHB := fake.heartbeats[len(fake.heartbeats)-1]
	fake.mu.Unlock()
	if int(activeHB["freeSlots"].(float64)) != 1 || int(activeHB["totalSlots"].(float64)) != 2 {
		t.Fatalf("active quarantine heartbeat must advertise 1 free of 2 slots, got free=%v total=%v",
			activeHB["freeSlots"], activeHB["totalSlots"])
	}
	if int(lastHB["freeSlots"].(float64)) != 0 || int(lastHB["totalSlots"].(float64)) != 2 {
		t.Fatalf("retired heartbeat on shutdown must advertise 0 free of 2 slots, got free=%v total=%v",
			lastHB["freeSlots"], lastHB["totalSlots"])
	}
}
