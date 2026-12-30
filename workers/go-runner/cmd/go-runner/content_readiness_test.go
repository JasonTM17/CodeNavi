package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestContentRootReadiness verifies B13: probe() checks content root readiness
// BEFORE any task claim; valid content root passes and resolves digest-pinned
// manifests; empty or missing content root fails closed; wrong digest fails.
func TestContentRootReadiness(t *testing.T) {
	realRoot, err := filepath.Abs(filepath.Join("..", "..", "..", "..", "content", "problems"))
	if err != nil {
		t.Fatalf("resolve content root: %v", err)
	}

	// 1. Valid content root passes probe and resolves digest-pinned manifest.
	for _, capKey := range []string{
		"stdin_stdout:python",
		"function:python",
		"class_sequence:python",
		"design_pattern:javascript",
		"system_design:sysdesign_sim",
	} {
		eng, err := newNativeEngine(capKey, t.TempDir(), realRoot)
		if err != nil {
			t.Fatalf("newNativeEngine(%s): %v", capKey, err)
		}
		if err := eng.probe(context.Background()); err != nil {
			t.Fatalf("probe(%s) on valid content root failed: %v", capKey, err)
		}
	}

	raw, err := os.ReadFile(filepath.Join(realRoot, "algorithms", "01-warehouse-totals", "problem.json"))
	if err != nil {
		t.Fatalf("read sample manifest: %v", err)
	}
	sum := sha256.Sum256(raw)
	digest := hex.EncodeToString(sum[:])

	algoEng, err := newNativeEngine("stdin_stdout:python", t.TempDir(), realRoot)
	if err != nil {
		t.Fatalf("newNativeEngine: %v", err)
	}
	loaded, err := algoEng.loadPublishedManifest(digest)
	if err != nil || loaded.Mode != "stdin_stdout" {
		t.Fatalf("valid digest lookup failed: loaded=%+v err=%v", loaded, err)
	}

	// 2. Wrong digest fails closed.
	if _, err := algoEng.loadPublishedManifest(strings.Repeat("f", 64)); err == nil {
		t.Fatal("wrong digest must fail closed")
	}

	// 3. Empty content root MUST fail probe BEFORE any claim.
	emptyRoot := t.TempDir()
	emptyEng, err := newNativeEngine("stdin_stdout:python", t.TempDir(), emptyRoot)
	if err != nil {
		t.Fatalf("newNativeEngine(emptyRoot): %v", err)
	}
	if err := emptyEng.probe(context.Background()); err == nil {
		t.Fatal("empty content root must fail readiness probe before claim")
	}

	// 4. Content root with track directory but 0 manifests MUST fail probe.
	trackOnlyRoot := t.TempDir()
	if err := os.MkdirAll(filepath.Join(trackOnlyRoot, "algorithms"), 0o700); err != nil {
		t.Fatal(err)
	}
	trackOnlyEng, err := newNativeEngine("stdin_stdout:python", t.TempDir(), trackOnlyRoot)
	if err != nil {
		t.Fatalf("newNativeEngine(trackOnlyRoot): %v", err)
	}
	if err := trackOnlyEng.probe(context.Background()); err == nil || !strings.Contains(err.Error(), "0 manifests") {
		t.Fatalf("empty track dir must fail readiness probe, got err=%v", err)
	}
}
