package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

const limitsManifestJSON = `{
  "mode": "stdin_stdout",
  "runtimes": ["python"],
  "limits": {
    "cpuMs": 1000,
    "wallMs": 2000,
    "memoryMb": 256,
    "pids": 16,
    "outputBytes": 65536,
    "compileMs": 1000,
    "maxSourceBytes": 524288
  },
  "algorithm": {"version": 1, "mode": "stdin_stdout", "comparison": {"kind": "tokens"}},
  "testcases": [{"id": "1", "input": "a", "expected": "a"}]
}`

// A24: the published `limits` block must be decoded into a typed budget so the
// runners actually receive the approved per-problem wall/compile/output/source
// limits instead of an unused raw JSON blob.
func TestManifestLimitsAreDecodedIntoTypedBudgets(t *testing.T) {
	manifest, err := decodeProblemManifest([]byte(limitsManifestJSON), "stdin_stdout")
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if manifest.Limits == nil {
		t.Fatal("limits must be decoded, not left raw")
	}
	limits := manifestLimitsOf(manifest)
	if limits.WallMs != 2000 || limits.CompileMs != 1000 || limits.OutputBytes != 65536 ||
		limits.MemoryMb != 256 || limits.Pids != 16 || limits.CPUms != 1000 ||
		limits.MaxSourceBytes != 524288 {
		t.Fatalf("limits were not preserved: %+v", limits)
	}
	if got := limits.wallDuration(); got != 2*time.Second {
		t.Fatalf("wallDuration = %v, want 2s", got)
	}
	if got := limits.compileDuration(); got != time.Second {
		t.Fatalf("compileDuration = %v, want 1s", got)
	}
	if zero := manifestLimitsOf(nil); zero != (manifestLimits{}) {
		t.Fatalf("a missing manifest must yield zero limits, got %+v", zero)
	}
	if zero := manifestLimitsOf(&problemManifest{}); zero != (manifestLimits{}) {
		t.Fatalf("a manifest without limits must yield zero limits, got %+v", zero)
	}
}

// A24: an invalid or negative published budget must fail closed at decode time
// instead of silently degrading to a zero (unbounded) budget.
func TestManifestLimitsRejectNegativeOrMalformedBudgets(t *testing.T) {
	negative := `{"mode":"stdin_stdout","limits":{"wallMs":-1},"algorithm":{"version":1,"mode":"stdin_stdout","comparison":{"kind":"tokens"}},"testcases":[{"id":"1","input":"a","expected":"a"}]}`
	if _, err := decodeProblemManifest([]byte(negative), "stdin_stdout"); err == nil {
		t.Fatal("negative wallMs must be rejected")
	}
	malformed := `{"mode":"stdin_stdout","limits":{"wallMs":"soon"},"algorithm":{"version":1,"mode":"stdin_stdout","comparison":{"kind":"tokens"}},"testcases":[{"id":"1","input":"a","expected":"a"}]}`
	if _, err := decodeProblemManifest([]byte(malformed), "stdin_stdout"); err == nil {
		t.Fatal("non-numeric wallMs must be rejected")
	}
}

// A24: a hot problem is hashed once. The decoded manifest is cached by digest so
// the worker does not re-walk the whole content tree for every attempt.
func TestPublishedManifestIsCachedByDigest(t *testing.T) {
	contentRoot := t.TempDir()
	problemDir := filepath.Join(contentRoot, "algorithms", "01-cached")
	if err := os.MkdirAll(problemDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	problemPath := filepath.Join(problemDir, "problem.json")
	if err := os.WriteFile(problemPath, []byte(limitsManifestJSON), 0o644); err != nil {
		t.Fatalf("write problem: %v", err)
	}
	engine, err := newNativeEngine("stdin_stdout:python", t.TempDir(), contentRoot)
	if err != nil {
		t.Fatalf("newNativeEngine: %v", err)
	}
	sum := sha256.Sum256([]byte(limitsManifestJSON))
	digest := hex.EncodeToString(sum[:])

	first, err := engine.loadPublishedManifest(digest)
	if err != nil {
		t.Fatalf("first load: %v", err)
	}
	if first == nil || first.Limits == nil {
		t.Fatalf("first load must return a manifest with limits, got %+v", first)
	}
	if got := engine.manifestMisses.Load(); got != 1 {
		t.Fatalf("expected exactly one cache miss, got %d", got)
	}
	// Removing the published file proves the second load was served from the
	// digest cache instead of re-scanning the content tree.
	if err := os.Remove(problemPath); err != nil {
		t.Fatalf("remove problem: %v", err)
	}
	second, err := engine.loadPublishedManifest(digest)
	if err != nil {
		t.Fatalf("cached load after removing the file: %v", err)
	}
	if second != first {
		t.Fatalf("cache must return the same decoded manifest, got %p want %p", second, first)
	}
	if got := engine.manifestHits.Load(); got != 1 {
		t.Fatalf("expected exactly one cache hit, got %d", got)
	}
}

// A24: a published wallMs budget must actually bound a submission. A source
// that sleeps far past the published 300ms wall must TLE, not silently inherit
// the 5s runner default.
func TestPublishedWallBudgetReachesTheAlgorithmRunner(t *testing.T) {
	contentRoot := t.TempDir()
	problemDir := filepath.Join(contentRoot, "algorithms", "01-wall-budget")
	if err := os.MkdirAll(problemDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	manifestJSON := strings.Replace(limitsManifestJSON, `"wallMs": 2000`, `"wallMs": 300`, 1)
	if err := os.WriteFile(filepath.Join(problemDir, "problem.json"), []byte(manifestJSON), 0o644); err != nil {
		t.Fatalf("write problem: %v", err)
	}
	engine, err := newNativeEngine("stdin_stdout:python", t.TempDir(), contentRoot)
	if err != nil {
		t.Fatalf("newNativeEngine: %v", err)
	}
	sum := sha256.Sum256([]byte(manifestJSON))
	digest := hex.EncodeToString(sum[:])
	res, runErr := engine.execute(context.Background(), springclient.ClaimedTask{
		TaskID: "t-wall", Attempt: 1, LeaseHash: "lh-wall", Generation: 1,
		JobPayload: map[string]any{
			"mode": "stdin_stdout", "runtimeId": "python", "purpose": "submit",
			"revisionId": "rev-wall", "manifestDigest": digest,
			"source": "import time\ntime.sleep(3)\nprint('a')\n",
		},
	})
	if runErr != nil {
		t.Fatalf("execute: %v", runErr)
	}
	if res.Verdict != "TLE" || res.PublicResult["reasonCode"] != "TIME_LIMIT_EXCEEDED" {
		t.Fatalf("published wallMs=300 must bound the run, got %s/%v", res.Verdict, res.PublicResult["reasonCode"])
	}
}

// A24: system-design results must publish the preview, crash diagnostics and
// cost/SLO fields the Web and Android clients render, and must honor the
// published maxSourceBytes budget.
func TestExecSysDesignPublishesPreviewCostsAndHonorsSourceLimits(t *testing.T) {
	contentRoot, err := filepath.Abs(filepath.Join("..", "..", "..", "..", "content", "problems", "system-design"))
	if err != nil {
		t.Fatalf("resolve content root: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(contentRoot, "01-viral-blog-launch", "problem.json"))
	if err != nil {
		t.Fatalf("read system design problem: %v", err)
	}
	var problem struct {
		StarterCode map[string]string `json:"starterCode"`
	}
	if err := json.Unmarshal(raw, &problem); err != nil {
		t.Fatalf("parse problem: %v", err)
	}
	topology := problem.StarterCode["sysdesign_sim"]
	if topology == "" {
		t.Fatal("starter topology missing from the published problem")
	}
	manifest, err := decodeProblemManifest(raw, "system_design")
	if err != nil {
		t.Fatalf("decode manifest: %v", err)
	}
	if manifest.Limits == nil || manifest.Limits.MaxSourceBytes <= 0 {
		t.Fatalf("published system design problem must carry a source budget, got %+v", manifest.Limits)
	}
	engine := &nativeEngine{}
	res, err := engine.execSysDesign("rev-sd", "submit", topology, nil, manifest)
	if err != nil {
		t.Fatalf("execSysDesign: %v", err)
	}
	for _, key := range []string{"systemDesignPreview", "crashes", "monthlyCostUsd", "sloMet"} {
		if _, ok := res.PublicResult[key]; !ok {
			t.Fatalf("public result must publish %q, got %v", key, res.PublicResult)
		}
	}
	if res.PublicResult["systemDesignPreview"] == nil {
		t.Fatalf("a ran simulation must publish the node preview, got %v", res.PublicResult)
	}
	if res.PublicResult["crashes"] == nil {
		t.Fatalf("crashes must never be a missing/null key, got %v", res.PublicResult)
	}
	if res.Verdict == "" {
		t.Fatalf("verdict missing: %+v", res)
	}

	overBudget := *manifest
	budget := manifestLimits{MaxSourceBytes: 32}
	overBudget.Limits = &budget
	limited, err := engine.execSysDesign("rev-sd", "validate", topology, nil, &overBudget)
	if err != nil {
		t.Fatalf("execSysDesign with a tiny budget: %v", err)
	}
	if limited.Verdict != "CE" || limited.PublicResult["reasonCode"] != "SOURCE_LIMIT_EXCEEDED" {
		t.Fatalf("an oversized topology must fail closed on the published budget, got %s/%v",
			limited.Verdict, limited.PublicResult["reasonCode"])
	}
}
