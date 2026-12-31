//go:build windows

package sandbox

import (
	"errors"
	"os/exec"
	"sync"
	"syscall"
	"unsafe"
)

const (
	jobObjectExtendedLimitInformationID = 9
	jobObjectLimitKillOnJobClose        = 0x00002000
	processSetQuota                     = 0x0100
	processTerminate                    = 0x0001
)

var (
	kernel32                     = syscall.NewLazyDLL("kernel32.dll")
	procCreateJobObjectW         = kernel32.NewProc("CreateJobObjectW")
	procSetInformationJobObject  = kernel32.NewProc("SetInformationJobObject")
	procAssignProcessToJobObject = kernel32.NewProc("AssignProcessToJobObject")
	procTerminateJobObject       = kernel32.NewProc("TerminateJobObject")
	procOpenProcess              = kernel32.NewProc("OpenProcess")
	procCloseHandle              = kernel32.NewProc("CloseHandle")

	// jobHandles maps a running child to its Job Object handle. A sync.Map is
	// required because exec's watchdog goroutine cancels the command from a
	// different goroutine than the one waiting on it.
	jobHandles sync.Map
)

type jobObjectBasicLimitInformation struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}

type jobObjectIOCounters struct {
	ReadOperationCount  uint64
	WriteOperationCount uint64
	OtherOperationCount uint64
	ReadTransferCount   uint64
	WriteTransferCount  uint64
	OtherTransferCount  uint64
}

type jobObjectExtendedLimitInformation struct {
	BasicLimitInformation jobObjectBasicLimitInformation
	IoInfo                jobObjectIOCounters
	ProcessMemoryLimit    uintptr
	JobMemoryLimit        uintptr
	PeakProcessMemoryUsed uintptr
	PeakJobMemoryUsed     uintptr
}

// winError converts a Win32 error number into an error, treating 0 (success) as
// nil. syscall.SyscallN returns the raw errno, so success must never look like a
// failure.
func winError(errno syscall.Errno) error {
	if errno == 0 {
		return nil
	}
	return errno
}

func createKillOnJobCloseJob() (syscall.Handle, error) {
	handle, _, errno := syscall.SyscallN(procCreateJobObjectW.Addr(), 0, 0)
	if handle == 0 {
		return 0, winError(errno)
	}
	info := jobObjectExtendedLimitInformation{}
	info.BasicLimitInformation.LimitFlags = jobObjectLimitKillOnJobClose
	_, _, setErrno := syscall.SyscallN(
		procSetInformationJobObject.Addr(),
		handle,
		jobObjectExtendedLimitInformationID,
		uintptr(unsafe.Pointer(&info)),
		unsafe.Sizeof(info),
	)
	if err := winError(setErrno); err != nil {
		syscall.SyscallN(procCloseHandle.Addr(), handle)
		return 0, err
	}
	return syscall.Handle(handle), nil
}

func assignProcess(job syscall.Handle, pid uint32) error {
	handle, _, openErrno := syscall.SyscallN(procOpenProcess.Addr(), processSetQuota|processTerminate, 0, uintptr(pid))
	if handle == 0 {
		return winError(openErrno)
	}
	defer syscall.SyscallN(procCloseHandle.Addr(), handle)
	_, _, assignErrno := syscall.SyscallN(procAssignProcessToJobObject.Addr(), uintptr(job), handle)
	return winError(assignErrno)
}

func terminateJob(job syscall.Handle) error {
	_, _, errno := syscall.SyscallN(procTerminateJobObject.Addr(), uintptr(job), 1)
	return winError(errno)
}

func closeJob(job syscall.Handle) {
	syscall.SyscallN(procCloseHandle.Addr(), uintptr(job))
}

// startCommand puts the child into a KILL_ON_JOB_CLOSE Job Object immediately
// after start, so every descendant it spawns inherits the job and cannot
// survive a timeout. If the job cannot be created or assigned (for example a
// sandboxed CI host), Cancel falls back to killing the single process.
func startCommand(cmd *exec.Cmd) error {
	if err := cmd.Start(); err != nil {
		return err
	}
	job, err := createKillOnJobCloseJob()
	if err != nil {
		return nil
	}
	if err := assignProcess(job, uint32(cmd.Process.Pid)); err != nil {
		closeJob(job)
		return nil
	}
	jobHandles.Store(cmd, job)
	return nil
}

// waitCommand waits for the child then closes the job handle: the
// KILL_ON_JOB_CLOSE limit terminates every descendant still alive.
func waitCommand(cmd *exec.Cmd) error {
	err := cmd.Wait()
	if value, ok := jobHandles.LoadAndDelete(cmd); ok {
		if job, ok := value.(syscall.Handle); ok {
			closeJob(job)
		}
	}
	return err
}

// killCommandTree terminates the whole job when it exists, otherwise the single
// child process.
func killCommandTree(cmd *exec.Cmd) error {
	if value, ok := jobHandles.Load(cmd); ok {
		if job, ok := value.(syscall.Handle); ok {
			if jobErr := terminateJob(job); jobErr == nil {
				return nil
			}
		}
	}
	if cmd.Process == nil {
		return errors.New("process not started")
	}
	return cmd.Process.Kill()
}
