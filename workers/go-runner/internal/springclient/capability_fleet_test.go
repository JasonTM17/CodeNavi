package springclient

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fleetProbe is a minimal Spring judging peer: it records every heartbeat and
// claim by capabilityKey and hands out one task per capability.
type fleetProbe struct {
	mu         sync.Mutex
	heartbeat  map[string]int
	claims     map[string]int
	remaining  map[string]int
	results    int
	totalSlots int
}

func newFleetProbe(capabilities []string) *fleetProbe {
	probe := &fleetProbe{
		heartbeat:  map[string]int{},
		claims:     map[string]int{},
		remaining:  map[string]int{},
		totalSlots: 2,
	}
	for _, capability := range capabilities {
		probe.remaining[capability] = 1
	}
	return probe
}

func (p *fleetProbe) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/internal/judging/heartbeat", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			CapabilityKey string `json:"capabilityKey"`
			FreeSlots     int    `json:"freeSlots"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		p.mu.Lock()
		p.heartbeat[body.CapabilityKey]++
		p.mu.Unlock()
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{}`))
	})
	mux.HandleFunc("/internal/judging/claim", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			CapabilityKey string `json:"capabilityKey"`
			WorkerID      string `json:"workerId"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		p.mu.Lock()
		defer p.mu.Unlock()
		p.claims[body.CapabilityKey]++
		if p.remaining[body.CapabilityKey] <= 0 {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		index := p.remaining[body.CapabilityKey]
		p.remaining[body.CapabilityKey]--
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"taskId":     fmt.Sprintf("task-%s-%d", body.CapabilityKey, index),
			"attempt":    1,
			"leaseHash":  "lease-" + body.CapabilityKey,
			"generation": 1,
			"jobPayload": map[string]any{"capabilityKey": body.CapabilityKey},
		})
	})
	mux.HandleFunc("/internal/judging/renew", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"leaseUntil": time.Now().Add(time.Minute).UTC().Format(time.RFC3339)})
	})
	mux.HandleFunc("/internal/judging/result", func(w http.ResponseWriter, r *http.Request) {
		p.mu.Lock()
		p.results++
		p.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"accepted": true, "outcome": "ACCEPTED"})
	})
	return mux
}

func (p *fleetProbe) snapshot() (map[string]int, map[string]int, int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	heartbeat := map[string]int{}
	claims := map[string]int{}
	for key, value := range p.heartbeat {
		heartbeat[key] = value
	}
	for key, value := range p.claims {
		claims[key] = value
	}
	return heartbeat, claims, p.results
}

func waitFor(t *testing.T, timeout time.Duration, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

// A03: a multi-capability worker registers a heartbeat and claims work for every
// declared capability, while the shared gate admits no more concurrent tasks
// than the process-wide slot budget (2), never 2 per capability (6).
func TestFleetClaimsForEveryCapabilityWithinOneSharedSlotBudget(t *testing.T) {
	capabilities := []string{"stdin_stdout:cpp", "function:python", "design_pattern:java"}
	probe := newFleetProbe(capabilities)
	server := httptest.NewServer(probe.handler())
	defer server.Close()

	var running atomic.Int64
	var peak atomic.Int64
	var executions atomic.Int64

	exec := func(ctx context.Context, task ClaimedTask) (ResultPayload, error) {
		cur := running.Add(1)
		for {
			prev := peak.Load()
			if cur <= prev || peak.CompareAndSwap(prev, cur) {
				break
			}
		}
		defer running.Add(-1)
		select {
		case <-time.After(60 * time.Millisecond):
		case <-ctx.Done():
		}
		executions.Add(1)
		return ResultPayload{TaskID: task.TaskID, Attempt: task.Attempt, LeaseHash: task.LeaseHash, Generation: task.Generation, Verdict: "AC"}, nil
	}

	runners := make([]CapabilityRunner, 0, len(capabilities))
	for _, capability := range capabilities {
		client, err := NewClient(Config{
			BaseURL:         server.URL,
			Token:           "worker-token-for-tests",
			WorkerID:        "go-runner-a",
			CapabilityKey:   capability,
			TotalSlots:      2,
			LeaseTTLSeconds: 30,
			PollInterval:    10 * time.Millisecond,
		})
		if err != nil {
			t.Fatalf("client for %s: %v", capability, err)
		}
		runners = append(runners, CapabilityRunner{Client: client, Exec: exec})
	}

	fleet, err := NewFleet(runners)
	if err != nil {
		t.Fatalf("NewFleet: %v", err)
	}
	defer fleet.Close()
	if got := fleet.Capabilities(); len(got) != len(capabilities) {
		t.Fatalf("fleet capabilities = %v, want %v", got, capabilities)
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- fleet.Run(ctx) }()

	_, _, results := probe.snapshot()
	waitFor(t, 5*time.Second, "all capability results", func() bool {
		_, _, results = probe.snapshot()
		return results >= len(capabilities)
	})
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("fleet Run returned %v after a clean cancel", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("fleet did not stop after cancel")
	}

	heartbeat, claims, _ := probe.snapshot()
	for _, capability := range capabilities {
		if heartbeat[capability] == 0 {
			t.Fatalf("no heartbeat registered for %q: %v", capability, heartbeat)
		}
		if claims[capability] == 0 {
			t.Fatalf("no claim served for %q: %v", capability, claims)
		}
	}
	if got := peak.Load(); got > 2 {
		t.Fatalf("peak concurrent executions = %d, a shared 2-slot budget must never admit 2 per capability", got)
	}
	if got := executions.Load(); got != int64(len(capabilities)) {
		t.Fatalf("executions = %d, want %d", got, len(capabilities))
	}
}

func TestFleetRejectsMismatchedAdmissionIdentityAndDuplicates(t *testing.T) {
	base := Config{
		BaseURL:         "http://spring-server:8080",
		Token:           "worker-token-for-tests",
		WorkerID:        "go-runner-a",
		CapabilityKey:   "stdin_stdout:cpp",
		TotalSlots:      2,
		LeaseTTLSeconds: 30,
	}
	cpp, err := NewClient(base)
	if err != nil {
		t.Fatalf("cpp client: %v", err)
	}
	smaller := base
	smaller.CapabilityKey = "function:python"
	smaller.TotalSlots = 4
	other, err := NewClient(smaller)
	if err != nil {
		t.Fatalf("python client: %v", err)
	}
	if _, err := NewFleet([]CapabilityRunner{{Client: cpp}, {Client: other}}); err == nil ||
		!strings.Contains(err.Error(), "admission identity") {
		t.Fatalf("fleet must reject a capability with a different slot budget, got %v", err)
	}
	if _, err := NewFleet([]CapabilityRunner{{Client: cpp}, {Client: cpp}}); err == nil ||
		!strings.Contains(err.Error(), "duplicate capability") {
		t.Fatalf("fleet must reject the same capability twice, got %v", err)
	}
	if _, err := NewFleet(nil); err == nil {
		t.Fatal("an empty fleet must be rejected")
	}
}
