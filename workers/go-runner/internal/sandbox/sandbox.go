package sandbox

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
)

// WorkspaceManager creates fresh per-attempt directories under Root only.
type WorkspaceManager struct {
	Root string
}

func NewWorkspaceManager(root string) (*WorkspaceManager, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(abs, 0o700); err != nil {
		return nil, err
	}
	return &WorkspaceManager{Root: abs}, nil
}

// Create returns a clean, empty directory Root/attempt-<safeId>. Any stale
// directory for the same attempt ID is removed only AFTER path containment
// validation, guaranteeing a fresh workspace with zero prior files.
func (m *WorkspaceManager) Create(attemptID string) (string, error) {
	dir, err := SafeWorkspaceDir(m.Root, attemptID)
	if err != nil {
		return "", err
	}
	if err := os.RemoveAll(dir); err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	if err := verifyWorkspaceClean(dir); err != nil {
		return "", err
	}
	return dir, nil
}

// verifyWorkspaceClean confirms cleanup on the real filesystem: either the
// workspace directory no longer exists or it contains zero entries.
func verifyWorkspaceClean(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if len(entries) != 0 {
		return errors.New("workspace still contains files after cleanup")
	}
	return nil
}

// RunResult is raw sandbox execution output.
type RunResult struct {
	Stdout   string
	Stderr   string
	ExitCode int
}

// Sandbox abstracts the sandbox backend (Linux go-judge in production; benign
// local helper or fault-injected fake in tests).
type Sandbox interface {
	Create(ctx context.Context, workspace string) error
	Run(ctx context.Context, workspace string, argv []string) (RunResult, error)
	Cleanup(ctx context.Context, workspace string) error
}

// LocalSandbox executes a benign configured helper command inside workspace
// (cmd.Dir = workspace) and removes workspace on cleanup via os.RemoveAll.
// It is NOT a security sandbox for untrusted learner code.
type LocalSandbox struct {
	// CommandFn maps approved profile argv to a benign local command. In tests
	// this is a fixed Go test-helper invocation; never learner-controlled argv.
	CommandFn func(approvedArgv []string, workspace string) []string
	// CreateDirPreexisting controls whether Create requires existing dir.
	mu           sync.Mutex
	LastApproved []string
	LastExecuted []string
}

func (l *LocalSandbox) Create(ctx context.Context, workspace string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		return err
	}
	return verifyWorkspaceClean(workspace)
}

func (l *LocalSandbox) Run(ctx context.Context, workspace string, approvedArgv []string) (RunResult, error) {
	if l.CommandFn == nil {
		return RunResult{}, errors.New("LocalSandbox.CommandFn must be configured for benign test runs")
	}
	cmdArgv := l.CommandFn(append([]string(nil), approvedArgv...), workspace)
	l.mu.Lock()
	l.LastApproved = append([]string(nil), approvedArgv...)
	l.LastExecuted = append([]string(nil), cmdArgv...)
	l.mu.Unlock()
	if len(cmdArgv) == 0 {
		return RunResult{}, errors.New("empty local command")
	}
	cmd := exec.CommandContext(ctx, cmdArgv[0], cmdArgv[1:]...)
	cmd.Dir = workspace
	// Minimal fixed allowlist environment (never inherit worker tokens or host DB creds).
	cmd.Env = append(minimalChildEnv(), "CODENAVI_SANDBOX_HELPER=1")
	ConfigureProcessGroup(cmd, nil)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	var err error
	if startErr := StartCommand(cmd); startErr != nil {
		err = startErr
	} else {
		err = WaitCommand(cmd)
	}
	res := RunResult{Stdout: stdout.String(), Stderr: stderr.String(), ExitCode: 0}
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			res.ExitCode = exitErr.ExitCode()
			if ctx.Err() != nil {
				return res, ctx.Err()
			}
			return res, nil // non-zero exit is a completed process result
		}
		return res, err
	}
	return res, nil
}

func (l *LocalSandbox) Cleanup(ctx context.Context, workspace string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return os.RemoveAll(workspace)
}

// LastApprovedArgv returns the exact approved argv passed to Run.
func (l *LocalSandbox) LastApprovedArgv() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.LastApproved...)
}

// FaultSandbox wraps another Sandbox with optional fault hooks for TC-48
// controlled create/run/cleanup fault injection.
type FaultSandbox struct {
	Inner       Sandbox
	CreateFunc  func(ctx context.Context, ws string) error
	RunFunc     func(ctx context.Context, ws string, argv []string) (RunResult, error)
	CleanupFunc func(ctx context.Context, ws string) error
}

func (f *FaultSandbox) Create(ctx context.Context, ws string) error {
	if f.CreateFunc != nil {
		return f.CreateFunc(ctx, ws)
	}
	return f.Inner.Create(ctx, ws)
}

func (f *FaultSandbox) Run(ctx context.Context, ws string, argv []string) (RunResult, error) {
	if f.RunFunc != nil {
		return f.RunFunc(ctx, ws, argv)
	}
	return f.Inner.Run(ctx, ws, argv)
}

func (f *FaultSandbox) Cleanup(ctx context.Context, ws string) error {
	if f.CleanupFunc != nil {
		return f.CleanupFunc(ctx, ws)
	}
	return f.Inner.Cleanup(ctx, ws)
}

// minimalChildEnv returns only OS/toolchain runtime variables and excludes all
// application secrets, database credentials, and worker tokens.
func minimalChildEnv() []string {
	allow := map[string]bool{
		"PATH": true, "PATHEXT": true, "SYSTEMROOT": true, "WINDIR": true,
		"SYSTEMDRIVE": true, "COMSPEC": true, "TEMP": true, "TMP": true,
		"TMPDIR": true, "HOME": true, "USERPROFILE": true, "LOCALAPPDATA": true,
		"LANG": true, "LC_ALL": true, "LC_CTYPE": true,
	}
	var out []string
	for _, entry := range os.Environ() {
		eq := strings.IndexByte(entry, '=')
		if eq <= 0 {
			continue
		}
		key := strings.ToUpper(entry[:eq])
		if key == "CODENAVI_WORKER_TOKEN" || key == "CODENAVI_WORKER_TOKEN_FILE" {
			continue
		}
		if allow[key] {
			out = append(out, entry)
		}
	}
	return out
}
