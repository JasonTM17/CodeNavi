package sandbox

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"sync"
	"sync/atomic"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

// LifecycleRunner extends the Phase 48 sandbox lifecycle with compile-phase CE,
// bounded-output OLE (killing child process on cap overflow), explicit external
// cancellation (distinct from wall timeout and infra error), a redacted
// structured JSONL resource event journal, and a verified quarantine-return
// procedure. Benign local helper-process scope: ExternalSandboxScope marks
// Linux go-judge execution as NOT_RUN_EXTERNAL_SANDBOX.

const (
	SlotStateIdle       = "idle"
	SlotStateLeased     = "leased"
	SlotStateQuarantined = "quarantined"
	SlotStateInspecting = "inspecting"

	ReasonCompileError        = "COMPILE_ERROR"
	ReasonOutputLimitExceeded = "OUTPUT_LIMIT_EXCEEDED"
	ReasonCancelled           = "CANCELLED"
)

type lifecycleSlot struct {
	Index          int
	State          string
	ActiveAttempt  string
	QuarantineCode string
	QuarantineCnt  int
	ReturnCount    int
}

// ResourceEvent is the structured, secret-free resource lifecycle journal record.
type ResourceEvent struct {
	Seq             int64  `json:"seq"`
	EventID         string `json:"eventId"`
	Type            string `json:"type"`
	SlotID          string `json:"slotId"`
	AttemptID       string `json:"attemptId,omitempty"`
	JobID           string `json:"jobId,omitempty"`
	Phase           string `json:"phase,omitempty"`
	InfraErrorCode  string `json:"infraErrorCode,omitempty"`
	Verdict         string `json:"verdict,omitempty"`
	ReasonCode      string `json:"reasonCode,omitempty"`
	CleanupConfirmed bool  `json:"cleanupConfirmed,omitempty"`
	InspectorRole   string `json:"inspectorRole,omitempty"`
	TimestampUnixMs int64  `json:"timestampUnixMs"`
}

type LifecycleSpec struct {
	JobID          string
	AttemptID      string
	Generation     int64
	LeaseToken     string
	Sequence       int64
	JobSequence    int64
	RuntimeID      string
	WallTimeout    time.Duration
	CompileTimeout time.Duration
	CleanupTimeout time.Duration
	MaxOutputBytes int64
}

type PhaseRunResult struct {
	ExitCode            int
	Stdout              string
	Stderr              string
	OutputLimitExceeded bool
	ChildProcessExited  bool
}

// phaseRunnerSandbox is implemented by LocalSandbox via the method added below
// so bounded phase execution needs zero changes to sandbox.go.
type phaseRunnerSandbox interface {
	RunPhase(ctx context.Context, workspace string, approvedArgv []string, maxOutputBytes int64) (PhaseRunResult, error)
}

type LifecycleStateSnapshot struct {
	Phase               string `json:"phase"`
	SlotState           string `json:"slotState"`
	WorkspaceExists     bool   `json:"workspaceExists"`
	ChildProcessExited  bool   `json:"childProcessExited"`
}

type LifecycleOutcome struct {
	Result              contract.ResultEnvelopeV1 `json:"result"`
	SlotID              string                    `json:"slotId"`
	CleanupConfirmed    bool                      `json:"cleanupConfirmed"`
	SlotReleased        bool                      `json:"slotReleased"`
	SlotQuarantined     bool                      `json:"slotQuarantined"`
	CompileAttempted    bool                      `json:"compileAttempted"`
	RunAttempted        bool                      `json:"runAttempted"`
	OutputLimitExceeded bool                      `json:"outputLimitExceeded"`
	ChildProcessExited  bool                      `json:"childProcessExited"`
	CompileStderrSample string                    `json:"compileStderrSample,omitempty"` // worker-only diagnostic, bounded, never in journal
	StateBefore         LifecycleStateSnapshot    `json:"stateBefore"`
	StateAfter          LifecycleStateSnapshot    `json:"stateAfter"`
	ExternalSandbox     string                    `json:"externalSandbox"`
}

func (o LifecycleOutcome) InfraCode() string {
	if o.Result.InfraErrorCode == nil {
		return ""
	}
	return *o.Result.InfraErrorCode
}

type SlotInspectionReport struct {
	WorkspaceRemoved bool
	ProbeExitCode    int
	InspectorRole    string // e.g. "ops-runner"
}

type SlotReturnResult struct {
	Returned          bool   `json:"returned"`
	SlotID            string `json:"slotId"`
	ReasonCode        string `json:"reasonCode"`
	QuarantineCode    string `json:"quarantineCode,omitempty"`
	WorkspaceCleaned  bool   `json:"workspaceCleaned"`
}

type LifecycleRunner struct {
	Workspaces       *WorkspaceManager
	Sandbox          Sandbox
	MaxSlots         int
	InspectTimeout   time.Duration

	// Hooks for controlled fault injection on phase wrappers (nil = direct Sandbox call).
	AfterCreateHook func(attemptID string, ws string) error

	mu                  sync.Mutex
	slots               []*lifecycleSlot
	events              []ResourceEvent
	seq                 int64
	notifyCh            chan struct{}
	cleanupUnconfirmed  atomic.Int64
	journalFile         *os.File
	journalPath         string
	onEvent             func(ResourceEvent)
}

func NewLifecycleRunner(wm *WorkspaceManager, sb Sandbox, slots int, journalPath string) (*LifecycleRunner, error) {
	if wm == nil || sb == nil {
		return nil, errors.New("LifecycleRunner requires non-nil WorkspaceManager and Sandbox")
	}
	if slots <= 0 {
		slots = 2
	}
	r := &LifecycleRunner{
		Workspaces:    wm,
		Sandbox:       sb,
		MaxSlots:      slots,
		InspectTimeout: 5 * time.Second,
		notifyCh:      make(chan struct{}),
		journalPath:   journalPath,
	}
	r.slots = make([]*lifecycleSlot, slots)
	for i := 0; i < slots; i++ {
		r.slots[i] = &lifecycleSlot{Index: i, State: SlotStateIdle}
	}
	if journalPath != "" {
		f, err := os.OpenFile(journalPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
		if err != nil {
			return nil, err
		}
		r.journalFile = f
	}
	return r, nil
}

func (r *LifecycleRunner) SetOnEvent(fn func(ResourceEvent)) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.onEvent = fn
}

func (r *LifecycleRunner) Close() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.journalFile != nil {
		err := r.journalFile.Close()
		r.journalFile = nil
		return err
	}
	return nil
}

func (r *LifecycleRunner) MetricsSnapshot() map[string]int64 {
	return map[string]int64{
		MetricCleanupUnconfirmed: r.cleanupUnconfirmed.Load(),
	}
}

func (r *LifecycleRunner) EventsSnapshot() []ResourceEvent {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]ResourceEvent, len(r.events))
	copy(out, r.events)
	return out
}

func (r *LifecycleRunner) SlotState(slotID string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, s := range r.slots {
		if slotLabel(s.Index) == slotID {
			return s.State
		}
	}
	return "unknown"
}

func (r *LifecycleRunner) CountsByType() map[string]int {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := map[string]int{}
	for _, e := range r.events {
		out[e.Type]++
	}
	return out
}

// QuarantinedSlotInfo describes one slot currently held in quarantine.
type QuarantinedSlotInfo struct {
	SlotID         string `json:"slotId"`
	State          string `json:"state"`
	ActiveAttempt  string `json:"activeAttemptId,omitempty"`
	QuarantineCode string `json:"quarantineCode"`
	QuarantineCnt  int    `json:"quarantineCount"`
}

// QuarantinedSlots returns the deterministic list of slots not available for
// allocation (state quarantined or inspecting), sorted by slot index.
func (r *LifecycleRunner) QuarantinedSlots() []QuarantinedSlotInfo {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := []QuarantinedSlotInfo{}
	for _, s := range r.slots {
		if s.State == SlotStateQuarantined || s.State == SlotStateInspecting {
			out = append(out, QuarantinedSlotInfo{
				SlotID: slotLabel(s.Index), State: s.State,
				ActiveAttempt: s.ActiveAttempt, QuarantineCode: s.QuarantineCode,
				QuarantineCnt: s.QuarantineCnt,
			})
		}
	}
	return out
}

func (r *LifecycleRunner) RunLifecycle(ctx context.Context, spec LifecycleSpec) (LifecycleOutcome, error) {
	if err := ValidateAttemptID(spec.AttemptID); err != nil {
		return LifecycleOutcome{}, err
	}
	if _, err := BuildArgv(spec.RuntimeID, PhaseRun); err != nil {
		return LifecycleOutcome{}, err
	}
	if spec.WallTimeout <= 0 {
		spec.WallTimeout = 5 * time.Second
	}
	if spec.CompileTimeout <= 0 {
		spec.CompileTimeout = 5 * time.Second
	}
	if spec.CleanupTimeout <= 0 {
		spec.CleanupTimeout = 2 * time.Second
	}
	if spec.MaxOutputBytes <= 0 {
		spec.MaxOutputBytes = 64 * 1024
	}

	slot, err := r.acquireSlot(ctx, spec)
	if err != nil {
		return LifecycleOutcome{}, err
	}
	slotID := slotLabel(slot.Index)
	slotHandled := false
	defer func() {
		if !slotHandled {
			r.quarantineSlot(slot, spec, false, "CLEANUP_FAILED", "CLEANUP_FAILED")
		}
	}()

	before := LifecycleStateSnapshot{
		Phase:     "queued_or_allocating",
		SlotState: SlotStateLeased,
	}
	if _, statErr := os.Stat(SafeMustDir(r.Workspaces.Root, spec.AttemptID)); statErr == nil {
		before.WorkspaceExists = true
	}

	resSeq := spec.Sequence
	if resSeq <= spec.JobSequence {
		resSeq = spec.JobSequence + 1
	}
	gen := spec.Generation
	if gen < 1 {
		gen = 1
	}
	leaseToken := spec.LeaseToken
	if leaseToken == "" {
		leaseToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	}
	jobID := spec.JobID
	if jobID == "" {
		jobID = "9f8e7d6c5b4a39281706f5e4"
	}
	baseRes := func() contract.ResultEnvelopeV1 {
		return contract.ResultEnvelopeV1{
			SchemaVersion: "job-v1", JobID: jobID, RecordID: "0123456789abcdef01234567",
			AttemptID: spec.AttemptID, Generation: gen, LeaseToken: leaseToken,
			Sequence: resSeq, InfraErrorCode: nil, PhaseTimingsMs: contract.PhaseTimingsMs{Total: 1},
		}
	}

	out := LifecycleOutcome{
		SlotID: slotID, StateBefore: before, ExternalSandbox: ExternalSandboxScope,
	}

	finishAndRelease := func(res contract.ResultEnvelopeV1, statePhase string, ws string, childExited bool) (LifecycleOutcome, error) {
		cStart := time.Now()
		cleanOK := r.runCleanupConfirmed(ctx, spec.CleanupTimeout, ws) == nil
		cleanF := float64(max(int64(time.Since(cStart).Milliseconds()), 0))
		res.PhaseTimingsMs.Cleanup = &cleanF
		total := cleanF
		if res.PhaseTimingsMs.Compile != nil {
			total += *res.PhaseTimingsMs.Compile
		}
		if res.PhaseTimingsMs.Run != nil {
			total += *res.PhaseTimingsMs.Run
		}
		if total < 1 {
			total = 1
		}
		res.PhaseTimingsMs.Total = total
		out.Result = res
		out.CleanupConfirmed = cleanOK
		out.ChildProcessExited = childExited || statePhase == "create" || statePhase == "compile"
		out.StateAfter = LifecycleStateSnapshot{
			Phase: "cleanup_finished", SlotState: SlotStateIdle,
			WorkspaceExists: false, ChildProcessExited: out.ChildProcessExited,
		}
		if !cleanOK {
			_, statErr := os.Stat(ws)
			out.StateAfter.WorkspaceExists = statErr == nil
			out.SlotQuarantined = true
			out.StateAfter.SlotState = SlotStateQuarantined
			code := "CLEANUP_FAILED"
			res.Verdict = "SE"
			res.InfraErrorCode = &code
			res.ReasonCode = "CLEANUP_FAILED"
			out.Result = res
			r.quarantineSlot(slot, spec, false, "CLEANUP_FAILED", "CLEANUP_FAILED")
			slotHandled = true
			return out, nil
		}
		if _, statErr := os.Stat(ws); statErr == nil {
			out.StateAfter.WorkspaceExists = true
		}
		out.SlotReleased = true
		r.releaseSlot(slot, spec, true, res.Verdict, res.ReasonCode, strValOrEmpty(res.InfraErrorCode))
		slotHandled = true
		return out, nil
	}

	// 1. Workspace create.
	ws, err := r.Workspaces.Create(spec.AttemptID)
	out.StateBefore.Phase = "workspace_create"
	if err != nil {
		res := baseRes()
		code := "IMAGE_MISSING"
		res.Verdict = "SE"
		res.InfraErrorCode = &code
		res.ReasonCode = "IMAGE_MISSING"
		o, ferr := finishAndRelease(res, "create", ws, true)
		return o, ferr
	}

	r.mu.Lock()
	r.emitLocked(ResourceEvent{Type: "phase_started", SlotID: slotID, AttemptID: spec.AttemptID, JobID: jobID, Phase: "create"})
	r.mu.Unlock()
	createErr := r.Sandbox.Create(ctx, ws)
	if r.AfterCreateHook != nil {
		if hErr := r.AfterCreateHook(spec.AttemptID, ws); hErr != nil {
			createErr = hErr
		}
	}
	r.mu.Lock()
	r.emitLocked(ResourceEvent{Type: "phase_finished", SlotID: slotID, AttemptID: spec.AttemptID, JobID: jobID, Phase: "create", ReasonCode: okOrFailCode(createErr)})
	r.mu.Unlock()
	if createErr != nil {
		res := baseRes()
		code := "IMAGE_MISSING"
		res.Verdict = "SE"
		res.InfraErrorCode = &code
		res.ReasonCode = "IMAGE_MISSING"
		if ctx.Err() != nil {
			res.InfraErrorCode = nil
			res.ReasonCode = ReasonCancelled
		}
		return finishAndRelease(res, "create", ws, true)
	}

	// 2. Compile phase (only for profiles with compile argv).
	var compileMsPtr *float64
	compileArgv, _ := BuildArgv(spec.RuntimeID, PhaseCompile)
	if len(compileArgv) > 0 {
		out.CompileAttempted = true
		cctx, cancelCompile := context.WithTimeout(ctx, spec.CompileTimeout)
		cStart := time.Now()
		r.mu.Lock()
		r.emitLocked(ResourceEvent{Type: "phase_started", SlotID: slotID, AttemptID: spec.AttemptID, JobID: jobID, Phase: "compile"})
		r.mu.Unlock()
		cres, cerr := runPhaseOnSandbox(cctx, r.Sandbox, ws, compileArgv, spec.MaxOutputBytes)
		cMs := float64(max(int64(time.Since(cStart).Milliseconds()), 0))
		cCtxErr := cctx.Err()
		cancelCompile()
		r.mu.Lock()
		r.emitLocked(ResourceEvent{Type: "phase_finished", SlotID: slotID, AttemptID: spec.AttemptID, JobID: jobID, Phase: "compile", Verdict: "compile_done", ReasonCode: compileReasonTag(cres, cerr, cCtxErr)})
		r.mu.Unlock()
		compileMsPtr = &cMs
		out.ChildProcessExited = cres.ChildProcessExited
		out.CompileStderrSample = sampleBounded(cres.Stderr, 2048)

		compileFailed := cerr != nil || cres.ExitCode != 0 || cres.OutputLimitExceeded
		if compileFailed {
			res := baseRes()
			res.PhaseTimingsMs.Compile = &cMs
			res.PhaseTimingsMs.Total = cMs
			switch {
			case cres.OutputLimitExceeded:
				out.OutputLimitExceeded = true
				res.Verdict = "OLE"
				res.ReasonCode = ReasonOutputLimitExceeded
			case ctx.Err() != nil:
				res.Verdict = "SE"
				res.ReasonCode = ReasonCancelled
			case cCtxErr == context.DeadlineExceeded:
				code := "SANDBOX_TIMEOUT"
				res.Verdict = "SE"
				res.InfraErrorCode = &code
				res.ReasonCode = "SANDBOX_TIMEOUT"
			default:
				// Learner compile error -> CE (never infra error, slot cleaned & released).
				res.Verdict = "CE"
				res.ReasonCode = ReasonCompileError
			}
			return finishAndRelease(res, "compile", ws, cres.ChildProcessExited)
		}
	}

	// 3. Run phase with wall timeout + external cancel distinction + output cap.
	out.RunAttempted = true
	rStart := time.Now()
	rctx, cancelRun := context.WithCancel(ctx)
	var wallTimedOut atomic.Bool
	timer := time.AfterFunc(spec.WallTimeout, func() {
		wallTimedOut.Store(true)
		cancelRun()
	})

	runArgv, _ := BuildArgv(spec.RuntimeID, PhaseRun)
	r.mu.Lock()
	r.emitLocked(ResourceEvent{Type: "phase_started", SlotID: slotID, AttemptID: spec.AttemptID, JobID: jobID, Phase: "run"})
	r.mu.Unlock()
	runRes, runErr := runPhaseOnSandbox(rctx, r.Sandbox, ws, runArgv, spec.MaxOutputBytes)
	timer.Stop()
	cancelRun()
	runMs := float64(max(int64(time.Since(rStart).Milliseconds()), 0))

	r.mu.Lock()
	r.emitLocked(ResourceEvent{Type: "phase_finished", SlotID: slotID, AttemptID: spec.AttemptID, JobID: jobID, Phase: "run", Verdict: runTagVerdict(runRes, runErr), ReasonCode: runReasonTag(runRes, runErr)})
	r.mu.Unlock()

	out.OutputLimitExceeded = runRes.OutputLimitExceeded
	out.ChildProcessExited = runRes.ChildProcessExited
	res := baseRes()
	res.PhaseTimingsMs.Compile = compileMsPtr
	res.PhaseTimingsMs.Run = &runMs
	res.PhaseTimingsMs.Total = runMs

	switch {
	case runRes.OutputLimitExceeded:
		res.Verdict = "OLE"
		res.ReasonCode = ReasonOutputLimitExceeded
	case ctx.Err() != nil:
		// External cancel command (not wall timeout, not infra crash).
		res.Verdict = "SE"
		res.ReasonCode = ReasonCancelled
	case wallTimedOut.Load() || errors.Is(rctx.Err(), context.DeadlineExceeded):
		code := "SANDBOX_TIMEOUT"
		res.Verdict = "SE"
		res.InfraErrorCode = &code
		res.ReasonCode = "SANDBOX_TIMEOUT"
	case errors.Is(runErr, exec.ErrWaitDelay):
		res.Verdict = "RE"
		res.ReasonCode = "PROCESS_LEAK"
	case runErr != nil:
		code := "GOJUDGE_UNAVAILABLE"
		res.Verdict = "SE"
		res.InfraErrorCode = &code
		res.ReasonCode = "GOJUDGE_UNAVAILABLE"
	case runRes.ExitCode != 0:
		res.Verdict = "RE"
		res.ReasonCode = "RUNTIME_ERROR"
	default:
		res.Verdict = "AC"
		res.ReasonCode = "ALL_TESTS_MATCH"
	}

	return finishAndRelease(res, "run", ws, runRes.ChildProcessExited)
}

func (l *LocalSandbox) RunPhase(ctx context.Context, workspace string, approvedArgv []string, maxOutputBytes int64) (PhaseRunResult, error) {
	if l.CommandFn == nil {
		return PhaseRunResult{}, errors.New("LocalSandbox.CommandFn must be configured for benign test runs")
	}
	if maxOutputBytes <= 0 {
		maxOutputBytes = 64 * 1024
	}
	cmdArgv := l.CommandFn(append([]string(nil), approvedArgv...), workspace)
	l.mu.Lock()
	l.LastApproved = append([]string(nil), approvedArgv...)
	l.LastExecuted = append([]string(nil), cmdArgv...)
	l.mu.Unlock()
	if len(cmdArgv) == 0 {
		return PhaseRunResult{}, errors.New("empty local command")
	}

	pctx, pcancel := context.WithCancel(ctx)
	defer pcancel()

	cmd := exec.CommandContext(pctx, cmdArgv[0], cmdArgv[1:]...)
	cmd.Dir = workspace
	cmd.Env = append(minimalChildEnv(), "CODENAVI_SANDBOX_HELPER=1")
	ConfigureProcessGroup(cmd, nil)

	budget := NewSharedOutputBudget(maxOutputBytes, pcancel)
	outW := budget.NewWriter()
	errW := budget.NewWriter()
	cmd.Stdout = outW
	cmd.Stderr = errW
	var runErr error
	if startErr := StartCommand(cmd); startErr != nil {
		runErr = startErr
	} else {
		runErr = WaitCommand(cmd)
	}
	// On POSIX, ProcessState.Exited() is false when a child is terminated by
	// a signal (e.g. SIGKILL from context cancellation or output-limit kill).
	// Non-nil ProcessState means Wait() reaped the process and it is no longer running.
	exited := cmd.ProcessState != nil

	return PhaseRunResult{
		Stdout:              outW.String(),
		Stderr:              errW.String(),
		ExitCode:            exitCodeOf(cmd, runErr),
		OutputLimitExceeded: budget.Exceeded(),
		ChildProcessExited:  exited,
	}, runErr
}

func exitCodeOf(cmd *exec.Cmd, runErr error) int {
	if cmd.ProcessState != nil {
		return cmd.ProcessState.ExitCode()
	}
	if runErr != nil {
		return 1
	}
	return 0
}

// InspectAndReturnSlot implements the controlled recovery procedure for a
// quarantined slot: moves it to non-allocatable `inspecting`, runs an operator
// check (bounded by InspectTimeout) verifying prior workspace removal and a
// clean probe, and ONLY THEN returns it to `idle` with a structured
// slot_returned_after_inspection journal event. Failed inspection keeps the slot
// quarantined and never emits slot_returned_after_inspection.
