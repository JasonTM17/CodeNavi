//go:build windows

package sandbox

import (
	"os"
	"os/exec"
	"syscall"
	"time"
	"unsafe"
)

const (
	jobObjectBasicAccountingInfoClass = 1
)

type jobObjectBasicAccountingInfo struct {
	TotalUserTime             int64
	TotalKernelTime           int64
	ThisPeriodTotalUserTime   int64
	ThisPeriodTotalKernelTime int64
	TotalPageFaultCount       uint32
	TotalProcesses            uint32
	ActiveProcesses           uint32
	TotalTerminatedProcesses  uint32
}

var procQueryInformationJobObject = syscall.NewLazyDLL("kernel32.dll").NewProc("QueryInformationJobObject")

func jobHasActiveProcesses(job syscall.Handle) bool {
	if job == 0 {
		return false
	}
	var info jobObjectBasicAccountingInfo
	r1, _, _ := syscall.SyscallN(
		procQueryInformationJobObject.Addr(),
		uintptr(job),
		uintptr(jobObjectBasicAccountingInfoClass),
		uintptr(unsafe.Pointer(&info)),
		unsafe.Sizeof(info),
		0,
	)
	return r1 != 0 && info.ActiveProcesses > 0
}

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
