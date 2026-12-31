package algorithm

import (
	"strings"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

// memoryOOMKillCount is indirected for deterministic OOM classification tests.
var memoryOOMKillCount = sandbox.MemoryOOMKillCount

type oomKillSnapshot struct {
	count int64
	ok    bool
}

func takeOOMKillSnapshot() oomKillSnapshot {
	count, ok := memoryOOMKillCount()
	return oomKillSnapshot{count: count, ok: ok}
}

func (after oomKillSnapshot) killedAfter(before oomKillSnapshot) bool {
	return before.ok && after.ok && after.count > before.count
}

// memoryExhaustedForRuntime treats cgroup v2 memory.events oom_kill as the
// authoritative MLE signal. Only the JVM's own bounded-heap OutOfMemoryError
// remains a runtime-specific signal; user-spoofable stderr markers such as
// "MemoryError" and "std::bad_alloc" are intentionally ignored.
func memoryExhaustedForRuntime(runtimeID string, phase phaseOutcome) bool {
	if phase.OOMKilled {
		return true
	}
	return runtimeID == "java" && strings.Contains(phase.Stderr, `Exception in thread "main" java.lang.OutOfMemoryError`)
}
