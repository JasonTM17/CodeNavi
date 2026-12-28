package recovery

import (
	"context"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

func TestExecutionStop(t *testing.T) {
	for _, mode := range []string{"cancel", "timeout", "cleanup-timeout"} {
		t.Run(mode, func(t *testing.T) {
			hub := NewClockHub()
			o := NewFakeOrchestrator(hub.ServerClock(), time.Minute)
			c, err := claimEnqueued(o, "python", "worker-A")
			if err != nil {
				t.Fatal(err)
			}
			sig := make(chan string, 16)
			r := WorkerRunner{ID: "worker-A", Clk: hub.ServerClock(), Pool: NewSlotPool(1),
				Hooks: Hooks{Signals: sig}, Cfg: RunnerConfig{ExecDuration: time.Minute,
					ExecTimeout: time.Second, CleanupHang: mode == "cleanup-timeout"}}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			done := make(chan RunOutcome, 1)
			go func() { done <- r.ExecuteClaim(ctx, DirectTransport{o}, o, c) }()
			waitSignal(t, sig, "exec_started")
			if mode == "timeout" {
				hub.Advance(time.Second)
			} else {
				cancel()
			}
			if r.Cfg.CleanupHang {
				waitSignal(t, sig, "cleanup_started")
				hub.Advance(5 * time.Second)
			}
			select {
			case out := <-done:
				if out.ExecTimedOut != (mode == "timeout") || out.ResultSubmitted ||
					r.Pool.Busy() != 0 || (r.Pool.Quarantined() == 1) != r.Cfg.CleanupHang ||
					!out.LeaseReturnedToQ || o.Stats().ScoreAwards != 0 {
					t.Errorf("invalid stop: timeout=%v busy=%d requeued=%v", out.ExecTimedOut, r.Pool.Busy(), out.LeaseReturnedToQ)
				}
			case <-time.After(time.Second):
				t.Fatal("worker still running past deadline")
			}
		})
	}
}

func TestSettlementIdentity(t *testing.T) {
	o := NewFakeOrchestrator(NewClockHub().ServerClock(), time.Minute)
	c, err := claimEnqueued(o, "python", "worker-A")
	if err != nil {
		t.Fatal(err)
	}
	good := ResultForClaim(c, "AC", "ALL_TESTS_MATCH", nil, 3)
	submit := func(worker, token string, result contract.ResultEnvelopeV1) (bool, string) {
		return o.SubmitResult(worker, c.JobID, c.Generation, c.AttemptID, token, result)
	}
	for _, field := range []string{"job", "record", "attempt", "generation", "lease", "sequence", "domain"} {
		bad := good
		switch field {
		case "job":
			bad.JobID = "abcdefabcdefabcdefabcdef"
		case "record":
			bad.RecordID = "abcdefabcdefabcdefabcdef"
		case "attempt":
			bad.AttemptID += "x"
		case "generation":
			bad.Generation++
		case "lease":
			bad.LeaseToken += "x"
		case "sequence":
			bad.Sequence++
		case "domain":
			other := "other.general"
			bad.DomainID = &other
		}
		if ok, code := submit("worker-A", c.LeaseToken, bad); ok {
			t.Errorf("accepted mismatched %s: %s", field, code)
		}
	}
	if ok, code := submit("worker-A", c.LeaseToken, good); !ok || code != CodeSettled {
		t.Fatalf("initial settlement: %s", code)
	}
	if ok, _ := submit("worker-B", c.LeaseToken, good); ok {
		t.Error("replay accepted from different worker")
	}
	if ok, _ := submit("worker-A", "wrong", good); ok {
		t.Error("replay accepted with wrong lease")
	}
	if ok, code := submit("worker-A", c.LeaseToken, good); !ok || code != CodeAlreadySettled {
		t.Fatalf("valid replay: %s", code)
	}
	if stats := o.Stats(); stats.ScoreAwards != 1 || stats.SettledCount != 1 || stats.IdempotentHits != 1 {
		t.Fatalf("unexpected settlement counters: %+v", stats)
	}
}
