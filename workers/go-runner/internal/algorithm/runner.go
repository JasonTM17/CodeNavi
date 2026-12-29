// Package algorithm implements a Go-native runner for Algorithm mode
// (stdin/stdout) jobs. It resolves compile/run argv exclusively through the
// approved sandbox profile table (sandbox.BuildArgv), executes real host
// toolchains (g++, python -B -I, node) inside per-attempt workspaces created by
// sandbox.WorkspaceManager, enforces compile/per-test wall timeouts and output
// caps, compares expected outputs (exact, whitespace tokens, numeric tolerance
// or multiset bag) and returns deterministic AC/WA/CE/RE/TLE/OLE/SE verdicts.
//
// Scope: benign local OS child processes on the Windows host. There is no
// cgroup/seccomp/namespace isolation here; Linux go-judge isolation is
// NOT_RUN_EXTERNAL_SANDBOX.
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
	"strconv"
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
)

var (
	ErrUnknownRuntime      = errors.New("unknown algorithm runtime")
	ErrUnsupportedRuntime  = errors.New("runtime is approved but not executable on this host runner")
	ErrInvalidComparator   = errors.New("invalid comparator kind")
	ErrInvalidJob          = errors.New("invalid algorithm job")
	ErrMissingToolchain    = errors.New("host toolchain missing executable")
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
	Verdict          string       `json:"verdict"`
	ReasonCode       string       `json:"reasonCode"`
	Passed           int          `json:"passed"`
	Total            int          `json:"total"`
	Cases            []CaseResult `json:"cases"`
	CompileAttempted bool         `json:"compileAttempted"`
	SyntaxChecked    bool         `json:"syntaxChecked"`
	RunAttempted     bool         `json:"runAttempted"`
	CleanupConfirmed bool         `json:"cleanupConfirmed"`
	WorkspaceRemoved bool         `json:"workspaceRemoved"`
	PYCFileCount     int          `json:"pycFileCount"`
	ExternalSandbox  string       `json:"externalSandbox"`
	HostCompileArgv  []string     `json:"hostCompileArgv,omitempty"`
	HostRunArgv      []string     `json:"hostRunArgv,omitempty"`
	CompileStderr    string       `json:"compileStderr,omitempty"`
}

type Toolchain struct {
	GPP    string
	Python string
	Node   string
}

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
	return &Toolchain{GPP: gpp, Python: python, Node: node}, nil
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

func sourceFileFor(runtimeID string) (string, error) {
	switch runtimeID {
	case "cpp":
		return "main.cpp", nil
	case "python":
		return "main.py", nil
	case "javascript":
		return "main.js", nil
	case "java":
		return "", ErrUnsupportedRuntime
	default:
		return "", ErrUnknownRuntime
	}
}

func runtimeIsExecutable(runtimeID string) error {
	if _, err := sandbox.BuildArgv(runtimeID, sandbox.PhaseRun); err != nil {
		return fmt.Errorf("%w: %s", ErrUnknownRuntime, runtimeID)
	}
	if _, err := sourceFileFor(runtimeID); err != nil {
		return err
	}
	return nil
}

// TranslateApprovedArgv maps fixed approved profile argv heads to real host
// executables. Python always receives -B (and -I from the approved profile) so
// no bytecode files are written.
func (r *Runner) TranslateApprovedArgv(approvedArgv []string, workspace string) ([]string, error) {
	if len(approvedArgv) == 0 {
		return nil, errors.New("empty approved argv")
	}
	switch approvedArgv[0] {
	case "python3":
		out := make([]string, 0, len(approvedArgv)+1)
		out = append(out, r.Toolchain.Python, "-B")
		out = append(out, approvedArgv[1:]...)
		return out, nil
	case "node":
		out := make([]string, 0, len(approvedArgv))
		out = append(out, r.Toolchain.Node)
		out = append(out, approvedArgv[1:]...)
		return out, nil
	case "g++":
		out := make([]string, 0, len(approvedArgv))
		out = append(out, r.Toolchain.GPP)
		out = append(out, approvedArgv[1:]...)
		return out, nil
	case "./main":
		if _, err := os.Stat(filepath.Join(workspace, "main.exe")); err == nil {
			return []string{"./main.exe"}, nil
		}
		return []string{"./main"}, nil
	default:
		return nil, fmt.Errorf("unapproved argv head %q", approvedArgv[0])
	}
}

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

	runErr := cmd.Run()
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
	}
}

func redactCompileStderr(stderr, ws, root string) string {
	const maxLen = 2048
	s := strings.ReplaceAll(stderr, "\r\n", "\n")
	if ws != "" {
		s = strings.ReplaceAll(s, ws, "<workspace>")
		s = strings.ReplaceAll(s, filepath.ToSlash(ws), "<workspace>")
	}
	if root != "" {
		s = strings.ReplaceAll(s, root, "<root>")
		s = strings.ReplaceAll(s, filepath.ToSlash(root), "<root>")
	}
	s = strings.TrimSpace(s)
	if len(s) > maxLen {
		return s[:maxLen]
	}
	return s
}

func boundedActual(s string) string {
	const limit = 256
	if len(s) <= limit {
		return s
	}
	return s[:limit]
}

var numericTokenRE = regexp.MustCompile(`^[-+]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][-+]?[0-9]+)?$`)

func jsRound3(n float64) float64 {
	if math.IsNaN(n) || math.IsInf(n, 0) {
		return 0
	}
	r := math.Floor(n*1000+0.5) / 1000
	if r == 0 {
		return 0
	}
	return r
}

func numericEquivalent(a, b float64, cmp Comparison) bool {
	if a == 0 && b == 0 && cmp.SignedZero == "distinct" {
		return math.Signbit(a) == math.Signbit(b)
	}
	abs := cmp.Absolute
	rel := cmp.Relative
	tol := math.Max(abs, rel*math.Max(math.Abs(a), math.Abs(b)))
	return math.Abs(a-b) <= tol
}

func CompareStdout(actual, expected string, cmp Comparison) (verdict, reason string) {
	switch cmp.Kind {
	case "exact":
		if actual == expected {
			return "AC", "MATCH"
		}
		return "WA", "TEXT_MISMATCH"
	case "tokens":
		actualFields := strings.Fields(actual)
		expectedFields := strings.Fields(expected)
		if len(actualFields) != len(expectedFields) {
			return "WA", "TOKEN_COUNT_MISMATCH"
		}
		for i := range actualFields {
			if actualFields[i] != expectedFields[i] {
				return "WA", "TOKEN_MISMATCH"
			}
		}
		return "AC", "MATCH"
	case "numeric":
		actualFields := strings.Fields(actual)
		expectedFields := strings.Fields(expected)
		if len(actualFields) != len(expectedFields) {
			return "WA", "TOKEN_COUNT_MISMATCH"
		}
		for _, v := range expectedFields {
			if !numericTokenRE.MatchString(v) {
				return "SE", "INVALID_EXPECTED_NUMBER"
			}
			f, err := strconv.ParseFloat(v, 64)
			if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
				return "SE", "INVALID_EXPECTED_NUMBER"
			}
		}
		for i := range expectedFields {
			if !numericTokenRE.MatchString(actualFields[i]) {
				return "WA", "TOKEN_MISMATCH"
			}
			a, errA := strconv.ParseFloat(actualFields[i], 64)
			b, errB := strconv.ParseFloat(expectedFields[i], 64)
			if errA != nil || errB != nil || math.IsNaN(a) || math.IsInf(a, 0) {
				return "WA", "TOKEN_MISMATCH"
			}
			if !numericEquivalent(a, b, cmp) {
				return "WA", "TOKEN_MISMATCH"
			}
		}
		return "AC", "MATCH"
	case "bag":
		actualFields := strings.Fields(actual)
		expectedFields := strings.Fields(expected)
		if len(actualFields) != len(expectedFields) {
			return "WA", "TOKEN_COUNT_MISMATCH"
		}
		counts := make(map[string]int, len(expectedFields))
		for _, v := range expectedFields {
			counts[v]++
		}
		for _, v := range actualFields {
			if counts[v] == 0 {
				return "WA", "TOKEN_MISMATCH"
			}
			counts[v]--
		}
		return "AC", "MATCH"
	default:
		return "SE", "UNSUPPORTED_COMPARATOR"
	}
}

func (r *Runner) syntaxCheckArgv(runtimeID string) []string {
	switch runtimeID {
	case "python":
		return []string{r.Toolchain.Python, "-B", "-I", "-c", "import pathlib; compile(pathlib.Path('main.py').read_text(encoding='utf-8'), 'main.py', 'exec')"}
	case "javascript":
		return []string{r.Toolchain.Node, "--check", "main.js"}
	default:
		return nil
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
	if len(job.Testcases) == 0 {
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
		// Cleanup always runs and is verified on the real filesystem.
		out.PYCFileCount += countPYC(r.Workspaces.Root)
		_ = os.RemoveAll(ws)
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
			return out, nil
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
				return out, nil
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
			cr.Verdict = "RE"
			cr.ReasonCode = "RUNTIME_ERROR"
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
		return out, nil
	}
	out.Verdict = "AC"
	out.ReasonCode = "ALL_TESTS_MATCH"
	return out, nil
}

// Round3 is exported for deterministic summary rounding in audit evidence.
func Round3(v float64) float64 { return jsRound3(v) }
