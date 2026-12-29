package main

import (
	"context"
	"io"
	"strings"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

func TestLocalAdapterEnvironmentIsCapabilityScoped(t *testing.T) {
	keys := []string{"CODENAVI_LOCAL_FREE_SOURCE", "CODENAVI_MYSQL_IMAGE_DIGEST", "CODENAVI_SQL_IMAGE_DIGEST",
		"CODENAVI_SQL_TOKEN", "CODENAVI_SQL_URL", "CODENAVI_WORKER_TOKEN", "GO_JUDGE_URL"}
	for _, key := range keys {
		t.Setenv(key, "synthetic")
	}
	for capability, want := range map[string]string{
		"sql_query:mysql":             "CODENAVI_SQL_URL CODENAVI_SQL_TOKEN CODENAVI_MYSQL_IMAGE_DIGEST",
		"sql_query:postgresql":        "CODENAVI_SQL_URL CODENAVI_SQL_TOKEN CODENAVI_SQL_IMAGE_DIGEST",
		"system_design:sysdesign_sim": "",
		"stdin_stdout:javascript":     "GO_JUDGE_URL",
		"design_pattern:javascript":   "GO_JUDGE_URL",
	} {
		engine := localEngine{node: "node", capability: capability}
		got := strings.Join(engine.command(context.Background(), "probe").Env, "\n")
		for _, key := range keys {
			expect := key == "CODENAVI_LOCAL_FREE_SOURCE" || strings.Contains(want, key)
			if strings.Contains(got, key+"=synthetic") != expect {
				t.Errorf("%s: unexpected visibility for %s", capability, key)
			}
		}
	}
}

func TestLocalResultPipeEnforcesLimit(t *testing.T) {
	var output boundedResult
	var largeReader io.Reader = struct{ io.Reader }{strings.NewReader(strings.Repeat("x", maxLocalResultBytes+1024))}
	if _, err := io.Copy(&output, largeReader); err == nil || output.buffer.Len() > maxLocalResultBytes {
		t.Fatal("engine output cap was bypassed")
	}
	var valid boundedResult
	payload := strings.Repeat("y", 32*1024)
	if n, err := io.Copy(&valid, strings.NewReader(payload)); err != nil || int(n) != len(payload) {
		t.Fatalf("expected valid 32KiB result to fit, got n=%d err=%v", n, err)
	}
}

func TestResolveLocalCleanupTimeoutAndSystemErrorResult(t *testing.T) {
	if got := resolveLocalCleanupTimeout(0); got != defaultCleanupTimeout || got < localEngineWaitDelay {
		t.Fatalf("default cleanup timeout %v must be >= WaitDelay %v", got, localEngineWaitDelay)
	}
	if got := resolveLocalCleanupTimeout(2 * time.Second); got != localEngineWaitDelay {
		t.Fatalf("expected clamp to WaitDelay %v, got %v", localEngineWaitDelay, got)
	}
	if got := resolveLocalCleanupTimeout(20 * time.Second); got != 20*time.Second {
		t.Fatalf("expected explicit 20s preserved, got %v", got)
	}
	se := taskSystemErrorResult(springclient.ClaimedTask{
		TaskID: "t-1", Attempt: 2, LeaseHash: "lh", Generation: 3,
		JobPayload: map[string]any{"revisionId": "rev-1"},
	})
	if se.Verdict != "SE" || se.RevisionID != "rev-1" || se.TaskID != "t-1" || se.Attempt != 2 || se.Generation != 3 {
		t.Fatalf("unexpected SE fallback result: %+v", se)
	}
}
