//go:build windows

package sandbox

import (
	"os"
	"os/exec"
	"time"
)

// ConfigureProcessGroup configures child termination and pipe WaitDelay on
// Windows hosts. cgroups v2/rlimit are Linux-only (see
// NOT_RUN_EXTERNAL_SANDBOX), but the child tree is bound to a Job Object with
// JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE by StartCommand so a timeout cannot leave a
// learner-spawned descendant running on the development host.
func ConfigureProcessGroup(cmd *exec.Cmd, _ *ResourceLimits) {
	if cmd == nil {
		return
	}
	cmd.WaitDelay = 500 * time.Millisecond
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		return killCommandTree(cmd)
	}
}

// PeakMemoryKiB has no portable Windows rusage field; it returns 0 so callers
// report "unmeasured" instead of a fabricated number.
func PeakMemoryKiB(_ *os.ProcessState) int64 {
	return 0
}
