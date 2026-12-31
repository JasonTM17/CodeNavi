//go:build unix

package sandbox

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func helperProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || err == syscall.EPERM
}

func TestKillProcessGroupWritesCgroupKill(t *testing.T) {
	dir := t.TempDir()
	killFile := filepath.Join(dir, "cgroup.kill")
	if err := os.WriteFile(killFile, []byte("0"), 0o600); err != nil {
		t.Fatal(err)
	}
	killProcessGroup(0, dir)
	raw, err := os.ReadFile(killFile)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != "1" {
		t.Fatalf("cgroup.kill = %q, want 1", string(raw))
	}
	if got := cleanCgroupV2Path("/sys/fs/cgroup/child/../escape"); got != "" {
		t.Fatalf("cgroup path with .. must be rejected, got %q", got)
	}
}
