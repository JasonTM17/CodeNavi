package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"codenavi.dev/workers/go-runner/internal/springclient"
)

// TestPurposeSelection verifies B07: sample run executes ONLY public samples,
// submit executes ALL cases, zero-sample manifests fail closed instead of
// falling back to hidden cases, custom run executes once with no comparison,
// and hidden testcase content never leaks into PublicResult.
func TestPurposeSelection(t *testing.T) {
	manifestJSON := []byte(`{
		"mode": "stdin_stdout",
		"algorithm": {"version": 1, "mode": "stdin_stdout", "comparison": {"kind": "tokens"}},
		"testcases": [
			{"id": "pub-1", "input": "1\n", "expected": "1\n", "hidden": false},
			{"id": "hid-1", "input": "CANARY_SECRET_IN\n", "expected": "CANARY_SECRET_OUT\n", "hidden": true}
		]
	}`)
	manifest, err := decodeProblemManifest(manifestJSON, "stdin_stdout")
	if err != nil {
		t.Fatalf("decodeProblemManifest: %v", err)
	}
	eng, err := newNativeEngine("stdin_stdout:python", t.TempDir(), "")
	if err != nil {
		t.Fatalf("newNativeEngine: %v", err)
	}

	// Sample run: AC on the 1 public testcase, total == 1, no hidden data leaked.
	runOut, err := eng.execAlgorithm(
		context.Background(),
		springclient.ClaimedTask{TaskID: "b07-run", Attempt: 1},
		"rev-b07", "python", "run", "print(input())\n", false, "", nil, manifest,
	)
	if err != nil {
		t.Fatalf("sample run failed: %v", err)
	}
	if runOut.Verdict != "AC" || runOut.PublicResult["total"] != 1 || runOut.PublicResult["passed"] != 1 {
		t.Fatalf("expected sample run AC with passed=1 total=1, got %+v", runOut)
	}
	pubRunJSON, _ := json.Marshal(runOut.PublicResult)
	if strings.Contains(string(pubRunJSON), "CANARY_SECRET") {
		t.Fatalf("hidden testcase canary leaked into run PublicResult: %s", string(pubRunJSON))
	}

	// Submit: WA on the 2nd (hidden) testcase, total == 2, passed == 1, no hidden data leaked.
	subOut, err := eng.execAlgorithm(
		context.Background(),
		springclient.ClaimedTask{TaskID: "b07-submit", Attempt: 1},
		"rev-b07", "python", "submit", "print(input())\n", false, "", nil, manifest,
	)
	if err != nil {
		t.Fatalf("submit failed: %v", err)
	}
	if subOut.Verdict != "WA" || subOut.PublicResult["total"] != 2 || subOut.PublicResult["passed"] != 1 {
		t.Fatalf("expected submit WA with passed=1 total=2, got %+v", subOut)
	}
	pubSubJSON, _ := json.Marshal(subOut.PublicResult)
	if strings.Contains(string(pubSubJSON), "CANARY_SECRET") {
		t.Fatalf("hidden testcase canary leaked into submit PublicResult: %s", string(pubSubJSON))
	}

	// Zero-sample manifest: sample run MUST fail explicitly, never fall back to hidden cases.
	hiddenOnly, err := decodeProblemManifest([]byte(`{
		"mode": "stdin_stdout",
		"algorithm": {"version": 1, "mode": "stdin_stdout", "comparison": {"kind": "tokens"}},
		"testcases": [
			{"id": "hid-only", "input": "2\n", "expected": "2\n", "hidden": true}
		]
	}`), "stdin_stdout")
	if err != nil {
		t.Fatalf("decode hidden-only manifest: %v", err)
	}
	if _, err := eng.execAlgorithm(
		context.Background(),
		springclient.ClaimedTask{TaskID: "b07-nosample", Attempt: 1},
		"rev-b07", "python", "run", "print(input())\n", false, "", nil, hiddenOnly,
	); err == nil || !strings.Contains(err.Error(), "no public sample") {
		t.Fatalf("zero-sample run must fail closed, got err=%v", err)
	}

	// Custom run executes once with customInput without comparing against expected testcases.
	customOut, err := eng.execAlgorithm(
		context.Background(),
		springclient.ClaimedTask{TaskID: "b07-custom", Attempt: 1},
		"rev-b07", "python", "run", "print('ECHO:' + input())\n", true, "custom-42\n", nil, hiddenOnly,
	)
	if err != nil {
		t.Fatalf("custom run failed: %v", err)
	}
	if customOut.Verdict != "AC" || customOut.PublicResult["reasonCode"] != "CUSTOM_RUN_EXECUTED" {
		t.Fatalf("unexpected custom run output: %+v", customOut)
	}
	if stdout, _ := customOut.PublicResult["stdout"].(string); !strings.Contains(stdout, "ECHO:custom-42") {
		t.Fatalf("custom run stdout mismatch: %+v", customOut.PublicResult)
	}
}

// TestManifestByMode verifies B06 across all 67 real non-SQL manifests in
// content/problems (stdin_stdout, function, class_sequence, design_pattern,
// system_design), confirms the 32 SQL manifests stay on their separate track,
// and rejects malformed/wrong-type/bad-digest/unknown-mode manifests fail-closed.
func TestManifestByMode(t *testing.T) {
	contentRoot, err := filepath.Abs(filepath.Join("..", "..", "..", "..", "content", "problems"))
	if err != nil {
		t.Fatalf("resolve content root: %v", err)
	}

	tracks := []struct {
		dir      string
		fileName string
	}{
		{"algorithms", "problem.json"},
		{"design-patterns", "problem.json"},
		{"system-design", "problem.json"},
	}

	modeCounts := map[string]int{}
	wsRoot := t.TempDir()
	for _, tr := range tracks {
		entries, err := os.ReadDir(filepath.Join(contentRoot, tr.dir))
		if err != nil {
			t.Fatalf("readdir %s: %v", tr.dir, err)
		}
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			fullPath := filepath.Join(contentRoot, tr.dir, entry.Name(), tr.fileName)
			raw, err := os.ReadFile(fullPath)
			if err != nil {
				continue
			}
			var peek struct {
				Mode     string   `json:"mode"`
				Runtimes []string `json:"runtimes"`
			}
			if err := json.Unmarshal(raw, &peek); err != nil {
				t.Fatalf("peek %s: %v", fullPath, err)
			}
			sum := sha256.Sum256(raw)
			digest := hex.EncodeToString(sum[:])

			eng, err := newNativeEngine(peek.Mode+":"+peek.Runtimes[0], wsRoot, contentRoot)
			if err != nil {
				t.Fatalf("newNativeEngine(%s:%s) for %s: %v", peek.Mode, peek.Runtimes[0], entry.Name(), err)
			}
			loaded, err := eng.loadPublishedManifest(digest)
			if err != nil {
				t.Fatalf("loadPublishedManifest failed for %s/%s (%s): %v", tr.dir, entry.Name(), peek.Mode, err)
			}
			if loaded.Mode != peek.Mode {
				t.Fatalf("mode mismatch for %s: got %q want %q", entry.Name(), loaded.Mode, peek.Mode)
			}
			modeCounts[peek.Mode]++
		}
	}

	wantCounts := map[string]int{
		"stdin_stdout":   5,
		"function":       21,
		"class_sequence": 6,
		"design_pattern": 15,
		"system_design":  20,
	}
	totalNonSQL := 0
	for mode, want := range wantCounts {
		if modeCounts[mode] != want {
			t.Fatalf("mode %s decoded count=%d, want %d (all=%+v)", mode, modeCounts[mode], want, modeCounts)
		}
		totalNonSQL += modeCounts[mode]
	}
	if totalNonSQL != 67 {
		t.Fatalf("expected 67 non-SQL manifests, got %d", totalNonSQL)
	}

	// Verify 32 SQL manifests remain on their dedicated track.
	sqlEntries, err := os.ReadDir(filepath.Join(contentRoot, "sql"))
	if err != nil {
		t.Fatalf("readdir sql: %v", err)
	}
	sqlCount := 0
	for _, entry := range sqlEntries {
		if entry.IsDir() {
			if _, statErr := os.Stat(filepath.Join(contentRoot, "sql", entry.Name(), "manifest.json")); statErr == nil {
				sqlCount++
			}
		}
	}
	if sqlCount != 32 {
		t.Fatalf("expected 32 SQL manifests, got %d", sqlCount)
	}

	// Negative cases: missing fields, wrong types, wrong digest, unknown mode.
	badManifests := []struct {
		name string
		raw  string
		mode string
	}{
		{"unknown mode", `{"mode":"quantum","testcases":[]}`, ""},
		{"mode mismatch", `{"mode":"stdin_stdout","algorithm":{"version":1,"mode":"stdin_stdout","comparison":{"kind":"tokens"}},"testcases":[{"id":"1","input":"a","expected":"a"}]}`, "function"},
		{"stdin object input", `{"mode":"stdin_stdout","algorithm":{"version":1,"mode":"stdin_stdout","comparison":{"kind":"tokens"}},"testcases":[{"id":"1","input":{"n":1},"expected":"a"}]}`, "stdin_stdout"},
		{"stdin missing comparator", `{"mode":"stdin_stdout","testcases":[{"id":"1","input":"a","expected":"a"}]}`, "stdin_stdout"},
		{"function missing algorithm contract", `{"mode":"function","testcases":[{"id":"1","input":[1],"expected":1}]}`, "function"},
		{"design_pattern missing spec", `{"mode":"design_pattern","testcases":[{"id":"1","input":{"a":1},"expected":true}]}`, "design_pattern"},
		{"system_design missing spec", `{"mode":"system_design","testcases":[]}`, "system_design"},
	}
	for _, tc := range badManifests {
		if _, err := decodeProblemManifest([]byte(tc.raw), tc.mode); err == nil {
			t.Fatalf("expected bad manifest %q to be rejected", tc.name)
		}
	}

	eng, _ := newNativeEngine("stdin_stdout:python", wsRoot, contentRoot)
	if _, err := eng.loadPublishedManifest(strings.Repeat("0", 64)); err == nil {
		t.Fatal("expected unknown digest to fail")
	}
	if _, err := eng.loadPublishedManifest("not-hex"); err == nil {
		t.Fatal("expected malformed digest to fail")
	}
}

// TestNativeCapabilityMatrix verifies B05: all 8 new function/class_sequence
// mode:runtime capabilities initialize and probe cleanly, AND verifies all 108
// function + class_sequence problem×runtime pairs (21*4 + 6*4 = 108) execute
// their reference solution -> AC (sample run + submit) and first mutant -> non-AC.
func TestNativeCapabilityMatrix(t *testing.T) {
	wsRoot := t.TempDir()
	contentRoot, err := filepath.Abs(filepath.Join("..", "..", "..", "..", "content", "problems"))
	if err != nil {
		t.Fatalf("resolve content root: %v", err)
	}

	// 1. All 8 new capabilities must initialize & probe cleanly.
	engines := map[string]*nativeEngine{}
	for _, mode := range []string{"function", "class_sequence"} {
		for _, rt := range []string{"cpp", "python", "java", "javascript"} {
			capKey := mode + ":" + rt
			eng, err := newNativeEngine(capKey, wsRoot, contentRoot)
			if err != nil {
				t.Fatalf("newNativeEngine(%s) failed: %v", capKey, err)
			}
			if err := eng.probe(context.Background()); err != nil {
				t.Fatalf("probe(%s) failed: %v", capKey, err)
			}
			engines[capKey] = eng
		}
	}
	if len(engines) != 8 {
		t.Fatalf("expected 8 structured engines, got %d", len(engines))
	}

	// 2. Execute all 108 structured (function + class_sequence) problem×runtime pairs.
	algoDir := filepath.Join(contentRoot, "algorithms")
	entries, err := os.ReadDir(algoDir)
	if err != nil {
		t.Fatalf("readdir algorithms: %v", err)
	}

	type rawProblem struct {
		Mode               string              `json:"mode"`
		Runtimes           []string            `json:"runtimes"`
		ReferenceSolutions map[string]string   `json:"referenceSolutions"`
		MutantSolutions    map[string][]string `json:"mutantSolutions"`
	}

	type pairJob struct {
		name     string
		mode     string
		rt       string
		refSrc   string
		mutants  []string
		manifest *problemManifest
	}
	var jobs []pairJob
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		pPath := filepath.Join(algoDir, entry.Name(), "problem.json")
		raw, err := os.ReadFile(pPath)
		if err != nil {
			continue
		}
		var rp rawProblem
		if err := json.Unmarshal(raw, &rp); err != nil {
			t.Fatalf("unmarshal %s: %v", entry.Name(), err)
		}
		if rp.Mode != "function" && rp.Mode != "class_sequence" {
			continue
		}
		manifest, err := decodeProblemManifest(raw, rp.Mode)
		if err != nil {
			t.Fatalf("decode %s: %v", entry.Name(), err)
		}
		for _, rt := range rp.Runtimes {
			refSrc := rp.ReferenceSolutions[rt]
			if refSrc == "" {
				t.Fatalf("missing reference solution for %s:%s", entry.Name(), rt)
			}
			jobs = append(jobs, pairJob{
				name:     entry.Name(),
				mode:     rp.Mode,
				rt:       rt,
				refSrc:   refSrc,
				mutants:  rp.MutantSolutions[rt],
				manifest: manifest,
			})
		}
	}

	var pairsChecked atomic.Int32
	sem := make(chan struct{}, 4)
	var wg sync.WaitGroup
	var errMu sync.Mutex
	var failures []string

	for idx, pj := range jobs {
		wg.Add(1)
		sem <- struct{}{}
		go func(i int, pj pairJob) {
			defer wg.Done()
			defer func() { <-sem }()
			eng := engines[pj.mode+":"+pj.rt]
			if eng == nil {
				errMu.Lock()
				failures = append(failures, fmt.Sprintf("missing engine for %s:%s", pj.mode, pj.rt))
				errMu.Unlock()
				return
			}
			prefix := fmt.Sprintf("m%03d-%s", i, pj.rt)
			// Sample run -> AC
			runRes, err := eng.execAlgorithm(
				context.Background(),
				springclient.ClaimedTask{TaskID: prefix + "-run", Attempt: 1},
				"rev-matrix", pj.rt, "run", pj.refSrc, false, "", nil, pj.manifest,
			)
			if err != nil || runRes.Verdict != "AC" {
				errMu.Lock()
				failures = append(failures, fmt.Sprintf("%s [%s:%s] sample run reference failed: res=%+v err=%v", pj.name, pj.mode, pj.rt, runRes, err))
				errMu.Unlock()
				return
			}
			// Full submit -> AC
			subRes, err := eng.execAlgorithm(
				context.Background(),
				springclient.ClaimedTask{TaskID: prefix + "-sub", Attempt: 1},
				"rev-matrix", pj.rt, "submit", pj.refSrc, false, "", nil, pj.manifest,
			)
			if err != nil || subRes.Verdict != "AC" {
				errMu.Lock()
				failures = append(failures, fmt.Sprintf("%s [%s:%s] submit reference failed: res=%+v err=%v", pj.name, pj.mode, pj.rt, subRes, err))
				errMu.Unlock()
				return
			}
			// First mutant -> must NOT be AC (must be WA/RE/TLE, never SE)
			if len(pj.mutants) > 0 {
				mutRes, err := eng.execAlgorithm(
					context.Background(),
					springclient.ClaimedTask{TaskID: prefix + "-mut", Attempt: 1},
					"rev-matrix", pj.rt, "submit", pj.mutants[0], false, "", nil, pj.manifest,
				)
				if err != nil || mutRes.Verdict == "AC" || mutRes.Verdict == "SE" {
					errMu.Lock()
					failures = append(failures, fmt.Sprintf("%s [%s:%s] mutant expected non-AC non-SE, got res=%+v err=%v", pj.name, pj.mode, pj.rt, mutRes, err))
					errMu.Unlock()
					return
				}
			}
			pairsChecked.Add(1)
		}(idx, pj)
	}
	wg.Wait()
	if len(failures) > 0 {
		t.Fatalf("%d pair failure(s):\n%s", len(failures), strings.Join(failures, "\n"))
	}
	if pairsChecked.Load() != 108 {
		t.Fatalf("expected 108 structured pairs checked, got %d", pairsChecked.Load())
	}
	t.Logf("verified %d/108 structured algorithm problem×runtime pairs (sample run AC, submit AC, mutant rejected)", pairsChecked.Load())
}
