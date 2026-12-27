package runner

import (
	"context"
	"errors"
	"os"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

const testTimeout = 5 * time.Second

func mustReceive[T any](t *testing.T, ch <-chan T, label string) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(testTimeout):
		t.Fatalf("deadlock guard timeout waiting for %s", label)
		var zero T
		return zero
	}
}

func mustWait(t *testing.T, h *Handle) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), testTimeout)
	defer cancel()
	return h.Wait(ctx)
}

func TestWeightedSemaphoreCancellationWhileBlocked(t *testing.T) {
	sem := NewWeightedSemaphore(2)
	if !sem.TryAcquire(2) {
		t.Fatal("initial acquire 2/2 failed")
	}
	if sem.TryAcquire(1) {
		t.Fatal("acquire over capacity succeeded")
	}
	ctx, cancel := context.WithCancel(context.Background())
	res := make(chan error, 1)
	go func() { res <- sem.Acquire(ctx, 1) }()
	cancel() // context cancels blocked Acquire deterministically
	if err := mustReceive(t, res, "blocked acquire result"); !errors.Is(err, context.Canceled) {
		t.Fatalf("blocked acquire returned %v, want context.Canceled", err)
	}
	if sem.Used() != 2 {
		t.Fatalf("used changed after failed acquire: %d", sem.Used())
	}
	sem.Release(2)
	if !sem.TryAcquire(2) || sem.Used() != 2 {
		t.Fatal("slot weight not reusable after release")
	}
	sem.Release(2)
}

func TestTC47SlotLimitTwoCancelWaiting(t *testing.T) {
	s := NewScheduler(SchedulerConfig{Slots: 2})
	defer s.Close()

	releaseA := make(chan struct{})
	releaseB := make(chan struct{})
	enteredA := make(chan struct{}, 1)
	enteredB := make(chan struct{}, 1)
	canceledStarted := atomic.Int32{}

	h1, err := s.Submit(context.Background(), Job{ID: "job-1", Mode: "stdin_stdout"}, func(ctx context.Context, rc *PhaseContext) error {
		enteredA <- struct{}{}
		<-releaseA
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	h2, err := s.Submit(context.Background(), Job{ID: "job-2", Mode: "stdin_stdout"}, func(ctx context.Context, rc *PhaseContext) error {
		enteredB <- struct{}{}
		<-releaseB
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	mustReceive(t, enteredA, "job-1 entered")
	mustReceive(t, enteredB, "job-2 entered")
	if s.InUse() != 2 || s.PeakInUse() != 2 || s.FreeSlots() != 0 {
		t.Fatalf("expected full 2 slots: InUse=%d Peak=%d Free=%d", s.InUse(), s.PeakInUse(), s.FreeSlots())
	}

	// Third job cannot claim a slot while both are held: it waits in pending.
	h3, err := s.Submit(context.Background(), Job{ID: "job-3-canceled", Mode: "stdin_stdout"}, func(ctx context.Context, rc *PhaseContext) error {
		canceledStarted.Add(1)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if s.PendingCount() != 1 {
		t.Fatalf("job-3 should be pending (1), got %d", s.PendingCount())
	}
	select {
	case <-h3.Started():
		t.Fatal("job-3 started despite full slots")
	default:
	}
	// Cancel the waiting job BEFORE releasing any running slot.
	h3.Cancel()
	if err := mustWait(t, h3); !errors.Is(err, ErrJobCanceled) {
		t.Fatalf("h3 cancel err = %v, want ErrJobCanceled", err)
	}
	if h3.StartedFlag() || canceledStarted.Load() != 0 {
		t.Fatal("canceled waiting job executed its run function")
	}
	if s.InUse() != 2 || s.PeakInUse() != 2 {
		t.Fatalf("canceling pending job must not touch running slots: InUse=%d", s.InUse())
	}

	close(releaseA)
	close(releaseB)
	if err := mustWait(t, h1); err != nil {
		t.Fatalf("h1 err %v", err)
	}
	if err := mustWait(t, h2); err != nil {
		t.Fatalf("h2 err %v", err)
	}
	if s.InUse() != 0 || s.FreeSlots() != 2 || s.PeakInUse() != 2 || s.Quarantined() != 0 {
		t.Fatalf("slot leak or over-admission: InUse=%d Free=%d Peak=%d Q=%d",
			s.InUse(), s.FreeSlots(), s.PeakInUse(), s.Quarantined())
	}
	if s.StartedCount() != 2 {
		t.Fatalf("StartedCount=%d, want exactly 2", s.StartedCount())
	}

	// Slots cleanly reusable after drain of running work.
	h4, err := s.Submit(context.Background(), Job{ID: "job-4", Mode: "stdin_stdout"}, func(ctx context.Context, rc *PhaseContext) error {
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := mustWait(t, h4); err != nil {
		t.Fatal(err)
	}
	if s.InUse() != 0 || s.StartedCount() != 3 {
		t.Fatalf("post-release reuse failed: InUse=%d Started=%d", s.InUse(), s.StartedCount())
	}
}

func TestTC47CompileRunBudgetSeparation(t *testing.T) {
	// Synchronous semaphore-level proof of separate budgets.
	s := NewScheduler(SchedulerConfig{Slots: 3, CompileBudget: 2, RunBudget: 4})
	defer s.Close()
	if !s.CompileSem().TryAcquire(2) {
		t.Fatal("compile budget initial acquire failed")
	}
	if s.CompileSem().TryAcquire(1) {
		t.Fatal("compile budget exceeded")
	}
	if !s.RunSem().TryAcquire(3) {
		t.Fatal("run budget should be independent of saturated compile budget")
	}
	s.CompileSem().Release(2)
	s.RunSem().Release(3)

	// Behavioral proof via jobs: two jobs saturate compile budget and block until
	// a third job proves it can complete its Run phase using the separate budget.
	compileEntered := make(chan struct{}, 2)
	releaseCompile := make(chan struct{})
	runEntered := make(chan struct{}, 1)

	mkCompileJob := func(ctx context.Context, rc *PhaseContext) error {
		return rc.Compile(ctx, 1, func(cctx context.Context) error {
			compileEntered <- struct{}{}
			<-releaseCompile
			return nil
		})
	}
	hA, _ := s.Submit(context.Background(), Job{ID: "cA"}, mkCompileJob)
	hB, _ := s.Submit(context.Background(), Job{ID: "cB"}, mkCompileJob)
	hC, _ := s.Submit(context.Background(), Job{ID: "rC"}, func(ctx context.Context, rc *PhaseContext) error {
		return rc.Run(ctx, 1, func(cctx context.Context) error {
			runEntered <- struct{}{}
			return nil
		})
	})

	mustReceive(t, compileEntered, "compile A entered")
	mustReceive(t, compileEntered, "compile B entered")
	// If budgets were shared (total 2), C's Run could NOT enter while A+B hold both.
	mustReceive(t, runEntered, "run C entered while compile budget saturated")

	close(releaseCompile)
	for _, h := range []*Handle{hA, hB, hC} {
		if err := mustWait(t, h); err != nil {
			t.Fatal(err)
		}
	}
	if s.CompileSem().Used() != 0 || s.RunSem().Used() != 0 || s.InUse() != 0 {
		t.Fatalf("budgets not fully released: compile=%d run=%d slots=%d",
			s.CompileSem().Used(), s.RunSem().Used(), s.InUse())
	}
}

func TestTC47ModeFairPullNoSysdesignStarvation(t *testing.T) {
	s := NewScheduler(SchedulerConfig{Slots: 2})
	defer s.Close()

	// Occupy both slots with handshaked blockers so all 103 flood jobs MUST queue.
	blockersReady := make(chan struct{}, 2)
	releaseBlockers := make(chan struct{})
	blockerFn := func(ctx context.Context, rc *PhaseContext) error {
		blockersReady <- struct{}{}
		<-releaseBlockers
		return nil
	}
	b1, _ := s.Submit(context.Background(), Job{ID: "blk-1", Mode: "blocker"}, blockerFn)
	b2, _ := s.Submit(context.Background(), Job{ID: "blk-2", Mode: "blocker"}, blockerFn)
	mustReceive(t, blockersReady, "blocker 1 ready")
	mustReceive(t, blockersReady, "blocker 2 ready")

	var heavy []*Handle
	for i := 0; i < 60; i++ {
		h, err := s.Submit(context.Background(), Job{ID: "java-cpp", Mode: "stdin_stdout"}, func(ctx context.Context, rc *PhaseContext) error { return nil })
		if err != nil {
			t.Fatal(err)
		}
		heavy = append(heavy, h)
	}
	for i := 0; i < 40; i++ {
		h, err := s.Submit(context.Background(), Job{ID: "pattern", Mode: "design_pattern"}, func(ctx context.Context, rc *PhaseContext) error { return nil })
		if err != nil {
			t.Fatal(err)
		}
		heavy = append(heavy, h)
	}
	var sysdesign []*Handle
	for i := 0; i < 3; i++ {
		h, err := s.Submit(context.Background(), Job{ID: "sysdesign", Mode: "system_design"}, func(ctx context.Context, rc *PhaseContext) error { return nil })
		if err != nil {
			t.Fatal(err)
		}
		sysdesign = append(sysdesign, h)
	}
	if s.PendingCount() != 103 || s.StartedCount() != 2 {
		t.Fatalf("expected 103 pending and 2 started while blockers hold slots: pending=%d started=%d",
			s.PendingCount(), s.StartedCount())
	}

	close(releaseBlockers)
	for _, h := range heavy {
		if err := mustWait(t, h); err != nil {
			t.Fatal(err)
		}
	}
	for _, h := range sysdesign {
		if err := mustWait(t, h); err != nil {
			t.Fatal(err)
		}
	}
	if err := mustWait(t, b1); err != nil {
		t.Fatal(err)
	}
	if err := mustWait(t, b2); err != nil {
		t.Fatal(err)
	}

	// Mode-fair round-robin must pull system_design among the first 3 queued jobs
	// (one per active mode), far ahead of 60 Java/C++ + 40 Patterns jobs.
	minSysSeq := int64(1 << 30)
	for _, h := range sysdesign {
		if !h.StartedFlag() {
			t.Fatal("sysdesign job never started (starved)")
		}
		if seq := h.StartSeq(); seq < minSysSeq {
			minSysSeq = seq
		}
	}
	// 2 blocker seqs (1,2) + at most 3 fair picks = seq <= 5 for first sysdesign.
	if minSysSeq > 5 {
		t.Fatalf("sysdesign starved: earliest sysdesign start seq = %d, want <= 5", minSysSeq)
	}
	if s.PeakInUse() > 2 || s.InUse() != 0 {
		t.Fatalf("slot invariant violated: peak=%d inUse=%d", s.PeakInUse(), s.InUse())
	}
	t.Logf("fair pull: earliest sysdesign StartSeq=%d of 105 total jobs (100 competing Java/C++/Patterns)", minSysSeq)
}

func TestTC47LeaseLossCancelsWithCauseAndEmitsOnce(t *testing.T) {
	ticks := make(chan time.Time, 16)
	s := NewScheduler(SchedulerConfig{
		Slots: 1,
		LeaseRenew: func(ctx context.Context, job Job) error {
			return errors.New("lease renew failed: ownership lost")
		},
	})
	defer s.Close()

	entered := make(chan struct{})
	causeCh := make(chan error, 1)
	h, err := s.Submit(context.Background(), Job{ID: "leased-1", Mode: "stdin_stdout", LeaseTicks: ticks}, func(ctx context.Context, rc *PhaseContext) error {
		close(entered)
		<-ctx.Done()
		cause := context.Cause(ctx)
		causeCh <- cause
		return cause
	})
	if err != nil {
		t.Fatal(err)
	}
	mustReceive(t, entered, "leased job entered")

	// Multiple failing renew ticks after lease loss must emit lease_lost ONCE.
	now := time.Unix(1_800_000_000, 0)
	for i := 0; i < 6; i++ {
		ticks <- now.Add(time.Duration(i) * time.Second)
	}
	gotCause := mustReceive(t, causeCh, "lease loss cancellation cause")
	if !errors.Is(gotCause, ErrLeaseLost) {
		t.Fatalf("context cause = %v, want ErrLeaseLost", gotCause)
	}
	if err := mustWait(t, h); !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("handle Wait err = %v, want ErrLeaseLost", err)
	}
	// h.Done() closes only AFTER monitor goroutine joined -> count is final.
	if n := s.LeaseLostCount(); n != 1 {
		t.Fatalf("lease_lost emitted %d times, want exactly 1", n)
	}
	if s.InUse() != 0 {
		t.Fatalf("slot leaked after lease loss: InUse=%d", s.InUse())
	}
}

func TestTC47SIGTERMDrainStopsClaimingAndCompletes(t *testing.T) {
	deregCount := atomic.Int32{}
	s := NewScheduler(SchedulerConfig{
		Slots: 1,
		OnDeregister: func() {
			deregCount.Add(1)
		},
	})
	defer s.Close()

	releaseRunning := make(chan struct{})
	runningEntered := make(chan struct{})
	r1, _ := s.Submit(context.Background(), Job{ID: "running", Mode: "stdin_stdout"}, func(ctx context.Context, rc *PhaseContext) error {
		close(runningEntered)
		<-releaseRunning
		return nil
	})
	mustReceive(t, runningEntered, "running job entered")

	waitingStarted := atomic.Bool{}
	p1, _ := s.Submit(context.Background(), Job{ID: "waiting", Mode: "stdin_stdout"}, func(ctx context.Context, rc *PhaseContext) error {
		waitingStarted.Store(true)
		return nil
	})

	sigCh := make(chan os.Signal, 1)
	sigResult := make(chan error, 1)
	go func() { sigResult <- s.HandleSignals(context.Background(), sigCh, 2*time.Second) }()
	sigCh <- syscall.SIGTERM

	// Shutdown cancels pending jobs immediately once draining flag is set.
	mustReceive(t, p1.Done(), "pending job canceled at drain start")
	if p1.StartedFlag() || waitingStarted.Load() {
		t.Fatal("pending job started during drain")
	}
	if err := mustWait(t, p1); !errors.Is(err, ErrSchedulerDraining) {
		t.Fatalf("pending job err = %v, want ErrSchedulerDraining", err)
	}
	// Immediate claim rejection after drain begins.
	if _, err := s.Submit(context.Background(), Job{ID: "late-claim"}, func(ctx context.Context, rc *PhaseContext) error { return nil }); !errors.Is(err, ErrSchedulerDraining) {
		t.Fatalf("new claim during drain returned %v, want ErrSchedulerDraining", err)
	}
	if s.InUse() != 1 {
		t.Fatalf("running job should still hold its slot during drain: InUse=%d", s.InUse())
	}

	close(releaseRunning)
	if err := mustReceive(t, sigResult, "HandleSignals drain result"); err != nil {
		t.Fatalf("drain returned %v", err)
	}
	if err := mustWait(t, r1); err != nil {
		t.Fatalf("running job err during drain: %v", err)
	}
	if deregCount.Load() != 1 || !s.Deregistered() {
		t.Fatalf("deregister calls = %d, want exactly 1", deregCount.Load())
	}
	if s.InUse() != 0 || s.FreeSlots() != 1 || s.StartedCount() != 1 {
		t.Fatalf("post-drain state bad: InUse=%d Free=%d Started=%d", s.InUse(), s.FreeSlots(), s.StartedCount())
	}
}

func TestTC47DrainTimeoutCancelsAndReleasesSlots(t *testing.T) {
	s := NewScheduler(SchedulerConfig{Slots: 1})
	defer s.Close()

	causeCh := make(chan error, 1)
	h, _ := s.Submit(context.Background(), Job{ID: "stubborn", Mode: "stdin_stdout"}, func(ctx context.Context, rc *PhaseContext) error {
		<-ctx.Done()
		c := context.Cause(ctx)
		causeCh <- c
		return c
	})
	select {
	case <-h.Started():
	case <-time.After(testTimeout):
		t.Fatal("job never started")
	}

	dctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()
	err := s.Shutdown(dctx)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Shutdown on drain timeout = %v, want DeadlineExceeded", err)
	}
	if c := mustReceive(t, causeCh, "drain timeout cancel cause"); !errors.Is(c, ErrDrainTimeout) {
		t.Fatalf("running job cancel cause = %v, want ErrDrainTimeout", c)
	}
	if err := mustWait(t, h); !errors.Is(err, ErrDrainTimeout) {
		t.Fatalf("job Wait = %v, want ErrDrainTimeout", err)
	}
	if s.InUse() != 0 || s.FreeSlots() != 1 || !s.Deregistered() {
		t.Fatalf("slots not cleanly released after drain timeout: InUse=%d Free=%d Dereg=%v",
			s.InUse(), s.FreeSlots(), s.Deregistered())
	}
}

var _ os.Signal = syscall.SIGTERM
