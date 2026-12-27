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
	"path/filepath"
	"regexp"
	"strings"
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
