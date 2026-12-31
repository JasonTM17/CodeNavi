//go:build !unix

package sandbox

func selfCgroupMemoryOOMKillCount() (int64, bool) {
	return 0, false
}
