//go:build audit

package schedaudit

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"codenavi.dev/workers/go-runner/internal/recovery"
)

// Phase 51 scope labels: real OS child processes hard-killed via
// os.Process.Kill() (TerminateProcess on Windows), wall-clock measured with Go
// monotonic time. Orchestrator is FakeOrchestrator (Spring is NOT_RUN) and
// language labels are simulated workload profiles inside Go helper processes.
const (
	Phase51ScopeLabel = "local-os-process-kill-drill"
	NotRunSandbox     = "NOT_RUN_EXTERNAL_SANDBOX"
	NotRunScope       = "NOT_RUN"
)

var drillLanguages = []string{"cpp", "python", "java"}

type LanguageProfileSummary struct {
	Jobs                int     `json:"jobs"`
	P50Ms               float64 `json:"p50Ms"`
	P95Ms               float64 `json:"p95Ms"`
	RequeueMeanMs       float64 `json:"requeueMeanMs"`
	RequeueP95Ms        float64 `json:"requeueP95Ms"`
	SECount             int     `json:"seCount"`
	LearnerAC           int     `json:"learnerAC"`
	LearnerWA           int     `json:"learnerWA"`
	MissingSamples      int     `json:"missingSamples"`
	KilledFirstAttempts int     `json:"killedFirstAttempts"`
}

type KillProfileReport struct {
	Profile                        string                            `json:"profile"`
	LifecyclePoint                 string                            `json:"lifecyclePoint"`
	Repetitions                    int                               `json:"repetitions"`
	MeasuredJobs                   int                               `json:"measuredJobs"`
	LatencyMs                      StatBlock                         `json:"latencyMs"`
	BaselineLatencyMs              StatBlock                         `json:"baselineLatencyMs"`
	P50ImpactMs                    float64                           `json:"p50ImpactMs"`
	P95ImpactMs                    float64                           `json:"p95ImpactMs"`
	PairedDeltaP95Ms               float64                           `json:"pairedDeltaP95Ms"`
	RequeueMs                      StatBlock                         `json:"requeueMs"`
	RequeueMeasuredCount           int                               `json:"requeueMeasuredCount"`
	KillToDeadConfirmedMs          StatBlock                         `json:"killToDeadConfirmedMs"`
	LateOldResultsReplayed         int                               `json:"lateOldResultsReplayed"`
	LateOldResultsRejected         int                               `json:"lateOldResultsRejected"`
	GenerationBumpedCount          int                               `json:"generationBumpedCount"`
	AlreadySettledOnKillCount      int                               `json:"alreadySettledOnKillCount"`
	FirstAttemptKilledCount        int                               `json:"firstAttemptKilledCount"`
	LostCount                      int                               `json:"lostCount"`
	DoubleFinalizeCount            int                               `json:"doubleFinalizeCount"`
	DoubleScoreCount               int                               `json:"doubleScoreCount"`
	SettledCount                   int                               `json:"settledCount"`
	ScoreAwardCount                int                               `json:"scoreAwardCount"`
	LearnerVerdicts                map[string]int                    `json:"learnerVerdicts"`
	InfraErrorsSE                  int                               `json:"infraErrorsSE"`
	MissingSamples                 int                               `json:"missingSamples"`
	SlotsAllocated                 int                               `json:"slotsAllocated"`
	SlotsReturnedOrReclaimed       int                               `json:"slotsReturnedOrReclaimed"`
	SlotsQuarantined               int                               `json:"slotsQuarantined"`
	SlotsBusyAtEnd                 int                               `json:"slotsBusyAtEnd"`
	SlotsReturnedPlusQuarantinedOK bool                              `json:"slotsReturnedPlusQuarantinedOK"`
	PerJobSettleTransitionsOne     bool                              `json:"perJobSettleTransitionsOne"`
	ByLanguage                     map[string]LanguageProfileSummary `json:"byLanguage"`
	Decision                       string                            `json:"decision"`
	DecisionReason                 string                            `json:"decisionReason"`
	DecisionTriggeredByEvidence    bool                              `json:"decisionTriggeredByEvidence"`
	Passed                         bool                              `json:"passed"`
	rawLatByLang                   map[string][]float64
	rawBaseByLang                  map[string][]float64
	rawRqByLang                    map[string][]float64
}

type FaultInjectionCase struct {
	Name           string         `json:"name"`
	Passed         bool           `json:"passed"`
	Attempts       int            `json:"attempts"`
	SameAttemptID  bool           `json:"sameAttemptId"`
	SameGeneration bool           `json:"sameGeneration"`
	SameLeaseToken bool           `json:"sameLeaseToken"`
	SettledCount   int            `json:"settledCount"`
	ScoreAwards    int            `json:"scoreAwards"`
	Details        map[string]any `json:"details"`
}

type LanguageFairnessRow struct {
	Language                 string  `json:"language"`
	WorkloadModel            string  `json:"workloadModel"`
	AssignedKillJobs         int     `json:"assignedKillJobs"`
	LearnerVerdictAC         int     `json:"learnerVerdictAC"`
	LearnerVerdictWA         int     `json:"learnerVerdictWA"`
	LearnerVerdictTotal      int     `json:"learnerVerdictTotal"`
	InfraErrorsSE            int     `json:"infraErrorsSE"`
	MissingSamples           int     `json:"missingSamples"`
	MissingSampleRate        float64 `json:"missingSampleRate"`
	SERate                   float64 `json:"seRate"`
	KilledFirstAttempts      int     `json:"killedFirstAttempts"`
	FirstAttemptAccountingOK bool    `json:"firstAttemptAccountingOK"`
	BaselineP95Ms            float64 `json:"baselineP95Ms"`
	KillP95Ms                float64 `json:"killP95Ms"`
	RequeueMeanMs            float64 `json:"requeueMeanMs"`
	RequeueP95Ms             float64 `json:"requeueP95Ms"`
}

type ExceptionCase struct {
	CaseID  string `json:"caseId"`
	Cause   string `json:"cause"`
	Outcome string `json:"outcome"`
	Count   int    `json:"count"`
}

type ProfileDecision struct {
	Profile             string `json:"profile"`
	Decision            string `json:"decision"`
	Reason              string `json:"reason"`
	TriggeredByEvidence bool   `json:"triggeredByEvidence"`
}

type ProcessAccounting struct {
	Spawned           int `json:"spawned"`
	ExitedAndReaped   int `json:"exitedAndReaped"`
	StillRunningAtEnd int `json:"stillRunningAtEnd"`
	LeftoverProcesses int `json:"leftoverProcesses"`
	HardKilledByOS    int `json:"hardKilledByOS"`
}

type Phase51Report struct {
	Scope                        string                `json:"scope"`
	KillMechanism                string                `json:"killMechanism"`
	WallClockSource              string                `json:"wallClockSource"`
	LatencyMetricDefinition      string                `json:"latencyMetricDefinition"`
	OrchestratorLabel            string                `json:"orchestratorLabel"`
	WorkerTransport              string                `json:"workerTransport"`
	HTTPPort                     int                   `json:"httpPort"`
	HostOS                       string                `json:"hostOS"`
	HostArch                     string                `json:"hostArch"`
	SpringProductionCluster      string                `json:"springProductionCluster"`
	LinuxGoJudgeSandbox          string                `json:"linuxGoJudgeSandbox"`
	RealMultiLanguageSandboxes   string                `json:"realMultiLanguageSandboxes"`
	LanguagesAreWorkloadProfiles bool                  `json:"languagesAreWorkloadProfiles"`
	RepetitionsPerKillProfile    int                   `json:"repetitionsPerKillProfile"`
	BaselinesByLanguage          map[string]StatBlock  `json:"baselinesByLanguage"`
	KillProfiles                 []KillProfileReport   `json:"killProfiles"`
	FaultInjection               []FaultInjectionCase  `json:"faultInjection"`
	ByLanguage                   []LanguageFairnessRow `json:"byLanguage"`
	Exceptions                   []ExceptionCase       `json:"exceptions"`
	ProfileDecisions             []ProfileDecision     `json:"profileDecisions"`
	DecisionSelfChecks           map[string]bool       `json:"decisionSelfChecks"`
	LostJobs                     int                   `json:"lostJobs"`
	DuplicateSettles             int                   `json:"duplicateSettles"`
	DoubleScoreAwards            int                   `json:"doubleScoreAwards"`
	MissingSamples               int                   `json:"missingSamples"`
	InfraErrorsSE                int                   `json:"infraErrorsSE"`
	LearnerVerdictTotal          int                   `json:"learnerVerdictTotal"`
	SlotsAllocated               int                   `json:"slotsAllocated"`
	SlotsReturnedOrReclaimed     int                   `json:"slotsReturnedOrReclaimed"`
	SlotsQuarantined             int                   `json:"slotsQuarantined"`
	SlotsBusyAtEnd               int                   `json:"slotsBusyAtEnd"`
	AllSlotsAccounted            bool                  `json:"allSlotsAccounted"`
	AllP95ProfilesHave30Plus     bool                  `json:"allP95ProfilesHave30Plus"`
	ProcessAccounting            ProcessAccounting     `json:"processAccounting"`
}

type ProfileDecisionInput struct {
	LostCount        int
	DoubleFinalize   int
	MissingSamples   int
	SlotsQuarantined int
	InfraErrorsSE    int
	P95ImpactMs      float64
	MaxP95ImpactMs   float64
	MaxSERate        float64
}

func evaluateProfileDecision(in ProfileDecisionInput) (string, string, bool) {
	if in.LostCount > 0 || in.DoubleFinalize > 0 || in.MissingSamples > 0 {
		return "stop_profile", fmt.Sprintf("fatal invariants breached: lost=%d doubleFinalize=%d missingSamples=%d", in.LostCount, in.DoubleFinalize, in.MissingSamples), true
	}
	if in.SlotsQuarantined > 0 {
		return "quarantine_slots_and_stop_profile_on_host", fmt.Sprintf("unconfirmed cleanup quarantined %d slot(s); quarantine slots permanently and stop profile on host until cleanup verified", in.SlotsQuarantined), true
	}
	if in.MaxSERate >= 0 && in.InfraErrorsSE > 0 {
		return "stop_profile_pending_infra_fix", fmt.Sprintf("infrastructure SE count %d exceeds max SE budget (rate ceiling %.3f)", in.InfraErrorsSE, in.MaxSERate), true
	}
	maxImpact := in.MaxP95ImpactMs
	if maxImpact <= 0 {
		maxImpact = 200
	}
	if in.P95ImpactMs > maxImpact {
		return "throttle_or_stop_profile", fmt.Sprintf("measured p95 latency impact %.2fms exceeds budget %.2fms", in.P95ImpactMs, maxImpact), true
	}
	return "keep", fmt.Sprintf("lost=0, doubleFinalize=0, missing=0, quarantined=0, SE=0, p95Impact %.2fms within %.2fms budget", in.P95ImpactMs, maxImpact), false
}

type faultPlan struct {
	mode     string
	mu       sync.Mutex
	reqs     []ResultPostBody
	arrived  chan struct{}
	abortCh  chan struct{}
	doneCh   chan struct{}
	doneOnce sync.Once
}

func newFaultPlan(mode string) *faultPlan {
	return &faultPlan{
		mode:    mode,
		arrived: make(chan struct{}, 4),
		abortCh: make(chan struct{}),
		doneCh:  make(chan struct{}),
	}
}

func (p *faultPlan) snapshotReqs() []ResultPostBody {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]ResultPostBody(nil), p.reqs...)
}

type childProc struct {
	cmd      *exec.Cmd
	stdin    io.WriteCloser
	events   chan WorkerEvent
	backlog  []WorkerEvent
	workerID string
	workRoot string
	waited   bool
	waitErr  error
	sendMu   sync.Mutex
}

type osDrillEnv struct {
	rootDir       string
	workerBinPath string
	baseURL       string
	ln            net.Listener
	server        *http.Server

	orchMu sync.Mutex
	orch   *recovery.FakeOrchestrator

	faultMu sync.Mutex
	plans   map[string]*faultPlan

	trackMu      sync.Mutex
	settleNanos  map[string]int64
	workerWallMs map[string]int64
	procs        []*childProc
	spawnCounter int
	killedCount  int

	workerB    *childProc
	workerBase *childProc

	pool             *recovery.SlotPool
	slotsAllocated   int
	slotsReturned    int
	slotsQuarantined int
}

func (e *osDrillEnv) setOrch(o *recovery.FakeOrchestrator) {
	e.orchMu.Lock()
	e.orch = o
	e.orchMu.Unlock()
}

func (e *osDrillEnv) getOrch() *recovery.FakeOrchestrator {
	e.orchMu.Lock()
	defer e.orchMu.Unlock()
	return e.orch
}

func (e *osDrillEnv) setPlan(jobID string, p *faultPlan) {
	e.faultMu.Lock()
	if e.plans == nil {
		e.plans = map[string]*faultPlan{}
	}
	e.plans[jobID] = p
	e.faultMu.Unlock()
}

func (e *osDrillEnv) getPlan(jobID string) *faultPlan {
	e.faultMu.Lock()
	defer e.faultMu.Unlock()
	return e.plans[jobID]
}

func (e *osDrillEnv) resetPlans() {
	e.faultMu.Lock()
	e.plans = map[string]*faultPlan{}
	e.faultMu.Unlock()
}

func (e *osDrillEnv) allocSlot(workerID string) (int, error) {
	idx, ok := e.pool.Acquire(workerID)
	if !ok {
		return -1, fmt.Errorf("SlotPool.Acquire failed for %s", workerID)
	}
	e.slotsAllocated++
	return idx, nil
}

func (e *osDrillEnv) releaseSlot(idx int) error {
	if !e.pool.Release(idx) {
		return fmt.Errorf("SlotPool.Release(%d) returned false (already released or quarantined)", idx)
	}
	e.slotsReturned++
	return nil
}

func (e *osDrillEnv) recordSettle(jobID string) {
	e.trackMu.Lock()
	if _, ok := e.settleNanos[jobID]; !ok {
		e.settleNanos[jobID] = time.Now().UnixNano()
	}
	e.trackMu.Unlock()
}

func (e *osDrillEnv) firstSettleNano(jobID string) int64 {
	e.trackMu.Lock()
	defer e.trackMu.Unlock()
	return e.settleNanos[jobID]
}

func (e *osDrillEnv) recordWorkerWall(jobID string, wallMs int64) {
	e.trackMu.Lock()
	e.workerWallMs[jobID] = wallMs
	e.trackMu.Unlock()
}

func (e *osDrillEnv) getWorkerWall(jobID string) int64 {
	e.trackMu.Lock()
	defer e.trackMu.Unlock()
	return e.workerWallMs[jobID]
}

func (e *osDrillEnv) handleResultHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}
	var body ResultPostBody
	if err := json.Unmarshal(raw, &body); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	orch := e.getOrch()
	plan := e.getPlan(body.JobID)
	reqIdx := 0
	if plan != nil {
		plan.mu.Lock()
		plan.reqs = append(plan.reqs, body)
		reqIdx = len(plan.reqs) - 1
		plan.mu.Unlock()
	}
	e.recordWorkerWall(body.JobID, body.WorkerWallUnixMs)

	writeReply := func(acc bool, code string) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(schedauditReply(acc, code))
	}
	commit := func() (bool, string) {
		acc, code := orch.SubmitResult(body.WorkerID, body.JobID, body.Generation, body.AttemptID, body.LeaseToken, body.Result)
		if acc && code == recovery.CodeSettled {
			e.recordSettle(body.JobID)
		}
		return acc, code
	}
	dropConn := func() {
		hj, ok := w.(http.Hijacker)
		if !ok {
			return
		}
		conn, _, err := hj.Hijack()
		if err == nil {
			_ = conn.Close()
		}
	}

	if plan != nil && reqIdx == 0 {
		switch plan.mode {
		case "drop_before_commit_once":
			dropConn()
			return
		case "drop_ack_after_commit_once":
			_, _ = commit()
			dropConn()
			return
		case "hold_before_commit":
			select {
			case plan.arrived <- struct{}{}:
			default:
			}
			select {
			case <-plan.abortCh:
			case <-time.After(5 * time.Second):
			}
			plan.doneOnce.Do(func() { close(plan.doneCh) })
			dropConn()
			return
		case "hold_ack_after_commit":
			_, _ = commit()
			select {
			case plan.arrived <- struct{}{}:
			default:
			}
			select {
			case <-plan.abortCh:
			case <-time.After(5 * time.Second):
			}
			plan.doneOnce.Do(func() { close(plan.doneCh) })
			dropConn()
			return
		}
	}
	acc, code := commit()
	writeReply(acc, code)
}

func schedauditReply(acc bool, code string) ResultPostReply {
	return ResultPostReply{Accepted: acc, Code: code}
}

func postResultHTTP(baseURL string, body ResultPostBody) (ResultPostReply, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return ResultPostReply{}, err
	}
	client := &http.Client{Timeout: 6 * time.Second}
	resp, err := client.Post(baseURL+"/result", "application/json", bytes.NewReader(raw))
	if err != nil {
		return ResultPostReply{}, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return ResultPostReply{}, err
	}
	var out ResultPostReply
	if err := json.Unmarshal(data, &out); err != nil {
		return ResultPostReply{}, err
	}
	return out, nil
}

func (e *osDrillEnv) spawnWorker(workerID string, extraEnv ...string) (*childProc, error) {
	e.spawnCounter++
	workRoot := filepath.Join(e.rootDir, fmt.Sprintf("wroot-%04d-%s", e.spawnCounter, workerID))
	if err := os.MkdirAll(workRoot, 0o700); err != nil {
		return nil, err
	}
	cmd := exec.Command(e.workerBinPath)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	cmd.Stderr = io.Discard
	cmd.Env = append(os.Environ(),
		"CN_WORKER_ID="+workerID,
		"CN_COORD_URL="+e.baseURL,
		"CN_WORK_ROOT="+workRoot,
		"CN_LOCAL_SLOTS=2",
	)
	cmd.Env = append(cmd.Env, extraEnv...)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	p := &childProc{
		cmd: cmd, stdin: stdin, events: make(chan WorkerEvent, 512),
		workerID: workerID, workRoot: workRoot,
	}
	go func() {
		dec := json.NewDecoder(stdout)
		for {
			var ev WorkerEvent
			if err := dec.Decode(&ev); err != nil {
				close(p.events)
				return
			}
			p.events <- ev
		}
	}()
	e.trackMu.Lock()
	e.procs = append(e.procs, p)
	e.trackMu.Unlock()

	if _, err := p.waitEvent(func(ev WorkerEvent) bool { return ev.Type == "hello" }, 5*time.Second); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		p.waited = true
		return nil, fmt.Errorf("spawn worker %s hello: %w", workerID, err)
	}
	return p, nil
}

func (p *childProc) send(msg AssignMessage) error {
	p.sendMu.Lock()
	defer p.sendMu.Unlock()
	return json.NewEncoder(p.stdin).Encode(msg)
}

func (p *childProc) closeStdin() {
	p.sendMu.Lock()
	defer p.sendMu.Unlock()
	_ = p.stdin.Close()
}

func (p *childProc) waitEvent(match func(ev WorkerEvent) bool, timeout time.Duration) (WorkerEvent, error) {
	for i, ev := range p.backlog {
		if match(ev) {
			p.backlog = append(p.backlog[:i], p.backlog[i+1:]...)
			return ev, nil
		}
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for {
		select {
		case ev, ok := <-p.events:
			if !ok {
				return WorkerEvent{}, fmt.Errorf("worker %s stdout closed while waiting for event", p.workerID)
			}
			if match(ev) {
				return ev, nil
			}
			p.backlog = append(p.backlog, ev)
		case <-timer.C:
			return WorkerEvent{}, fmt.Errorf("timeout %s waiting for worker %s event", timeout, p.workerID)
		}
	}
}

// killHard performs real os.Process.Kill() (TerminateProcess on Windows, SIGKILL
// on Unix) and verifies OS process death via cmd.Wait() + ProcessState
// termination check + !Success() + second Kill.
func (p *childProc) killHard() (deadConfirmMs float64, err error) {
	if p.waited {
		return 0, fmt.Errorf("worker %s already exited before kill", p.workerID)
	}
	t0 := time.Now()
	if err := p.cmd.Process.Kill(); err != nil {
		return 0, fmt.Errorf("os.Process.Kill on %s failed: %w", p.workerID, err)
	}
	p.waitErr = p.cmd.Wait()
	p.waited = true
	ps := p.cmd.ProcessState
	if ps == nil || (!ps.Exited() && ps.ExitCode() != -1) || ps.Success() {
		return 0, fmt.Errorf("worker %s ProcessState not terminated after Wait (state=%v)", p.workerID, ps)
	}
	if secondErr := p.cmd.Process.Kill(); secondErr == nil {
		return 0, fmt.Errorf("second Kill on %s unexpectedly succeeded after exit", p.workerID)
	}
	_ = os.RemoveAll(p.workRoot)
	return math.Round(float64(time.Since(t0).Nanoseconds())/1e3) / 1e3, nil
}

func (p *childProc) waitCleanExit(timeout time.Duration) error {
	if p.waited {
		return p.waitErr
	}
	p.closeStdin()
	ch := make(chan error, 1)
	go func() { ch <- p.cmd.Wait() }()
	select {
	case err := <-ch:
		p.waitErr = err
		p.waited = true
		if err != nil {
			return fmt.Errorf("worker %s clean exit err: %w", p.workerID, err)
		}
		if p.cmd.ProcessState.ExitCode() != 0 {
			return fmt.Errorf("worker %s exit code %d != 0", p.workerID, p.cmd.ProcessState.ExitCode())
		}
		return nil
	case <-time.After(timeout):
		_ = p.cmd.Process.Kill()
		<-ch
		p.waited = true
		return fmt.Errorf("worker %s did not exit within %s after stdin close", p.workerID, timeout)
	}
}

func (p *childProc) closeGracefully() {
	if p.waited {
		return
	}
	_ = p.send(AssignMessage{Type: "quit"})
	p.closeStdin()
	ch := make(chan error, 1)
	go func() { ch <- p.cmd.Wait() }()
	select {
	case <-ch:
		p.waited = true
	case <-time.After(3 * time.Second):
		_ = p.cmd.Process.Kill()
		<-ch
		p.waited = true
	}
	_ = os.RemoveAll(p.workRoot)
}

func langWorkMs(lang string, i int) int64 {
	base := int64(16)
	switch lang {
	case "cpp":
		base = 12
	case "python":
		base = 16
	case "java":
		base = 20
	}
	return base + int64(i%4)*2
}

func langVerdictReason(langIdx, langRep int) (string, string) {
	if langRep%5 == 2 {
		return "WA", "WRONG_ANSWER"
	}
	return "AC", "ALL_TESTS_MATCH"
}

func (e *osDrillEnv) runJobOnWorker(worker *childProc, claim *recovery.Claim, msg AssignMessage, pool *recovery.SlotPool, ledger *slotLedger) error {
	slotIdx, ok := pool.Acquire(worker.workerID)
	if !ok {
		return errors.New("pool acquire for worker failed")
	}
	msg.Type = "assign"
	msg.Claim = *claim
	msg.MaxRetries = 3
	if msg.Behavior == "" {
		msg.Behavior = BehaviorNormal
	}
	if err := worker.send(msg); err != nil {
		return err
	}
	sentEv, err := worker.waitEvent(func(ev WorkerEvent) bool { return ev.Type == "result_sent" && ev.JobID == claim.JobID }, 8*time.Second)
	if err != nil {
		return err
	}
	if !sentEv.Accepted {
		return fmt.Errorf("worker %s result rejected: code=%s", worker.workerID, sentEv.Code)
	}
	cleanEv, err := worker.waitEvent(func(ev WorkerEvent) bool { return ev.Type == "cleaned" && ev.JobID == claim.JobID }, 8*time.Second)
	if err != nil {
		return err
	}
	if cleanEv.LocalBusy != 0 {
		return fmt.Errorf("localBusy after clean = %d, want 0", cleanEv.LocalBusy)
	}
	if !pool.Release(slotIdx) {
		return errors.New("pool.Release failed after confirmed cleanup")
	}
	ledger.Allocated++
	ledger.Returned++
	return nil
}

type slotLedger struct {
	Allocated   int
	Returned    int
	Quarantined int
}

type trialOutcome struct {
	lang            string
	jobID           string
	completionMs    float64
	baselineMs      float64
	requeueMs       float64
	requeueMeasured bool
	killDeadMs      float64
	verdict         string
	se              bool
	killedFirst     bool
}

func (e *osDrillEnv) runKillTrial(profile string, i int, lang string, workMs int64, verdict, reason string, pool *recovery.SlotPool, ledger *slotLedger) (trialOutcome, error) {
	out := trialOutcome{lang: lang}
	orch := e.getOrch()
	tEnqueue := time.Now().UnixNano()
	jobID := orch.EnqueueJob(lang)
	out.jobID = jobID
	workerAID := fmt.Sprintf("wA-%d-%d", e.spawnCounter+1, i)

	// 1) Claim lease on coordinator stand-in and acquire local slot BEFORE spawn/run.
	claimA, err := orch.Claim(workerAID, profile)
	if err != nil || claimA == nil || claimA.JobID != jobID {
		return out, fmt.Errorf("initial claim A failed: err=%v", err)
	}
	slotIdxA, ok := pool.Acquire(workerAID)
	if !ok {
		return out, errors.New("local slot acquire for A failed")
	}
	ledger.Allocated++

	behavior := BehaviorNormal
	cleanupDelayMs := int64(0)
	switch profile {
	case "kill_running_after_claim":
		behavior = BehaviorBlockRunning
	case "kill_before_result_send":
		behavior = BehaviorPauseBeforeSend
	case "kill_after_result_sent_before_cleanup_ack":
		cleanupDelayMs = 200
	case "cleanup_hang_quarantine":
		if i%2 == 0 {
			behavior = BehaviorHangCleanupBeforeResult
		} else {
			cleanupDelayMs = 400
		}
	}

	// Install server-side fault plan BEFORE child can POST.
	var plan *faultPlan
	if profile == "kill_during_result_send" {
		holdMode := "hold_before_commit"
		if i%2 == 1 {
			holdMode = "hold_ack_after_commit"
		}
		plan = newFaultPlan(holdMode)
		e.setPlan(jobID, plan)
	}

	pA, err := e.spawnWorker(workerAID)
	if err != nil {
		return out, err
	}
	msgA := AssignMessage{
		Type: "assign", Claim: *claimA, WorkMs: workMs, Verdict: verdict, ReasonCode: reason,
		Behavior: behavior, CleanupDelayMs: cleanupDelayMs, CleanupDeadlineMs: 80, MaxRetries: 3,
	}
	if err := pA.send(msgA); err != nil {
		return out, err
	}

	out.killedFirst = false
	killed := false
	lateReplayDone := false

	switch profile {
	case "kill_running_after_claim", "kill_before_result_send":
		point := "running"
		if profile == "kill_before_result_send" {
			point = "before_send"
			if _, err := pA.waitEvent(func(ev WorkerEvent) bool { return ev.Type == "result_computed" && ev.JobID == jobID }, 8*time.Second); err != nil {
				return out, err
			}
		}
		rkEv, err := pA.waitEvent(func(ev WorkerEvent) bool { return ev.Type == "ready_to_kill" && ev.JobID == jobID && ev.Point == point }, 8*time.Second)
		if err != nil {
			return out, err
		}
		if rkEv.LocalBusy < 1 {
			return out, errors.New("child local slot not held at kill barrier")
		}
		tKill := time.Now()
		deadMs, err := pA.killHard()
		if err != nil {
			return out, err
		}
		e.killedCount++
		killed = true
		out.killDeadMs = deadMs
		if nRec := pool.ReclaimDeadWorkerSlots(workerAID, func(string) bool { return false }); nRec != 1 {
			return out, fmt.Errorf("reclaim dead slots got %d want 1", nRec)
		}
		ledger.Returned++
		if !orch.ReleaseClaimToQueue(workerAID, jobID, claimA.Generation, claimA.LeaseToken) {
			return out, errors.New("ReleaseClaimToQueue false after kill")
		}
		claimB, err := orch.Claim(e.workerB.workerID, profile)
		claimBAt := time.Now()
		if err != nil || claimB == nil || claimB.JobID != jobID {
			return out, fmt.Errorf("claim B after kill failed: err=%v", err)
		}
		out.requeueMs = math.Round(float64(claimBAt.Sub(tKill).Nanoseconds())/1e4) / 100
		out.requeueMeasured = true
		if claimB.Generation != claimA.Generation+1 || claimB.AttemptID == claimA.AttemptID {
			return out, errors.New("generation or attemptID not bumped on re-claim")
		}
		if err := e.runJobOnWorker(e.workerB, claimB, AssignMessage{WorkMs: workMs, Verdict: verdict, ReasonCode: reason}, pool, ledger); err != nil {
			return out, err
		}

	case "kill_during_result_send":
		select {
		case <-plan.arrived:
		case <-time.After(8 * time.Second):
			return out, errors.New("timed out waiting for server handler hold signal")
		}
		tKill := time.Now()
		deadMs, err := pA.killHard()
		if err != nil {
			return out, err
		}
		e.killedCount++
		killed = true
		close(plan.abortCh)
		<-plan.doneCh
		out.killDeadMs = deadMs
		if nRec := pool.ReclaimDeadWorkerSlots(workerAID, func(string) bool { return false }); nRec != 1 {
			return out, fmt.Errorf("during_send reclaim got %d want 1", nRec)
		}
		ledger.Returned++
		view, _ := orch.Job(jobID)
		if plan.mode == "hold_ack_after_commit" {
			if view.State != recovery.StateSettled || view.SettledBy != workerAID {
				return out, errors.New("post-commit kill must already be settled by A")
			}
		} else {
			if view.State == recovery.StateSettled {
				return out, errors.New("pre-commit kill must not be settled yet")
			}
			if !orch.ReleaseClaimToQueue(workerAID, jobID, claimA.Generation, claimA.LeaseToken) {
				return out, errors.New("ReleaseClaimToQueue false after pre-commit POST kill")
			}
			claimB, err := orch.Claim(e.workerB.workerID, profile)
			claimBAt := time.Now()
			if err != nil || claimB == nil || claimB.JobID != jobID {
				return out, fmt.Errorf("claim B after pre-commit POST kill failed: err=%v", err)
			}
			out.requeueMs = math.Round(float64(claimBAt.Sub(tKill).Nanoseconds())/1e4) / 100
			out.requeueMeasured = true
			if err := e.runJobOnWorker(e.workerB, claimB, AssignMessage{WorkMs: workMs, Verdict: verdict, ReasonCode: reason}, pool, ledger); err != nil {
				return out, err
			}
		}
		// Late replay: use pre-commit result envelope if child computed it? For POST kill
		// plan.reqs[0].Result is the exact envelope sent by A before kill!
		reqs := plan.snapshotReqs()
		if len(reqs) < 1 {
			return out, errors.New("expected >=1 result POST request in fault plan")
		}
		lb := reqs[0]
		lb.WorkerID = workerAID
		lb.Result = recovery.ResultForClaim(claimA, "WA", "WRONG_ANSWER", nil, 777.5)
		reply, err := e.replayLate(jobID, lb)
		if err != nil {
			return out, err
		}
		if reply != "rejected" {
			return out, fmt.Errorf("late replay after during_send expected rejected, got %s", reply)
		}
		lateReplayDone = true

	case "kill_after_result_sent_before_cleanup_ack":
		if _, err := pA.waitEvent(func(ev WorkerEvent) bool { return ev.Type == "cleanup_started" && ev.JobID == jobID }, 8*time.Second); err != nil {
			return out, err
		}
		deadMs4, err := pA.killHard()
		if err != nil {
			return out, err
		}
		out.killDeadMs = deadMs4
		e.killedCount++
		killed = true
		if nRec := pool.ReclaimDeadWorkerSlots(workerAID, func(string) bool { return false }); nRec != 1 {
			return out, fmt.Errorf("point iii reclaim got %d want 1", nRec)
		}
		ledger.Returned++
		view, _ := orch.Job(jobID)
		if view.State != recovery.StateSettled || view.SettleTransitions != 1 {
			return out, errors.New("point iii job must be settled once before cleanup ack")
		}

	case "cleanup_hang_quarantine":
		if behavior == BehaviorHangCleanupBeforeResult {
			if _, err := pA.waitEvent(func(ev WorkerEvent) bool { return ev.Type == "cleanup_timeout" && ev.JobID == jobID }, 8*time.Second); err != nil {
				return out, err
			}
			if !pool.Quarantine(slotIdxA) {
				return out, errors.New("Quarantine(slotIdxA) returned false")
			}
			ledger.Quarantined++
			sentEv, err := pA.waitEvent(func(ev WorkerEvent) bool { return ev.Type == "result_sent" && ev.JobID == jobID }, 8*time.Second)
			if err != nil {
				return out, err
			}
			if !sentEv.Accepted || sentEv.Result == nil || sentEv.Result.Verdict != "SE" || sentEv.Result.InfraErrorCode == nil || *sentEv.Result.InfraErrorCode != "CLEANUP_FAILED" {
				return out, errors.New("cleanup timeout must emit SE CLEANUP_FAILED")
			}
			if err := pA.waitCleanExit(5 * time.Second); err != nil {
				return out, err
			}
			_ = os.RemoveAll(pA.workRoot)
			if pool.Release(slotIdxA) {
				return out, errors.New("quarantined slot must never be released")
			}
		} else {
			if _, err := pA.waitEvent(func(ev WorkerEvent) bool { return ev.Type == "cleanup_started" && ev.JobID == jobID }, 8*time.Second); err != nil {
				return out, err
			}
			// Real wall-clock cleanup deadline 80ms elapses before child's 400ms scrub.
			time.Sleep(80 * time.Millisecond)
			if pool.Quarantine(slotIdxA) {
				ledger.Quarantined++
			} else {
				// Child finished cleanup within 80ms on an overloaded host? Require quarantine.
				return out, errors.New("expected cleanup still running at 80ms deadline")
			}
			if _, err := pA.killHard(); err != nil {
				return out, err
			}
			e.killedCount++
			killed = true
			if nRec := pool.ReclaimDeadWorkerSlots(workerAID, func(string) bool { return false }); nRec != 0 {
				return out, fmt.Errorf("reaper must not un-quarantine quarantined slot (reclaimed %d)", nRec)
			}
			if pool.Release(slotIdxA) {
				return out, errors.New("quarantined slot released after kill")
			}
		}
	}

	out.killedFirst = killed
	settleNano := e.firstSettleNano(jobID)
	if settleNano == 0 {
		return out, errors.New("job never recorded server settlement time")
	}
	out.completionMs = math.Round(float64(settleNano-tEnqueue)/1e3) / 1e3
	v, isSE := settledOutcomeFromOrch(orch, jobID)
	out.verdict = v
	out.se = isSE

	if !lateReplayDone {
		lb := ResultPostBody{
			WorkerID: workerAID, JobID: jobID, Generation: claimA.Generation,
			AttemptID: claimA.AttemptID, LeaseToken: claimA.LeaseToken,
			WorkerWallUnixMs: time.Now().UnixMilli(),
			Result:           recovery.ResultForClaim(claimA, "WA", "WRONG_ANSWER", nil, 777.5),
		}
		rep, err := e.replayLate(jobID, lb)
		if err != nil {
			return out, err
		}
		if rep != "rejected" {
			return out, fmt.Errorf("late old result expected rejected, got %s (profile %s)", rep, profile)
		}
	}
	return out, nil
}
