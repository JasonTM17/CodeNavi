package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

const (
	v3Token  = "v3-worker-token-0123456789abcdef"
	v3Worker = "go-runner-v3"
	v3TaskID = "01950000-0000-7000-8000-0000000009a1"
	v3Lease  = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
)

type inputRequest struct {
	WorkerID  string `json:"workerId"`
	Attempt   int    `json:"attempt"`
	LeaseHash string `json:"leaseHash"`
}

func newInputServer(t *testing.T, respond func(inputRequest) (int, any), seen *[]inputRequest) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !strings.HasPrefix(r.URL.Path, "/internal/judging/v1/tasks/") ||
			!strings.HasSuffix(r.URL.Path, "/input") {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("X-CodeNavi-Worker-Token") != v3Token {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"code":"WORKER_AUTH_FAILED"}}`))
			return
		}
		raw, _ := io.ReadAll(io.LimitReader(r.Body, 64*1024))
		var req inputRequest
		if err := json.Unmarshal(raw, &req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if seen != nil {
			*seen = append(*seen, req)
		}
		status, body := respond(req)
		if body == nil {
			w.WriteHeader(status)
			return
		}
		encoded, _ := json.Marshal(body)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(status)
		_, _ = w.Write(encoded)
	}))
	t.Cleanup(server.Close)
	return server
}

func newV3Engine(t *testing.T, baseURL string) *nativeEngine {
	t.Helper()
	eng, err := newNativeEngine("stdin_stdout:python", t.TempDir(), "")
	if err != nil {
		t.Fatalf("newNativeEngine: %v", err)
	}
	if err := eng.setSpringControl(baseURL, v3Token, v3Worker); err != nil {
		t.Fatalf("setSpringControl: %v", err)
	}
	return eng
}

func claimed(attempt int, lease string, payload map[string]any) springclient.ClaimedTask {
	return springclient.ClaimedTask{
		TaskID: v3TaskID, Attempt: attempt, LeaseHash: lease, Generation: 1, JobPayload: payload,
	}
}

// V3-P1-T01 (worker half): after a claim the payload carries no learner data;
// the runner fetches source/custom input over the lease-bound /input endpoint.
func TestFetchTaskInputIsLeaseBoundAndRequiredWhenSourceIsEmpty(t *testing.T) {
	var seen []inputRequest
	server := newInputServer(t, func(req inputRequest) (int, any) {
		if req.WorkerID != v3Worker || req.Attempt != 1 || req.LeaseHash != v3Lease {
			return http.StatusConflict, map[string]any{"error": map[string]any{"code": "STALE_LEASE"}}
		}
		return http.StatusOK, map[string]any{
			"sourceCode":     "print(int(input()) + 1)\n",
			"customInput":    nil,
			"manifestDigest": "",
		}
	}, &seen)
	eng := newV3Engine(t, server.URL)

	res, err := eng.execute(context.Background(), claimed(1, v3Lease, map[string]any{
		"mode": "stdin_stdout", "runtimeId": "python", "purpose": "submit", "revisionId": "rev-v3",
		"comparison": map[string]any{"kind": "tokens"},
		"testcases":  []map[string]any{{"id": "c1", "input": "41\n", "expected": "42\n"}},
	}))
	if err != nil {
		t.Fatalf("execute with /input source failed: %v", err)
	}
	if res.Verdict != "AC" {
		t.Fatalf("expected AC from the fetched source, got %+v", res)
	}
	if len(seen) != 1 || seen[0].WorkerID != v3Worker || seen[0].Attempt != 1 || seen[0].LeaseHash != v3Lease {
		t.Fatalf("lease proof was not sent exactly once: %+v", seen)
	}
}

func TestFetchTaskInputFailsClosedOnStaleLeaseAndBadToken(t *testing.T) {
	server := newInputServer(t, func(req inputRequest) (int, any) {
		return http.StatusConflict, map[string]any{"error": map[string]any{"code": "LEASE_EXPIRED"}}
	}, nil)
	eng := newV3Engine(t, server.URL)

	_, err := eng.execute(context.Background(), claimed(7, v3Lease, map[string]any{
		"mode": "stdin_stdout", "runtimeId": "python", "purpose": "submit", "revisionId": "rev-v3",
	}))
	if err == nil || !strings.Contains(err.Error(), "LEASE_LOST") {
		t.Fatalf("expired lease must fail closed, got %v", err)
	}

	if err := eng.setSpringControl(server.URL, "wrong-token", v3Worker); err != nil {
		t.Fatalf("setSpringControl: %v", err)
	}
	_, err = eng.execute(context.Background(), claimed(1, v3Lease, map[string]any{
		"mode": "stdin_stdout", "runtimeId": "python", "purpose": "submit", "revisionId": "rev-v3",
	}))
	if err == nil || !strings.Contains(err.Error(), "WORKER_AUTH_FAILED") {
		t.Fatalf("bad worker token must fail closed, got %v", err)
	}
}

func TestInlineCustomInputIsRejectedAndBoundedCustomRunExecutesOnce(t *testing.T) {
	eng := newV3Engine(t, "http://127.0.0.1:1")

	_, err := eng.execute(context.Background(), claimed(1, v3Lease, map[string]any{
		"mode": "stdin_stdout", "runtimeId": "python", "purpose": "run", "revisionId": "rev-v3",
		"source": "print(input())\n", "customInput": "inline-echo\n",
	}))
	if err == nil || !strings.Contains(err.Error(), "inline customInput") {
		t.Fatalf("inline customInput must be rejected, got %v", err)
	}

	server := newInputServer(t, func(inputRequest) (int, any) {
		return http.StatusOK, map[string]any{
			"sourceCode":     "import sys\ndata = sys.stdin.read()\nprint('OUT:' + data.strip())\n",
			"customInput":    "hello-v3\n",
			"manifestDigest": "",
		}
	}, nil)
	if err := eng.setSpringControl(server.URL, v3Token, v3Worker); err != nil {
		t.Fatalf("setSpringControl: %v", err)
	}

	res, err := eng.execute(context.Background(), claimed(1, v3Lease, map[string]any{
		"mode": "stdin_stdout", "runtimeId": "python", "purpose": "run", "revisionId": "rev-v3",
	}))
	if err != nil {
		t.Fatalf("custom run failed: %v", err)
	}
	if res.Verdict != "AC" || res.PublicResult["reasonCode"] != "CUSTOM_RUN_EXECUTED" {
		t.Fatalf("custom run must return the observable AC, got %+v", res)
	}
	if out, _ := res.PublicResult["stdout"].(string); !strings.Contains(out, "OUT:hello-v3") {
		t.Fatalf("custom run must expose the single stdin invocation stdout, got %+v", res.PublicResult)
	}
	if _, hasScore := res.PublicResult["score"]; hasScore {
		t.Fatalf("custom run must never produce a score: %+v", res.PublicResult)
	}
	if res.Score != nil || res.Stars != nil {
		t.Fatalf("custom run must never award score/stars: %+v", res)
	}
}

func TestFetchTaskInputRejectsOversizedCustomInput(t *testing.T) {
	server := newInputServer(t, func(inputRequest) (int, any) {
		big := strings.Repeat("x", 65537)
		return http.StatusOK, map[string]any{"sourceCode": "print(1)\n", "customInput": big}
	}, nil)
	eng := newV3Engine(t, server.URL)

	_, err := eng.execute(context.Background(), claimed(1, v3Lease, map[string]any{
		"mode": "stdin_stdout", "runtimeId": "python", "purpose": "run", "revisionId": "rev-v3",
	}))
	if err == nil || !strings.Contains(err.Error(), "65536") {
		t.Fatalf("customInput above 65536 bytes must be rejected, got %v", err)
	}
}

func TestFetchTaskInputRejectsMalformedManifestDigest(t *testing.T) {
	server := newInputServer(t, func(inputRequest) (int, any) {
		return http.StatusOK, map[string]any{
			"sourceCode":     "print(1)\n",
			"manifestDigest": "sha256:not-a-digest",
		}
	}, nil)
	eng := newV3Engine(t, server.URL)

	_, err := eng.execute(context.Background(), claimed(1, v3Lease, map[string]any{
		"mode": "stdin_stdout", "runtimeId": "python", "purpose": "submit", "revisionId": "rev-v3",
	}))
	if err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatalf("malformed manifestDigest must be rejected, got %v", err)
	}
}
