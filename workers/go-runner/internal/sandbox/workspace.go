// Package sandbox implements per-attempt isolated workspaces, approved fixed
// runtime argv profiles, cleanup-before-slot-release enforcement and slot
// quarantine on unconfirmed cleanup (Phase 48 / TC-48).
//
// Scope note: real sandboxed code execution requires the Linux go-judge boundary
// (cgroups v2/seccomp/no-new-privileges). Host tests here run only benign Go
// helper-process workloads on OS temp directories: NOT_RUN_EXTERNAL_SANDBOX.
package sandbox

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// ExternalSandboxScope documents what is not proven by host-only tests.
const ExternalSandboxScope = "NOT_RUN_EXTERNAL_SANDBOX"

const MetricCleanupUnconfirmed = "codenavi_judge_cleanup_unconfirmed"

var (
	ErrUnsafeAttemptID  = errors.New("unsafe attempt ID for workspace path")
	ErrUnknownRuntime   = errors.New("runtimeId has no approved profile")
	ErrUnsupportedPhase = errors.New("phase not defined for runtime profile")
	reSafeAttemptID     = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
)

// ErrorCode maps sandbox admission errors to canonical contract codes.
func ErrorCode(err error) string {
	if err == nil {
		return "OK"
	}
	if errors.Is(err, ErrUnsafeAttemptID) {
		return "ERR_INVALID_FIELD"
	}
	if errors.Is(err, ErrUnknownRuntime) || errors.Is(err, ErrUnsupportedPhase) {
		return "ERR_INVALID_FIELD"
	}
	return "ERR_INVALID_FIELD"
}

// ValidateAttemptID enforces strict safe-ID grammar, rejecting traversal
// segments (.., /, \), absolute paths, drive prefixes and shell metacharacters.
func ValidateAttemptID(id string) error {
	if !reSafeAttemptID.MatchString(id) || strings.Contains(id, "..") {
		return ErrUnsafeAttemptID
	}
	return nil
}

// SafeWorkspaceDir resolves root/attempt-<id> after strict ID and containment
// validation. It never creates or touches anything outside root.
func SafeWorkspaceDir(root, id string) (string, error) {
	if err := ValidateAttemptID(id); err != nil {
		return "", ErrUnsafeAttemptID
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	dir := filepath.Join(absRoot, "attempt-"+id)
	rel, err := filepath.Rel(absRoot, dir)
	if err != nil {
		return "", ErrUnsafeAttemptID
	}
	if rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) ||
		filepath.IsAbs(rel) || filepath.Dir(rel) != "." {
		return "", ErrUnsafeAttemptID
	}
	return dir, nil
}

// ResolveJavaToolchain locates the JDK's own javac/java. It prefers JAVA_HOME
// because Windows "javapath" shims are launcher stubs that spawn the real JVM as
// a child: killing the stub would leave an orphan JVM holding workspace files.
// It falls back to PATH lookup and returns "" when no JDK exists, so non-Java
// capabilities still serve.
func ResolveJavaToolchain() (javac, java string) {
	if home := strings.TrimSpace(os.Getenv("JAVA_HOME")); home != "" {
		javacPath := firstExistingFile([]string{
			filepath.Join(home, "bin", "javac"),
			filepath.Join(home, "bin", "javac.exe"),
		})
		javaPath := firstExistingFile([]string{
			filepath.Join(home, "bin", "java"),
			filepath.Join(home, "bin", "java.exe"),
		})
		if javacPath != "" && javaPath != "" {
			return javacPath, javaPath
		}
	}
	javacPath, _ := exec.LookPath("javac")
	javaPath, _ := exec.LookPath("java")
	return javacPath, javaPath
}

func firstExistingFile(paths []string) string {
	for _, p := range paths {
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	return ""
}

// RemoveWorkspaceWithRetry deletes a per-attempt workspace and retries a small,
// bounded number of times because a just-killed child process (JVM/CLR-style
// runtimes keep file handles open while the OS reaps the process group) can
// still pin the directory for a few dozen milliseconds. It never reports a
// successful removal that did not happen: the caller still re-stats the path.
func chmodTreeWritable(dir string) {
	_ = filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			if path != dir {
				_ = os.Chmod(path, 0o700)
			}
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}
		info, infoErr := d.Info()
		if infoErr != nil {
			return nil
		}
		if d.IsDir() {
			_ = os.Chmod(path, info.Mode().Perm()|0o700)
			return nil
		}
		_ = os.Chmod(path, info.Mode().Perm()|0o600)
		return nil
	})
}

func RemoveWorkspaceWithRetry(dir string) error {
	const attempts = 6
	var lastErr error
	for i := 0; i < attempts; i++ {
		chmodTreeWritable(dir)
		removeErr := os.RemoveAll(dir)
		_, statErr := os.Stat(dir)
		if removeErr == nil && os.IsNotExist(statErr) {
			return nil
		}
		if removeErr != nil {
			lastErr = removeErr
		} else {
			lastErr = statErr
		}
		time.Sleep(time.Duration(50*(i+1)) * time.Millisecond)
	}
	return lastErr
}
