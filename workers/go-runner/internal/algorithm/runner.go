package algorithm

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/sandbox"
)

const (
	ScopeLabel      = "windows-host-real-os-processes-go-algorithm-runner-approved-profiles-no-cgroup-isolation"
	ExternalSandbox = "NOT_RUN_EXTERNAL_SANDBOX"

	DefaultMaxOutputBytes int64 = 64 * 1024
	DefaultWallTimeout          = 5 * time.Second
	DefaultCompileTimeout       = 15 * time.Second
	DefaultMaxSourceBytes       = 262144
	// MaxCustomInputBytes matches submission.record_payloads.custom_input
	// CHECK (octet_length <= 65536) in V0005__submission_vertical_split_schema.sql.
	MaxCustomInputBytes = 65536
)

var (
	ErrUnknownRuntime     = errors.New("unknown algorithm runtime")
	ErrUnsupportedRuntime = errors.New("runtime is approved but not executable on this host runner")
	ErrInvalidComparator  = errors.New("invalid comparator kind")
	ErrInvalidJob         = errors.New("invalid algorithm job")
	ErrMissingToolchain   = errors.New("host toolchain missing executable")
)

// Comparison mirrors the clean judge-algorithm stdio comparator contract.
// Kind is one of exact, tokens, numeric; bag is a Go runner extension that
// compares whitespace tokens as an unordered multiset.
type Comparison struct {
	Kind       string  `json:"kind"`
	Absolute   float64 `json:"absolute,omitempty"`
	Relative   float64 `json:"relative,omitempty"`
	SignedZero string  `json:"signedZero,omitempty"`
}

type Testcase struct {
	ID       string `json:"id"`
	Input    string `json:"input"`
	Expected string `json:"expected"`
	Hidden   bool   `json:"hidden"`
}

type JobSpec struct {
	JobID          string
	RuntimeID      string
	Source         string
	Comparison     Comparison
	Testcases      []Testcase
	MaxOutputBytes int64
	WallTimeout    time.Duration
	CompileTimeout time.Duration
	MaxSourceBytes int
	// CustomRun executes exactly ONE invocation with CustomInput on stdin
	// (`run` purpose only): no testcase comparison, no score, no leaderboard.
	CustomRun   bool
	CustomInput string
}

// CustomOutput is the bounded observable of a single learner-input invocation.
// MemoryKiB is 0 when the host cannot measure peak RSS (documented, never faked).
type CustomOutput struct {
	Stdout              string  `json:"stdout"`
	Stderr              string  `json:"stderr"`
	Result              string  `json:"result,omitempty"`
	ExitCode            int     `json:"exitCode"`
	TimedOut            bool    `json:"timedOut"`
	OutputLimitExceeded bool    `json:"outputLimitExceeded"`
	TimeMs              float64 `json:"timeMs"`
	MemoryKiB           int64   `json:"memoryKiB"`
}

type CaseResult struct {
	CaseID              string `json:"caseId"`
	Verdict             string `json:"verdict"`
	ReasonCode          string `json:"reasonCode"`
	ExitCode            int    `json:"exitCode"`
	OutputLimitExceeded bool   `json:"outputLimitExceeded"`
	TimedOut            bool   `json:"timedOut"`
	Expected            string `json:"expected"`
	ActualBounded       string `json:"actualBounded"`
}

type Result struct {
	Verdict          string        `json:"verdict"`
	ReasonCode       string        `json:"reasonCode"`
	Passed           int           `json:"passed"`
	Total            int           `json:"total"`
	Cases            []CaseResult  `json:"cases"`
	CompileAttempted bool          `json:"compileAttempted"`
	SyntaxChecked    bool          `json:"syntaxChecked"`
	RunAttempted     bool          `json:"runAttempted"`
	CleanupConfirmed bool          `json:"cleanupConfirmed"`
	WorkspaceRemoved bool          `json:"workspaceRemoved"`
	PYCFileCount     int           `json:"pycFileCount"`
	ExternalSandbox  string        `json:"externalSandbox"`
	HostCompileArgv  []string      `json:"hostCompileArgv,omitempty"`
	HostRunArgv      []string      `json:"hostRunArgv,omitempty"`
	CompileStderr    string        `json:"compileStderr,omitempty"`
	CustomOutput     *CustomOutput `json:"customOutput,omitempty"`
}

type Toolchain struct {
	GPP    string
	Python string
	Node   string
	Javac  string
	Java   string
}

// DetectHostToolchain resolves the approved executables. g++/python/node are
// mandatory for the polyglot runner; javac/java are resolved when present so a
// host without a JDK can still serve the other approved runtimes (a missing JDK
// surfaces as SE/CAPABILITY_UNAVAILABLE only for java jobs).
func DetectHostToolchain() (*Toolchain, error) {
	gpp, err := exec.LookPath("g++")
	if err != nil {
		return nil, fmt.Errorf("%w: g++", ErrMissingToolchain)
	}
	python, err := lookupFirst("python", "python3")
	if err != nil {
		return nil, fmt.Errorf("%w: python", ErrMissingToolchain)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		return nil, fmt.Errorf("%w: node", ErrMissingToolchain)
	}
	javac, java := sandbox.ResolveJavaToolchain()
	return &Toolchain{GPP: gpp, Python: python, Node: node, Javac: javac, Java: java}, nil
}

func lookupFirst(names ...string) (string, error) {
	for _, name := range names {
		if p, err := exec.LookPath(name); err == nil {
			return p, nil
		}
	}
	return "", errors.New("none of the candidate executables exist on PATH")
}

type Runner struct {
	Workspaces *sandbox.WorkspaceManager
	Toolchain  *Toolchain
}

func NewRunner(workspaceRoot string) (*Runner, error) {
	wm, err := sandbox.NewWorkspaceManager(workspaceRoot)
	if err != nil {
		return nil, err
	}
	tc, err := DetectHostToolchain()
	if err != nil {
		return nil, err
	}
	return &Runner{Workspaces: wm, Toolchain: tc}, nil
}

var reAttemptID = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)

func copyEnvWithPythonNoBytecode() []string {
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
		if allow[strings.ToUpper(entry[:eq])] {
			out = append(out, entry)
		}
	}
	out = append(out, "PYTHONDONTWRITEBYTECODE=1")
	return out
}

type phaseOutcome struct {
	ExitCode            int
	Stdout              string
	Stderr              string
	OutputLimitExceeded bool
	TimedOut            bool
	Cancelled           bool
	ChildProcessExited  bool
	SpawnErr            error
	State               *os.ProcessState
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
	cmd.Env = copyEnvWithPythonNoBytecode()
	cmd.Stdin = strings.NewReader(stdin)
	cmd.Stdout = outBuf
	cmd.Stderr = errBuf
	limits := sandbox.DefaultLimitsForMode("stdin_stdout")
	sandbox.ConfigureProcessGroup(cmd, &limits)

	var runErr error
	if startErr := sandbox.StartCommand(cmd); startErr != nil {
		runErr = startErr
	} else {
		runErr = sandbox.WaitCommand(cmd)
	}
	exited := cmd.ProcessState != nil
	cancelled := !budget.Exceeded() && parent.Err() != nil
	timedOut := !budget.Exceeded() && !cancelled && errors.Is(ctx.Err(), context.DeadlineExceeded)

	code := 0
	if cmd.ProcessState != nil {
		code = cmd.ProcessState.ExitCode()
	} else if runErr != nil {
		code = -1
	}

	var spawnErr error
	if runErr != nil && !timedOut && !cancelled && !budget.Exceeded() {
		var exitErr *exec.ExitError
		if !errors.As(runErr, &exitErr) {
			spawnErr = runErr
		}
	}

	return phaseOutcome{
		ExitCode:            code,
		Stdout:              outBuf.String(),
		Stderr:              errBuf.String(),
		OutputLimitExceeded: budget.Exceeded(),
		TimedOut:            timedOut,
		Cancelled:           cancelled,
		ChildProcessExited:  exited,
		SpawnErr:            spawnErr,
		State:               cmd.ProcessState,
	}
}

func validateJob(job JobSpec) error {
	if strings.TrimSpace(job.JobID) == "" || !reAttemptID.MatchString("alg-"+job.JobID) {
		return fmt.Errorf("%w: invalid job id", ErrInvalidJob)
	}
	if err := runtimeIsExecutable(job.RuntimeID); err != nil {
		return err
	}
	switch job.Comparison.Kind {
	case "exact", "tokens", "bag":
	case "numeric":
		if math.IsNaN(job.Comparison.Absolute) || math.IsInf(job.Comparison.Absolute, 0) ||
			math.IsNaN(job.Comparison.Relative) || math.IsInf(job.Comparison.Relative, 0) ||
			job.Comparison.Absolute < 0 || job.Comparison.Relative < 0 ||
			job.Comparison.Absolute > 1 || job.Comparison.Relative > 1 {
			return fmt.Errorf("%w: numeric tolerance out of [0,1]", ErrInvalidComparator)
		}
		if job.Comparison.SignedZero != "" && job.Comparison.SignedZero != "equal" && job.Comparison.SignedZero != "distinct" {
			return fmt.Errorf("%w: signedZero", ErrInvalidComparator)
		}
	default:
		return fmt.Errorf("%w: %s", ErrInvalidComparator, job.Comparison.Kind)
	}
	if job.CustomRun {
		if len(job.CustomInput) > MaxCustomInputBytes {
			return fmt.Errorf("%w: customInput exceeds %d bytes", ErrInvalidJob, MaxCustomInputBytes)
		}
	} else if len(job.Testcases) == 0 {
		return fmt.Errorf("%w: no testcases", ErrInvalidJob)
	}
	maxSource := job.MaxSourceBytes
	if maxSource <= 0 {
		maxSource = DefaultMaxSourceBytes
	}
	if len(job.Source) > maxSource {
		return fmt.Errorf("%w: source exceeds maxSourceBytes", ErrInvalidJob)
	}
	return nil
}

func countPYC(root string) int {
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

// cancelledDeadline reports the parent deadline so the worker loop can finalize
// the attempt as SANDBOX_TIMEOUT instead of treating an expired sandbox as a
// learner-visible SE/CANCELLED. A caller-initiated cancel (SIGTERM, lease loss)
// keeps its SE/CANCELLED result and returns nil.
func cancelledDeadline(parent context.Context) error {
	if parent == nil {
		return nil
	}
	if err := parent.Err(); err != nil && errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return nil
}

// Run validates the job, materializes the learner source into a fresh
// per-attempt workspace, compiles (or syntax-checks) through approved argv,
// executes every stdin/stdout testcase until the first non-AC case, and
// removes the workspace with verified cleanup.
func (r *Runner) Run(parent context.Context, job JobSpec) (out Result, retErr error) {
	out = Result{ExternalSandbox: ExternalSandbox, Cases: []CaseResult{}}
	if err := validateJob(job); err != nil {
		return out, err
	}
	sourceFile, err := sourceFileFor(job.RuntimeID)
	if err != nil {
		return out, err
	}
	attemptID := "alg-" + job.JobID
	if err := sandbox.ValidateAttemptID(attemptID); err != nil {
		return out, err
	}
	maxOutput := job.MaxOutputBytes
	if maxOutput <= 0 {
		maxOutput = DefaultMaxOutputBytes
	}
	compileTimeout := job.CompileTimeout
	if compileTimeout <= 0 {
		compileTimeout = DefaultCompileTimeout
	}
	wallTimeout := job.WallTimeout
	if wallTimeout <= 0 {
		wallTimeout = DefaultWallTimeout
	}

	ws, err := r.Workspaces.Create(attemptID)
	if err != nil {
		out.Verdict = "SE"
		out.ReasonCode = "IMAGE_MISSING"
		return out, nil
	}
	defer func() {
		// Cleanup always runs and is verified on the real filesystem. The PYC
		// scan is scoped to this attempt's workspace so concurrent attempts
		// cannot inflate each other's counts.
		out.PYCFileCount += countPYC(ws)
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

	if err := os.WriteFile(filepath.Join(ws, sourceFile), []byte(job.Source), 0o600); err != nil {
		out.Verdict = "SE"
		out.ReasonCode = "IMAGE_MISSING"
		return out, nil
	}

	compileArgv, err := sandbox.BuildArgv(job.RuntimeID, sandbox.PhaseCompile)
	if err != nil {
		return out, err
	}
	runArgv, err := sandbox.BuildArgv(job.RuntimeID, sandbox.PhaseRun)
	if err != nil {
		return out, err
	}

	// Compile phase: C++ compiles driver/source; interpreted runtimes get a
	// fixed no-bytecode syntax check so CE is distinguishable from RE.
	if len(compileArgv) > 0 {
		out.CompileAttempted = true
		hostArgv, terr := r.TranslateApprovedArgv(compileArgv, ws)
		if terr != nil {
			out.Verdict = "SE"
			out.ReasonCode = "CAPABILITY_UNAVAILABLE"
			return out, nil
		}
		out.HostCompileArgv = append([]string(nil), compileArgv...)
		comp := runPhase(parent, ws, hostArgv, "", compileTimeout, maxOutput)
		switch {
		case comp.OutputLimitExceeded:
			out.Verdict = "OLE"
			out.ReasonCode = "OUTPUT_LIMIT_EXCEEDED"
			return out, nil
		case comp.Cancelled:
			out.Verdict = "SE"
			out.ReasonCode = "CANCELLED"
			return out, cancelledDeadline(parent)
		case comp.TimedOut:
			out.Verdict = "TLE"
			out.ReasonCode = "COMPILE_TIME_LIMIT"
			return out, nil
		case comp.SpawnErr != nil:
			out.Verdict = "SE"
			out.ReasonCode = "GOJUDGE_UNAVAILABLE"
			return out, nil
		case comp.ExitCode != 0:
			out.Verdict = "CE"
			out.ReasonCode = "COMPILE_ERROR"
			out.CompileStderr = redactCompileStderr(comp.Stderr, ws, r.Workspaces.Root)
			return out, nil
		}
	} else {
		syntaxArgv := r.syntaxCheckArgv(job.RuntimeID)
		if len(syntaxArgv) > 0 {
			out.SyntaxChecked = true
			chk := runPhase(parent, ws, syntaxArgv, "", compileTimeout, maxOutput)
			switch {
			case chk.OutputLimitExceeded:
				out.Verdict = "OLE"
				out.ReasonCode = "OUTPUT_LIMIT_EXCEEDED"
				return out, nil
			case chk.Cancelled:
				out.Verdict = "SE"
				out.ReasonCode = "CANCELLED"
				return out, cancelledDeadline(parent)
			case chk.TimedOut:
				out.Verdict = "TLE"
				out.ReasonCode = "COMPILE_TIME_LIMIT"
				return out, nil
			case chk.SpawnErr != nil:
				out.Verdict = "SE"
				out.ReasonCode = "GOJUDGE_UNAVAILABLE"
				return out, nil
			case chk.ExitCode != 0:
				out.Verdict = "CE"
				out.ReasonCode = "COMPILE_ERROR"
				out.CompileStderr = redactCompileStderr(chk.Stderr, ws, r.Workspaces.Root)
				return out, nil
			}
		}
	}

	hostRunArgv, terr := r.TranslateApprovedArgv(runArgv, ws)
	if terr != nil {
		out.Verdict = "SE"
		out.ReasonCode = "CAPABILITY_UNAVAILABLE"
		return out, nil
	}
	out.HostRunArgv = append([]string(nil), runArgv...)
	out.RunAttempted = true

	// Bounded learner-input invocation (run mode): exactly one stdin execution,
	// observable output only, never scored and never written to a leaderboard.
	if job.CustomRun {
		runCustomExecution(parent, ws, r.Workspaces.Root, hostRunArgv, job, wallTimeout, maxOutput, &out)
		return out, cancelledDeadline(parent)
	}

	out.Total = len(job.Testcases)
	out.Cases = make([]CaseResult, 0, len(job.Testcases))

	for _, tc := range job.Testcases {
		caseID := tc.ID
		if caseID == "" {
			caseID = fmt.Sprintf("case-%02d", len(out.Cases)+1)
		}
		phase := runPhase(parent, ws, hostRunArgv, tc.Input, wallTimeout, maxOutput)
		expectedOut := tc.Expected
		actualOut := boundedActual(phase.Stdout)
		if tc.Hidden {
			expectedOut = ""
			actualOut = ""
		}
		cr := CaseResult{
			CaseID:              caseID,
			ExitCode:            phase.ExitCode,
			OutputLimitExceeded: phase.OutputLimitExceeded,
			TimedOut:            phase.TimedOut,
			Expected:            expectedOut,
			ActualBounded:       actualOut,
		}
		switch {
		case phase.OutputLimitExceeded:
			cr.Verdict = "OLE"
			cr.ReasonCode = "OUTPUT_LIMIT_EXCEEDED"
		case phase.Cancelled:
			cr.Verdict = "SE"
			cr.ReasonCode = "CANCELLED"
		case phase.TimedOut:
			cr.Verdict = "TLE"
			cr.ReasonCode = "TIME_LIMIT_EXCEEDED"
		case phase.SpawnErr != nil:
			cr.Verdict = "SE"
			cr.ReasonCode = "GOJUDGE_UNAVAILABLE"
		case phase.ExitCode != 0:
			if exhaustedMemory(phase.Stderr) {
				cr.Verdict = "MLE"
				cr.ReasonCode = "MEMORY_LIMIT_EXCEEDED"
			} else {
				cr.Verdict = "RE"
				cr.ReasonCode = "RUNTIME_ERROR"
			}
		default:
			cr.Verdict, cr.ReasonCode = CompareStdout(phase.Stdout, tc.Expected, job.Comparison)
		}
		out.Cases = append(out.Cases, cr)
		if cr.Verdict == "AC" {
			out.Passed++
			continue
		}
		out.Verdict = cr.Verdict
		out.ReasonCode = cr.ReasonCode
		return out, cancelledDeadline(parent)
	}
	out.Verdict = "AC"
	out.ReasonCode = "ALL_TESTS_MATCH"
	return out, nil
}

// Round3 is exported for deterministic summary rounding in audit evidence.
func Round3(v float64) float64 { return jsRound3(v) }
