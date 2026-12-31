// Package patterns implements a Go-native runner for Design Patterns mode.
// It parses the clean designPattern contract, performs structural analysis in
// Go (require_declarations, forbid_type_dispatch, forbid_concrete_coupling,
// require_delegation, require_encapsulation), builds the runtime driver
// harness in Go (cpp/python/javascript) with a per-run nonce, executes the
// real learner source with real g++/python -B -I/node inside a per-attempt
// sandbox.WorkspaceManager workspace, parses Phase A/B/C behavioral traces and
// returns deterministic AC/WA/CE/RE/TLE/OLE/SE verdicts.
//
// Scope: benign local OS child processes on the Windows host; no cgroup
// isolation (NOT_RUN_EXTERNAL_SANDBOX). Java runtime execution is NOT_RUN.
package patterns

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

const (
	ScopeLabel      = "windows-host-real-os-processes-go-patterns-runner-go-native-structure-harness-no-cgroup-isolation"
	ExternalSandbox = "NOT_RUN_EXTERNAL_SANDBOX"

	DefaultWallTimeout    = 12 * time.Second
	DefaultCompileTimeout = 20 * time.Second
	DefaultMaxOutputBytes = 1024 * 1024
	DefaultMaxSourceBytes = 131072
)

var (
	ErrInvalidJob         = errors.New("invalid design_pattern job specification")
	ErrUnsupportedRuntime = errors.New("pattern runtime is approved but NOT_RUN on this host runner")
	ErrUnknownRuntime     = errors.New("unknown pattern runtime")
	ErrMissingToolchain   = errors.New("host toolchain missing executable")
)

type Limits struct {
	WallMs         int64
	CompileMs      int64
	MaxSourceBytes int64
	OutputBytes    int64
}

type Job struct {
	JobID     string
	RuntimeID string
	Source    string
	Purpose   string // submit (default) | run
	Spec      DesignPatternSpec
	Limits    Limits
}

type PhasePreview struct {
	Passed      bool   `json:"passed"`
	PassedCount int    `json:"passedCount"`
	TotalCount  int    `json:"totalCount"`
	ReasonCode  string `json:"reasonCode,omitempty"`
}

type Result struct {
	Verdict              string                   `json:"verdict"`
	ReasonCode           string                   `json:"reasonCode"`
	Passed               int                      `json:"passed"`
	Total                int                      `json:"total"`
	StructuralPassed     bool                     `json:"structuralPassed"`
	StructuralReasonCode string                   `json:"structuralReasonCode,omitempty"`
	StructuralChecks     []StructuralCheckOutcome `json:"structuralChecks"`
	Metrics              PatternStaticMetrics     `json:"metrics"`
	Phases               map[string]PhasePreview  `json:"phases"`
	CompileAttempted     bool                     `json:"compileAttempted"`
	RunAttempted         bool                     `json:"runAttempted"`
	CleanupConfirmed     bool                     `json:"cleanupConfirmed"`
	WorkspaceRemoved     bool                     `json:"workspaceRemoved"`
	PYCFileCount         int                      `json:"pycFileCount"`
	ExternalSandbox      string                   `json:"externalSandbox"`
}

type Runner struct {
	Workspaces *sandbox.WorkspaceManager
	Toolchain  *toolchain
}

func NewRunner(workspaceRoot string) (*Runner, error) {
	wm, err := sandbox.NewWorkspaceManager(workspaceRoot)
	if err != nil {
		return nil, err
	}
	tc, err := detectToolchain(wm.Root)
	if err != nil {
		return nil, err
	}
	return &Runner{Workspaces: wm, Toolchain: tc}, nil
}

type phaseOutcome struct {
	ExitCode            int
	Stdout              string
	Stderr              string
	Trace               string
	OutputLimitExceeded bool
	TimedOut            bool
	Cancelled           bool
	ProcessLeak         bool
	SpawnErr            error
}

func childEnv() []string {
	allow := map[string]bool{
		"PATH": true, "PATHEXT": true, "SYSTEMROOT": true, "WINDIR": true,
		"SYSTEMDRIVE": true, "COMSPEC": true, "TEMP": true, "TMP": true,
		"TMPDIR": true, "HOME": true, "USERPROFILE": true, "LOCALAPPDATA": true,
		"LANG": true, "LC_ALL": true, "LC_CTYPE": true,
	}
	env := os.Environ()
	out := make([]string, 0, len(allow)+1)
	for _, entry := range env {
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
	out = append(out, "PYTHONDONTWRITEBYTECODE=1")
	return out
}

func runPhase(parent context.Context, ws string, argv []string, stdin string, timeout time.Duration, maxOutputBytes int64) phaseOutcome {
	if timeout <= 0 {
		timeout = DefaultWallTimeout
	}
	if maxOutputBytes <= 0 {
		maxOutputBytes = DefaultMaxOutputBytes
	}
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	budget := sandbox.NewSharedOutputBudget(maxOutputBytes, cancel)
	outBuf := budget.NewWriter()
	errBuf := budget.NewWriter()
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = ws
	cmd.Env = childEnv()
	cmd.Stdin = strings.NewReader(stdin)
	cmd.Stdout = outBuf
	cmd.Stderr = errBuf
	limits := sandbox.DefaultLimitsForMode("design_pattern")
	sandbox.ConfigureProcessGroup(cmd, &limits)
	var runErr error
	if startErr := sandbox.StartCommand(cmd); startErr != nil {
		runErr = startErr
	} else {
		runErr = sandbox.WaitCommand(cmd)
	}
	cancelled := !budget.Exceeded() && parent.Err() != nil
	timedOut := !budget.Exceeded() && !cancelled && errors.Is(ctx.Err(), context.DeadlineExceeded)
	processLeak := errors.Is(runErr, exec.ErrWaitDelay)
	code := 0
	if cmd.ProcessState != nil {
		code = cmd.ProcessState.ExitCode()
	} else if runErr != nil {
		code = -1
	}
	var spawnErr error
	if runErr != nil && !timedOut && !cancelled && !budget.Exceeded() && !processLeak {
		var exitErr *exec.ExitError
		if !errors.As(runErr, &exitErr) {
			spawnErr = runErr
		}
	}
	return phaseOutcome{ExitCode: code, Stdout: outBuf.String(), Stderr: errBuf.String(),
		OutputLimitExceeded: budget.Exceeded(), TimedOut: timedOut, Cancelled: cancelled,
		ProcessLeak: processLeak, SpawnErr: spawnErr}
}

func runPhaseWithTrace(parent context.Context, ws string, argv []string, nonce string, timeout time.Duration, maxOutputBytes int64) phaseOutcome {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return phaseOutcome{ExitCode: -1, SpawnErr: err}
	}
	addr := ln.Addr().String()
	traceCh := make(chan string, 1)
	connCh := make(chan net.Conn, 1)
	go func() {
		defer ln.Close()
		conn, acceptErr := ln.Accept()
		if acceptErr != nil {
			connCh <- nil
			traceCh <- ""
			return
		}
		connCh <- conn
		defer conn.Close()
		_ = conn.SetReadDeadline(time.Now().Add(timeout + 2*time.Second))
		raw, _ := io.ReadAll(io.LimitReader(conn, 256*1024))
		traceCh <- string(raw)
	}()

	stdin := addr + "\n" + nonce + "\n"
	out := runPhase(parent, ws, argv, stdin, timeout, maxOutputBytes)
	// Close the listener and shorten the accepted connection deadline NOW, so
	// a learner-spawned background child holding the trace socket cannot stall
	// the slot until the full wall timeout (+2s) expires.
	_ = ln.Close()
	if conn := <-connCh; conn != nil {
		_ = conn.SetReadDeadline(time.Now().Add(250 * time.Millisecond))
	}
	out.Trace = <-traceCh
	return out
}

func newNonce() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func validateJob(job Job) error {
	if job.Spec.Version != 1 {
		return fmt.Errorf("%w: version", ErrInvalidJob)
	}
	switch job.RuntimeID {
	case "python", "javascript", "cpp", "java":
	default:
		return fmt.Errorf("%w: %s", ErrUnknownRuntime, job.RuntimeID)
	}
	if job.Source == "" || strings.ContainsRune(job.Source, '\x00') {
		return fmt.Errorf("%w: invalid pattern source", ErrInvalidJob)
	}
	if job.Purpose != "" && job.Purpose != "run" && job.Purpose != "submit" {
		return fmt.Errorf("%w: purpose", ErrInvalidJob)
	}
	if job.Purpose == "validate" {
		return fmt.Errorf("%w: purpose", ErrInvalidJob)
	}
	return nil
}

func countPyc(root string) int {
	count := 0
	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() && strings.EqualFold(filepath.Ext(d.Name()), ".pyc") {
			count++
		}
		return nil
	})
	return count
}

var reAttemptID = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)

// cancelledDeadline reports the parent deadline so the worker loop finalizes an
// expired sandbox as SANDBOX_TIMEOUT instead of a learner-visible SE/CANCELLED.
// A caller-initiated cancel (SIGTERM, lease loss) keeps SE/CANCELLED and nil.
func cancelledDeadline(parent context.Context) error {
	if parent == nil {
		return nil
	}
	if err := parent.Err(); err != nil && errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return nil
}

func (r *Runner) Run(parent context.Context, job Job) (out Result, retErr error) {
	out = Result{StructuralChecks: []StructuralCheckOutcome{}, Phases: map[string]PhasePreview{}, ExternalSandbox: ExternalSandbox}
	if err := validateJob(job); err != nil {
		return out, err
	}
	purpose := job.Purpose
	if purpose == "" {
		purpose = "submit"
	}
	maxSource := job.Limits.MaxSourceBytes
	if maxSource <= 0 {
		maxSource = DefaultMaxSourceBytes
	}
	compileTimeout := DefaultCompileTimeout
	if job.Limits.CompileMs > 0 {
		compileTimeout = time.Duration(job.Limits.CompileMs) * time.Millisecond
	}
	wallTimeout := DefaultWallTimeout
	if job.Limits.WallMs > 0 {
		wallTimeout = time.Duration(job.Limits.WallMs) * time.Millisecond
	}
	maxOutput := job.Limits.OutputBytes
	if maxOutput <= 0 {
		maxOutput = DefaultMaxOutputBytes
	}

	// Source limit checked before structural analysis (matches executor.ts).
	if int64(len(job.Source)) > maxSource {
		out.Verdict = "CE"
		out.ReasonCode = "SOURCE_LIMIT"
		out.Passed = 0
		out.Total = 0
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_SOURCE_LIMIT")
		out.CleanupConfirmed = true
		out.WorkspaceRemoved = true
		return out, nil
	}

	analysis := AnalyzeDesignPatternStructure(job.Source, job.RuntimeID, job.Spec.StructuralRules)
	out.StructuralPassed = analysis.Passed
	out.StructuralReasonCode = analysis.ReasonCode
	out.StructuralChecks = analysis.Checks
	out.Metrics = analysis.Metrics
	totalChecks := len(analysis.Checks)
	totalWithPhases := totalChecks + phaseCount(purpose, job.Spec)

	if !analysis.Passed {
		passedChecks := 0
		for _, c := range analysis.Checks {
			if c.Passed {
				passedChecks++
			}
		}
		rc := analysis.ReasonCode
		if rc == "" {
			rc = "STRUCTURAL_RULE_FAILED"
		}
		out.Verdict = "WA"
		out.ReasonCode = rc
		out.Passed = passedChecks
		out.Total = totalWithPhases
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_STRUCTURAL_FAIL")
		out.CleanupConfirmed = true
		out.WorkspaceRemoved = true
		return out, nil
	}

	attemptID := "pat-" + job.JobID
	if !reAttemptID.MatchString(attemptID) {
		return out, fmt.Errorf("%w: attempt id", ErrInvalidJob)
	}
	if err := sandbox.ValidateAttemptID(attemptID); err != nil {
		return out, err
	}
	nonce, err := newNonce()
	if err != nil {
		return out, err
	}
	plan, err := buildHarness(job.RuntimeID, job.Source, job.Spec, purpose, nonce)
	if err != nil {
		return out, err
	}
	ws, err := r.Workspaces.Create(attemptID)
	if err != nil {
		out.Verdict = "SE"
		out.ReasonCode = "PATTERN_EXECUTION_ERROR"
		return out, nil
	}
	defer func() {
		out.PYCFileCount += countPyc(ws)
		_ = sandbox.RemoveWorkspaceWithRetry(ws)
		_, statErr := os.Stat(ws)
		out.WorkspaceRemoved = os.IsNotExist(statErr)
		leftover := 0
		if entries, rdErr := os.ReadDir(r.Workspaces.Root); rdErr == nil {
			for _, entry := range entries {
				if entry.Name() == "attempt-"+attemptID {
					leftover++
				}
			}
		}
		out.CleanupConfirmed = out.WorkspaceRemoved && leftover == 0
	}()

	for name, content := range plan.Files {
		if err := os.WriteFile(filepath.Join(ws, name), []byte(content), 0o600); err != nil {
			out.Verdict = "SE"
			out.ReasonCode = "PATTERN_EXECUTION_ERROR"
			return out, nil
		}
	}

	// Compile phase (real compiler or fixed syntax check).
	out.CompileAttempted = true
	var comp phaseOutcome
	switch job.RuntimeID {
	case "cpp":
		comp = r.compileCpp(parent, ws, job.Source, compileTimeout, maxOutput)
	case "python":
		compileArgv := []string{r.Toolchain.Python, "-B", "-I", "-c", "import pathlib; compile(pathlib.Path('submission.py').read_text(encoding='utf-8'), 'submission.py', 'exec')"}
		comp = runPhase(parent, ws, compileArgv, "", compileTimeout, maxOutput)
	case "javascript":
		compileArgv := []string{r.Toolchain.Node, "--check", "submission.cjs"}
		comp = runPhase(parent, ws, compileArgv, "", compileTimeout, maxOutput)
	case "java":
		if r.Toolchain.Javac == "" {
			out.Verdict = "SE"
			out.ReasonCode = "CAPABILITY_UNAVAILABLE"
			out.Passed = 0
			out.Total = totalWithPhases
			out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_COMPILE_ERROR")
			return out, nil
		}
		compileArgv := []string{r.Toolchain.Javac, "-encoding", "UTF-8", "Submission.java", "Driver.java"}
		comp = runPhase(parent, ws, compileArgv, "", compileTimeout, maxOutput)
	}
	switch {
	case comp.OutputLimitExceeded:
		out.Verdict = "OLE"
		out.ReasonCode = "SANDBOX_OLE"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_COMPILE_ERROR")
		return out, nil
	case comp.Cancelled:
		out.Verdict = "SE"
		out.ReasonCode = "CANCELLED"
		out.Passed = 0
		out.Total = totalWithPhases
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_CANCELLED")
		return out, cancelledDeadline(parent)
	case comp.TimedOut:
		out.Verdict = "TLE"
		out.ReasonCode = "SANDBOX_TLE"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_COMPILE_ERROR")
		return out, nil
	case comp.ProcessLeak:
		out.Verdict = "CE"
		out.ReasonCode = "COMPILE_ERROR"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_COMPILE_ERROR")
		return out, nil
	case comp.SpawnErr != nil:
		out.Verdict = "SE"
		out.ReasonCode = "PATTERN_EXECUTION_ERROR"
		return out, nil
	case comp.ExitCode != 0:
		out.Verdict = "CE"
		out.ReasonCode = "COMPILE_ERROR"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = skippedPhases(job.Spec, purpose, "SKIPPED_COMPILE_ERROR")
		return out, nil
	}

	// Run phase with runtime driver and dedicated trace IPC + nonce handshake.
	out.RunAttempted = true
	var runArgv []string
	switch job.RuntimeID {
	case "cpp":
		exe := "./program"
		if _, statErr := os.Stat(filepath.Join(ws, "program.exe")); statErr == nil {
			exe = "./program.exe"
		}
		runArgv = []string{exe}
	case "python":
		runArgv = []string{r.Toolchain.Python, "-B", "-I", "driver.py"}
	case "javascript":
		runArgv = []string{r.Toolchain.Node, "driver.cjs"}
	case "java":
		if r.Toolchain.Java == "" {
			out.Verdict = "SE"
			out.ReasonCode = "CAPABILITY_UNAVAILABLE"
			out.Passed = totalChecks
			out.Total = totalWithPhases
			out.Phases = map[string]PhasePreview{}
			return out, nil
		}
		runArgv = append([]string{r.Toolchain.Java}, sandbox.JavaRunFlags()...)
		runArgv = append(runArgv, "Driver")
	}
	run := runPhaseWithTrace(parent, ws, runArgv, plan.Nonce, wallTimeout, maxOutput)
	switch {
	case run.OutputLimitExceeded:
		out.Verdict = "OLE"
		out.ReasonCode = "SANDBOX_OLE"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	case run.Cancelled:
		out.Verdict = "SE"
		out.ReasonCode = "CANCELLED"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, cancelledDeadline(parent)
	case run.TimedOut:
		out.Verdict = "TLE"
		out.ReasonCode = "SANDBOX_TLE"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	case run.ProcessLeak:
		out.Verdict = "RE"
		out.ReasonCode = "PROCESS_LEAK"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	case run.SpawnErr != nil:
		out.Verdict = "SE"
		out.ReasonCode = "PATTERN_EXECUTION_ERROR"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	case run.ExitCode != 0:
		out.Verdict = "RE"
		out.ReasonCode = "SANDBOX_RE"
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	}

	valid, reasonCode, parsed := parseHarnessOutput(run.Trace, plan.Nonce, purpose)
	if !valid || parsed["A"].TotalCount < 0 || (!phasesHas(parsed, "A") || !phasesHas(parsed, "B")) {
		rc := reasonCode
		if rc == "" {
			rc = "HARNESS_PROTOCOL_VIOLATION"
		}
		out.Verdict = "RE"
		out.ReasonCode = rc
		out.Passed = totalChecks
		out.Total = totalWithPhases
		out.Phases = map[string]PhasePreview{}
		return out, nil
	}

	phaseKeys := []string{"phaseA", "phaseB"}
	phaseValues := []PhasePreview{previewFromParsed(parsed["A"]), previewFromParsed(parsed["B"])}
	phasePassed := 0
	if parsed["A"].Passed {
		phasePassed++
	}
	if parsed["B"].Passed {
		phasePassed++
	}
	if purpose != "run" && phasesHas(parsed, "C") {
		phaseKeys = append(phaseKeys, "phaseC")
		phaseValues = append(phaseValues, previewFromParsed(parsed["C"]))
		if parsed["C"].Passed {
			phasePassed++
		}
	}
	for i, key := range phaseKeys {
		out.Phases[key] = phaseValues[i]
	}
	out.Total = totalChecks + len(phaseKeys)
	out.Passed = totalChecks + phasePassed
	out.Verdict = "AC"
	out.ReasonCode = "ALL_PATTERN_CHECKS_PASSED"
	if !parsed["A"].Passed {
		out.Verdict = "WA"
		out.ReasonCode = parsed["A"].ReasonCode
		if out.ReasonCode == "" {
			out.ReasonCode = "FUNCTIONAL_PARITY_FAILED"
		}
	} else if !parsed["B"].Passed {
		out.Verdict = "WA"
		out.ReasonCode = parsed["B"].ReasonCode
		if out.ReasonCode == "" {
			out.ReasonCode = "PATTERN_INVARIANT_FAILED"
		}
	} else if purpose != "run" && phasesHas(parsed, "C") && !parsed["C"].Passed {
		out.Verdict = "WA"
		out.ReasonCode = parsed["C"].ReasonCode
		if out.ReasonCode == "" {
			out.ReasonCode = "OCP_EXTENSION_PROBE_FAILED"
		}
	}
	return out, nil
}

func phasesHas(phases map[string]parsedPhase, key string) bool {
	_, ok := phases[key]
	return ok
}
