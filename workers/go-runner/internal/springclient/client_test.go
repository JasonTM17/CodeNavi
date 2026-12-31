package springclient

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeSpringServer struct {
	mu               sync.Mutex
	token            string
	queue            []ClaimedTask
	heartbeats       []map[string]any
	results          []ResultPayload
	staleTaskIDs     map[string]bool
	renewFailTaskIDs map[string]bool
	renewFailFirst   atomic.Int32
	claimRequests    atomic.Int64
	renewCount       atomic.Int64
	failReports      atomic.Int32
	activeExec       atomic.Int64
	maxObserved      atomic.Int64
	srv              *httptest.Server
}

func newFakeSpringServer(token string) *fakeSpringServer {
	f := &fakeSpringServer{
		token:            token,
		staleTaskIDs:     map[string]bool{},
		renewFailTaskIDs: map[string]bool{},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/internal/judging/heartbeat", f.handleHeartbeat)
	mux.HandleFunc("/internal/judging/claim", f.handleClaim)
	mux.HandleFunc("/internal/judging/renew", f.handleRenew)
	mux.HandleFunc("/internal/judging/result", f.handleResult)
	f.srv = httptest.NewServer(mux)
	return f
}

func (f *fakeSpringServer) checkAuth(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get(TokenHeader) != f.token {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"code":"WORKER_AUTH_FAILED"}}`))
		return false
	}
	return true
}

func (f *fakeSpringServer) handleHeartbeat(w http.ResponseWriter, r *http.Request) {
	if !f.checkAuth(w, r) {
		return
	}
	var body map[string]any
	_ = json.NewDecoder(r.Body).Decode(&body)
	f.mu.Lock()
	f.heartbeats = append(f.heartbeats, body)
	f.mu.Unlock()
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`{"ok":true}`))
}

func (f *fakeSpringServer) handleClaim(w http.ResponseWriter, r *http.Request) {
	if !f.checkAuth(w, r) {
		return
	}
	f.claimRequests.Add(1)
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.queue) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	next := f.queue[0]
	f.queue = f.queue[1:]
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(next)
}

func (f *fakeSpringServer) handleRenew(w http.ResponseWriter, r *http.Request) {
	if !f.checkAuth(w, r) {
		return
	}
	var body struct {
		TaskID string `json:"taskId"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	f.renewCount.Add(1)
	if count := f.renewFailFirst.Load(); count > 0 && f.renewFailFirst.CompareAndSwap(count, count-1) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"error":{"code":"RENEW_UNAVAILABLE"}}`))
		return
	}
	f.mu.Lock()
	fail := f.renewFailTaskIDs[body.TaskID]
	f.mu.Unlock()
	if fail {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"error":{"code":"LEASE_EXPIRED"}}`))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"leaseUntil":"2027-01-04T04:00:00Z"}`))
}

func (f *fakeSpringServer) handleResult(w http.ResponseWriter, r *http.Request) {
	if !f.checkAuth(w, r) {
		return
	}
	var body ResultPayload
	_ = json.NewDecoder(r.Body).Decode(&body)
	if count := f.failReports.Load(); count > 0 && f.failReports.CompareAndSwap(count, count-1) {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.staleTaskIDs[body.TaskID] {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"error":{"code":"STALE_REJECTED"}}`))
		return
	}
	f.results = append(f.results, body)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`{"outcome":"ACCEPTED"}`))
}

func TestResultDeliveryRetriesOnceWithTheSameLease(t *testing.T) {
	fake := newFakeSpringServer("token")
	defer fake.srv.Close()
	client, err := NewClient(Config{
		BaseURL: fake.srv.URL, Token: "token", WorkerID: "worker",
		CapabilityKey: "stdin_stdout:javascript", TotalSlots: 1, PollInterval: time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	loop := NewWorkerLoop(client, nil)
	result := ResultPayload{TaskID: "task", Attempt: 2, LeaseHash: "lease", Verdict: "AC"}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	fake.failReports.Store(1)
	if err := loop.report(ctx, result); err != nil {
		t.Fatal(err)
	}
	fake.failReports.Store(4)
	if err := loop.report(ctx, result); err == nil {
		t.Fatal("persistent delivery failure was swallowed")
	}
	fake.failReports.Store(2)
	if err := loop.report(ctx, result); err != nil {
		t.Fatalf("expected bounded backoff retries to succeed after 2 transient 503s, got %v", err)
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.results) != 2 || fake.results[0].TaskID != result.TaskID ||
		fake.results[0].Attempt != result.Attempt || fake.results[0].LeaseHash != result.LeaseHash ||
		fake.results[0].IdempotencyKey != "task:2" {
		t.Fatalf("unexpected accepted results: %+v", fake.results)
	}
}

func TestReportOutcomeSkipsRetryOnBadRequest(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"code":"INVALID_RESULT"}}`))
	}))
	defer srv.Close()
	client, err := NewClient(Config{
		BaseURL: srv.URL, Token: "token", WorkerID: "worker",
		CapabilityKey: "stdin_stdout:javascript", TotalSlots: 1, PollInterval: time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	loop := NewWorkerLoop(client, nil)
	_, err = loop.reportOutcome(context.Background(), ResultPayload{TaskID: "t", Attempt: 1, LeaseHash: "l", Verdict: "AC"})
	if !errors.Is(err, ErrBadRequest) {
		t.Fatalf("expected ErrBadRequest, got %v", err)
	}
	if attempts.Load() != 1 {
		t.Fatalf("HTTP 400 must not be retried, got %d attempts", attempts.Load())
	}
}

func TestWorkerLoopLostAckReplayDistinctFromStaleRejection(t *testing.T) {
	type serverState struct {
		mu              sync.Mutex
		requests        []ResultPayload
		committed       map[string]ResultPayload
		faultMode       map[string]string
		replayBody      string
		staleTaskIDs    map[string]bool
		conflictTaskIDs map[string]bool
		invalidGenIDs   map[string]bool
		releaseSlow     chan struct{}
	}
	newServer := func(t *testing.T) (*serverState, *httptest.Server) {
		t.Helper()
		st := &serverState{
			committed:       map[string]ResultPayload{},
			faultMode:       map[string]string{},
			replayBody:      `{"outcome":"ACCEPTED","idempotentReplay":true}`,
			staleTaskIDs:    map[string]bool{},
			conflictTaskIDs: map[string]bool{},
			invalidGenIDs:   map[string]bool{},
			releaseSlow:     make(chan struct{}),
		}
		var closeOnce sync.Once
		t.Cleanup(func() { closeOnce.Do(func() { close(st.releaseSlow) }) })
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get(TokenHeader) != "tok" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			var body ResultPayload
			_ = json.NewDecoder(r.Body).Decode(&body)
			st.mu.Lock()
			st.requests = append(st.requests, body)
			if st.conflictTaskIDs[body.TaskID] {
				st.mu.Unlock()
				w.WriteHeader(http.StatusConflict)
				_, _ = w.Write([]byte(`{"error":{"code":"RESULT_CONFLICT"}}`))
				return
			}
			if st.invalidGenIDs[body.TaskID] {
				st.mu.Unlock()
				w.WriteHeader(http.StatusConflict)
				_, _ = w.Write([]byte(`{"error":{"code":"INVALID_GENERATION"}}`))
				return
			}
			if st.staleTaskIDs[body.TaskID] {
				st.mu.Unlock()
				w.WriteHeader(http.StatusConflict)
				_, _ = w.Write([]byte(`{"error":{"code":"STALE_REJECTED"}}`))
				return
			}
			if prev, ok := st.committed[body.TaskID]; ok {
				replayBody := st.replayBody
				st.mu.Unlock()
				// Match PostgresJudgingRepository: missing idempotencyKey skips replay and returns STALE_REJECTED.
				if body.IdempotencyKey == "" {
					w.WriteHeader(http.StatusConflict)
					_, _ = w.Write([]byte(`{"error":{"code":"STALE_REJECTED"}}`))
					return
				}
				if prev.Attempt == body.Attempt && prev.RevisionID == body.RevisionID &&
					prev.Verdict == body.Verdict {
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(replayBody))
					return
				}
				w.WriteHeader(http.StatusConflict)
				_, _ = w.Write([]byte(`{"error":{"code":"RESULT_CONFLICT"}}`))
				return
			}
			st.committed[body.TaskID] = body
			mode := st.faultMode[body.TaskID]
			delete(st.faultMode, body.TaskID)
			release := st.releaseSlow
			st.mu.Unlock()

			switch mode {
			case "hijack":
				hj, ok := w.(http.Hijacker)
				if !ok {
					t.Errorf("ResponseWriter does not support hijacking")
					w.WriteHeader(http.StatusInternalServerError)
					return
				}
				conn, _, err := hj.Hijack()
				if err != nil {
					t.Errorf("Hijack failed: %v", err)
					return
				}
				_ = conn.Close()
			case "503":
				w.WriteHeader(http.StatusServiceUnavailable)
			case "timeout":
				select {
				case <-release:
				case <-r.Context().Done():
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"outcome":"ACCEPTED","idempotentReplay":false}`))
			default:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"outcome":"ACCEPTED","idempotentReplay":false}`))
			}
		}))
		t.Cleanup(srv.Close)
		return st, srv
	}
	newLoop := func(t *testing.T, baseURL string, httpTimeout time.Duration) (*Client, *WorkerLoop) {
		t.Helper()
		client, err := NewClient(Config{
			BaseURL: baseURL, Token: "tok", WorkerID: "w1",
			CapabilityKey: "stdin_stdout:javascript", TotalSlots: 1,
			PollInterval: 5 * time.Millisecond, HTTPTimeout: httpTimeout,
		})
		if err != nil {
			t.Fatal(err)
		}
		return client, NewWorkerLoop(client, nil)
	}

	t.Run("connection drop after commit replays via identical idempotencyKey", func(t *testing.T) {
		st, srv := newServer(t)
		_, loop := newLoop(t, srv.URL, time.Second)
		st.faultMode["task-drop"] = "hijack"
		res := ResultPayload{TaskID: "task-drop", Attempt: 2, LeaseHash: "lease-2", RevisionID: "rev-1", Verdict: "AC"}
		out, err := loop.reportOutcome(context.Background(), res)
		if err != nil {
			t.Fatalf("expected replay success after lost TCP ACK, got %v", err)
		}
		if !out.Accepted || !out.IdempotentReplay {
			t.Fatalf("expected Accepted+IdempotentReplay, got %+v", out)
		}
		if loop.IdempotentReplays() != 1 || loop.StaleRejections() != 0 {
			t.Fatalf("counters wrong: replays=%d stale=%d", loop.IdempotentReplays(), loop.StaleRejections())
		}
		st.mu.Lock()
		defer st.mu.Unlock()
		if len(st.requests) != 2 || len(st.committed) != 1 {
			t.Fatalf("expected 2 requests and 1 commit, got reqs=%d commits=%d", len(st.requests), len(st.committed))
		}
		if st.requests[0].IdempotencyKey != "task-drop:2" || st.requests[1].IdempotencyKey != "task-drop:2" {
			t.Fatalf("expected identical deterministic idempotencyKey task-drop:2, got %q and %q",
				st.requests[0].IdempotencyKey, st.requests[1].IdempotencyKey)
		}
	})

	t.Run("HTTP 503 after commit replays with explicit IDEMPOTENT_REPLAY outcome", func(t *testing.T) {
		st, srv := newServer(t)
		st.replayBody = `{"outcome":"IDEMPOTENT_REPLAY"}`
		_, loop := newLoop(t, srv.URL, time.Second)
		st.faultMode["task-503"] = "503"
		res := ResultPayload{TaskID: "task-503", Attempt: 1, LeaseHash: "lease-1", RevisionID: "rev-1", Verdict: "AC"}
		out, err := loop.reportOutcome(context.Background(), res)
		if err != nil || !out.Accepted || !out.IdempotentReplay || out.Outcome != "IDEMPOTENT_REPLAY" {
			t.Fatalf("unexpected outcome=%+v err=%v", out, err)
		}
		if loop.IdempotentReplays() != 1 || loop.StaleRejections() != 0 {
			t.Fatalf("counters wrong: replays=%d stale=%d", loop.IdempotentReplays(), loop.StaleRejections())
		}
		st.mu.Lock()
		defer st.mu.Unlock()
		if len(st.requests) != 2 || st.requests[0].IdempotencyKey != "task-503:1" || st.requests[1].IdempotencyKey != "task-503:1" {
			t.Fatalf("unexpected requests: %+v", st.requests)
		}
	})

	t.Run("HTTP timeout after commit replays via identical idempotencyKey", func(t *testing.T) {
		st, srv := newServer(t)
		_, loop := newLoop(t, srv.URL, 40*time.Millisecond)
		st.faultMode["task-timeout"] = "timeout"
		res := ResultPayload{TaskID: "task-timeout", Attempt: 3, LeaseHash: "lease-3", RevisionID: "rev-1", Verdict: "AC"}
		out, err := loop.reportOutcome(context.Background(), res)
		if err != nil || !out.Accepted || !out.IdempotentReplay {
			t.Fatalf("expected timeout retry replay success, got out=%+v err=%v", out, err)
		}
		if loop.IdempotentReplays() != 1 || loop.StaleRejections() != 0 {
			t.Fatalf("counters wrong: replays=%d stale=%d", loop.IdempotentReplays(), loop.StaleRejections())
		}
		st.mu.Lock()
		defer st.mu.Unlock()
		if len(st.requests) != 2 || st.requests[0].IdempotencyKey != "task-timeout:3" || st.requests[1].IdempotencyKey != "task-timeout:3" {
			t.Fatalf("unexpected requests: %+v", st.requests)
		}
	})

	t.Run("caller-supplied idempotencyKey is preserved trimmed", func(t *testing.T) {
		st, srv := newServer(t)
		_, loop := newLoop(t, srv.URL, time.Second)
		st.faultMode["task-custom"] = "503"
		res := ResultPayload{
			TaskID: "task-custom", Attempt: 4, LeaseHash: "lease-4",
			RevisionID: "rev-1", Verdict: "AC", IdempotencyKey: "  custom-key-42  ",
		}
		out, err := loop.reportOutcome(context.Background(), res)
		if err != nil || !out.Accepted || !out.IdempotentReplay {
			t.Fatalf("unexpected outcome=%+v err=%v", out, err)
		}
		st.mu.Lock()
		defer st.mu.Unlock()
		if len(st.requests) != 2 || st.requests[0].IdempotencyKey != "custom-key-42" || st.requests[1].IdempotencyKey != "custom-key-42" {
			t.Fatalf("caller key was not preserved: %+v", st.requests)
		}
	})

	t.Run("STALE_REJECTED is preserved and not retried or counted as replay", func(t *testing.T) {
		st, srv := newServer(t)
		_, loop := newLoop(t, srv.URL, time.Second)
		st.staleTaskIDs["task-stale"] = true
		res := ResultPayload{TaskID: "task-stale", Attempt: 1, LeaseHash: "lease-1", RevisionID: "rev-1", Verdict: "AC"}
		if err := loop.report(context.Background(), res); !errors.Is(err, ErrStaleRejected) {
			t.Fatalf("expected ErrStaleRejected from report(), got %v", err)
		}
		if loop.StaleRejections() != 1 || loop.IdempotentReplays() != 0 {
			t.Fatalf("counters wrong: replays=%d stale=%d", loop.IdempotentReplays(), loop.StaleRejections())
		}
		st.mu.Lock()
		defer st.mu.Unlock()
		if len(st.requests) != 1 || st.requests[0].IdempotencyKey != "task-stale:1" {
			t.Fatalf("STALE_REJECTED should not retry and must send idempotencyKey: %+v", st.requests)
		}
	})

	t.Run("missing idempotencyKey yields STALE_REJECTED on raw client while WorkerLoop replays", func(t *testing.T) {
		_, srv := newServer(t)
		client, loop := newLoop(t, srv.URL, time.Second)
		raw := ResultPayload{TaskID: "task-raw", Attempt: 1, LeaseHash: "lease-1", RevisionID: "rev-1", Verdict: "AC"}
		if _, err := client.ReportResultOutcome(context.Background(), raw); err != nil {
			t.Fatalf("initial raw commit failed: %v", err)
		}
		if _, err := client.ReportResultOutcome(context.Background(), raw); !errors.Is(err, ErrStaleRejected) {
			t.Fatalf("expected ErrStaleRejected without idempotencyKey, got %v", err)
		}
		out, err := loop.reportOutcome(context.Background(), raw)
		if err != nil || !out.Accepted || !out.IdempotentReplay {
			t.Fatalf("expected WorkerLoop replay with derived key, got out=%+v err=%v", out, err)
		}
	})

	t.Run("RESULT_CONFLICT and INVALID_GENERATION are not retried", func(t *testing.T) {
		st, srv := newServer(t)
		_, loop := newLoop(t, srv.URL, time.Second)
		st.conflictTaskIDs["task-conflict"] = true
		st.invalidGenIDs["task-gen"] = true
		if _, err := loop.reportOutcome(context.Background(), ResultPayload{TaskID: "task-conflict", Attempt: 1, LeaseHash: "l", RevisionID: "r", Verdict: "AC"}); !errors.Is(err, ErrResultConflict) {
			t.Fatalf("expected ErrResultConflict, got %v", err)
		}
		if _, err := loop.reportOutcome(context.Background(), ResultPayload{TaskID: "task-gen", Attempt: 1, LeaseHash: "l", RevisionID: "r", Verdict: "AC"}); !errors.Is(err, ErrInvalidGeneration) {
			t.Fatalf("expected ErrInvalidGeneration, got %v", err)
		}
		st.mu.Lock()
		defer st.mu.Unlock()
		if len(st.requests) != 2 {
			t.Fatalf("non-retryable conflicts were retried: got %d requests", len(st.requests))
		}
	})
}

func TestUnauthorizedTokenFailsFastWithoutExecuting(t *testing.T) {
	fake := newFakeSpringServer("secret-token")
	defer fake.srv.Close()
	fake.queue = []ClaimedTask{{TaskID: "t1", Attempt: 1, LeaseHash: "h1"}}

	client, err := NewClient(Config{
		BaseURL:       fake.srv.URL,
		Token:         "wrong-token",
		WorkerID:      "go-w1",
		CapabilityKey: "algo:cpp",
		TotalSlots:    2,
	})
	if err != nil {
		t.Fatal(err)
	}
	var ran atomic.Bool
	loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
		ran.Store(true)
		return ResultPayload{}, nil
	})
	err = loop.Run(context.Background())
	if !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expected ErrUnauthorized, got %v", err)
	}
	if ran.Load() {
		t.Fatal("executor must never run on unauthorized worker token")
	}
	if loop.FreeSlots() != 2 {
		t.Fatalf("expected 2 free slots, got %d", loop.FreeSlots())
	}
}

func TestWorkerDoesNotReportResultBoundToAnotherAttempt(t *testing.T) {
	fake := newFakeSpringServer("token")
	defer fake.srv.Close()
	fake.queue = []ClaimedTask{
		{TaskID: "w1", Attempt: 1, LeaseHash: "first"},
		{TaskID: "w2", Attempt: 2, LeaseHash: "second"},
	}
	client, err := NewClient(Config{
		BaseURL: fake.srv.URL, Token: "token", WorkerID: "worker",
		CapabilityKey: "stdin_stdout:javascript", TotalSlots: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	loop := NewWorkerLoop(client, func(_ context.Context, task ClaimedTask) (ResultPayload, error) {
		if task.TaskID == "w1" {
			return ResultPayload{TaskID: "w2", Attempt: 7, LeaseHash: "wrong", Verdict: "AC"}, nil
		}
		return ResultPayload{Verdict: "AC"}, nil
	})
	done := make(chan error, 1)
	go func() { done <- loop.Run(ctx) }()
	for ctx.Err() == nil {
		fake.mu.Lock()
		n := len(fake.results)
		fake.mu.Unlock()
		if n > 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.results) != 1 || fake.results[0].TaskID != "w2" ||
		fake.results[0].Attempt != 2 || fake.results[0].LeaseHash != "second" {
		t.Fatalf("unexpected reports: %+v", fake.results)
	}
}

func TestWorkerLoopEnforcesSlotCapReportsHeartbeatsHandlesStaleAndDrains(t *testing.T) {
	fake := newFakeSpringServer("secret-token")
	defer fake.srv.Close()

	for i := 1; i <= 6; i++ {
		fake.queue = append(fake.queue, ClaimedTask{
			TaskID:    fmt.Sprintf("task-%d", i),
			Attempt:   1,
			LeaseHash: fmt.Sprintf("hash-%d", i),
		})
	}
	fake.staleTaskIDs["task-2"] = true

	client, err := NewClient(Config{
		BaseURL:       fake.srv.URL,
		Token:         "secret-token",
		WorkerID:      "go-w1",
		CapabilityKey: "algo:cpp",
		TotalSlots:    2,
		PollInterval:  10 * time.Millisecond,
		RenewInterval: 20 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}

	var completed atomic.Int64
	loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
		cur := fake.activeExec.Add(1)
		for {
			prev := fake.maxObserved.Load()
			if cur <= prev || fake.maxObserved.CompareAndSwap(prev, cur) {
				break
			}
		}
		defer fake.activeExec.Add(-1)
		if task.TaskID == "task-3" {
			panic("simulated executor panic must still release slot")
		}
		time.Sleep(45 * time.Millisecond)
		completed.Add(1)
		return ResultPayload{
			RevisionID:    "rev-1",
			Verdict:       "AC",
			PublicResult:  map[string]any{"passed": 1},
			PrivateResult: map[string]any{},
		}, nil
	})

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- loop.Run(ctx) }()

	deadline := time.Now().Add(15 * time.Second)
	drained := false
	for time.Now().Before(deadline) {
		fake.mu.Lock()
		remaining := len(fake.queue)
		resCount := len(fake.results)
		hbCount := len(fake.heartbeats)
		fake.mu.Unlock()
		if remaining == 0 && completed.Load() == 5 && resCount == 4 &&
			loop.StaleRejections() == 1 && loop.FreeSlots() == 2 &&
			hbCount >= 4 && fake.renewCount.Load() >= 1 {
			drained = true
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if !drained {
		// Fail fast with the observed counters instead of racing cancel() against
		// an undrained loop (BUG-01B: -race under parallel CPU load needs headroom,
		// but a real leak must still fail deterministically).
		fake.mu.Lock()
		remaining := len(fake.queue)
		resCount := len(fake.results)
		hbCount := len(fake.heartbeats)
		fake.mu.Unlock()
		cancel()
		<-done
		t.Fatalf(
			"worker loop did not drain within 15s: remaining=%d completed=%d results=%d stale=%d free=%d heartbeats=%d renews=%d",
			remaining, completed.Load(), resCount, loop.StaleRejections(), loop.FreeSlots(), hbCount, fake.renewCount.Load(),
		)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("expected clean drain, got %v", err)
	}

	if loop.PeakInUse() > 2 || fake.maxObserved.Load() > 2 {
		t.Fatalf("slot cap exceeded: peak=%d maxObserved=%d", loop.PeakInUse(), fake.maxObserved.Load())
	}
	if loop.FreeSlots() != 2 {
		t.Fatalf("leaked slots after drain: free=%d want=2", loop.FreeSlots())
	}
	if fake.renewCount.Load() == 0 {
		t.Fatal("expected at least one lease renewal during execution")
	}

	fake.mu.Lock()
	hbCount := len(fake.heartbeats)
	resCount := len(fake.results)
	lastHbFree := int(fake.heartbeats[hbCount-1]["freeSlots"].(float64))
	fake.mu.Unlock()

	if hbCount < 4 {
		t.Fatalf("expected multiple heartbeats, got %d", hbCount)
	}
	// Slots are released locally. A stopped worker must advertise no capacity.
	if lastHbFree != 0 {
		t.Fatalf("expected retired heartbeat freeSlots=0, got %d", lastHbFree)
	}
	// 6 queued - 1 panic (task-3) - 1 stale (task-2) = 4 accepted results.
	if resCount != 4 {
		t.Fatalf("expected 4 accepted results, got %d", resCount)
	}
	if loop.StaleRejections() != 1 || loop.IdempotentReplays() != 0 {
		t.Fatalf("expected stale=1 replays=0, got stale=%d replays=%d", loop.StaleRejections(), loop.IdempotentReplays())
	}
}

func TestHandoffClaimPayloadResultIdempotencyCancelStatusAndRequeue(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/internal/judging/claim", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(TokenHeader) != "tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(ClaimedTask{
			TaskID: "task-1", Generation: 2, Attempt: 1, LeaseHash: "lease-1",
			JobPayload: map[string]any{"runtimeId": "cpp", "limits": map[string]any{"wallMs": float64(10000)}},
		})
	})
	mux.HandleFunc("/internal/judging/result", func(w http.ResponseWriter, r *http.Request) {
		var body ResultPayload
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch body.IdempotencyKey {
		case "conflict":
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"error":{"code":"RESULT_CONFLICT"}}`))
		case "gen":
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"error":{"code":"INVALID_GENERATION"}}`))
		case "replay":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"outcome":"ACCEPTED","idempotentReplay":true}`))
		default:
			if body.Generation != 2 || body.PhaseTimingsMs == nil || body.PhaseTimingsMs.Total != 190 {
				t.Errorf("unexpected result payload: %+v", body)
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"outcome":"ACCEPTED","idempotentReplay":false}`))
		}
	})
	mux.HandleFunc("/internal/judging/cancel", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["taskId"] == "done" {
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"error":{"code":"TASK_NOT_CANCELLABLE"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"outcome":"CANCELLED"}`))
	})
	mux.HandleFunc("/internal/judging/tasks/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get(TokenHeader) != "tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"taskId":"task-1","status":"leased","attempt":1,"generation":2,"jobPayload":{"runtimeId":"cpp"}}`))
	})
	mux.HandleFunc("/internal/judging/requeue", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"requeued":2,"deadLettered":1}`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	client, err := NewClient(Config{
		BaseURL: srv.URL, Token: "tok", WorkerID: "go-w1", CapabilityKey: "stdin_stdout:cpp", TotalSlots: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	task, err := client.Claim(ctx)
	if err != nil || task == nil || task.JobPayload["runtimeId"] != "cpp" {
		t.Fatalf("claim payload missing: task=%+v err=%v", task, err)
	}
	res := ResultPayload{RevisionID: "rev", Verdict: "AC", IdempotencyKey: "first", Generation: 2,
		PhaseTimingsMs: &PhaseTimingsMs{Total: 190}}
	out, err := client.ReportResultOutcome(ctx, res)
	if err != nil || !out.Accepted || out.IdempotentReplay {
		t.Fatalf("first result outcome=%+v err=%v", out, err)
	}
	res.IdempotencyKey = "replay"
	out, err = client.ReportResultOutcome(ctx, res)
	if err != nil || !out.Accepted || !out.IdempotentReplay {
		t.Fatalf("replay outcome=%+v err=%v", out, err)
	}
	res.IdempotencyKey = "conflict"
	if _, err := client.ReportResultOutcome(ctx, res); !errors.Is(err, ErrResultConflict) {
		t.Fatalf("expected ErrResultConflict, got %v", err)
	}
	res.IdempotencyKey = "gen"
	if _, err := client.ReportResultOutcome(ctx, res); !errors.Is(err, ErrInvalidGeneration) {
		t.Fatalf("expected ErrInvalidGeneration, got %v", err)
	}
	if err := client.Cancel(ctx, "task-1"); err != nil {
		t.Fatalf("cancel failed: %v", err)
	}
	if err := client.Cancel(ctx, "done"); !errors.Is(err, ErrTaskNotCancellable) {
		t.Fatalf("expected ErrTaskNotCancellable, got %v", err)
	}
	view, err := client.TaskStatus(ctx, "task-1")
	if err != nil || view == nil || view.Status != "leased" || view.JobPayload["runtimeId"] != "cpp" {
		t.Fatalf("status=%+v err=%v", view, err)
	}
	summary, err := client.RequeueExpired(ctx)
	if err != nil || summary.Requeued != 2 || summary.DeadLettered != 1 {
		t.Fatalf("requeue summary=%+v err=%v", summary, err)
	}
}

func TestWorkerLoopReportsSEOnSandboxTimeoutAndCleanupFailedWhenEnabled(t *testing.T) {
	fake := newFakeSpringServer("tok")
	defer fake.srv.Close()
	fake.queue = []ClaimedTask{
		{TaskID: "t-timeout", Generation: 1, Attempt: 1, LeaseHash: "lh-1", JobPayload: map[string]any{"revisionId": "rev-to"}},
		{TaskID: "t-clean", Generation: 1, Attempt: 1, LeaseHash: "lh-2", JobPayload: map[string]any{"revisionId": "rev-cf"}},
	}
	releaseHung := make(chan struct{})
	client, err := NewClient(Config{
		BaseURL: fake.srv.URL, Token: "tok", WorkerID: "w-se", CapabilityKey: "stdin_stdout:python",
		TotalSlots: 2, PollInterval: 5 * time.Millisecond,
		TaskDeadline: 60 * time.Millisecond, CleanupTimeout: 30 * time.Millisecond,
		ReportInfraSEOnTimeout: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	loop := NewWorkerLoop(client, func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
		if task.TaskID == "t-timeout" {
			<-ctx.Done()
			return ResultPayload{}, ctx.Err()
		}
		<-releaseHung
		return ResultPayload{Verdict: "AC"}, nil
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- loop.Run(ctx) }()

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		fake.mu.Lock()
		n := len(fake.results)
		fake.mu.Unlock()
		if n >= 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	if runErr := <-done; runErr != nil {
		t.Fatalf("WorkerLoop.Run error: %v", runErr)
	}
	close(releaseHung)
	pollDeadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(pollDeadline) {
		if loop.BudgetUsedBytes() == 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if loop.BudgetUsedBytes() != 0 {
		t.Fatalf("expected RAM reservation released after hung executor exited, got %d", loop.BudgetUsedBytes())
	}
	if loop.QuarantinedSlots() != 1 {
		t.Fatalf("expected 1 quarantined slot for CLEANUP_FAILED, got %d", loop.QuarantinedSlots())
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	byTask := map[string]ResultPayload{}
	for _, r := range fake.results {
		byTask[r.TaskID] = r
	}
	if byTask["t-timeout"].Verdict != "SE" || byTask["t-timeout"].InfraErrorCode != "SANDBOX_TIMEOUT" {
		t.Fatalf("expected SE SANDBOX_TIMEOUT, got %+v", byTask["t-timeout"])
	}
	if byTask["t-clean"].Verdict != "SE" || byTask["t-clean"].InfraErrorCode != "CLEANUP_FAILED" {
		t.Fatalf("expected SE CLEANUP_FAILED, got %+v", byTask["t-clean"])
	}
}
