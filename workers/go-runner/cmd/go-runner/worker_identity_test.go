package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

func TestResolvedWorkerIdentity(t *testing.T) {
	t.Run("flag-only ignores missing env and propagates to heartbeat, claim, input, and complete", func(t *testing.T) {
		var mu sync.Mutex
		seenIDs := map[string]string{}
		claimedOnce := false
		done := make(chan struct{}, 1)

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get(springclient.TokenHeader) != "tok-flag-only" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			raw, _ := io.ReadAll(io.LimitReader(r.Body, 64*1024))
			var body map[string]any
			_ = json.Unmarshal(raw, &body)
			w.Header().Set("Content-Type", "application/json")
			switch {
			case r.URL.Path == "/internal/judging/heartbeat":
				mu.Lock()
				seenIDs["heartbeat"], _ = body["workerId"].(string)
				mu.Unlock()
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"ok":true}`))
			case r.URL.Path == "/internal/judging/claim":
				mu.Lock()
				seenIDs["claim"], _ = body["workerId"].(string)
				already := claimedOnce
				claimedOnce = true
				mu.Unlock()
				if already {
					w.WriteHeader(http.StatusNoContent)
					return
				}
				w.WriteHeader(http.StatusOK)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"taskId":     v3TaskID,
					"domainId":   "default",
					"recordId":   "rec-b08",
					"generation": 1,
					"attempt":    1,
					"priority":   10,
					"leaseHash":  v3Lease,
					"leaseUntil": time.Now().Add(30 * time.Second).UTC().Format(time.RFC3339),
					"jobPayload": map[string]any{
						"mode":       "stdin_stdout",
						"runtimeId":  "python",
						"purpose":    "submit",
						"revisionId": "rev-b08",
						"comparison": map[string]any{"kind": "tokens"},
						"testcases":  []map[string]any{{"id": "1", "input": "7\n", "expected": "7\n"}},
					},
				})
			case strings.HasSuffix(r.URL.Path, "/input"):
				mu.Lock()
				seenIDs["input"], _ = body["workerId"].(string)
				mu.Unlock()
				if body["workerId"] != "flag-worker-1" || body["leaseHash"] != v3Lease {
					w.WriteHeader(http.StatusConflict)
					_, _ = w.Write([]byte(`{"error":{"code":"LEASE_LOST"}}`))
					return
				}
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"sourceCode":"print(input())\n","customInput":null,"manifestDigest":""}`))
			case r.URL.Path == "/internal/judging/result":
				mu.Lock()
				seenIDs["result"] = body["verdict"].(string)
				mu.Unlock()
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write([]byte(`{"accepted":true,"outcome":"ACCEPTED","idempotentReplay":false}`))
				select {
				case done <- struct{}{}:
				default:
				}
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		// Deliberately poison process env to ensure fetchTaskInput never reads it.
		t.Setenv("CODENAVI_WORKER_ID", "poison-env-worker")
		t.Setenv("CODENAVI_SPRING_URL", "http://127.0.0.1:1")
		t.Setenv("CODENAVI_WORKER_TOKEN", "poison-env-token")

		cfg, err := parseWorkerCLI([]string{
			"-spring-url", srv.URL,
			"-token", "tok-flag-only",
			"-worker-id", "flag-worker-1",
			"-capability", "stdin_stdout:python",
			"-workspace-root", t.TempDir(),
		}, func(string) string { return "" })
		if err != nil {
			t.Fatalf("parseWorkerCLI flag-only failed: %v", err)
		}
		eng, client, err := newWorkerRuntime(cfg)
		if err != nil {
			t.Fatalf("newWorkerRuntime failed: %v", err)
		}

		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		loop := springclient.NewWorkerLoop(client, func(ctx context.Context, task springclient.ClaimedTask) (springclient.ResultPayload, error) {
			return eng.execute(ctx, task)
		})
		go func() {
			_ = loop.Run(ctx)
		}()
		select {
		case <-done:
			cancel()
		case <-ctx.Done():
			t.Fatalf("worker loop did not complete task before timeout; seen=%+v", seenIDs)
		}

		mu.Lock()
		defer mu.Unlock()
		for _, stage := range []string{"heartbeat", "claim", "input"} {
			if seenIDs[stage] != "flag-worker-1" {
				t.Fatalf("stage %s received workerId=%q, want %q (all=%+v)", stage, seenIDs[stage], "flag-worker-1", seenIDs)
			}
		}
		if seenIDs["result"] != "AC" {
			t.Fatalf("expected AC completion, got %+v", seenIDs)
		}
	})

	t.Run("env-only resolves identity cleanly", func(t *testing.T) {
		env := map[string]string{
			"CODENAVI_SPRING_URL":   "http://127.0.0.1:18080",
			"CODENAVI_WORKER_TOKEN": "tok-env",
			"CODENAVI_WORKER_ID":    "env-worker-2",
			"CODENAVI_CAPABILITY":   "stdin_stdout:python",
		}
		cfg, err := parseWorkerCLI(nil, func(k string) string { return env[k] })
		if err != nil {
			t.Fatalf("parseWorkerCLI env-only failed: %v", err)
		}
		if cfg.WorkerID != "env-worker-2" || cfg.Token != "tok-env" || cfg.SpringURL != "http://127.0.0.1:18080" {
			t.Fatalf("unexpected resolved env config: %+v", cfg)
		}
	})

	t.Run("flag overrides conflicting env value", func(t *testing.T) {
		env := map[string]string{
			"CODENAVI_SPRING_URL":   "http://127.0.0.1:18081",
			"CODENAVI_WORKER_TOKEN": "tok-env",
			"CODENAVI_WORKER_ID":    "env-worker-old",
			"CODENAVI_CAPABILITY":   "stdin_stdout:python",
		}
		cfg, err := parseWorkerCLI([]string{"-worker-id", "flag-worker-new"}, func(k string) string { return env[k] })
		if err != nil {
			t.Fatalf("parseWorkerCLI override failed: %v", err)
		}
		if cfg.WorkerID != "flag-worker-new" {
			t.Fatalf("flag must override env, got %q", cfg.WorkerID)
		}
	})

	t.Run("missing identity fails before claim", func(t *testing.T) {
		env := map[string]string{
			"CODENAVI_SPRING_URL":   "http://127.0.0.1:18082",
			"CODENAVI_WORKER_TOKEN": "tok-env",
			"CODENAVI_CAPABILITY":   "stdin_stdout:python",
		}
		if _, err := parseWorkerCLI(nil, func(k string) string { return env[k] }); err == nil {
			t.Fatal("expected missing worker identity to fail before claim")
		}
	})

	t.Run("wrong lease is rejected fail-closed on input fetch", func(t *testing.T) {
		server := newInputServer(t, func(req inputRequest) (int, any) {
			if req.LeaseHash != v3Lease {
				return http.StatusConflict, map[string]any{"error": map[string]any{"code": "STALE_LEASE"}}
			}
			return http.StatusOK, map[string]any{"sourceCode": "print(1)\n"}
		}, nil)
		eng := newV3Engine(t, server.URL)
		wrongLease := strings.Repeat("b", 64)
		_, err := eng.fetchTaskInput(context.Background(), claimed(1, wrongLease, nil))
		if err == nil || !strings.Contains(err.Error(), "LEASE_LOST") {
			t.Fatalf("wrong lease must be rejected with LEASE_LOST, got %v", err)
		}
	})
}
