package sandbox

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestWaitDelayHelperProcess is the helper for TestWaitCommandKillsBackgroundOnErrWaitDelay.
func TestWaitDelayHelperProcess(t *testing.T) {
	var mode, pidFile string
	for i, a := range os.Args {
		if a == "--" && i+2 < len(os.Args) {
			mode = os.Args[i+1]
			pidFile = os.Args[i+2]
		}
	}
	switch mode {
	case "parent", "parent-quiet":
		child := exec.Command(os.Args[0], "-test.run=^TestWaitDelayHelperProcess$", "--", "child", pidFile)
		if mode == "parent-quiet" {
			devnull, _ := os.OpenFile(os.DevNull, os.O_RDWR, 0)
			if devnull != nil {
				child.Stdin = devnull
				child.Stdout = devnull
				child.Stderr = devnull
				defer devnull.Close()
			}
		} else {
			child.Stdout = os.Stdout
			child.Stderr = os.Stderr
		}
		if err := child.Start(); err != nil {
			os.Exit(2)
		}
		_ = os.WriteFile(pidFile, []byte(strconv.Itoa(child.Process.Pid)), 0o600)
		os.Exit(0)
	case "child":
		// Hold the inherited stdout/stderr pipe open until killed.
		for {
			time.Sleep(100 * time.Millisecond)
		}
	}
}

// TestWaitCommandKillsBackgroundOnErrWaitDelay proves that a learner-spawned
// background child holding stdio makes Wait return exec.ErrWaitDelay (for
// RE/PROCESS_LEAK classification) and is reaped by WaitCommand on both
// platforms (kill -pgid on Unix, Job Object close on Windows).
func TestWaitCommandKillsBackgroundOnErrWaitDelay(t *testing.T) {
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "child.pid")
	cmd := exec.CommandContext(context.Background(), os.Args[0], "-test.run=^TestWaitDelayHelperProcess$", "--", "parent", pidFile)
	cmd.Dir = dir
	cmd.Env = append(minimalChildEnv(), "CODENAVI_SANDBOX_HELPER=1")
	var stdio bytes.Buffer
	cmd.Stdout = &stdio
	cmd.Stderr = &stdio
	limits := DefaultLimitsForMode("stdin_stdout")
	ConfigureProcessGroup(cmd, &limits)
	start := time.Now()
	if err := StartCommand(cmd); err != nil {
		t.Fatalf("start: %v", err)
	}
	waitErr := WaitCommand(cmd)
	elapsed := time.Since(start)
	if !errors.Is(waitErr, exec.ErrWaitDelay) {
		t.Fatalf("expected exec.ErrWaitDelay from a background child holding stdio, got %v", waitErr)
	}
	if elapsed > 5*time.Second {
		t.Fatalf("WaitCommand took too long to reap background child: %v", elapsed)
	}
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatalf("read background child pid: %v", err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil || pid <= 0 {
		t.Fatalf("invalid child pid %q: %v", string(raw), err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for helperProcessAlive(pid) {
		if time.Now().After(deadline) {
			t.Fatalf("background child %d survived WaitCommand", pid)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

// TestWaitCommandDetectsQuietBackgroundChild proves that even when the root
// exits cleanly and the background descendant does not hold stdio, WaitCommand
// reports ErrWaitDelay (RE/PROCESS_LEAK) and reaps the survivor.
func TestWaitCommandDetectsQuietBackgroundChild(t *testing.T) {
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "quiet-child.pid")
	cmd := exec.CommandContext(context.Background(), os.Args[0], "-test.run=^TestWaitDelayHelperProcess$", "--", "parent-quiet", pidFile)
	cmd.Dir = dir
	cmd.Env = append(minimalChildEnv(), "CODENAVI_SANDBOX_HELPER=1")
	var stdio bytes.Buffer
	cmd.Stdout = &stdio
	cmd.Stderr = &stdio
	limits := DefaultLimitsForMode("stdin_stdout")
	ConfigureProcessGroup(cmd, &limits)
	if err := StartCommand(cmd); err != nil {
		t.Fatalf("start: %v", err)
	}
	waitErr := WaitCommand(cmd)
	if !errors.Is(waitErr, exec.ErrWaitDelay) {
		t.Fatalf("quiet background child must surface exec.ErrWaitDelay, got %v", waitErr)
	}
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatalf("read background child pid: %v", err)
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil || pid <= 0 {
		t.Fatalf("invalid child pid %q: %v", string(raw), err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for helperProcessAlive(pid) {
		if time.Now().After(deadline) {
			t.Fatalf("quiet background child %d survived WaitCommand", pid)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

// TestLocalSandboxRunSurfacesErrWaitDelay verifies the generic Sandbox
// abstraction does not hide the learner process-leak error.
func TestLocalSandboxRunSurfacesErrWaitDelay(t *testing.T) {
	dir := t.TempDir()
	sb := &LocalSandbox{CommandFn: func(_ []string, _ string) []string {
		return []string{os.Args[0], "-test.run=^TestWaitDelayHelperProcess$", "--", "parent", filepath.Join(dir, "child.pid")}
	}}
	_, err := sb.Run(context.Background(), dir, []string{"python3", "-I", "main.py"})
	if !errors.Is(err, exec.ErrWaitDelay) {
		t.Fatalf("expected ErrWaitDelay to surface, got %v", err)
	}
}
