package algorithm

import (
	"os"
	"path/filepath"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

// prepareHarnessDir creates the per-attempt read-only harness/binary root.
func prepareHarnessDir(ws string) (string, error) {
	dir := filepath.Join(ws, "bin")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return dir, nil
}

// prepareCaseDir guarantees a fresh, empty working directory per invocation so
// one testcase cannot leave files or result.json directories for the next.
func prepareCaseDir(ws, name string) (string, error) {
	dir := filepath.Join(ws, name)
	if err := sandbox.RemoveWorkspaceWithRetry(dir); err != nil {
		return "", err
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		return "", err
	}
	return dir, nil
}

// lockHarnessDir removes write permission from harness/source/binary files and
// the directory after compilation. Learners run inside their own case dir, so
// relative writes never reach these trusted files.
func lockHarnessDir(dir string) error {
	return filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if d.IsDir() {
			return os.Chmod(path, 0o555)
		}
		mode := os.FileMode(0o444)
		if info, statErr := d.Info(); statErr == nil && info.Mode().Perm()&0o111 != 0 {
			mode = 0o555
		}
		return os.Chmod(path, mode)
	})
}
