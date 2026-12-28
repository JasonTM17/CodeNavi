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
	fake.failReports.Store(2)
	if err := loop.report(ctx, result); err == nil {
		t.Fatal("persistent delivery failure was swallowed")
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.results) != 1 || fake.results[0].TaskID != result.TaskID ||
		fake.results[0].Attempt != result.Attempt || fake.results[0].LeaseHash != result.LeaseHash {
		t.Fatalf("unexpected accepted results: %+v", fake.results)
	}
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

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		fake.mu.Lock()
		remaining := len(fake.queue)
		fake.mu.Unlock()
		if remaining == 0 && completed.Load() == 5 {
			break
		}
		time.Sleep(15 * time.Millisecond)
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
