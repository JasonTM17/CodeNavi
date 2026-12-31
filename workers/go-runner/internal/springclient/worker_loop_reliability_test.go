package springclient

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/runner"
)

// A31: one transient renew 5xx must not abandon a healthy attempt. The loop
// keeps the lease and still delivers the learner verdict.
func TestWorkerLoopRetriesTransientRenewFailures(t *testing.T) {
	fake := newFakeSpringServer("tok")
	defer fake.srv.Close()
	fake.queue = []ClaimedTask{
		{TaskID: "t-renew", Generation: 1, Attempt: 1, LeaseHash: "lh-renew", JobPayload: map[string]any{"revisionId": "rev-1"}},
	}
	fake.renewFailFirst.Store(2)
	client, err := NewClient(Config{
		BaseURL: fake.srv.URL, Token: "tok", WorkerID: "w-renew", CapabilityKey: "stdin_stdout:python",
		TotalSlots: 1, PollInterval: 5 * time.Millisecond, RenewInterval: 20 * time.Millisecond,
		TaskDeadline: 5 * time.Second, CleanupTimeout: time.Second,
		ReportInfraSEOnTimeout: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
		time.Sleep(160 * time.Millisecond)
		if ctx.Err() != nil {
			return ResultPayload{}, ctx.Err()
		}
		return ResultPayload{Verdict: "AC", PublicResult: map[string]any{"reasonCode": "ALL_TESTS_MATCH"}}, nil
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- loop.Run(ctx) }()

	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		fake.mu.Lock()
		n := len(fake.results)
		fake.mu.Unlock()
		if n >= 1 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	if runErr := <-done; runErr != nil {
		t.Fatalf("WorkerLoop.Run error: %v", runErr)
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.results) != 1 {
		t.Fatalf("expected exactly one delivered result, got %d (%+v)", len(fake.results), fake.results)
	}
	if got := fake.results[0]; got.Verdict != "AC" || got.InfraErrorCode != "" {
		t.Fatalf("a transient renew failure must not touch the verdict, got %+v", got)
	}
	if n := fake.renewCount.Load(); n < 3 {
		t.Fatalf("expected the loop to retry after 2 transient renew failures, saw %d renew calls", n)
	}
}

// A31: a cleanup the executor could not confirm must permanently quarantine the
// slot, report an infra CLEANUP_FAILED, and never deliver the executor's result.
func TestWorkerLoopQuarantinesAnUnconfirmedSandboxCleanup(t *testing.T) {
	fake := newFakeSpringServer("tok")
	defer fake.srv.Close()
	fake.queue = []ClaimedTask{
		{TaskID: "t-dirty", Generation: 1, Attempt: 1, LeaseHash: "lh-dirty", JobPayload: map[string]any{"revisionId": "rev-dirty"}},
	}
	client, err := NewClient(Config{
		BaseURL: fake.srv.URL, Token: "tok", WorkerID: "w-dirty", CapabilityKey: "stdin_stdout:python",
		TotalSlots: 2, PollInterval: 5 * time.Millisecond, RenewInterval: time.Second,
		TaskDeadline: 5 * time.Second, CleanupTimeout: time.Second,
		ReportInfraSEOnTimeout: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
		return ResultPayload{Verdict: "AC"}, fmt.Errorf("workspace rm: %w", ErrSandboxCleanupUnconfirmed)
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- loop.Run(ctx) }()

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		fake.mu.Lock()
		n := len(fake.results)
		fake.mu.Unlock()
		if n >= 1 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	if runErr := <-done; runErr != nil {
		t.Fatalf("WorkerLoop.Run error: %v", runErr)
	}
	if loop.QuarantinedSlots() != 1 {
		t.Fatalf("expected the dirty slot to be quarantined, got %d", loop.QuarantinedSlots())
	}
	if loop.BudgetUsedBytes() != 0 {
		t.Fatalf("quarantine must release the RAM reservation, got %d", loop.BudgetUsedBytes())
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.results) != 1 {
		t.Fatalf("expected exactly one infra result, got %d (%+v)", len(fake.results), fake.results)
	}
	delivered := fake.results[0]
	if delivered.Verdict != "SE" || delivered.InfraErrorCode != "CLEANUP_FAILED" {
		t.Fatalf("expected SE CLEANUP_FAILED, got %+v", delivered)
	}
	if _, ok := delivered.PublicResult["reasonCode"]; !ok {
		t.Fatalf("infra SE must carry a public reasonCode, got %+v", delivered)
	}
}

// A31: every local slot quarantined is a terminal condition for this process;
// the loop must exit with ErrAllSlotsQuarantined instead of blocking forever
// waiting for capacity that can never return.
func TestWorkerLoopExitsWhenAllSlotsAreQuarantined(t *testing.T) {
	fake := newFakeSpringServer("tok")
	defer fake.srv.Close()
	fake.queue = []ClaimedTask{
		{TaskID: "t-dirty-1", Generation: 1, Attempt: 1, LeaseHash: "lh-1", JobPayload: map[string]any{"revisionId": "rev-1"}},
	}
	client, err := NewClient(Config{
		BaseURL: fake.srv.URL, Token: "tok", WorkerID: "w-all-q", CapabilityKey: "stdin_stdout:python",
		TotalSlots: 1, PollInterval: 5 * time.Millisecond, RenewInterval: time.Second,
		TaskDeadline: 5 * time.Second, CleanupTimeout: time.Second,
		ReportInfraSEOnTimeout: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
		return ResultPayload{}, fmt.Errorf("workspace rm: %w", ErrSandboxCleanupUnconfirmed)
	})
	runCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	runErr := loop.Run(runCtx)
	if !errors.Is(runErr, runner.ErrAllSlotsQuarantined) {
		t.Fatalf("expected the loop to exit with runner.ErrAllSlotsQuarantined, got %v", runErr)
	}
	if loop.QuarantinedSlots() != 1 {
		t.Fatalf("expected the single slot quarantined, got %d", loop.QuarantinedSlots())
	}
}
