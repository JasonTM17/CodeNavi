package sandbox

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

// TestLifecycleHelperProcess runs real benign OS child processes for Phase 48
// lifecycle verification. Invoked only with CODENAVI_SANDBOX_HELPER=1.
// Args after `--`: <role:compile|run> <mode> <proofDir>.
func TestLifecycleHelperProcess(t *testing.T) {
	if os.Getenv("CODENAVI_SANDBOX_HELPER") != "1" {
		return
	}
	var rest []string
	for i, a := range os.Args {
		if a == "--" && i+3 < len(os.Args) {
			rest = os.Args[i+1:]
			break
		}
	}
	if len(rest) < 3 {
		os.Exit(90)
	}
	role, mode, proofDir := rest[0], rest[1], rest[2]
	_ = os.MkdirAll(proofDir, 0o700)
	entries, _ := os.ReadDir(".")
	_, statErr := os.Stat("sentinel.txt")
	proof := map[string]any{
		"role":           role,
		"mode":           mode,
		"initialEntries": len(entries),
		"priorSentinel":  statErr == nil,
	}
	proofName := fmt.Sprintf("proof-%s-%s.json", role, strings.ReplaceAll(mode, "/", "_"))
	pb, _ := json.Marshal(proof)
	_ = os.WriteFile(filepath.Join(proofDir, proofName), pb, 0o600)

	if role == "compile" {
		switch mode {
		case "compile-fail":
			_, _ = os.Stderr.WriteString("main.cpp:3:1: error: expected ';' before '}' token (benign test fixture)\n")
			os.Exit(1)
		default: // compile-ok
			if err := os.WriteFile("main", []byte("benign compiled artifact marker"), 0o600); err != nil {
				os.Exit(4)
			}
			os.Exit(0)
		}
	}

	// role == "run"
	switch mode {
	case "check-binary-then-ok":
		if _, err := os.Stat("main"); err != nil {
			_, _ = os.Stderr.WriteString("compiled binary main missing\n")
			os.Exit(9)
		}
		_ = os.WriteFile("sentinel.txt", []byte("run artifact private-canary-888"), 0o600)
		os.Exit(0)
	case "flood-output":
		// Write up to 80 MiB unless runner kills us early. Track iterations in external proof file.
		progressPath := filepath.Join(proofDir, "flood-progress.txt")
		chunk := make([]byte, 4096)
		for i := 0; i < 20480; i++ {
			n, err := os.Stdout.Write(chunk)
			if err != nil {
				os.Exit(0)
			}
			_ = os.WriteFile(progressPath, []byte(fmt.Sprint(i*4096+n)), 0o600)
		}
		os.Exit(0)
	case "sleep-until-killed":
		_ = os.WriteFile("sentinel.txt", []byte("sleeping workload artifact"), 0o600)
		_ = os.WriteFile(filepath.Join(proofDir, "run-started.flag"), []byte("started"), 0o600)
		for {
			time.Sleep(100 * time.Millisecond)
		}
	case "nonzero-exit":
		os.Exit(3)
	default: // normal
		_ = os.WriteFile("sentinel.txt", []byte("run artifact private-canary-888"), 0o600)
		os.Exit(0)
	}
}

type helperModeConfig struct {
	mu          sync.Mutex
	compileMode string
	runMode     string
	proofDir    string
}

func (c *helperModeConfig) set(compileMode, runMode string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if compileMode != "" {
		c.compileMode = compileMode
	}
	if runMode != "" {
		c.runMode = runMode
	}
}

func newLifecycleLocalSandbox(cfg *helperModeConfig) *LocalSandbox {
	return &LocalSandbox{
		CommandFn: func(approvedArgv []string, ws string) []string {
			role := "run"
			if len(approvedArgv) > 0 && (approvedArgv[0] == "g++" || approvedArgv[0] == "gcc" || approvedArgv[0] == "javac") {
				role = "compile"
			}
			cfg.mu.Lock()
			mode := cfg.runMode
			if role == "compile" {
				mode = cfg.compileMode
			}
			proofDir := cfg.proofDir
			cfg.mu.Unlock()
			return []string{os.Args[0], "-test.run=^TestLifecycleHelperProcess$", "--", role, mode, proofDir}
		},
	}
}

func newLifecycleRunnerEnv(t *testing.T, slots int, modeCompile, modeRun string) (*LifecycleRunner, *LocalSandbox, *helperModeConfig, string) {
	t.Helper()
	parent := t.TempDir()
	wm, err := NewWorkspaceManager(filepath.Join(parent, "workspaces"))
	if err != nil {
		t.Fatal(err)
	}
	proofDir := filepath.Join(parent, "proofs")
	cfg := &helperModeConfig{compileMode: modeCompile, runMode: modeRun, proofDir: proofDir}
	lsb := newLifecycleLocalSandbox(cfg)
	journalPath := filepath.Join(parent, "journal.jsonl")
	lr, err := NewLifecycleRunner(wm, lsb, slots, journalPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = lr.Close() })
	return lr, lsb, cfg, journalPath
}

func lifecycleSpec(attemptID string) LifecycleSpec {
	return LifecycleSpec{
		JobID: "9f8e7d6c5b4a39281706f5e4", AttemptID: attemptID,
		Generation: 1, LeaseToken: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		Sequence: 2, JobSequence: 0, RuntimeID: "python",
		WallTimeout: 4 * time.Second, CompileTimeout: 4 * time.Second,
		CleanupTimeout: 2 * time.Second, MaxOutputBytes: 64 * 1024,
	}
}

func assertLifecycleSchemaValid(t *testing.T, out LifecycleOutcome) {
	t.Helper()
	raw, err := json.Marshal(out.Result)
	if err != nil {
		t.Fatal(err)
	}
	if _, code := contract.ValidateResult(raw); code != contract.CodeOK {
		t.Fatalf("ResultEnvelopeV1 failed contract.ValidateResult: %s payload=%s", code, string(raw))
	}
	if out.Result.InfraErrorCode != nil && out.Result.Verdict != "SE" {
		t.Fatalf("infra error code %s with non-SE verdict %s", *out.Result.InfraErrorCode, out.Result.Verdict)
	}
}

func TestPhase48CompileErrorYieldsCEAndCompileOkThenRunAC(t *testing.T) {
	// 1. Compile error -> CE, run phase NEVER executes, slot cleaned and released.
	lr, _, cfg, _ := newLifecycleRunnerEnv(t, 2, "compile-fail", "normal")
	spec := lifecycleSpec("ce_attempt_000001")
	spec.RuntimeID = "cpp"
	out, err := lr.RunLifecycle(context.Background(), spec)
	if err != nil {
		t.Fatal(err)
	}
	assertLifecycleSchemaValid(t, out)
	if out.Result.Verdict != "CE" || out.Result.ReasonCode != ReasonCompileError || out.InfraCode() != "" {
		t.Fatalf("expected learner CE without infra code, got verdict=%s reason=%s infra=%s", out.Result.Verdict, out.Result.ReasonCode, out.InfraCode())
	}
	if !out.CompileAttempted || out.RunAttempted {
		t.Fatalf("compile must run and run phase must be skipped on CE: compile=%v run=%v", out.CompileAttempted, out.RunAttempted)
	}
	if !out.CleanupConfirmed || !out.SlotReleased || out.SlotQuarantined {
		t.Fatalf("CE slot must be cleaned and released (learner error is not quarantine): %+v", out)
	}
	if out.Result.PhaseTimingsMs.Compile == nil || out.Result.PhaseTimingsMs.Run != nil {
		t.Fatalf("CE timings should have compile and nil run: %+v", out.Result.PhaseTimingsMs)
	}
	wsPath, _ := SafeWorkspaceDir(lr.Workspaces.Root, spec.AttemptID)
	if _, err := os.Stat(wsPath); !os.IsNotExist(err) {
		t.Fatalf("CE workspace must be removed before slot release, stat err=%v", err)
	}

	// 2. Compile OK produces `main` artifact in workspace, then run phase checks binary exists -> AC.
	cfg.set("compile-ok", "check-binary-then-ok")
	spec2 := lifecycleSpec("ce_attempt_000002")
	spec2.RuntimeID = "cpp"
	out2, err := lr.RunLifecycle(context.Background(), spec2)
	if err != nil {
		t.Fatal(err)
	}
	assertLifecycleSchemaValid(t, out2)
	if out2.Result.Verdict != "AC" || !out2.CompileAttempted || !out2.RunAttempted || !out2.ChildProcessExited {
		t.Fatalf("compile-ok then run expected AC with both phases and exited child, got %+v", out2)
	}
	if out2.Result.PhaseTimingsMs.Compile == nil || out2.Result.PhaseTimingsMs.Run == nil {
		t.Fatal("compile and run timings both expected on full pipeline")
	}

	// 3. Interpreted python skips compile phase cleanly.
	cfg.set("compile-ok", "normal")
	out3, err := lr.RunLifecycle(context.Background(), lifecycleSpec("py_interp_000001"))
	if err != nil {
		t.Fatal(err)
	}
	assertLifecycleSchemaValid(t, out3)
	if out3.CompileAttempted || !out3.RunAttempted || out3.Result.Verdict != "AC" {
		t.Fatalf("python must skip compile and run normally: %+v", out3)
	}
}

func TestPhase48OutputLimitExceededKillsProcessAndBoundsMemory(t *testing.T) {
	lr, lsb, cfg, _ := newLifecycleRunnerEnv(t, 2, "compile-ok", "flood-output")

	// Direct RunPhase assertion: captured Stdout length never exceeds cap.
	res, _ := lsb.RunPhase(context.Background(), t.TempDir(), []string{"python3", "-I", "main.py"}, 16384)
	if !res.OutputLimitExceeded || !res.ChildProcessExited || int64(len(res.Stdout)) > 16384 {
		t.Fatalf("bounded RunPhase invariant failed: capExceeded=%v exited=%v len=%d", res.OutputLimitExceeded, res.ChildProcessExited, len(res.Stdout))
	}

	spec := lifecycleSpec("ole_attempt_00001")
	spec.MaxOutputBytes = 16384
	out, err := lr.RunLifecycle(context.Background(), spec)
	if err != nil {
		t.Fatal(err)
	}
	assertLifecycleSchemaValid(t, out)
	if out.Result.Verdict != "OLE" || out.Result.ReasonCode != ReasonOutputLimitExceeded || out.InfraCode() != "" {
		t.Fatalf("expected OLE with reason OUTPUT_LIMIT_EXCEEDED and nil infraErrorCode, got %+v", out.Result)
	}
	if !out.OutputLimitExceeded || !out.ChildProcessExited || !out.CleanupConfirmed || !out.SlotReleased || out.SlotQuarantined {
		t.Fatalf("OLE must kill process and clean+release slot without quarantine: %+v", out)
	}
	// Prove process was killed early before writing full 80 MiB loop.
	progRaw, err := os.ReadFile(filepath.Join(cfg.proofDir, "flood-progress.txt"))
	if err != nil {
		t.Fatalf("missing flood progress file: %v", err)
	}
	var lastWritten int
	_, _ = fmt.Sscanf(strings.TrimSpace(string(progRaw)), "%d", &lastWritten)
	if lastWritten >= 80*1024*1024 {
		t.Fatalf("flooding process completed full 80 MiB loop instead of being killed (wrote %d)", lastWritten)
	}
	t.Logf("flooding child killed after ~%d bytes written while runner retained <= %d bytes stdout", lastWritten, 16384)
}

func TestPhase48ExternalCancelMidRunVsWallTimeoutDistinctCodesAndStates(t *testing.T) {
	lr, _, _, _ := newLifecycleRunnerEnv(t, 2, "compile-ok", "sleep-until-killed")

	// A. External cancel command during run phase (WallTimeout = 10s so wall timeout never fires).
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	startedCh := make(chan struct{}, 4)
	lr.SetOnEvent(func(ev ResourceEvent) {
		if ev.Type == "phase_started" && ev.Phase == "run" {
			select {
			case startedCh <- struct{}{}:
			default:
			}
		}
	})
	spec := lifecycleSpec("cancel_mid_run_001")
	spec.WallTimeout = 10 * time.Second
	type resWrap struct {
		o   LifecycleOutcome
		err error
	}
	resCh := make(chan resWrap, 1)
	t0 := time.Now()
	go func() {
		o, err := lr.RunLifecycle(ctx, spec)
		resCh <- resWrap{o, err}
	}()
	select {
	case <-startedCh:
	case <-time.After(5 * time.Second):
		t.Fatal("run phase never started")
	}
	time.Sleep(150 * time.Millisecond)
	cancel()
	rw := <-resCh
	cancelWall := time.Since(t0)
	if rw.err != nil {
		t.Fatal(rw.err)
	}
	out := rw.o
	assertLifecycleSchemaValid(t, out)
	if out.Result.Verdict != "SE" || out.Result.ReasonCode != ReasonCancelled || out.InfraCode() != "" {
		t.Fatalf("external cancel must be SE/CANCELLED with nil infraErrorCode, got verdict=%s reason=%s infra=%s", out.Result.Verdict, out.Result.ReasonCode, out.InfraCode())
	}
	if !out.ChildProcessExited || !out.CleanupConfirmed || !out.SlotReleased || out.SlotQuarantined {
		t.Fatalf("cancelled child must be terminated and slot cleaned/released: %+v", out)
	}
	if cancelWall > 5*time.Second {
		t.Fatalf("cancel took too long (%v), wall timeout likely masked external cancel", cancelWall)
	}
	if out.StateBefore.SlotState != SlotStateLeased || out.StateAfter.SlotState != SlotStateIdle || out.StateAfter.WorkspaceExists {
		t.Fatalf("before/after state mismatch: before=%+v after=%+v", out.StateBefore, out.StateAfter)
	}

	// B. Wall timeout without external cancel -> SANDBOX_TIMEOUT infra code (SE).
	lr.SetOnEvent(nil)
	specT := lifecycleSpec("wall_timeout_0001")
	specT.WallTimeout = 350 * time.Millisecond
	outT, err := lr.RunLifecycle(context.Background(), specT)
	if err != nil {
		t.Fatal(err)
	}
	assertLifecycleSchemaValid(t, outT)
	if outT.Result.Verdict != "SE" || outT.Result.ReasonCode != "SANDBOX_TIMEOUT" || outT.InfraCode() != "SANDBOX_TIMEOUT" {
		t.Fatalf("wall timeout must produce SANDBOX_TIMEOUT infra SE, got %+v", outT.Result)
	}
}

func TestPhase48CreateAndCleanupFaultsJ6CodesAndSlotIsolation(t *testing.T) {
	// 1. Create fault IMAGE_MISSING with cleanup confirmed -> slot released, metric 0.
	lr, _, _, _ := newLifecycleRunnerEnv(t, 2, "compile-ok", "normal")
	lr.AfterCreateHook = func(attemptID, ws string) error { return errors.New("simulated image pull failure") }
	specC := lifecycleSpec("create_fault_j6_01")
	outC, err := lr.RunLifecycle(context.Background(), specC)
	if err != nil {
		t.Fatal(err)
	}
	assertLifecycleSchemaValid(t, outC)
	if outC.InfraCode() != "IMAGE_MISSING" || outC.Result.Verdict != "SE" || !outC.SlotReleased || outC.SlotQuarantined {
		t.Fatalf("create fault expected IMAGE_MISSING SE and released slot, got %+v", outC)
	}
	lr.AfterCreateHook = nil

	// 2. Cleanup fault CLEANUP_FAILED -> slot quarantined, scene preserved, metric incremented, never reused by next job.
	lr2, _, _, _ := newLifecycleRunnerEnv(t, 2, "compile-ok", "normal")
	baseLsb := lr2.Sandbox.(*LocalSandbox)
	fs := &FaultSandbox{
		Inner: baseLsb,
		CleanupFunc: func(ctx context.Context, ws string) error {
			return errors.New("simulated cleanup failure leaving files on disk")
		},
	}
	lr2.Sandbox = fs
	specF := lifecycleSpec("cleanup_fault_j6_1")
	outF, err := lr2.RunLifecycle(context.Background(), specF)
	if err != nil {
		t.Fatal(err)
	}
	assertLifecycleSchemaValid(t, outF)
	if outF.InfraCode() != "CLEANUP_FAILED" || outF.Result.Verdict != "SE" || outF.CleanupConfirmed || outF.SlotReleased || !outF.SlotQuarantined {
		t.Fatalf("cleanup fault expected CLEANUP_FAILED SE quarantined, got %+v", outF)
	}
	if lr2.MetricsSnapshot()[MetricCleanupUnconfirmed] < 1 {
		t.Fatal("codenavi_judge_cleanup_unconfirmed metric not incremented on quarantine")
	}
	if lr2.SlotState(outF.SlotID) != SlotStateQuarantined {
		t.Fatalf("slot %s state expected quarantined", outF.SlotID)
	}
	// Next clean run on the same runner must NOT use the quarantined slot.
	lr2.Sandbox = baseLsb
	specNext := lifecycleSpec("after_quarantine_01")
	outNext, err := lr2.RunLifecycle(context.Background(), specNext)
	if err != nil {
		t.Fatal(err)
	}
	if outNext.SlotID == outF.SlotID || !outNext.SlotReleased || outNext.Result.Verdict != "AC" {
		t.Fatalf("next job reused quarantined slot: quarantined=%s next=%s out=%+v", outF.SlotID, outNext.SlotID, outNext)
	}
}

func TestPhase48StructuredJournalRedactionAndVerifiedQuarantineReturn(t *testing.T) {
	lr, lsb, _, journalPath := newLifecycleRunnerEnv(t, 1, "compile-ok", "normal")
	const leaseCanary = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const wsCanary = "private-canary-888"

	// Clean run to populate release events (with lease canary in spec).
	specOk := lifecycleSpec("journal_clean_001")
	specOk.LeaseToken = leaseCanary
	outOk, err := lr.RunLifecycle(context.Background(), specOk)
	if err != nil {
		t.Fatal(err)
	}
	assertLifecycleSchemaValid(t, outOk)

	// Force quarantine on the single slot via cleanup fault wrapper.
	failingCleanup := true
	lr.Sandbox = &FaultSandbox{
		Inner: lsb,
		CleanupFunc: func(ctx context.Context, ws string) error {
			if failingCleanup {
				return errors.New("injected cleanup failure")
			}
			return lsb.Cleanup(ctx, ws)
		},
	}
	specQ := lifecycleSpec("journal_quarantine1")
	specQ.LeaseToken = leaseCanary
	outQ, err := lr.RunLifecycle(context.Background(), specQ)
	if err != nil {
		t.Fatal(err)
	}
	assertLifecycleSchemaValid(t, outQ)
	if !outQ.SlotQuarantined {
		t.Fatal("expected slot quarantined")
	}

	// Non-quarantined slot cannot be returned via inspection API (tested on second runner or after return).
	_ = lr.Close() // flush & close journal file
	raw, err := os.ReadFile(journalPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), leaseCanary) || strings.Contains(string(raw), `"leaseToken"`) || strings.Contains(string(raw), wsCanary) {
		t.Fatal("structured journal leaked leaseToken or learner artifact secret marker")
	}
	var events []ResourceEvent
	for i, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		var ev ResourceEvent
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			t.Fatalf("journal line %d not valid JSON: %v", i+1, err)
		}
		if ev.Seq != int64(i+1) || ev.EventID == "" {
			t.Fatalf("journal sequence/eventID invalid at line %d: %+v", i+1, ev)
		}
		events = append(events, ev)
	}
	// Accounting conservation for quarantined run: allocated = released + quarantined.
	counts := map[string]int{}
	for _, ev := range events {
		counts[ev.Type]++
	}
	if counts["slot_allocated"] != counts["slot_released"]+counts["slot_quarantined"] {
		t.Fatalf("slot accounting does not balance: %+v", counts)
	}

	// Reopen runner with existing quarantined state preserved: instead of recreating,
	// test InspectAndReturnSlot on a fresh in-memory view by reusing lr's in-memory state?
	// lr journal file is closed; create a new LifecycleRunner sharing in-memory slots is not exported,
	// so test inspection procedure on a fresh 1-slot runner with its own active journal file.
	lr2, lsb2, cfg2, jp2 := newLifecycleRunnerEnv(t, 1, "compile-ok", "normal")
	lr2.Sandbox = &FaultSandbox{
		Inner: lsb2,
		CleanupFunc: func(ctx context.Context, ws string) error {
			return errors.New("injected cleanup failure 2")
		},
	}
	specQ2 := lifecycleSpec("inspect_slot_tgt1")
	outQ2, err := lr2.RunLifecycle(context.Background(), specQ2)
	if err != nil {
		t.Fatal(err)
	}
	priorWs := filepath.Join(lr2.Workspaces.Root, "attempt-"+specQ2.AttemptID)
	if _, err := os.Stat(priorWs); err != nil {
		t.Fatalf("quarantined workspace should still exist for scene preservation: %v", err)
	}
	_ = outQ2

	// A. Failed inspection: leaves workspace dirty -> NOT returned, stays quarantined.
	resA, err := lr2.InspectAndReturnSlot(context.Background(), outQ2.SlotID, specQ2.AttemptID, priorWs, func(ctx context.Context) (SlotInspectionReport, error) {
		return SlotInspectionReport{WorkspaceRemoved: false, ProbeExitCode: 0, InspectorRole: "ops-runner"}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if resA.Returned || lr2.SlotState(outQ2.SlotID) != SlotStateQuarantined {
		t.Fatalf("failed inspection must keep slot quarantined: %+v state=%s", resA, lr2.SlotState(outQ2.SlotID))
	}

	// B. Inspection must never allow concurrent allocation while state == inspecting.
	var allocErr error
	resB, err := lr2.InspectAndReturnSlot(context.Background(), outQ2.SlotID, specQ2.AttemptID, priorWs, func(ctx context.Context) (SlotInspectionReport, error) {
		if st := lr2.SlotState(outQ2.SlotID); st != SlotStateInspecting {
			return SlotInspectionReport{}, fmt.Errorf("expected inspecting state during check, got %s", st)
		}
		shortCtx, c := context.WithTimeout(context.Background(), 120*time.Millisecond)
		defer c()
		_, allocErr = lr2.acquireSlot(shortCtx, lifecycleSpec("concurrent_probe_01"))
		// Operator cleans scene and runs a real benign probe before returning true.
		_ = os.RemoveAll(priorWs)
		return SlotInspectionReport{WorkspaceRemoved: true, ProbeExitCode: 0, InspectorRole: "ops-runner"}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if !errors.Is(allocErr, context.DeadlineExceeded) {
		t.Fatalf("slot was allocatable during inspection or after failed state transition: allocErr=%v", allocErr)
	}
	if !resB.Returned || lr2.SlotState(outQ2.SlotID) != SlotStateIdle {
		t.Fatalf("successful inspection did not return slot to idle: %+v state=%s", resB, lr2.SlotState(outQ2.SlotID))
	}

	// Journal order on disk for lr2: slot_inspection_started (failed) < failed < started (ok) < passed < returned.
	_ = lr2.Close()
	raw2, _ := os.ReadFile(jp2)
	s2 := string(raw2)
	idxPass := strings.Index(s2, `"slot_inspection_passed"`)
	idxRet := strings.Index(s2, `"slot_returned_after_inspection"`)
	idxFail := strings.Index(s2, `"slot_inspection_failed"`)
	if idxFail < 0 || idxPass < 0 || idxRet < 0 || !(idxFail < idxPass && idxPass < idxRet) {
		t.Fatalf("inspection journal ordering invalid: fail=%d pass=%d return=%d", idxFail, idxPass, idxRet)
	}
	// Exactly 1 return event (the successful inspection only).
	if strings.Count(s2, `"slot_returned_after_inspection"`) != 1 {
		t.Fatalf("expected exactly 1 slot_returned_after_inspection event, got %d", strings.Count(s2, `"slot_returned_after_inspection"`))
	}

	// C. Re-run with SAME AttemptID on the returned slot -> fresh workspace, 0 sentinel, clean exit.
	lr2.Sandbox = lsb2
	specReuse := lifecycleSpec(specQ2.AttemptID) // SAME attempt ID as quarantined run!
	outReuse, err := lr2.RunLifecycle(context.Background(), specReuse)
	if err != nil {
		t.Fatal(err)
	}
	assertLifecycleSchemaValid(t, outReuse)
	if outReuse.SlotID != outQ2.SlotID || !outReuse.SlotReleased || outReuse.Result.Verdict != "AC" {
		t.Fatalf("reused slot after inspection did not run cleanly: %+v", outReuse)
	}
	proofRaw, err := os.ReadFile(filepath.Join(cfg2.proofDir, "proof-run-normal.json"))
	if err != nil {
		t.Fatalf("missing child proof file: %v", err)
	}
	var proof struct {
		InitialEntries int  `json:"initialEntries"`
		PriorSentinel  bool `json:"priorSentinel"`
	}
	if err := json.Unmarshal(proofRaw, &proof); err != nil {
		t.Fatal(err)
	}
	if proof.PriorSentinel || proof.InitialEntries != 0 {
		t.Fatalf("reused slot workspace was not fresh: %+v", proof)
	}
}

// TestPhase48InspectionTimeoutKeepsSlotQuarantined verifies a hung operator check
// cannot return a slot to the pool once InspectTimeout expires.
func TestPhase48InspectionTimeoutKeepsSlotQuarantined(t *testing.T) {
	lr, lsb, _, _ := newLifecycleRunnerEnv(t, 1, "compile-ok", "normal")
	lr.InspectTimeout = 150 * time.Millisecond
	lr.Sandbox = &FaultSandbox{
		Inner: lsb,
		CleanupFunc: func(ctx context.Context, ws string) error {
			return errors.New("stuck cleanup")
		},
	}
	specQ := lifecycleSpec("inspect_timeout_1")
	outQ, err := lr.RunLifecycle(context.Background(), specQ)
	if err != nil || !outQ.SlotQuarantined {
		t.Fatalf("setup quarantine failed: out=%+v err=%v", outQ, err)
	}
	priorWs := filepath.Join(lr.Workspaces.Root, "attempt-"+specQ.AttemptID)
	res, err := lr.InspectAndReturnSlot(context.Background(), outQ.SlotID, specQ.AttemptID, priorWs, func(ctx context.Context) (SlotInspectionReport, error) {
		<-ctx.Done()
		return SlotInspectionReport{}, ctx.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Returned || lr.SlotState(outQ.SlotID) != SlotStateQuarantined {
		t.Fatalf("timed-out inspection must not return slot: %+v state=%s", res, lr.SlotState(outQ.SlotID))
	}
	qs := lr.QuarantinedSlots()
	if len(qs) != 1 || qs[0].SlotID != outQ.SlotID || qs[0].QuarantineCode != "CLEANUP_FAILED" {
		t.Fatalf("QuarantinedSlots listing mismatch: %+v", qs)
	}
}

type p48ScenarioSummary struct {
	Scenario             string   `json:"scenario"`
	Verdict              string   `json:"verdict"`
	ReasonCode           string   `json:"reasonCode"`
	InfraErrorCode       string   `json:"infraErrorCode"`
	CompileAttempted     bool     `json:"compileAttempted"`
	RunAttempted         bool     `json:"runAttempted"`
	CleanupConfirmed     bool     `json:"cleanupConfirmed"`
	SlotReleased         bool     `json:"slotReleased"`
	SlotQuarantined      bool     `json:"slotQuarantined"`
	ChildProcessExited   bool     `json:"childProcessExited"`
	StateAfterPhase      string   `json:"stateAfterPhase"`
	StateAfterSlot       string   `json:"stateAfterSlot"`
	WorkspaceExistsAfter bool     `json:"workspaceExistsAfter"`
	SchemaValid          bool     `json:"schemaValid"`
	EventTypes           []string `json:"eventTypes"`
}

func summarizeP48(scenario string, lr *LifecycleRunner, out LifecycleOutcome) p48ScenarioSummary {
	raw, _ := json.Marshal(out.Result)
	_, code := contract.ValidateResult(raw)
	evs := []string{}
	for _, ev := range lr.EventsSnapshot() {
		evs = append(evs, ev.Type+":"+ev.Phase+":"+ev.ReasonCode)
	}
	return p48ScenarioSummary{
		Scenario: scenario, Verdict: out.Result.Verdict, ReasonCode: out.Result.ReasonCode,
		InfraErrorCode: out.InfraCode(), CompileAttempted: out.CompileAttempted, RunAttempted: out.RunAttempted,
		CleanupConfirmed: out.CleanupConfirmed, SlotReleased: out.SlotReleased, SlotQuarantined: out.SlotQuarantined,
		ChildProcessExited: out.ChildProcessExited, StateAfterPhase: out.StateAfter.Phase,
		StateAfterSlot: out.StateAfter.SlotState, WorkspaceExistsAfter: out.StateAfter.WorkspaceExists,
		SchemaValid: code == contract.CodeOK, EventTypes: evs,
	}
}

func TestPhase48DeterministicEvidenceSummary(t *testing.T) {
	summaries := []p48ScenarioSummary{}

	{
		lr, _, _, _ := newLifecycleRunnerEnv(t, 1, "compile-fail", "normal")
		defer lr.Close()
		spec := lifecycleSpec("sum_ce_scenario_001")
		spec.RuntimeID = "cpp"
		out, err := lr.RunLifecycle(context.Background(), spec)
		if err != nil { t.Fatal(err) }
		summaries = append(summaries, summarizeP48("compile_error_ce", lr, out))
	}
	{
		lr, _, _, _ := newLifecycleRunnerEnv(t, 1, "compile-ok", "flood-output")
		defer lr.Close()
		spec := lifecycleSpec("sum_ole_scenario_01")
		spec.MaxOutputBytes = 8192
		out, err := lr.RunLifecycle(context.Background(), spec)
		if err != nil { t.Fatal(err) }
		summaries = append(summaries, summarizeP48("output_limit_ole", lr, out))
	}
	{
		lr, _, _, _ := newLifecycleRunnerEnv(t, 1, "compile-ok", "sleep-until-killed")
		defer lr.Close()
		started := make(chan struct{}, 1)
		lr.SetOnEvent(func(ev ResourceEvent) {
			if ev.Type == "phase_started" && ev.Phase == "run" { select { case started <- struct{}{}: default: } }
		})
		ctx, cancel := context.WithCancel(context.Background())
		spec := lifecycleSpec("sum_cancel_scen_001")
		spec.WallTimeout = 10 * time.Second
		go func() { <-started; time.Sleep(120 * time.Millisecond); cancel() }()
		out, err := lr.RunLifecycle(ctx, spec)
		if err != nil { t.Fatal(err) }
		summaries = append(summaries, summarizeP48("external_cancel_mid_run", lr, out))
	}
	{
		lr, _, _, _ := newLifecycleRunnerEnv(t, 1, "compile-ok", "sleep-until-killed")
		defer lr.Close()
		spec := lifecycleSpec("sum_wallto_scen_001")
		spec.WallTimeout = 300 * time.Millisecond
		out, err := lr.RunLifecycle(context.Background(), spec)
		if err != nil { t.Fatal(err) }
		summaries = append(summaries, summarizeP48("wall_timeout_se", lr, out))
	}
	{
		lr, _, _, _ := newLifecycleRunnerEnv(t, 1, "compile-ok", "normal")
		defer lr.Close()
		lr.AfterCreateHook = func(attemptID, ws string) error { return errors.New("image pull fault") }
		out, err := lr.RunLifecycle(context.Background(), lifecycleSpec("sum_create_scen_001"))
		if err != nil { t.Fatal(err) }
		summaries = append(summaries, summarizeP48("create_fault_image_missing", lr, out))
	}
	{
		lr, lsb, _, jp := newLifecycleRunnerEnv(t, 1, "compile-ok", "normal")
		lr.InspectTimeout = 150 * time.Millisecond
		failClean := true
		lr.Sandbox = &FaultSandbox{
			Inner: lsb,
			CleanupFunc: func(ctx context.Context, ws string) error {
				if failClean { return errors.New("injected cleanup fault") }
				return lsb.Cleanup(ctx, ws)
			},
		}
		specQ := lifecycleSpec("sum_quar_scen_0001")
		outQ, err := lr.RunLifecycle(context.Background(), specQ)
		if err != nil { t.Fatal(err) }
		qList := lr.QuarantinedSlots()
		summaries = append(summaries, summarizeP48("cleanup_fault_quarantine", lr, outQ))
		priorWs := filepath.Join(lr.Workspaces.Root, "attempt-"+specQ.AttemptID)

		rFail, _ := lr.InspectAndReturnSlot(context.Background(), outQ.SlotID, specQ.AttemptID, priorWs, func(ctx context.Context) (SlotInspectionReport, error) {
			return SlotInspectionReport{WorkspaceRemoved: false, ProbeExitCode: 0, InspectorRole: "ops-runner"}, nil
		})
		rTimeout, _ := lr.InspectAndReturnSlot(context.Background(), outQ.SlotID, specQ.AttemptID, priorWs, func(ctx context.Context) (SlotInspectionReport, error) {
			<-ctx.Done()
			return SlotInspectionReport{}, ctx.Err()
		})
		_ = os.RemoveAll(priorWs)
		rPass, _ := lr.InspectAndReturnSlot(context.Background(), outQ.SlotID, specQ.AttemptID, priorWs, func(ctx context.Context) (SlotInspectionReport, error) {
			return SlotInspectionReport{WorkspaceRemoved: true, ProbeExitCode: 0, InspectorRole: "ops-runner"}, nil
		})
		lr.Sandbox = lsb
		outReuse, err := lr.RunLifecycle(context.Background(), lifecycleSpec(specQ.AttemptID))
		if err != nil { t.Fatal(err) }

		_ = lr.Close()
		rawJ, _ := os.ReadFile(jp)
		jLeak := strings.Contains(string(rawJ), "leaseToken") || strings.Contains(string(rawJ), "private-canary")
		var eventTypes []string
		for _, ln := range strings.Split(strings.TrimSpace(string(rawJ)), "\n") {
			var ev ResourceEvent
			_ = json.Unmarshal([]byte(ln), &ev)
			eventTypes = append(eventTypes, ev.Type)
		}
		meta := map[string]any{
			"quarantineListLenDuringQuarantine": len(qList),
			"failedInspectionReturned":          rFail.Returned,
			"timeoutInspectionReturned":         rTimeout.Returned,
			"passedInspectionReturned":          rPass.Returned,
			"inspectionReturnEventCount":        countStr(eventTypes, "slot_returned_after_inspection"),
			"reuseVerdict":                      outReuse.Result.Verdict,
			"reuseSameSlot":                     outReuse.SlotID == outQ.SlotID,
			"journalContainsSecretKeys":         jLeak,
			"journalEventSequence":              eventTypes,
		}
		mb, _ := json.Marshal(meta)
		summaries = append(summaries, p48ScenarioSummary{
			Scenario: "quarantine_inspect_return_reuse_meta:" + string(mb),
			Verdict: outReuse.Result.Verdict, ReasonCode: outReuse.Result.ReasonCode,
			CleanupConfirmed: outReuse.CleanupConfirmed, SlotReleased: outReuse.SlotReleased,
			ChildProcessExited: outReuse.ChildProcessExited, SchemaValid: true,
		})
	}

	for _, s := range summaries {
		if strings.HasPrefix(s.Scenario, "quarantine_inspect_return_reuse_meta:") { continue }
		if !s.SchemaValid || (!s.CleanupConfirmed && s.Scenario != "cleanup_fault_quarantine") || s.StateAfterSlot == "" {
			t.Fatalf("unexpected invariant violation in %s: %+v", s.Scenario, s)
		}
		if s.Scenario != "cleanup_fault_quarantine" && (s.WorkspaceExistsAfter || s.StateAfterSlot != SlotStateIdle || !s.SlotReleased || !s.ChildProcessExited) {
			t.Fatalf("non-quarantine scenario must release idle clean slot and exit child: %s %+v", s.Scenario, s)
		}
	}
	doc := map[string]any{
		"schemaVersion":     "phase48-sandbox-lifecycle-evidence-v1",
		"externalSandbox":   ExternalSandboxScope,
		"j6InfraCodes":      []string{"IMAGE_MISSING", "GOJUDGE_UNAVAILABLE", "SANDBOX_TIMEOUT", "CLEANUP_FAILED"},
		"learnerCodes":      map[string]string{"CE": ReasonCompileError, "OLE": ReasonOutputLimitExceeded, "CANCELLED": ReasonCancelled},
		"scenarios":         summaries,
	}
	outBytes, err := json.MarshalIndent(doc, "", "  ")
	if err != nil { t.Fatal(err) }
	if outPath := os.Getenv("CODENAVI_P48_SUMMARY_OUT"); outPath != "" {
		if err := os.WriteFile(outPath, append(outBytes, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func countStr(arr []string, needle string) int {
	c := 0
	for _, s := range arr { if s == needle { c++ } }
	return c
}
