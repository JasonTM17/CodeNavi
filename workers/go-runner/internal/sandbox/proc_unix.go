//go:build unix

package sandbox

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

// unixCmdBoundary remembers the child process group captured right after start
// so timeout/cancel and ErrWaitDelay teardown always signal the original -pgid
// even after the leader has been reaped (avoiding PID-reuse signaling and
// leaked background descendants holding pipes or the trace socket).
type unixCmdBoundary struct {
	mu         sync.Mutex
	pgid       int
	cgroupPath string
	cancelled  bool
	done       bool
}

var unixCmdBoundaries sync.Map // *exec.Cmd -> *unixCmdBoundary

func cleanCgroupV2Path(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || !filepath.IsAbs(raw) || strings.Contains(raw, "..") {
		return ""
	}
	return filepath.Clean(raw)
}

func processGroupAlive(pgid int) bool {
	return pgid > 0 && syscall.Kill(-pgid, 0) == nil
}

// killProcessGroup kills every member of the child's process group and, when a
// dedicated cgroup v2 path is configured for the child, writes cgroup.kill too.
func killProcessGroup(pgid int, cgroupPath string) {
	if pgid > 0 {
		_ = syscall.Kill(-pgid, syscall.SIGKILL)
	}
	if cgroupPath != "" {
		killFile := filepath.Join(cgroupPath, "cgroup.kill")
		if info, err := os.Stat(killFile); err == nil && !info.IsDir() {
			_ = os.WriteFile(killFile, []byte("1"), 0o600)
		}
	}
}

// ConfigureProcessGroup isolates the child process into its own process group
// and cancels it by sending SIGKILL to the entire process group (-pid),
// reaping pipes within WaitDelay so background descendants cannot hold
// stdout/stderr open.
func ConfigureProcessGroup(cmd *exec.Cmd, limits *ResourceLimits) {
	if cmd == nil {
		return
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = 500 * time.Millisecond
	state := &unixCmdBoundary{}
	if limits != nil {
		state.cgroupPath = cleanCgroupV2Path(limits.CgroupV2Path)
	}
	unixCmdBoundaries.Store(cmd, state)
	cmd.Cancel = func() error {
		value, ok := unixCmdBoundaries.Load(cmd)
		if !ok {
			return nil
		}
		st, ok := value.(*unixCmdBoundary)
		if !ok || st == nil {
			return nil
		}
		st.mu.Lock()
		defer st.mu.Unlock()
		st.cancelled = true
		if st.done {
			return nil
		}
		pgid := st.pgid
		if pgid <= 0 && cmd.Process != nil {
			pgid = cmd.Process.Pid
		}
		if pgid <= 0 {
			return nil
		}
		killProcessGroup(pgid, st.cgroupPath)
		return nil
	}
}

// PeakMemoryKiB reports the child's peak resident set size when the OS exposes
// it (Linux rusage.Maxrss is KiB). It never invents a value: 0 means unmeasured.
func PeakMemoryKiB(state *os.ProcessState) int64 {
	if state == nil {
		return 0
	}
	usage, ok := state.SysUsage().(*syscall.Rusage)
	if !ok || usage == nil || usage.Maxrss <= 0 {
		return 0
	}
	return int64(usage.Maxrss)
}
