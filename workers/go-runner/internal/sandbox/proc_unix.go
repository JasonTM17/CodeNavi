//go:build unix

package sandbox

import (
	"os/exec"
	"syscall"
	"time"
)

// ConfigureProcessGroup isolates the child process into its own process group
// and cancels it by sending SIGKILL to the entire process group (-pid),
// reaping pipes within WaitDelay so background descendants cannot hold stdout/stderr open.
func ConfigureProcessGroup(cmd *exec.Cmd, _ *ResourceLimits) {
	if cmd == nil {
		return
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = 500 * time.Millisecond
	cmd.Cancel = func() error {
		if cmd.Process == nil || cmd.Process.Pid <= 0 {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
}
