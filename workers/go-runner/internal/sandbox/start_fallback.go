//go:build !unix && !windows

package sandbox

import "os/exec"

func startCommand(cmd *exec.Cmd) error {
	return cmd.Start()
}

func waitCommand(cmd *exec.Cmd) error {
	return cmd.Wait()
}
