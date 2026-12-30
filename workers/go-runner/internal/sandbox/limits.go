package sandbox

import (
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
)

// ResourceLimits defines explicit rlimit and cgroups v2 bounds aligned with
// packages/contracts/judging/isolation-profiles-v1.json.
type ResourceLimits struct {
	ProfileID        string
	CPUQuotaMs       int64
	WallMs           int64
	MemoryLimitBytes int64
	PidsLimit        int64
	FsizeBytes       int64
	Nofile           int64
	Network          string
	ReadonlyRootfs   bool
	TmpfsSizeBytes   int64
	CgroupV2Path     string
}

// DefaultLimitsForMode returns explicit resource limits matching
// packages/contracts/judging/isolation-profiles-v1.json.
func DefaultLimitsForMode(mode string) ResourceLimits {
	switch mode {
	case "design_pattern":
		return ResourceLimits{
			ProfileID:        "patterns-out-of-process-sandbox",
			CPUQuotaMs:       3000,
			WallMs:           8000,
			MemoryLimitBytes: 256 * 1024 * 1024,
			PidsLimit:        32,
			FsizeBytes:       8 * 1024 * 1024,
			Nofile:           256,
			Network:          "none",
			ReadonlyRootfs:   true,
			TmpfsSizeBytes:   64 * 1024 * 1024,
		}
	case "system_design":
		return ResourceLimits{
			ProfileID:        "sysdesign-deterministic-sim",
			CPUQuotaMs:       1000,
			WallMs:           3000,
			MemoryLimitBytes: 128 * 1024 * 1024,
			PidsLimit:        8,
			FsizeBytes:       4 * 1024 * 1024,
			Nofile:           64,
			Network:          "none",
			ReadonlyRootfs:   true,
			TmpfsSizeBytes:   16 * 1024 * 1024,
		}
	default:
		return ResourceLimits{
			ProfileID:        "code-unprivileged-sandbox",
			CPUQuotaMs:       2000,
			WallMs:           5000,
			MemoryLimitBytes: 256 * 1024 * 1024,
			PidsLimit:        32,
			FsizeBytes:       16 * 1024 * 1024,
			Nofile:           256,
			Network:          "none",
			ReadonlyRootfs:   true,
			TmpfsSizeBytes:   64 * 1024 * 1024,
		}
	}
}

// Validate checks that explicit resource limits are bounded and fail-closed.
func (l ResourceLimits) Validate() error {
	if l.CPUQuotaMs <= 0 || l.WallMs <= 0 || l.WallMs < l.CPUQuotaMs {
		return errors.New("invalid CPU/wall quota")
	}
	if l.MemoryLimitBytes <= 0 || l.PidsLimit <= 0 || l.FsizeBytes <= 0 || l.Nofile <= 0 {
		return errors.New("invalid memory/pids/fsize/nofile limit")
	}
	if l.TmpfsSizeBytes < 0 || (l.TmpfsSizeBytes > 0 && l.TmpfsSizeBytes >= l.MemoryLimitBytes) {
		return errors.New("tmpfsSizeBytes must be strictly smaller than memoryLimitBytes")
	}
	if l.Network != "none" {
		return fmt.Errorf("disallowed network mode %q: expected none", l.Network)
	}
	if !l.ReadonlyRootfs {
		return errors.New("readonlyRootfs must be true")
	}
	return nil
}

// SharedOutputBudget caps combined stdout+stderr across a child process to
// exactly MaxBytes (preventing 2x memory growth across independent pipe buffers).
type SharedOutputBudget struct {
	MaxBytes int64
	used     atomic.Int64
	exceeded atomic.Bool
	once     sync.Once
	onLimit  func()
}

func NewSharedOutputBudget(maxBytes int64, onLimit func()) *SharedOutputBudget {
	if maxBytes <= 0 {
		maxBytes = 64 * 1024
	}
	return &SharedOutputBudget{MaxBytes: maxBytes, onLimit: onLimit}
}

func (b *SharedOutputBudget) Exceeded() bool {
	return b.exceeded.Load()
}

// NewWriter creates a capped writer sharing this budget across stdout & stderr.
func (b *SharedOutputBudget) NewWriter() *SharedCappedWriter {
	return &SharedCappedWriter{budget: b}
}

type SharedCappedWriter struct {
	budget *SharedOutputBudget
	mu     sync.Mutex
	buf    []byte
}

func (w *SharedCappedWriter) Write(p []byte) (int, error) {
	origLen := len(p)
	if origLen == 0 {
		return 0, nil
	}
	for {
		cur := w.budget.used.Load()
		rem := w.budget.MaxBytes - cur
		if rem <= 0 {
			w.budget.exceeded.Store(true)
			if w.budget.onLimit != nil {
				w.budget.once.Do(w.budget.onLimit)
			}
			return origLen, nil
		}
		take := int64(origLen)
		overflow := false
		if take > rem {
			take = rem
			overflow = true
		}
		if w.budget.used.CompareAndSwap(cur, cur+take) {
			if take > 0 {
				w.mu.Lock()
				w.buf = append(w.buf, p[:take]...)
				w.mu.Unlock()
			}
			if overflow {
				w.budget.exceeded.Store(true)
				if w.budget.onLimit != nil {
					w.budget.once.Do(w.budget.onLimit)
				}
			}
			return origLen, nil
		}
	}
}

func (w *SharedCappedWriter) String() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return string(w.buf)
}
