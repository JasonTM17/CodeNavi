package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

// TestSQLRouteOwnership verifies B09: sql_query is owned exclusively by
// workers/sql pull-worker. Go refuses sql_query:* at startup/probe/execute and
// makes zero direct HTTP calls even when CODENAVI_SQL_URL is configured.
func TestSQLRouteOwnership(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	t.Setenv("CODENAVI_SQL_URL", srv.URL)
	t.Setenv("CODENAVI_SQL_TOKEN", "synthetic-sql-token-0123456789abcdef")

	for _, rt := range []string{"postgresql", "mysql"} {
		capKey := "sql_query:" + rt
		if _, err := newNativeEngine(capKey, t.TempDir(), ""); err == nil || !strings.Contains(err.Error(), "pull-worker") {
			t.Fatalf("newNativeEngine(%s) must reject retired SQL route, got err=%v", capKey, err)
		}

		cfg, err := parseWorkerCLI([]string{
			"-spring-url", srv.URL,
			"-token", "tok-sql",
			"-worker-id", "go-sql-attempt",
			"-capability", capKey,
			"-workspace-root", t.TempDir(),
		}, func(string) string { return "" })
		if err != nil {
			t.Fatalf("parseWorkerCLI unexpected error: %v", err)
		}
		if _, _, err := newWorkerRuntime(cfg); err == nil || !strings.Contains(err.Error(), "pull-worker") {
			t.Fatalf("newWorkerRuntime(%s) must fail closed before claim, got err=%v", capKey, err)
		}
	}

	// Defense-in-depth: even a manually constructed nativeEngine with mode=sql_query refuses probe & execute.
	forced := &nativeEngine{capability: "sql_query:postgresql", mode: "sql_query", runtimeID: "postgresql"}
	if err := forced.probe(context.Background()); err == nil {
		t.Fatal("forced sql_query probe must fail closed")
	}
	if _, err := forced.execute(context.Background(), springclient.ClaimedTask{
		TaskID: "t-sql", Attempt: 1,
		JobPayload: map[string]any{
			"mode": "sql_query", "runtimeId": "postgresql", "purpose": "run",
			"revisionId": "rev-1", "source": "SELECT 1",
		},
	}); err == nil {
		t.Fatal("forced sql_query execute must fail closed")
	}

	if hits.Load() != 0 {
		t.Fatalf("Go must never issue direct HTTP calls to SQL worker, observed %d requests", hits.Load())
	}
}

// TestSQLHTTPStatus verifies B10: HTTP status is checked BEFORE JSON decode;
// 429/503 map to retryable infra errors without empty verdicts; 400/401 fail
// without echoing raw payloads; empty/corrupt/mismatched/invalid-verdict 200
// responses never complete as success.
func TestSQLHTTPStatus(t *testing.T) {
	cases := []struct {
		name      string
		status    int
		body      string
		wantCode  string
		retryable bool
	}{
		{"429 capacity exceeded", 429, `{"error":"WORKER_CAPACITY_EXCEEDED"}`, "WORKER_CAPACITY_EXCEEDED", true},
		{"503 unavailable", 503, `{"error":"SQL_WORKER_UNAVAILABLE"}`, "SQL_WORKER_UNAVAILABLE", true},
		{"400 bad request secret hidden", 400, `{"error":"INVALID_CONTRACT","secret":"LEAK_GUARD"}`, "INVALID_CONTRACT", false},
		{"401 unauthorized", 401, `{"error":"UNAUTHORIZED"}`, "WORKER_AUTH_FAILED", false},
		{"409 conflict", 409, `{"error":"ATTEMPT_ALREADY_RUNNING"}`, "ATTEMPT_CONFLICT", false},
		{"200 empty body", 200, ``, "EMPTY_HTTP_BODY", false},
		{"200 corrupt json", 200, `{broken`, "INVALID_JSON_RESPONSE", false},
		{"200 empty verdict", 200, `{"taskId":"task-1","attempt":1,"verdict":""}`, "INVALID_VERDICT", false},
		{"200 unknown verdict", 200, `{"taskId":"task-1","attempt":1,"verdict":"BOGUS"}`, "INVALID_VERDICT", false},
		{"200 missing taskId", 200, `{"attempt":1,"verdict":"AC"}`, "IDENTITY_MISMATCH", false},
		{"200 missing attempt", 200, `{"taskId":"task-1","verdict":"AC"}`, "IDENTITY_MISMATCH", false},
		{"200 wrong taskId", 200, `{"taskId":"other-task","attempt":1,"verdict":"AC"}`, "IDENTITY_MISMATCH", false},
		{"200 wrong attempt", 200, `{"taskId":"task-1","attempt":9,"verdict":"AC"}`, "IDENTITY_MISMATCH", false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			out, err := decodeStrictWorkerHTTPResult(tc.status, []byte(tc.body), "task-1", 1, "rev-1")
			if err == nil {
				t.Fatalf("expected error for %s, got result %+v", tc.name, out)
			}
			if out.Verdict != "" {
				t.Fatalf("failed decode must never return a verdict, got %q", out.Verdict)
			}
			var httpErr *WorkerHTTPError
			if !errors.As(err, &httpErr) {
				t.Fatalf("expected *WorkerHTTPError, got %T (%v)", err, err)
			}
			if httpErr.Code != tc.wantCode || httpErr.Retryable != tc.retryable {
				t.Fatalf("got code=%q retryable=%t, want code=%q retryable=%t", httpErr.Code, httpErr.Retryable, tc.wantCode, tc.retryable)
			}
			if strings.Contains(err.Error(), "LEAK_GUARD") {
				t.Fatalf("error must never echo raw payload: %s", err.Error())
			}
		})
	}

	// Valid 200 response with matching identity and approved verdict succeeds.
	ok, err := decodeStrictWorkerHTTPResult(
		200,
		[]byte(`{"taskId":"task-1","attempt":1,"verdict":"AC","publicResult":{"passed":1,"total":1}}`),
		"task-1", 1, "rev-1",
	)
	if err != nil || ok.Verdict != "AC" || ok.RevisionID != "rev-1" {
		t.Fatalf("expected valid AC result, got out=%+v err=%v", ok, err)
	}
}
