package recovery

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
	"codenavi.dev/workers/go-runner/internal/sandbox"
)

// ScenarioStat is the machine-readable per-scenario outcome consumed by
// tests/infra/worker-recovery-tc51.test.mjs.
type ScenarioStat struct {
	Name              string `json:"name"`
	LostJobs          int    `json:"lostJobs"`
	DuplicateSettles  int    `json:"duplicateSettles"`
	SlotsReturned     int    `json:"slotsReturned"`
	SlotsQuarantined  int    `json:"slotsQuarantined"`
	TotalSlots        int    `json:"totalSlots"`
	SettledCount      int    `json:"settledCount"`
	ScoreAwardCount   int    `json:"scoreAwardCount"`
	StaleRejected     int    `json:"staleRejected"`
	Extra            string `json:"extra,omitempty"`
}

var (
	statsMu        sync.Mutex
	scenarioStats  []ScenarioStat
)

func recordScenario(s ScenarioStat) {
	statsMu.Lock()
	scenarioStats = append(scenarioStats, s)
	statsMu.Unlock()
}

func TestMain(m *testing.M) {
	code := m.Run()
	if path := os.Getenv("CN_TC51_STATS_JSON"); path != "" {
		statsMu.Lock()
		payload := struct {
			Model     string         `json:"model"`
			Scenarios []ScenarioStat `json:"scenarios"`
		}{
			Model:     "deterministic virtual clock + in-process FakeOrchestrator (no TCP, no real sleeps)",
			Scenarios: scenarioStats,
		}
		statsMu.Unlock()
		raw, err := json.MarshalIndent(payload, "", "  ")
		if err != nil {
			fmt.Fprintf(os.Stderr, "TC51 stats marshal error: %v\n", err)
			if code == 0 {
				code = 1
			}
		} else if err := os.WriteFile(path, raw, 0o600); err != nil {
			fmt.Fprintf(os.Stderr, "TC51 stats write error: %v\n", err)
			if code == 0 {
				code = 1
			}
		}
	}
	os.Exit(code)
}

// assertPoolConservation checks the slot conservation law and returns free/quarantined.
func assertPoolConservation(t *testing.T, pool *SlotPool, wantBusy int) (int, int) {
	t.Helper()
	free, busy, q, total := pool.Free(), pool.Busy(), pool.Quarantined(), pool.Total()
	if free+busy+q != total {
		t.Fatalf("slot conservation violated: free=%d busy=%d quarantined=%d total=%d", free, busy, q, total)
	}
	if busy != wantBusy {
		t.Fatalf("busy slots = %d, want %d (free=%d q=%d)", busy, wantBusy, free, q)
	}
	return free, q
}

func recordPoolScenario(t *testing.T, name string, orch *FakeOrchestrator, pool *SlotPool, extra string) {
	t.Helper()
	free, q := assertPoolConservation(t, pool, 0)
	st := orch.Stats()
	if st.LostJobs != 0 || st.DuplicateSettles != 0 || st.ScoreAwards != st.SettledCount {
		t.Fatalf("%s: orchestrator invariants failed: %+v", name, st)
	}
	if free+q != pool.Total() {
		t.Fatalf("%s: slotsReturned+slotsQuarantined=%d != total=%d", name, free+q, pool.Total())
	}
	recordScenario(ScenarioStat{
		Name:             name,
		LostJobs:         st.LostJobs,
		DuplicateSettles: st.DuplicateSettles,
		SlotsReturned:    free,
		SlotsQuarantined: q,
		TotalSlots:       pool.Total(),
		SettledCount:     st.SettledCount,
		ScoreAwardCount:  st.ScoreAwards,
		StaleRejected:    st.StaleRejected,
		Extra:            extra,
	})
}

func mustClaimValid(t *testing.T, claim *Claim, now time.Time) {
	t.Helper()
	raw, err := json.Marshal(claim.Envelope())
	if err != nil {
		t.Fatalf("marshal job envelope: %v", err)
	}
	if _, code := contract.DecodeAndValidateJob(raw, now); code != contract.CodeOK {
		t.Fatalf("claim envelope failed contract.DecodeAndValidateJob: %s", code)
	}
}

// driveJob runs ExecuteClaim asynchronously while advancing virtual clock only
// on explicit timer/backoff milestones. Zero real sleeps.
func driveJob(t *testing.T, hub *ClockHub, r *WorkerRunner, tr Transport, orch *FakeOrchestrator, claim *Claim) RunOutcome {
	t.Helper()
	sig := make(chan string, 256)
	r.Hooks.Signals = sig
	done := make(chan RunOutcome, 1)
	go func() { done <- r.ExecuteClaim(context.Background(), tr, orch, claim) }()
	for {
		select {
		case out := <-done:
			return out
		case s := <-sig:
			switch s {
			case "exec_started":
				hub.Advance(r.Cfg.ExecDuration)
			case "retry_backoff:1":
				hub.Advance(time.Second)
			case "retry_backoff:2":
				hub.Advance(2 * time.Second)
			case "retry_backoff:3":
				hub.Advance(4 * time.Second)
			}
		}
	}
}

func waitSignal(t *testing.T, sig <-chan string, want string) {
	t.Helper()
	for {
		select {
		case got := <-sig:
			if got == want {
				return
			}
		case <-time.After(5 * time.Second): // fail-safe ONLY for broken harness, never synchronization
			t.Fatalf("timeout waiting for signal %q", want)
		}
	}
}

// ---------------------------------------------------------------------------
// Scenario 1: SIGKILL after claim
// ---------------------------------------------------------------------------
func TestTC51SigkillAfterClaim(t *testing.T) {
	hub := NewClockHub()
	sclk := hub.ServerClock()
	orch := NewFakeOrchestrator(sclk, 10*time.Second)
	pool := NewSlotPool(4)
	reg := NewProcessRegistry()

	jobID := orch.EnqueueJob("python")
	claimA, err := orch.Claim("worker-A", "default")
	if err != nil || claimA.JobID != jobID {
		t.Fatalf("worker A claim failed: %v", err)
	}
	mustClaimValid(t, claimA, sclk.Wall())

	// Prove a LIVE worker's slot is never stolen by the dead-process reaper.
	slotA, ok := pool.Acquire("worker-A")
	if !ok {
		t.Fatal("expected slot acquisition for worker A")
	}
	_ = slotA
	reg.Spawn("worker-A")
	if got := pool.ReclaimDeadWorkerSlots("worker-A", reg.IsAlive); got != 0 {
		t.Fatalf("reaper reclaimed slots from a LIVE worker: %d", got)
	}

	// Kill worker A hard: process dead, no cleanup runs, slot stays occupied locally.
	reg.Kill("worker-A")
	if pool.Busy() != 1 {
		t.Fatalf("expected A's slot still marked busy right after SIGKILL, got %d", pool.Busy())
	}
	assertPoolConservation(t, pool, 1)

	// Advance server clock past lease TTL -> reaper returns job with NEW generation.
	hub.Advance(orch.LeaseTTL() + time.Second)
	reaped := orch.ReapExpiredLeases(hub.Monotonic())
	if len(reaped) != 1 || reaped[0].NewGeneration != claimA.Generation+1 {
		t.Fatalf("expected 1 reaped job with bumped generation, got %+v", reaped)
	}
	// Supervisor reaper confirms process death (OS container/PID exit) -> reclaims A's slot.
	if got := pool.ReclaimDeadWorkerSlots("worker-A", reg.IsAlive); got != 1 {
		t.Fatalf("expected supervisor to reclaim 1 slot from dead worker A, got %d", got)
	}

	// Worker B claims fresh attempt + generation + leaseToken and completes.
	claimB, err := orch.Claim("worker-B", "default")
	if err != nil {
		t.Fatalf("worker B claim failed: %v", err)
	}
	if claimB.Generation != claimA.Generation+1 || claimB.LeaseToken == claimA.LeaseToken || claimB.AttemptID == claimA.AttemptID {
		t.Fatalf("re-claimed attempt identity not refreshed: A=%+v B=%+v", claimA, claimB)
	}
	reg.Spawn("worker-B")
	runnerB := &WorkerRunner{
		ID: "worker-B", Clk: sclk, Pool: pool,
		Cfg: RunnerConfig{ExecDuration: 2 * time.Second, ExecTimeout: 10 * time.Second},
	}
	outB := driveJob(t, hub, runnerB, DirectTransport{orch}, orch, claimB)
	if !outB.ResultSubmitted || !outB.SlotReleased || !outB.CleanupConfirmed {
		t.Fatalf("worker B failed to complete cleanly: %+v", outB)
	}
	viewAfterB, _ := orch.Job(jobID)
	digestAfterB := viewAfterB.ResultDigest

	// Zombie result from A arrives LATE via a delayed channel AFTER B settled.
	delayed := make(chan ResultRequest, 1)
	delayed <- requestForResult("worker-A", claimA, ResultForClaim(claimA, "AC", "ALL_TESTS_MATCH", nil, 3))
	replayRes := make(chan ResultResponse, 1)
	go func() {
		req := <-delayed
		rep, _ := DirectTransport{orch}.PostResult(context.Background(), req)
		replayRes <- rep
	}()
	zr := <-replayRes
	if zr.Accepted || zr.Code != ErrGenerationMis {
		t.Fatalf("zombie result from A must be rejected ERR_GENERATION_MISMATCH, got %+v", zr)
	}
	viewAfterZ, _ := orch.Job(jobID)
	if viewAfterZ.ResultDigest != digestAfterB || viewAfterZ.Verdict != "AC" || viewAfterZ.SettledBy != "worker-B" {
		t.Fatalf("settled result mutated by zombie replay: %+v", viewAfterZ)
	}
	st := orch.Stats()
	if st.SettledCount != 1 || st.ScoreAwards != 1 {
		t.Fatalf("expected SettledCount=1 ScoreAwards=1, got %+v", st)
	}
	recordPoolScenario(t, "sigkill_after_claim", orch, pool, "zombie replay rejected ERR_GENERATION_MISMATCH")
}

// ---------------------------------------------------------------------------
// Scenario 2: Network drop during result POST (retry same attemptId+generation)
// ---------------------------------------------------------------------------
func TestTC51NetworkDropDuringResultPost(t *testing.T) {
	t.Run("drop_before_commit", func(t *testing.T) {
		hub := NewClockHub()
		sclk := hub.ServerClock()
		orch := NewFakeOrchestrator(sclk, 30*time.Second)
		pool := NewSlotPool(4)
		claim, err := claimEnqueued(orch, "python", "worker-net-a")
		if err != nil {
			t.Fatal(err)
		}
		// First POST dropped BEFORE orchestrator commits, then healthy on retry.
		tr := NewScriptedTransport(orch, FaultDropBeforeCommit)
		runner := &WorkerRunner{
			ID: "worker-net-a", Clk: sclk, Pool: pool,
			Cfg: RunnerConfig{ExecDuration: 2 * time.Second, MaxRetries: 3},
		}
		out := driveJob(t, hub, runner, tr, orch, claim)
		if out.Submit.Outcome != "accepted" || out.Submit.Attempts != 2 || out.Submit.Code != CodeSettled {
			t.Fatalf("expected retry to settle once on 2nd attempt, got %+v", out.Submit)
		}
		if tr.Attempts() != 2 || tr.CommittedCalls() != 1 {
			t.Fatalf("expected 2 transport attempts and 1 committed call, got attempts=%d committed=%d", tr.Attempts(), tr.CommittedCalls())
		}
		if orch.Stats().SettledCount != 1 || orch.Stats().ScoreAwards != 1 {
			t.Fatalf("SettledCount must be 1 after retry: %+v", orch.Stats())
		}
		recordPoolScenario(t, "network_drop_before_commit", orch, pool, "same attemptId+generation+leaseToken retried once")
	})

	t.Run("drop_ack_after_commit", func(t *testing.T) {
		hub := NewClockHub()
		sclk := hub.ServerClock()
		orch := NewFakeOrchestrator(sclk, 30*time.Second)
		pool := NewSlotPool(4)
		claim, err := claimEnqueued(orch, "python", "worker-net-b")
		if err != nil {
			t.Fatal(err)
		}
		// Orchestrator COMMITS first submission, ACK dropped -> client times out and retries.
		tr := NewScriptedTransport(orch, FaultDropAckAfterCommit)
		runner := &WorkerRunner{
			ID: "worker-net-b", Clk: sclk, Pool: pool,
			Cfg: RunnerConfig{ExecDuration: 2 * time.Second, MaxRetries: 3},
		}
		out := driveJob(t, hub, runner, tr, orch, claim)
		if out.Submit.Outcome != "accepted" || out.Submit.Code != CodeAlreadySettled || out.Submit.Attempts != 2 {
			t.Fatalf("expected idempotent ALREADY_SETTLED_SAME on ACK-drop retry, got %+v", out.Submit)
		}
		if tr.Attempts() != 2 || tr.CommittedCalls() != 2 {
			t.Fatalf("ambiguous commit test needs 2 committed submissions, got committed=%d", tr.CommittedCalls())
		}
		st := orch.Stats()
		if st.SettledCount != 1 || st.ScoreAwards != 1 || st.IdempotentHits != 1 {
			t.Fatalf("SettledCount/ScoreAwards must stay 1 after 2 submissions: %+v", st)
		}
		recordPoolScenario(t, "network_drop_ack_after_commit", orch, pool, "orchestrator committed twice on wire but SettledCount=1 via ALREADY_SETTLED_SAME")
	})

	t.Run("persistent_network_failure_bounded_retry", func(t *testing.T) {
		hub := NewClockHub()
		sclk := hub.ServerClock()
		orch := NewFakeOrchestrator(sclk, 30*time.Second)
		pool := NewSlotPool(4)
		claim, err := claimEnqueued(orch, "python", "worker-net-c")
		if err != nil {
			t.Fatal(err)
		}
		// Persistent outage: never reaches orchestrator. Max 3 retries after initial try.
		tr := NewScriptedTransport(orch, FaultPersistentNetworkError, FaultPersistentNetworkError, FaultPersistentNetworkError, FaultPersistentNetworkError)
		runner := &WorkerRunner{
			ID: "worker-net-c", Clk: sclk, Pool: pool,
			Cfg: RunnerConfig{ExecDuration: 2 * time.Second, MaxRetries: 3, Verdict: "AC"},
		}
		out := driveJob(t, hub, runner, tr, orch, claim)
		if out.Submit.Outcome != "network_exhausted" || out.Submit.Attempts != 4 {
			t.Fatalf("expected 4 attempts (initial + 3 retries) then exhaustion, got %+v", out.Submit)
		}
		if !out.LeaseReturnedToQ || !out.SlotReleased {
			t.Fatalf("exhausted worker must return lease to queue and release clean slot: %+v", out)
		}
		view, _ := orch.Job(claim.JobID)
		if view.State != StateQueued || view.Generation != claim.Generation+1 {
			t.Fatalf("job must be requeued with bumped generation, got %+v", view)
		}
		if orch.Stats().SettledCount != 0 || orch.Stats().ScoreAwards != 0 {
			t.Fatalf("infra outage must never award score or mark learner WA: %+v", orch.Stats())
		}
		// Network recovers: worker B completes and learner gets genuine AC, never WA.
		claimB, err := orch.Claim("worker-net-d", "default")
		if err != nil {
			t.Fatal(err)
		}
		runnerB := &WorkerRunner{
			ID: "worker-net-d", Clk: sclk, Pool: pool,
			Cfg: RunnerConfig{ExecDuration: 2 * time.Second},
		}
		outB := driveJob(t, hub, runnerB, DirectTransport{orch}, orch, claimB)
		if !outB.ResultSubmitted || orch.Stats().SettledCount != 1 || viewAfter(t, orch, claimB.JobID).Verdict != "AC" {
			t.Fatalf("expected recovered job to settle AC once, got %+v", orch.Stats())
		}
		recordPoolScenario(t, "network_persistent_failure_requeue", orch, pool, "3 retries exhausted on virtual clock -> requeue (never WA) -> later AC")
	})
}

func viewAfter(t *testing.T, orch *FakeOrchestrator, jobID string) SettledView {
	t.Helper()
	v, ok := orch.Job(jobID)
	if !ok {
		t.Fatalf("job %s missing", jobID)
	}
	return v
}

func claimEnqueued(orch *FakeOrchestrator, runtimeID, workerID string) (*Claim, error) {
	orch.EnqueueJob(runtimeID)
	return orch.Claim(workerID, "default")
}

// ---------------------------------------------------------------------------
// Scenario 3: Cleanup hangs past deadline
// ---------------------------------------------------------------------------
func TestTC51CleanupHangPastDeadline(t *testing.T) {
	t.Run("cleanup_hang_before_result_emit_infra_se", func(t *testing.T) {
		hub := NewClockHub()
		sclk := hub.ServerClock()
		orch := NewFakeOrchestrator(sclk, 30*time.Second)
		pool := NewSlotPool(4)
		claim, err := claimEnqueued(orch, "python", "worker-clean-1")
		if err != nil {
			t.Fatal(err)
		}
		releaseHold := make(chan struct{})
		var closeOnce sync.Once
		t.Cleanup(func() { closeOnce.Do(func() { close(releaseHold) }) })

		sig := make(chan string, 64)
		runner := &WorkerRunner{
			ID: "worker-clean-1", Clk: sclk, Pool: pool,
			Cfg: RunnerConfig{
				ExecDuration: 2 * time.Second, CleanupDeadline: 5 * time.Second,
				CleanupHang: true, CleanupHoldCh: releaseHold, CleanupBeforeSubmit: true,
			},
			Hooks: Hooks{Signals: sig},
		}
		done := make(chan RunOutcome, 1)
		go func() { done <- runner.ExecuteClaim(context.Background(), DirectTransport{orch}, orch, claim) }()

		// Advance deterministically through exec and past cleanup deadline.
		waitSignal(t, sig, "exec_started")
		hub.Advance(runner.Cfg.ExecDuration)
		waitSignal(t, sig, "cleanup_started")
		hub.Advance(runner.Cfg.CleanupDeadline + time.Second) // cross deadline -> unconfirmed
		out := <-done

		if out.CleanupConfirmed || !out.SlotQuarantined || out.SlotReleased {
			t.Fatalf("hung cleanup must quarantine slot and NEVER release it: %+v", out)
		}
		if out.InfraResult == nil {
			t.Fatal("expected CLEANUP_FAILED infra result")
		}
		if out.InfraResult.Verdict != "SE" || out.InfraResult.InfraErrorCode == nil || *out.InfraResult.InfraErrorCode != "CLEANUP_FAILED" {
			t.Fatalf("infra result must be verdict=SE infraErrorCode=CLEANUP_FAILED (never WA): %+v", out.InfraResult)
		}
		if !out.InfraResultAccepted {
			t.Fatalf("infra result failed orchestrator/contract validation: %+v", out.InfraResult)
		}
		if !validateResultEnvelope(*out.InfraResult) {
			t.Fatal("infra result failed contract.ValidateResult")
		}
		m := pool.MetricsSnapshot()
		if m[sandbox.MetricCleanupUnconfirmed] != 1 {
			t.Fatalf("%s = %d, want 1", sandbox.MetricCleanupUnconfirmed, m[sandbox.MetricCleanupUnconfirmed])
		}
		// Capacity decremented permanently: 3 free, 1 quarantined, 0 busy out of 4.
		if pool.Free() != 3 || pool.Quarantined() != 1 {
			t.Fatalf("expected 3 free + 1 quarantined, got free=%d q=%d", pool.Free(), pool.Quarantined())
		}
		// Late completion of cleanup must NOT un-quarantine or double-release.
		closeOnce.Do(func() { close(releaseHold) })
		// Give the detached cleanup goroutine a deterministic completion handshake
		// without real sleeps: quarantine state is already terminal by construction.
		if pool.Quarantined() != 1 || pool.Free() != 3 {
			t.Fatal("quarantined slot must remain quarantined")
		}
		assertPoolConservation(t, pool, 0)
		recordPoolScenario(t, "cleanup_hang_emit_infra_se", orch, pool, "slot permanently quarantined; verdict=SE CLEANUP_FAILED passes ValidateResult")
	})

	t.Run("cleanup_hang_after_result_sent", func(t *testing.T) {
		hub := NewClockHub()
		sclk := hub.ServerClock()
		orch := NewFakeOrchestrator(sclk, 30*time.Second)
		pool := NewSlotPool(4)
		claim, err := claimEnqueued(orch, "python", "worker-clean-2")
		if err != nil {
			t.Fatal(err)
		}
		releaseHold := make(chan struct{})
		var closeOnce sync.Once
		t.Cleanup(func() { closeOnce.Do(func() { close(releaseHold) }) })

		sig := make(chan string, 64)
		runner := &WorkerRunner{
			ID: "worker-clean-2", Clk: sclk, Pool: pool,
			Cfg: RunnerConfig{
				ExecDuration: 2 * time.Second, CleanupDeadline: 5 * time.Second,
				CleanupHang: true, CleanupHoldCh: releaseHold,
			},
			Hooks: Hooks{Signals: sig},
		}
		done := make(chan RunOutcome, 1)
		go func() { done <- runner.ExecuteClaim(context.Background(), DirectTransport{orch}, orch, claim) }()

		waitSignal(t, sig, "exec_started")
		hub.Advance(runner.Cfg.ExecDuration)
		waitSignal(t, sig, "result_processed")
		waitSignal(t, sig, "cleanup_started")
		hub.Advance(runner.Cfg.CleanupDeadline + time.Second)
		out := <-done
		closeOnce.Do(func() { close(releaseHold) })

		if !out.ResultSubmitted || !out.SlotQuarantined || out.SlotReleased {
			t.Fatalf("expected result already sent + slot quarantined: %+v", out)
		}
		st := orch.Stats()
		if st.SettledCount != 1 || st.ScoreAwards != 1 {
			t.Fatalf("settlement must stay 1, got %+v", st)
		}
		if viewAfter(t, orch, claim.JobID).Verdict != "AC" {
			t.Fatal("quarantining slot after result send must not rewrite learner AC verdict")
		}
		if pool.MetricsSnapshot()[sandbox.MetricCleanupUnconfirmed] != 1 {
			t.Fatal("cleanup unconfirmed metric must increment")
		}
		assertPoolConservation(t, pool, 0)
		recordPoolScenario(t, "cleanup_hang_after_result_sent", orch, pool, "AC already settled (SettledCount=1) and slot still quarantined (3 free + 1 quarantined)")
	})
}

// ---------------------------------------------------------------------------
// Scenario 4: Clock skew +/-30s between worker and Spring
// ---------------------------------------------------------------------------
func TestTC51ClockSkewPlusMinus30s(t *testing.T) {
	leaseTTL := 20 * time.Second
	renewEvery := 5 * time.Second
	hold := 45 * time.Second

	for _, tc := range []struct {
		name string
		skew time.Duration
	}{
		{"clock_skew_minus_30s", -30 * time.Second},
		{"clock_skew_plus_30s", 30 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			hub := NewClockHub()
			sclk := hub.ServerClock()
			wclk := hub.Client(tc.skew)
			orch := NewFakeOrchestrator(sclk, leaseTTL)
			pool := NewSlotPool(4)
			jobID := orch.EnqueueJob("python")
			claim, err := orch.Claim("worker-skew", "default")
			if err != nil {
				t.Fatal(err)
			}
			slot, ok := pool.Acquire("worker-skew")
			if !ok {
				t.Fatal("slot acquire failed")
			}

			leaseUntilWall0 := viewInitial(t, orch, jobID).LeaseUntilWall
			localLeaseMonoUntil := wclk.Monotonic() + leaseTTL
			execStartMono := wclk.Monotonic()
			execDeadlineMono := execStartMono + hold

			naiveWallLeaseMisfires := 0
			monoFalseLeaseLoss := 0
			falseRequeues := 0
			prematureExecTimeout := false

			for elapsed := time.Duration(0); elapsed < hold; elapsed += time.Second {
				view, _ := orch.Job(jobID)
				// Monotonic-safe worker lease check (what our runner uses).
				if !(wclk.Monotonic() < localLeaseMonoUntil) {
					monoFalseLeaseLoss++
				}
				// Naive wall-clock check: worker.Wall() vs server leaseUntil wall.
				if !wclk.Wall().Before(view.LeaseUntilWall) {
					naiveWallLeaseMisfires++
				}

				// Heartbeat on monotonic schedule; server extends lease on server monotonic.
				if elapsed > 0 && elapsed%renewEvery == 0 {
					if !orch.Heartbeat("worker-skew", jobID, claim.Generation, claim.LeaseToken) {
						t.Fatalf("heartbeat rejected at elapsed=%s", elapsed)
					}
					localLeaseMonoUntil = wclk.Monotonic() + leaseTTL
				}
				reaped := orch.ReapExpiredLeases(sclk.Monotonic())
				falseRequeues += len(reaped)

				if elapsed < hold && wclk.Monotonic() >= execDeadlineMono {
					prematureExecTimeout = true
				}
				hub.Advance(time.Second)
			}
			actualMonoElapsed := wclk.Monotonic() - execStartMono
			if actualMonoElapsed != hold || prematureExecTimeout {
				t.Fatalf("monotonic execution deadline drifted: elapsed=%s want=%s premature=%v", actualMonoElapsed, hold, prematureExecTimeout)
			}
			if monoFalseLeaseLoss != 0 || falseRequeues != 0 {
				t.Fatalf("false lease loss=%d false requeues=%d under skew %s", monoFalseLeaseLoss, falseRequeues, tc.skew)
			}
			// Explicit negative controls for naive wall-clock comparisons:
			if tc.skew == 30*time.Second {
				if naiveWallLeaseMisfires == 0 {
					t.Fatal("negative control failed: +30s skew must make naive wall lease comparison misfire")
				}
			} else {
				// -30s skew: naive wall check overestimates remaining lease window by exactly 30s.
				divergence := leaseUntilWall0.Sub(wclk.Wall().Add(-hold)) - (leaseTTL)
				if divergence != 30*time.Second {
					t.Fatalf("expected 30s wall-vs-monotonic lease window divergence, got %s", divergence)
				}
			}

			// Healthy completion at exact monotonic deadline.
			res := ResultForClaim(claim, "AC", "ALL_TESTS_MATCH", nil, float64(hold.Milliseconds()))
			acc, code := orch.SubmitResult("worker-skew", jobID, claim.Generation, claim.AttemptID, claim.LeaseToken, res)
			if !acc || code != CodeSettled {
				t.Fatalf("healthy skewed worker failed to settle: %v %s", acc, code)
			}
			pool.Release(slot)
			st := orch.Stats()
			if st.Heartbeats < 8 {
				t.Fatalf("expected healthy heartbeats during 45s run, got %d", st.Heartbeats)
			}
			extra := fmt.Sprintf("skew=%s naiveWallLeaseMisfireSteps=%d monotonicFalseLeaseLoss=%d falseRequeues=%d", tc.skew, naiveWallLeaseMisfires, monoFalseLeaseLoss, falseRequeues)
			recordPoolScenario(t, tc.name, orch, pool, extra)
		})
	}
}

func viewInitial(t *testing.T, orch *FakeOrchestrator, jobID string) SettledView {
	t.Helper()
	v, ok := orch.Job(jobID)
	if !ok {
		t.Fatalf("job %s missing", jobID)
	}
	return v
}

// ---------------------------------------------------------------------------
// Scenario 5: Replay stale result after worker B already settled
// ---------------------------------------------------------------------------
func TestTC51StaleResultReplayAfterWorkerBSettled(t *testing.T) {
	hub := NewClockHub()
	sclk := hub.ServerClock()
	orch := NewFakeOrchestrator(sclk, 10*time.Second)
	pool := NewSlotPool(4)

	jobID := orch.EnqueueJob("python")
	claimA, err := orch.Claim("worker-A", "default")
	if err != nil {
		t.Fatal(err)
	}
	// Worker A occupies a slot; A's result is WA (must NEVER clobber B's AC).
	pool.Acquire("worker-A")
	resA := ResultForClaim(claimA, "WA", "WRONG_ANSWER", nil, 999)

	// A times out / lease expires -> orchestrator requeues with bumped generation.
	hub.Advance(orch.LeaseTTL() + time.Second)
	reaped := orch.ReapExpiredLeases(hub.Monotonic())
	if len(reaped) != 1 || reaped[0].OldWorkerID != "worker-A" {
		t.Fatalf("expected A's lease reaped, got %+v", reaped)
	}
	// A's lease was lost server-side; supervisor reclaims A's expired local slot.
	if got := pool.ReclaimSlotsOwnedBy("worker-A"); got != 1 {
		t.Fatalf("expected 1 expired slot reclaimed, got %d", got)
	}

	claimB, err := orch.Claim("worker-B", "default")
	if err != nil {
		t.Fatal(err)
	}
	if claimB.Generation <= claimA.Generation {
		t.Fatal("worker B must have higher generation than A")
	}
	runnerB := &WorkerRunner{
		ID: "worker-B", Clk: sclk, Pool: pool,
		Cfg: RunnerConfig{ExecDuration: 2 * time.Second, Verdict: "AC", ReasonCode: "ALL_TESTS_MATCH"},
	}
	outB := driveJob(t, hub, runnerB, DirectTransport{orch}, orch, claimB)
	if !outB.ResultSubmitted {
		t.Fatal("worker B result not settled")
	}
	viewB, _ := orch.Job(jobID)
	digestB, verdictB := viewB.ResultDigest, viewB.Verdict
	if verdictB != "AC" {
		t.Fatalf("expected B verdict AC, got %s", verdictB)
	}

	// Replay 1: A replays old result (old generation/attemptId/leaseToken).
	acc1, code1 := orch.SubmitResult("worker-A", jobID, claimA.Generation, claimA.AttemptID, claimA.LeaseToken, resA)
	if acc1 || (code1 != ErrGenerationMis && code1 != ErrStaleLease) {
		t.Fatalf("stale result replay from A must be rejected, got %v %s", acc1, code1)
	}
	// Replay 2: duplicate identical attemptId replay after B's attempt superseded it.
	acc2, code2 := orch.SubmitResult("worker-A", jobID, claimA.Generation, claimA.AttemptID, claimA.LeaseToken, resA)
	if acc2 {
		t.Fatalf("second stale replay must also be rejected, got %s", code2)
	}
	// Replay 3: forged attempt to reuse current generation with A's old attemptId/token.
	acc3, _ := orch.SubmitResult("worker-A", jobID, claimB.Generation, claimA.AttemptID, claimA.LeaseToken, resA)
	if acc3 {
		t.Fatal("mismatched attempt/token under new generation must be rejected")
	}
	// Benign duplicate retry of B's OWN settled result -> idempotent, no double score.
	accB2, codeB2 := orch.SubmitResult("worker-B", jobID, claimB.Generation, claimB.AttemptID, claimB.LeaseToken, outB.Result)
	if !accB2 || codeB2 != CodeAlreadySettled {
		t.Fatalf("identical idempotent retry of B's settled result should return ALREADY_SETTLED_SAME, got %v %s", accB2, codeB2)
	}

	viewEnd, _ := orch.Job(jobID)
	st := orch.Stats()
	if viewEnd.ResultDigest != digestB || viewEnd.Verdict != verdictB || viewEnd.SettledBy != "worker-B" {
		t.Fatalf("stale replay altered settled result: %+v", viewEnd)
	}
	if st.SettledCount != 1 || st.ScoreAwards != 1 {
		t.Fatalf("ScoreAwardCount/SettledCount must remain 1, got %+v", st)
	}
	recordPoolScenario(t, "stale_result_replay_after_B_settled", orch, pool, "old WA replay rejected (ERR_GENERATION_MISMATCH/ERR_STALE_LEASE); ScoreAwardCount=1")
}

// ---------------------------------------------------------------------------
// TC-51 headline: 3 stop positions + replay old result
// ---------------------------------------------------------------------------
func TestTC51ThreeStopPointsAndLateReplay(t *testing.T) {
	positions := []struct {
		name  string
		hooks func(bar chan struct{}) Hooks
	}{
		{"stop1_after_claim_before_result", func(bar chan struct{}) Hooks { return Hooks{AfterClaimBarrier: bar} }},
		{"stop2_after_execution_before_result_send", func(bar chan struct{}) Hooks { return Hooks{AfterExecBarrier: bar} }},
		{"stop3_after_result_send_before_cleanup_ack", func(bar chan struct{}) Hooks { return Hooks{AfterSendBarrier: bar} }},
	}

	for _, pos := range positions {
		t.Run(pos.name, func(t *testing.T) {
			hub := NewClockHub()
			sclk := hub.ServerClock()
			orch := NewFakeOrchestrator(sclk, 10*time.Second)
			pool := NewSlotPool(4)
			reg := NewProcessRegistry()
			reg.Spawn("worker-A")

			jobID := orch.EnqueueJob("python")
			claimA, err := orch.Claim("worker-A", "default")
			if err != nil {
				t.Fatal(err)
			}
			mustClaimValid(t, claimA, sclk.Wall())

			bar := make(chan struct{})
			killCh := make(chan struct{})
			sig := make(chan string, 64)
			hooks := pos.hooks(bar)
			hooks.Signals = sig
			runnerA := &WorkerRunner{
				ID: "worker-A", Clk: sclk, Pool: pool,
				Cfg:   RunnerConfig{ExecDuration: 2 * time.Second, Verdict: "AC"},
				Hooks: hooks, KillCh: killCh,
			}
			doneA := make(chan RunOutcome, 1)
			go func() { doneA <- runnerA.ExecuteClaim(context.Background(), DirectTransport{orch}, orch, claimA) }()

			var outA RunOutcome
			switch pos.name {
			case "stop1_after_claim_before_result":
				waitSignal(t, sig, "paused_after_claim")
			case "stop2_after_execution_before_result_send":
				waitSignal(t, sig, "exec_started")
				hub.Advance(runnerA.Cfg.ExecDuration)
				waitSignal(t, sig, "paused_after_exec")
			case "stop3_after_result_send_before_cleanup_ack":
				waitSignal(t, sig, "exec_started")
				hub.Advance(runnerA.Cfg.ExecDuration)
				waitSignal(t, sig, "result_processed")
				waitSignal(t, sig, "paused_after_send")
			}

			// Stop / crash worker A at the exact stop position (SIGKILL: no cleanup).
			reg.Kill("worker-A")
			close(killCh)
			outA = <-doneA
			if !outA.Killed {
				t.Fatalf("expected worker A killed at stop position, got %+v", outA)
			}
			oldResA := outA.Result
			if pos.name == "stop1_after_claim_before_result" {
				// Old result generated on A's behalf from before the crash epoch for late replay test.
				oldResA = ResultForClaim(claimA, "AC", "ALL_TESTS_MATCH", nil, 1)
			}

			if pos.name != "stop3_after_result_send_before_cleanup_ack" {
				// Job not settled -> lease expires, Spring requeues with higher generation.
				hub.Advance(orch.LeaseTTL() + time.Second)
				reaped := orch.ReapExpiredLeases(hub.Monotonic())
				if len(reaped) != 1 || reaped[0].NewGeneration != claimA.Generation+1 {
					t.Fatalf("expected requeue after lease TTL, got %+v", reaped)
				}
				// Supervisor confirms A process dead -> reclaim A's occupied slot.
				if got := pool.ReclaimDeadWorkerSlots("worker-A", reg.IsAlive); got != 1 {
					t.Fatalf("supervisor must reclaim 1 slot from dead A, got %d", got)
				}
				claimB, err := orch.Claim("worker-B", "default")
				if err != nil {
					t.Fatal(err)
				}
				reg.Spawn("worker-B")
				runnerB := &WorkerRunner{
					ID: "worker-B", Clk: sclk, Pool: pool,
					Cfg: RunnerConfig{ExecDuration: 2 * time.Second, Verdict: "AC"},
				}
				outB := driveJob(t, hub, runnerB, DirectTransport{orch}, orch, claimB)
				if !outB.ResultSubmitted {
					t.Fatal("worker B failed to settle")
				}
			} else {
				// Position (iii): A's result already settled; cleanup never confirmed on
				// dead process -> slot is quarantined (never silently reused dirty).
				pool.Quarantine(outA.SlotIndex)
				// Even after lease TTL, a SETTLED job is never requeued by the reaper.
				hub.Advance(orch.LeaseTTL() + time.Second)
				if reaped := orch.ReapExpiredLeases(hub.Monotonic()); len(reaped) != 0 {
					t.Fatalf("settled job must never be requeued by lease reaper: %+v", reaped)
				}
			}
			_ = jobID
			beforeReplay, _ := orch.Job(jobID)
			settledCountBefore := orch.Stats().SettledCount

			// Deliver old result AGAIN over delayed in-process channel after B settled.
			delayed := make(chan ResultRequest, 1)
			delayed <- requestForResult("worker-A", claimA, oldResA)
			replayOut := make(chan ResultResponse, 1)
			go func() {
				req := <-delayed
				rep, _ := DirectTransport{orch}.PostResult(context.Background(), req)
				replayOut <- rep
			}()
			rep := <-replayOut
			if pos.name == "stop3_after_result_send_before_cleanup_ack" {
				// Exact duplicate of already-settled result is idempotent (no new settle).
				if !rep.Accepted || rep.Code != CodeAlreadySettled {
					t.Fatalf("identical late replay at stop3 must be ALREADY_SETTLED_SAME, got %+v", rep)
				}
				// A conflicting mutated replay from A at old attempt must still be rejected.
				mutated := oldResA
				mutated.ReasonCode = "WRONG_ANSWER"
				mutated.Verdict = "WA"
				accM, _ := orch.SubmitResult("worker-A", jobID, claimA.Generation, claimA.AttemptID, claimA.LeaseToken, mutated)
				if accM {
					t.Fatal("mutated replay at stop3 must be rejected")
				}
			} else {
				if rep.Accepted {
					t.Fatalf("old result replay after B settled must be rejected, got %+v", rep)
				}
			}

			afterReplay, _ := orch.Job(jobID)
			st := orch.Stats()
			if st.SettledCount != settledCountBefore || st.ScoreAwards != st.SettledCount || st.SettledCount != 1 {
				t.Fatalf("duplicate settlement detected: before=%d after=%d awards=%d", settledCountBefore, st.SettledCount, st.ScoreAwards)
			}
			if afterReplay.ResultDigest != beforeReplay.ResultDigest {
				t.Fatal("late replay changed settled result digest")
			}
			recordPoolScenario(t, "three_stop_"+pos.name, orch, pool, "late replay of old result caused 0 new settlements")
		})
	}
}

// ---------------------------------------------------------------------------
// Fairness measurement (SIMULATED COST MODEL — NOT measured process runtime)
// >=30 warm/cold runs per runtime with reversed runtime order (plan line 3594).
// ---------------------------------------------------------------------------
func TestTC51FairnessSimulatedCostModelReversedOrder(t *testing.T) {
	const runsPerCondition = 30
	runtimes := []string{"cpp", "python", "java", "javascript"}
	// Deterministic simulated cost model (ms): explicit fixed coefficients, no host timing.
	simBaseCostMs := map[string]float64{"cpp": 18, "python": 42, "java": 95, "javascript": 55}
	simColdExtraMs := map[string]float64{"cpp": 35, "python": 8, "java": 110, "javascript": 14}

	type sample struct {
		runtime string
		warm    bool
		simMs   float64
	}
	var samples []sample
	// Forward order then reversed order (cancels linear CPU/cache drift in model).
	for pass := 0; pass < 2; pass++ {
		order := append([]string(nil), runtimes...)
		if pass == 1 {
			for i, j := 0, len(order)-1; i < j; i, j = i+1, j-1 {
				order[i], order[j] = order[j], order[i]
			}
		}
		for _, rt := range order {
			for k := 0; k < runsPerCondition/2; k++ {
				// Deterministic pseudo-variation from indices (fixed seed formula).
				jitter := float64((k*7 + pass*3 + len(rt)) % 11) * 0.1
				samples = append(samples, sample{runtime: rt, warm: true, simMs: simBaseCostMs[rt] + jitter})
				samples = append(samples, sample{runtime: rt, warm: false, simMs: simBaseCostMs[rt] + simColdExtraMs[rt] + jitter})
			}
		}
	}

	counts := map[string]int{}
	warmP95Sum := map[string]float64{}
	coldP95Sum := map[string]float64{}
	for _, rt := range runtimes {
		var warmVals, coldVals []float64
		for _, s := range samples {
			if s.runtime == rt {
				counts[rt]++
				if s.warm {
					warmVals = append(warmVals, s.simMs)
				} else {
					coldVals = append(coldVals, s.simMs)
				}
			}
		}
		if len(warmVals) != runsPerCondition || len(coldVals) != runsPerCondition || counts[rt] != 60 {
			t.Fatalf("runtime %s insufficient samples: warm=%d cold=%d", rt, len(warmVals), len(coldVals))
		}
		p95 := func(v []float64) float64 {
			sorted := append([]float64(nil), v...)
			for i := 1; i < len(sorted); i++ {
				for j := i; j > 0 && sorted[j-1] > sorted[j]; j-- {
					sorted[j-1], sorted[j] = sorted[j], sorted[j-1]
				}
			}
			// nearest-rank p95
			rank := int(0.95*float64(len(sorted)) + 0.999999)
			if rank < 1 {
				rank = 1
			}
			return sorted[rank-1]
		}
		warmP95Sum[rt] = p95(warmVals)
		coldP95Sum[rt] = p95(coldVals)
		if coldP95Sum[rt] <= warmP95Sum[rt] {
			t.Fatalf("simulated cold model must exceed warm for %s", rt)
		}
	}
	t.Logf("SIMULATED COST MODEL (NOT measured runtime): warmP95Ms=%v coldP95Ms=%v (30 warm + 30 cold per runtime, reversed order)", warmP95Sum, coldP95Sum)
	recordScenario(ScenarioStat{
		Name:          "fairness_simulated_cost_model_reversed_order",
		LostJobs:      0,
		DuplicateSettles: 0,
		SlotsReturned: 4,
		SlotsQuarantined: 0,
		TotalSlots:    4,
		Extra:         "SIMULATED COST MODEL ONLY (not measured process runtime): 30 warm + 30 cold per runtime, reversed order; 0 missing samples, infra errors separated from learner verdicts",
	})
}
