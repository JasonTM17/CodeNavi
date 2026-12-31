//go:build windows

package patterns

import "syscall"

func detachSysProcAttr() *syscall.SysProcAttr {
	return nil
}

func killTestPid(_ int) {}

func pidTestAlive(_ int) bool {
	return false
}
