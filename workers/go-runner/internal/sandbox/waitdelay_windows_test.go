//go:build windows

package sandbox

func helperProcessAlive(pid int) bool {
	return processAlive(uint32(pid))
}
