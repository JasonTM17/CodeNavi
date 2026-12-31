//go:build unix

package sandbox

import (
	"errors"
	"fmt"
	"os/exec"
)

// startCommand starts the child and captures the process group id before Wait
// so teardown never depends on a possibly recycled PID.
func startCommand(cmd *exec.Cmd) error {
	if err := cmd.Start(); err != nil {
		unixCmdBoundaries.Delete(cmd)
		return err
	}
	if value, ok := unixCmdBoundaries.Load(cmd); ok {
		if st, ok := value.(*unixCmdBoundary); ok && st != nil {
			st.mu.Lock()
			if cmd.SysProcAttr != nil && cmd.SysProcAttr.Setpgid && cmd.Process != nil && cmd.Process.Pid > 0 {
				st.pgid = cmd.Process.Pid
			}
			st.mu.Unlock()
		}
	}
	return nil
}

// waitCommand reaps the child, then kills the captured -pgid (and configured
// cgroup.kill) so background descendants holding stdout/stderr or the trace
// socket die immediately. exec.ErrWaitDelay is returned unchanged so callers
// can classify the learner-caused leak.
func waitCommand(cmd *exec.Cmd) error {
	var st *unixCmdBoundary
	pgid := 0
	cgroupPath := ""
	if value, ok := unixCmdBoundaries.Load(cmd); ok {
		if loaded, ok := value.(*unixCmdBoundary); ok && loaded != nil {
			st = loaded
			st.mu.Lock()
			pgid = st.pgid
			cgroupPath = st.cgroupPath
			st.mu.Unlock()
		}
	}
	if pgid <= 0 && cmd.Process != nil && cmd.SysProcAttr != nil && cmd.SysProcAttr.Setpgid {
		pgid = cmd.Process.Pid
	}
	err := cmd.Wait()
	if st != nil {
		st.mu.Lock()
		st.done = true
		st.mu.Unlock()
		unixCmdBoundaries.Delete(cmd)
	}
	if pgid > 0 {
		// Always reap survivors: on a normal exit this matches Windows
		// KILL_ON_JOB_CLOSE; on ErrWaitDelay/timeout it tears down the group
		// that kept stdio open.
		survivors := processGroupAlive(pgid)
		killProcessGroup(pgid, cgroupPath)
		if survivors && !errors.Is(err, exec.ErrWaitDelay) {
			err = fmt.Errorf("%w: background descendant survived parent exit", exec.ErrWaitDelay)
		}
	}
	return err
}
