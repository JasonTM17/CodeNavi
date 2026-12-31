//go:build unix

package sandbox

import (
	"os"
	"path/filepath"
	"strings"
)

func selfCgroupMemoryOOMKillCount() (int64, bool) {
	raw, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return 0, false
	}
	for _, line := range strings.Split(string(raw), "\n") {
		parts := strings.SplitN(strings.TrimSpace(line), ":", 3)
		if len(parts) != 3 || parts[0] != "0" || parts[1] != "" {
			continue
		}
		rel := strings.TrimPrefix(parts[2], "/")
		if rel == "" || strings.Contains(rel, "..") {
			return 0, false
		}
		return MemoryEventsOOMKillCount(filepath.Join("/sys/fs/cgroup", rel, "memory.events"))
	}
	return 0, false
}
