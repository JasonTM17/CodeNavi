//go:build windows

package sandbox

import (
	"os"
	"os/exec"
	"time"
)

// ConfigureProcessGroup configures child termination and pipe WaitDelay on
// Windows hosts (cgroups v2/rlimit/SIGKILL-pgid are Linux-only; see NOT_RUN_EXTERNAL_SANDBOX).
func ConfigureProcessGroup(cmd *exec.Cmd, _ *ResourceLimits) {
	if cmd == nil {
		return
	}
	cmd.WaitDelay = 500 * time.Millisecond
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return cmd.Process.Kill()
	}
}

// PeakMemoryKiB has no portable Windows rusage field; it returns 0 so callers
// report "unmeasured" instead of a fabricated number.
func PeakMemoryKiB(_ *os.ProcessState) int64 {
	return 0
}
