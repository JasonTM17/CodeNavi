package sandbox

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
	"codenavi.dev/workers/go-runner/internal/runner"
)

const tc48Timeout = 10 * time.Second

// TestTC48HelperProcess is a benign subprocess that inspects its own CWD,
// reports whether a prior sentinel exists, and writes a sentinel file.
func TestTC48HelperProcess(t *testing.T) {
	if os.Getenv("CODENAVI_SANDBOX_HELPER") != "1" {
		return // normal `go test` parent invocation: not the helper child
	}
	mode := "normal"
	for i, a := range os.Args {
		if a == "--" && i+1 < len(os.Args) {
			mode = os.Args[i+1]
		}
	}
	entries, err := os.ReadDir(".")
	if err != nil {
		fmt.Fprintln(os.Stderr, "readdir:", err)
		os.Exit(3)
	}
	_, statErr := os.Stat("sentinel.txt")
	priorSentinel := statErr == nil
	report := map[string]any{
		"initialEntries": len(entries),
		"priorSentinel":  priorSentinel,
	}
	enc := json.NewEncoder(os.Stdout)
	_ = enc.Encode(report)

	if err := os.WriteFile("sentinel.txt", []byte("benign learner artifact"), 0o600); err != nil {
		fmt.Fprintln(os.Stderr, "write sentinel:", err)
		os.Exit(4)
	}
	if mode == "hang" {
		// Simulate a hung workload until exec.CommandContext deadline kills us.
		// Use timer sleep (never bare select{}) so Go runtime deadlock detector
		// does not abort the helper process prematurely.
		for {
			time.Sleep(time.Second)
		}
	}
	os.Exit(0)
}

func newLocalHelperSandbox(t *testing.T, mode string) *LocalSandbox {
	t.Helper()
	return &LocalSandbox{
		CommandFn: func(approvedArgv []string, ws string) []string {
			return []string{os.Args[0], "-test.run=^TestTC48HelperProcess$", "--", mode}
		},
	}
}

func baseSpec(attemptID string) AttemptSpec {
	return AttemptSpec{
		JobID:          "9f8e7d6c5b4a39281706f5e4",
		AttemptID:      attemptID,
		Generation:     1,
		LeaseToken:     "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		Sequence:       2,
		JobSequence:    0,
		RuntimeID:      "python",
		WallTimeout:    5 * time.Second,
		CleanupTimeout: 2 * time.Second,
	}
}

func assertSchemaValidResult(t *testing.T, out AttemptOutcome) {
	t.Helper()
	raw, err := json.Marshal(out.Result)
	if err != nil {
		t.Fatal(err)
	}
	if _, code := contract.ValidateResult(raw); code != contract.CodeOK {
		t.Fatalf("AttemptOutcome Result is not schema-valid (%s): %s", code, raw)
	}
	if out.Result.InfraErrorCode != nil && out.Result.Verdict != "SE" {
		t.Fatalf("infra failure blamed learner: infra=%s verdict=%s", *out.Result.InfraErrorCode, out.Result.Verdict)
	}
}

func TestTC48PathTraversalRejected(t *testing.T) {
	parent := t.TempDir()
	root := filepath.Join(parent, "workspaces")
	wm, err := NewWorkspaceManager(root)
	if err != nil {
		t.Fatal(err)
	}
	sched := runner.NewScheduler(runner.SchedulerConfig{Slots: 2})
	defer sched.Close()
	ar := NewAttemptRunner(wm, newLocalHelperSandbox(t, "normal"), sched)

	badIDs := []string{
		"../evil", "..\\evil", "a/b", "a\\b", "", ".", "..",
		"/abs", "C:\\temp\\x", "att;rm", "att id", "att\nid",
	}
	for _, bad := range badIDs {
		_, err := ar.RunAttempt(context.Background(), baseSpec(bad))
		if !errors.Is(err, ErrUnsafeAttemptID) {
			t.Fatalf("attemptID %q: got err=%v, want ErrUnsafeAttemptID", bad, err)
		}
		if code := ErrorCode(err); code != contract.ErrInvalidField {
			t.Fatalf("attemptID %q error code = %s", bad, code)
		}
		if _, err := wm.Create(bad); !errors.Is(err, ErrUnsafeAttemptID) {
			t.Fatalf("WorkspaceManager.Create(%q) err = %v", bad, err)
		}
	}
	if _, err := os.Stat(filepath.Join(parent, "evil")); !os.IsNotExist(err) {
		t.Fatal("path traversal created directory outside workspace root")
	}
	if sched.InUse() != 0 || sched.Quarantined() != 0 {
		t.Fatalf("rejected traversal attempts must not touch slots: InUse=%d Q=%d", sched.InUse(), sched.Quarantined())
	}
	t.Logf("rejected %d path-traversal / unsafe attempt IDs with ERR_INVALID_FIELD (0 slots touched)", len(badIDs))
}

func TestTC48FixedApprovedArgv(t *testing.T) {
	want := map[string][]string{}
	cases := []struct {
		rt    string
		phase Phase
		exp   []string
	}{
		{"python", PhaseRun, []string{"python3", "-I", "main.py"}},
		{"javascript", PhaseRun, []string{"node", "main.js"}},
		{"cpp", PhaseCompile, []string{"g++", "-std=c++17", "-O2", "main.cpp", "-o", "main"}},
		{"cpp", PhaseRun, []string{"./main"}},
		{"java", PhaseCompile, []string{"javac", "-encoding", "UTF-8", "Main.java"}},
		{"java", PhaseRun, []string{
			"java", "-XX:+UseSerialGC", "-Xmx256m", "-XX:MaxMetaspaceSize=96m",
			"-XX:-UsePerfData", "-Dfile.encoding=UTF-8", "Main",
		}},
		{"c", PhaseCompile, []string{"gcc", "-std=c17", "-O2", "main.c", "-o", "main", "-lm"}},
	}
	for _, tc := range cases {
		argv, err := BuildArgv(tc.rt, tc.phase)
		if err != nil || !reflect.DeepEqual(argv, tc.exp) {
			t.Fatalf("BuildArgv(%s,%s) = %v err=%v, want %v", tc.rt, tc.phase, argv, err, tc.exp)
		}
		key := tc.rt + ":" + string(tc.phase)
		want[key] = tc.exp
	}
	// Mutate returned slices and verify table immutability (fresh copies).
	argv, _ := BuildArgv("cpp", PhaseCompile)
	argv[0] = "learner-supplied"
	argv = append(argv, "--rm")
	again, _ := BuildArgv("cpp", PhaseCompile)
	if !reflect.DeepEqual(again, want["cpp:compile"]) {
		t.Fatalf("mutating returned argv polluted profile table: %v", again)
	}
	if _, err := BuildArgv("rust-unsafe", PhaseRun); !errors.Is(err, ErrUnknownRuntime) {
		t.Fatalf("unknown runtime error = %v", err)
	}
	t.Logf("verified %d fixed approved argv entries; 0 learner-controlled argv parameters exist in BuildArgv", len(cases))
}

func TestTC48CreateFaultImageMissing(t *testing.T) {
	root := t.TempDir()
	wm, _ := NewWorkspaceManager(root)
	sched := runner.NewScheduler(runner.SchedulerConfig{Slots: 2})
	defer sched.Close()
	ls := newLocalHelperSandbox(t, "normal")
	fault := &FaultSandbox{
		Inner: ls,
		CreateFunc: func(ctx context.Context, ws string) error {
			return errors.New("sandbox image missing")
		},
	}
	ar := NewAttemptRunner(wm, fault, sched)

	out, err := ar.RunAttempt(context.Background(), baseSpec("att-create-00001"))
	if err != nil {
		t.Fatal(err)
	}
	assertSchemaValidResult(t, out)
	if out.InfraCode() != "IMAGE_MISSING" || out.Result.Verdict != "SE" || out.Result.ReasonCode != "IMAGE_MISSING" {
		t.Fatalf("create fault outcome = %+v", out)
	}
	if !out.SlotReleased || out.SlotQuarantined || !out.CleanupConfirmed {
		t.Fatalf("create fault with clean cleanup should release slot cleanly: %+v", out)
	}
	if sched.InUse() != 0 || sched.Quarantined() != 0 || ar.CleanupUnconfirmedCount() != 0 {
		t.Fatalf("scheduler state after create fault: InUse=%d Q=%d metric=%d", sched.InUse(), sched.Quarantined(), ar.CleanupUnconfirmedCount())
	}
	if _, err := os.Stat(out.Workspace); !os.IsNotExist(err) {
		t.Fatalf("create-fault workspace not removed on real FS: %v", err)
	}
	t.Logf("create fault -> infraErrorCode=IMAGE_MISSING verdict=SE slotReleased=%v workspaceRemoved=true", out.SlotReleased)
}

func TestTC48RunTimeoutSandboxTimeout(t *testing.T) {
	root := t.TempDir()
	wm, _ := NewWorkspaceManager(root)
	sched := runner.NewScheduler(runner.SchedulerConfig{Slots: 2})
	defer sched.Close()
	// Real Go helper subprocess that hangs until killed by context deadline.
	ls := newLocalHelperSandbox(t, "hang")
	ar := NewAttemptRunner(wm, ls, sched)

	spec := baseSpec("att-timeout-0001")
	spec.WallTimeout = 500 * time.Millisecond
	out, err := ar.RunAttempt(context.Background(), spec)
	if err != nil {
		t.Fatal(err)
	}
	assertSchemaValidResult(t, out)
	if out.InfraCode() != "SANDBOX_TIMEOUT" || out.Result.Verdict != "SE" {
		t.Fatalf("run timeout outcome = %+v", out)
	}
	if !out.SlotReleased || out.SlotQuarantined || !out.CleanupConfirmed {
		t.Fatalf("timed out run with confirmed cleanup must release slot: %+v", out)
	}
	if _, err := os.Stat(out.Workspace); !os.IsNotExist(err) {
		t.Fatalf("timeout workspace still present on real FS: %v", err)
	}
	if ls.LastApprovedArgv() == nil || !reflect.DeepEqual(ls.LastApprovedArgv(), []string{"python3", "-I", "main.py"}) {
		t.Fatalf("sandbox Run did not receive fixed approved argv: %v", ls.LastApprovedArgv())
	}
	t.Logf("run timeout (real killed subprocess) -> infraErrorCode=SANDBOX_TIMEOUT verdict=SE cleanupConfirmed=true slotReleased=true")
}

func TestTC48CleanupFaultQuarantineNeverReusedAndIsolation(t *testing.T) {
	root := t.TempDir()
	wm, _ := NewWorkspaceManager(root)
	sched := runner.NewScheduler(runner.SchedulerConfig{Slots: 2})
	defer sched.Close()
	ls := newLocalHelperSandbox(t, "normal")

	var failCleanup atomic.Bool
	failCleanup.Store(true)
	var job2WorkspaceSawSentinel atomic.Bool
	job2WorkspaceSawSentinel.Store(false)

	fault := &FaultSandbox{
		Inner: ls,
		CleanupFunc: func(ctx context.Context, ws string) error {
			if failCleanup.Load() {
				return errors.New("injected cleanup failure")
			}
			return ls.Cleanup(ctx, ws)
		},
		RunFunc: func(ctx context.Context, ws string, argv []string) (RunResult, error) {
			if _, err := os.Stat(filepath.Join(ws, "sentinel.txt")); err == nil {
				job2WorkspaceSawSentinel.Store(true)
			}
			return ls.Run(ctx, ws, argv)
		},
	}
	ar := NewAttemptRunner(wm, fault, sched)

	// Job 1: runs real helper (writes sentinel.txt on real FS), cleanup fails.
	out1, err := ar.RunAttempt(context.Background(), baseSpec("att-cleanfail-01"))
	if err != nil {
		t.Fatal(err)
	}
	assertSchemaValidResult(t, out1)
	if out1.InfraCode() != "CLEANUP_FAILED" || out1.Result.Verdict != "SE" || out1.Result.ReasonCode != "CLEANUP_FAILED" {
		t.Fatalf("cleanup fault outcome = %+v", out1)
	}
	if out1.SlotReleased || !out1.SlotQuarantined || out1.CleanupConfirmed {
		t.Fatalf("cleanup failure must quarantine slot and NOT release it: %+v", out1)
	}
	if sched.Quarantined() != 1 || sched.InUse() != 0 {
		t.Fatalf("scheduler quarantine state: Q=%d InUse=%d", sched.Quarantined(), sched.InUse())
	}
	if ar.CleanupUnconfirmedCount() != 1 || ar.MetricsSnapshot()[MetricCleanupUnconfirmed] != 1 {
		t.Fatalf("metric %s = %d, want 1", MetricCleanupUnconfirmed, ar.MetricsSnapshot()[MetricCleanupUnconfirmed])
	}
	if _, err := os.Stat(filepath.Join(out1.Workspace, "sentinel.txt")); err != nil {
		t.Fatalf("expected leftover sentinel in quarantined workspace on real FS: %v", err)
	}

	// Job 2: cleanup now succeeds -> must use the OTHER (healthy) slot and see no sentinel.
	failCleanup.Store(false)
	out2, err := ar.RunAttempt(context.Background(), baseSpec("att-nextjob-0002"))
	if err != nil {
		t.Fatal(err)
	}
	assertSchemaValidResult(t, out2)
	if out2.Result.Verdict != "AC" || out2.InfraCode() != "" || !out2.SlotReleased {
		t.Fatalf("job 2 outcome unexpected: %+v", out2)
	}
	if job2WorkspaceSawSentinel.Load() {
		t.Fatal("job 2 saw job 1's sentinel file in its workspace")
	}
	if out2.Workspace == out1.Workspace {
		t.Fatal("job 2 was placed into quarantined workspace path")
	}
	if sched.Quarantined() != 1 || sched.InUse() != 0 || sched.PeakInUse() > 2 {
		t.Fatalf("scheduler state after job 2: Q=%d InUse=%d Peak=%d", sched.Quarantined(), sched.InUse(), sched.PeakInUse())
	}

	// Occupy the single remaining healthy slot; job 3 must NEVER acquire quarantined slot 0.
	healthyLease, err := sched.AcquireSlot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	shortCtx, cancelShort := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancelShort()
	_, err3 := ar.RunAttempt(shortCtx, baseSpec("att-blocked-00003"))
	if !errors.Is(err3, context.DeadlineExceeded) {
		t.Fatalf("job 3 acquired a slot while only quarantined slot remained: err=%v", err3)
	}
	healthyLease.Release()
	if sched.Quarantined() != 1 || ar.CleanupUnconfirmedCount() != 1 {
		t.Fatalf("quarantine/metric drifted: Q=%d metric=%d", sched.Quarantined(), ar.CleanupUnconfirmedCount())
	}
	t.Logf("cleanup fault -> CLEANUP_FAILED + SE, Quarantined=%d metric=%s=%d; quarantined slot never reused; job2 workspace sentinel-free",
		sched.Quarantined(), MetricCleanupUnconfirmed, ar.CleanupUnconfirmedCount())
}

func TestTC48CleanupTimeoutQuarantine(t *testing.T) {
	root := t.TempDir()
	wm, _ := NewWorkspaceManager(root)
	sched := runner.NewScheduler(runner.SchedulerConfig{Slots: 2})
	defer sched.Close()
	ls := newLocalHelperSandbox(t, "normal")
	fault := &FaultSandbox{
		Inner: ls,
		CleanupFunc: func(ctx context.Context, ws string) error {
			<-ctx.Done() // blocks until bounded cleanup context times out
			return ctx.Err()
		},
	}
	ar := NewAttemptRunner(wm, fault, sched)
	spec := baseSpec("att-cleantmo-001")
	spec.CleanupTimeout = 80 * time.Millisecond

	out, err := ar.RunAttempt(context.Background(), spec)
	if err != nil {
		t.Fatal(err)
	}
	assertSchemaValidResult(t, out)
	if out.InfraCode() != "CLEANUP_FAILED" || out.Result.Verdict != "SE" || !out.SlotQuarantined || out.SlotReleased {
		t.Fatalf("cleanup timeout outcome = %+v", out)
	}
	if sched.Quarantined() != 1 || sched.InUse() != 0 || ar.CleanupUnconfirmedCount() != 1 {
		t.Fatalf("cleanup timeout quarantine state wrong: Q=%d InUse=%d metric=%d",
			sched.Quarantined(), sched.InUse(), ar.CleanupUnconfirmedCount())
	}
	t.Logf("cleanup timeout -> CLEANUP_FAILED + SE, slot QUARANTINED, metric=1, InUse=0")
}

func TestTC48NextAttemptNeverSeesPriorSentinelEvenSameID(t *testing.T) {
	root := t.TempDir()
	wm, _ := NewWorkspaceManager(root)
	sched := runner.NewScheduler(runner.SchedulerConfig{Slots: 1})
	defer sched.Close()

	var lastReport struct {
		InitialEntries int  `json:"initialEntries"`
		PriorSentinel  bool `json:"priorSentinel"`
	}
	ls := newLocalHelperSandbox(t, "normal")
	// Wrap sandbox Run to decode helper's initial-directory report.
	sb := &FaultSandbox{
		Inner: ls,
		RunFunc: func(ctx context.Context, ws string, argv []string) (RunResult, error) {
			res, err := ls.Run(ctx, ws, argv)
			if err == nil {
				_ = json.Unmarshal([]byte(res.Stdout), &lastReport)
			}
			return res, err
		},
	}
	ar := NewAttemptRunner(wm, sb, sched)

	spec := baseSpec("att-sameid-00001")
	out1, err := ar.RunAttempt(context.Background(), spec)
	if err != nil || out1.Result.Verdict != "AC" {
		t.Fatalf("job 1 failed: %+v err=%v", out1, err)
	}

	// Simulate stale residue from a crashed previous run at the SAME path.
	wsPath, err := SafeWorkspaceDir(wm.Root, spec.AttemptID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(wsPath, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wsPath, "sentinel.txt"), []byte("stale"), 0o600); err != nil {
		t.Fatal(err)
	}

	spec.Sequence = 4
	out2, err := ar.RunAttempt(context.Background(), spec)
	if err != nil || out2.Result.Verdict != "AC" {
		t.Fatalf("job 2 failed: %+v err=%v", out2, err)
	}
	if lastReport.InitialEntries != 0 || lastReport.PriorSentinel {
		t.Fatalf("job 2 child process observed dirty workspace: %+v", lastReport)
	}
	if out2.Workspace != out1.Workspace {
		t.Fatalf("expected same per-attempt path for same attempt ID: %s vs %s", out2.Workspace, out1.Workspace)
	}
	t.Log("same-attempt-ID stale sentinel wiped before run; child process reported initialEntries=0 priorSentinel=false; slot released after cleanup")
}
