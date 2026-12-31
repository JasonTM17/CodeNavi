package sandbox

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// ParseMemoryEventsOOMKill parses the cgroup v2 memory.events oom_kill counter.
// A missing or malformed counter is never treated as an OOM kill.
func ParseMemoryEventsOOMKill(data []byte) (int64, bool) {
	for _, rawLine := range strings.Split(string(data), "\n") {
		fields := strings.Fields(rawLine)
		if len(fields) != 2 || fields[0] != "oom_kill" {
			continue
		}
		value, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil || value < 0 {
			return 0, false
		}
		return value, true
	}
	return 0, false
}

// MemoryEventsOOMKillCount reads one memory.events file. It is exported so
// host tests can prove the parser and classification without cgroup privileges.
func MemoryEventsOOMKillCount(path string) (int64, bool) {
	if strings.TrimSpace(path) == "" {
		return 0, false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	return ParseMemoryEventsOOMKill(raw)
}

// MemoryOOMKillCount snapshots the current cgroup v2 OOM kill counter when it
// is observable. CODENAVI_CGROUP_PATH overrides /proc/self/cgroup discovery for
// deterministic host tests; the child environment never inherits it.
func MemoryOOMKillCount() (int64, bool) {
	if env := strings.TrimSpace(os.Getenv("CODENAVI_CGROUP_PATH")); env != "" {
		if filepath.IsAbs(env) && !strings.Contains(env, "..") {
			return MemoryEventsOOMKillCount(filepath.Join(filepath.Clean(env), "memory.events"))
		}
		return 0, false
	}
	return selfCgroupMemoryOOMKillCount()
}
