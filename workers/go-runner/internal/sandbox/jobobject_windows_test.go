//go:build windows

package sandbox

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

const synchronizeAccess = 0x00100000

func processAlive(pid uint32) bool {
	handle, _, _ := procOpenProcess.Call(synchronizeAccess, 0, uintptr(pid))
	if handle == 0 {
		return false
	}
	procCloseHandle.Call(handle)
	return true
}

func pythonInterpreter(t *testing.T) string {
	t.Helper()
	if path, err := exec.LookPath("python"); err == nil {
		return path
	}
	if path, err := exec.LookPath("py"); err == nil {
		return path
	}
	t.Skip("no python interpreter available for the descendant-tree test")
	return ""
}

// TestTimeoutKillsTheWholeDescendantTree proves the Windows Job Object boundary:
// a learner child that spawns its own grandchild must not survive a timeout
// (plain Process.Kill only reaps the direct child).
func TestTimeoutKillsTheWholeDescendantTree(t *testing.T) {
	python := pythonInterpreter(t)
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "grandchild.pid")
	const script = `import subprocess, sys, time
grandchild = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
with open(sys.argv[1], "w", encoding="utf-8") as fh:
    fh.write(str(grandchild.pid))
time.sleep(60)
`
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, python, "-c", script, pidFile)
	cmd.Dir = dir
	limits := DefaultLimitsForMode("stdin_stdout")
	ConfigureProcessGroup(cmd, &limits)
	if err := StartCommand(cmd); err != nil {
		t.Fatalf("start: %v", err)
	}
	rootPid := cmd.Process.Pid
	waitErr := WaitCommand(cmd)
	if waitErr == nil {
		t.Fatalf("expected the deadline to terminate the child")
	}
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatalf("grandchild pid file missing: %v", err)
	}
	grandchildPid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil || grandchildPid <= 0 {
		t.Fatalf("invalid grandchild pid %q: %v", string(raw), err)
	}
	// The job close/terminate is asynchronous: allow a short reap window.
	deadline := time.Now().Add(3 * time.Second)
	for processAlive(uint32(grandchildPid)) {
		if time.Now().After(deadline) {
			t.Fatalf("grandchild %d survived the timeout job termination", grandchildPid)
		}
		time.Sleep(25 * time.Millisecond)
	}
	if processAlive(uint32(rootPid)) {
		t.Fatalf("root child %d survived the timeout", rootPid)
	}
}
