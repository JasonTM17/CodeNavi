package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

func TestAllowedServiceURLAllowsLoopbackAndDockerDNSAndBlocksMetadata(t *testing.T) {
	for _, valid := range []string{
		"http://127.0.0.1:8080",
		"http://localhost:8080",
		"http://[::1]:8080",
		"http://spring-server:8080",
		"https://sql-worker:8110",
	} {
		if _, err := allowedServiceURL(valid); err != nil {
			t.Errorf("expected %q to be allowed, got %v", valid, err)
		}
	}

	t.Setenv("CODENAVI_ALLOWED_SERVICE_HOSTS", "spring.internal.local")
	if _, err := allowedServiceURL("http://spring.internal.local:8080"); err != nil {
		t.Errorf("expected allowlisted host to pass, got %v", err)
	}

	for _, bad := range []string{
		"",
		"ftp://127.0.0.1:8080",
		"http://127.0.0.1",
		"http://169.254.169.254:80",
		"http://10.0.0.5:8080",
		"http://evil.example.com:8080",
		"http://user:pass@127.0.0.1:8080",
		"http://127.0.0.1:8080/api",
		"http://127.0.0.1:8080?x=1",
	} {
		if _, err := allowedServiceURL(bad); err == nil {
			t.Errorf("expected %q to be rejected", bad)
		}
	}
}

func TestNativeEngineExecutesAlgorithmPatternsAndSysDesignWithoutNodeJudge(t *testing.T) {
	wsRoot := t.TempDir()

	// 1. Algorithm native Go execution
	algoEng, err := newNativeEngine("stdin_stdout:python", wsRoot, "")
	if err != nil {
		t.Fatalf("newNativeEngine algorithm: %v", err)
	}
	if err := algoEng.probe(context.Background()); err != nil {
		t.Fatalf("probe algorithm: %v", err)
	}
	algoRes, err := algoEng.execute(context.Background(), springclient.ClaimedTask{
		TaskID: "t-algo", Attempt: 1,
		JobPayload: map[string]any{
			"mode": "stdin_stdout", "runtimeId": "python", "purpose": "submit", "revisionId": "rev-a",
			"source":     "print(int(input()) + 1)\n",
			"comparison": map[string]any{"kind": "tokens"},
			"testcases":  []map[string]any{{"id": "c1", "input": "41\n", "expected": "42\n"}},
		},
	})
	if err != nil || algoRes.Verdict != "AC" || algoRes.RevisionID != "rev-a" {
		t.Fatalf("native algorithm failed: res=%+v err=%v", algoRes, err)
	}

	// 2. System Design native Go simulation (0 Node processes)
	sdEng, err := newNativeEngine("system_design:sysdesign_sim", wsRoot, "")
	if err != nil {
		t.Fatalf("newNativeEngine sysdesign: %v", err)
	}
	problemPath := filepath.Join("..", "..", "..", "..", "content", "problems", "system-design", "01-viral-blog-launch", "problem.json")
	rawProblem, err := os.ReadFile(problemPath)
	if err != nil {
		t.Fatalf("read sysdesign fixture: %v", err)
	}
	var prob struct {
		SystemDesign       map[string]any    `json:"systemDesign"`
		ReferenceSolutions map[string]string `json:"referenceSolutions"`
	}
	if err := json.Unmarshal(rawProblem, &prob); err != nil {
		t.Fatal(err)
	}
	sdRes, err := sdEng.execute(context.Background(), springclient.ClaimedTask{
		TaskID: "t-sd", Attempt: 1,
		JobPayload: map[string]any{
			"mode": "system_design", "runtimeId": "sysdesign_sim", "purpose": "submit", "revisionId": "rev-sd",
			"source":       prob.ReferenceSolutions["sysdesign_sim"],
			"systemDesign": prob.SystemDesign,
		},
	})
	if err != nil || sdRes.Verdict != "AC" || sdRes.Stars == nil || *sdRes.Stars != 3 {
		t.Fatalf("native sysdesign failed: res=%+v err=%v", sdRes, err)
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
	if se.InfraErrorCode != "GOJUDGE_UNAVAILABLE" {
		t.Fatalf("system error must carry an approved infra code, got %q", se.InfraErrorCode)
	}
	cleanup := taskFailureResult(springclient.ClaimedTask{
		TaskID: "t-2", Attempt: 1, LeaseHash: "lh", Generation: 1,
		JobPayload: map[string]any{"revisionId": "rev-2"},
	}, fmt.Errorf("wrap: %w", springclient.ErrSandboxCleanupUnconfirmed))
	if cleanup.InfraErrorCode != "CLEANUP_FAILED" {
		t.Fatalf("unconfirmed cleanup must report CLEANUP_FAILED, got %q", cleanup.InfraErrorCode)
	}
	if reason, _ := cleanup.PublicResult["reasonCode"].(string); reason != "CLEANUP_FAILED" {
		t.Fatalf("cleanup failure reasonCode must be CLEANUP_FAILED, got %q", reason)
	}
}
