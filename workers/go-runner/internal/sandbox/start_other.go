//go:build !windows

package sandbox

import "os/exec"

// startCommand starts the child; the process group configured by
// ConfigureProcessGroup is the Unix kill boundary.
func startCommand(cmd *exec.Cmd) error {
	return cmd.Start()
}

// waitCommand reaps the child. The Unix process group needs no extra release.
func waitCommand(cmd *exec.Cmd) error {
	return cmd.Wait()
}
