package sandbox

import (
	"os/exec"
)

// StartCommand starts the child process and lets the platform bind it (and
// every descendant it spawns from here on) to an enforceable kill boundary.
//
// Unix: the child is already in its own process group through
// ConfigureProcessGroup. Windows: the child tree is assigned to a Job Object
// with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE immediately after start, before the
// learner code can fork a descendant that would escape a plain Process.Kill.
func StartCommand(cmd *exec.Cmd) error {
	return startCommand(cmd)
}

// WaitCommand waits for the child and releases the platform kill boundary, so
// any surviving descendant is terminated with the job handle close.
func WaitCommand(cmd *exec.Cmd) error {
	return waitCommand(cmd)
}
