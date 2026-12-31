package tc47probe

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/runner"
	"codenavi.dev/workers/go-runner/internal/springclient"
)

// AuthReport holds live worker-token rejection measurements.
type AuthReport struct {
	MissingTokenStatus          int    `json:"missingTokenStatus"`
	WrongTokenStatus            int    `json:"wrongTokenStatus"`
	ErrorCode                   string `json:"errorCode"`
	ClientHeartbeatUnauthorized bool   `json:"clientHeartbeatUnauthorized"`
	ClientClaimUnauthorized     bool   `json:"clientClaimUnauthorized"`
	LoopRunUnauthorized         bool   `json:"loopRunUnauthorized"`
	UnauthorizedLoopExecuted    bool   `json:"unauthorizedLoopExecuted"`
}

// QueueProtocolReport holds live heartbeat/claim/renew/result measurements.
type QueueProtocolReport struct {
	HeartbeatOK         bool   `json:"heartbeatOK"`
	HeartbeatFreeSlots  int    `json:"heartbeatFreeSlots"`
	HeartbeatTotalSlots int    `json:"heartbeatTotalSlots"`
	EmptyClaimStatus    int    `json:"emptyClaimStatus"`
	RenewLeaseOK        bool   `json:"renewLeaseOK"`
	ResultAccepted      bool   `json:"resultAccepted"`
	ReplayStaleRejected bool   `json:"replayStaleRejected"`
	ReplayCode          string `json:"replayCode"`
	RecordLifecycle     string `json:"recordLifecycle"`
	RecordVerdict       string `json:"recordVerdict"`
	CompletedTaskStatus string `json:"completedTaskStatus"`
}

// SlotGatingReport holds live WorkerLoop slot-gating measurements.
type SlotGatingReport struct {
	TotalSlots                  int  `json:"totalSlots"`
	PeakInUse                   int  `json:"peakInUse"`
	PeakNeverExceededTotal      bool `json:"peakNeverExceededTotal"`
	BusyLeasedCount             int  `json:"busyLeasedCount"`
	BusyPendingCount            int  `json:"busyPendingCount"`
	BusyAttemptRows             int  `json:"busyAttemptRows"`
	FreeSlotsWhileBusy          int  `json:"freeSlotsWhileBusy"`
	ClaimsWhileBusy             int  `json:"claimsWhileBusy"`
	SecondTaskClaimedWhileBusy  bool `json:"secondTaskClaimedWhileBusy"`
	StableWhileBusy             bool `json:"stableWhileBusy"`
	TasksCompleted              int  `json:"tasksCompleted"`
	CompletedAttempts           int  `json:"completedAttempts"`
	MaxAttemptsPerTask          int  `json:"maxAttemptsPerTask"`
	FinalFreeSlots              int  `json:"finalFreeSlots"`
	FinalHeartbeatFreeSlots     int  `json:"finalHeartbeatFreeSlots"`
	SlotFreedAfterCleanup       bool `json:"slotFreedAfterCleanup"`
	FirstClaimedTaskMatchesFIFO bool `json:"firstClaimedTaskMatchesFIFO"`
}

// PriorityReport holds live queue ordering and max-priority measurements.
type PriorityReport struct {
	ClaimedPriorityOrder        []int `json:"claimedPriorityOrder"`
	ClaimedOrderMatchesExpected bool  `json:"claimedOrderMatchesExpected"`
	FifoWithinPriority          bool  `json:"fifoWithinPriority"`
	MaxPriorityClaimedCount     int   `json:"maxPriorityClaimedCount"`
	MaxPriorityBlockedPending   int   `json:"maxPriorityBlockedPending"`
	MaxPriorityOnlyPriority1    bool  `json:"maxPriorityOnlyPriority1"`
}

// ConcurrencyReport holds live concurrent claim measurements.
type ConcurrencyReport struct {
	Workers            int `json:"workers"`
	SeededTasks        int `json:"seededTasks"`
	TotalClaims        int `json:"totalClaims"`
	UniqueClaims       int `json:"uniqueClaims"`
	DuplicateClaims    int `json:"duplicateClaims"`
	MaxAttemptsPerTask int `json:"maxAttemptsPerTask"`
	CompletedTasks     int `json:"completedTasks"`
	ResultsAccepted    int `json:"resultsAccepted"`
}

// LeaseExpiryReport holds live silent-worker lease expiry measurements.
type LeaseExpiryReport struct {
	ExpireRenewReturnsLeaseExpired   bool     `json:"expireRenewReturnsLeaseExpired"`
	ExpireResultReturnsStaleRejected bool     `json:"expireResultReturnsStaleRejected"`
	TaskStillLeased                  bool     `json:"taskStillLeased"`
	AutoRequeue                      bool     `json:"autoRequeue"`
	ClaimAfterExpiryEmpty            bool     `json:"claimAfterExpiryEmpty"`
	OpenAttemptCount                 int      `json:"openAttemptCount"`
	RejectedCodes                    []string `json:"rejectedCodes"`
}

// MemoryBudgetReport holds live slot + probe-level host RAM budget gating.
type MemoryBudgetReport struct {
	Scope                       string `json:"scope"`
	SlotLimit                   int    `json:"slotLimit"`
	HostMemoryLimitBytes        int64  `json:"hostMemoryLimitBytes"`
	TaskReservationBytes        int64  `json:"taskReservationBytes"`
	PeakReservedBytes           int64  `json:"peakReservedBytes"`
	PeakReservedWithinLimit     bool   `json:"peakReservedWithinLimit"`
	LeasedWhileMemoryFull       int    `json:"leasedWhileMemoryFull"`
	PendingWhileMemoryFull      int    `json:"pendingWhileMemoryFull"`
	ClaimsWhileMemoryBudgetFull int    `json:"claimsWhileMemoryBudgetFull"`
	BudgetRejections            int    `json:"budgetRejections"`
	StableWhileBlocked          bool   `json:"stableWhileBlocked"`
	TasksCompleted              int    `json:"tasksCompleted"`
	MaxAttemptsPerTask          int    `json:"maxAttemptsPerTask"`
	FinalUsedBytes              int64  `json:"finalUsedBytes"`
	FinalSlotsInUse             int    `json:"finalSlotsInUse"`
	FinalFreeSlots              int    `json:"finalFreeSlots"`
	ReleaseExactlyOnce          bool   `json:"releaseExactlyOnce"`
}

// LiveReport is the raw JSON artifact written by the Go probe.
type LiveReport struct {
	Auth          AuthReport          `json:"auth"`
	QueueProtocol QueueProtocolReport `json:"queueProtocol"`
	SlotGating    SlotGatingReport    `json:"slotGating"`
	Priority      PriorityReport      `json:"priority"`
	Concurrency   ConcurrencyReport   `json:"concurrency"`
	LeaseExpiry   LeaseExpiryReport   `json:"leaseExpiry"`
	MemoryBudget  MemoryBudgetReport  `json:"memoryBudget"`
	Policy        PolicyReport        `json:"policy"`
}

func TestPolicyMeasurements(t *testing.T) {
	rep, err := MeasurePolicy()
	if err != nil {
		t.Fatalf("MeasurePolicy failed: %v", err)
	}
	b := rep.Budget
	if !b.TwoTaskAdmissionBlocked || !b.UsedReturnedToZero || !b.DoubleReleaseIgnored || !b.UsedNeverExceededLimit {
		t.Fatalf("budget policy invariants failed: %+v", b)
	}
	if b.HostMemoryLimitBytes != HostMemoryLimitBytes || b.TaskReservationBytes != TaskReservationBytes {
		t.Fatalf("budget config mismatch: %+v", b)
	}
	if b.PeakReservedBytes != HostMemoryLimitBytes {
		t.Fatalf("expected peak reserved bytes %d, got %d", HostMemoryLimitBytes, b.PeakReservedBytes)
	}
	if b.ReservationsAccepted != 3 || b.ReservationsRejected != 2 {
		t.Fatalf("unexpected reservation counts: accepted=%d rejected=%d", b.ReservationsAccepted, b.ReservationsRejected)
	}

	s := rep.Scheduler
	if !s.WithinBudgetWeightAccepted || !s.OverBudgetWeightRejected || !s.DeadlineJobExpired ||
		!s.DeadlineErrIsDeadlineExceeded || !s.SlotReleasedAfterDeadline || !s.NextJobAfterDeadlineCompleted ||
		s.InUseAtEnd != 0 {
		t.Fatalf("scheduler policy invariants failed: %+v", s)
	}

	c := rep.Cleanup
	if !c.CleanCleanupConfirmed || !c.CleanSlotReleased || c.CleanSlotQuarantined || c.CleanSlotReleasedEvents != 1 ||
		!c.CleanWorkspaceRemoved || c.HangCleanupConfirmed || c.HangSlotReleased || !c.HangSlotQuarantined ||
		c.HangSlotReleasedEvents != 0 || c.HangQuarantinedEvents < 1 || c.QuarantinedSlots != 1 ||
		!c.SlotReusedAfterQuarantine || !c.SlotReleasedExactlyOnce {
		t.Fatalf("cleanup policy invariants failed: %+v", c)
	}
}

func TestHostBudgetConcurrentSafety(t *testing.T) {
	b := NewHostBudget(HostMemoryLimitBytes)
	var accepted atomic.Int64
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			taskID := fmt.Sprintf("concurrent-%d", id)
			if b.TryReserve(taskID, TaskReservationBytes) {
				accepted.Add(1)
				time.Sleep(5 * time.Millisecond)
				if !b.Release(taskID) {
					t.Errorf("release failed for %s", taskID)
				}
				if b.Release(taskID) {
					t.Errorf("double release succeeded for %s", taskID)
				}
			}
		}(i)
	}
	wg.Wait()
	if b.Peak() > HostMemoryLimitBytes || b.Used() != 0 {
		t.Fatalf("concurrent budget exceeded or leaked: peak=%d used=%d", b.Peak(), b.Used())
	}
	if accepted.Load() < 1 {
		t.Fatalf("expected at least one concurrent reservation")
	}
}

func newUUID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

type seededTask struct {
	TaskID     string
	RecordID   string
	RevisionID string
	Priority   int
	Seq        int
}

type seedSpec struct {
	Priority int
	Seq      int
}

func psqlQuery(t *testing.T, container, sql string) string {
	t.Helper()
	user := os.Getenv("CODENAVI_TC47_PSQL_USER")
	if user == "" {
		user = "codenavi_migrator"
	}
	db := os.Getenv("CODENAVI_TC47_PSQL_DB")
	if db == "" {
		db = "codenavi_test"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "docker", "exec", "-i", container, "psql", "-U", user, "-d", db, "-v", "ON_ERROR_STOP=1", "-tAc", sql)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("psql query failed: %v: %s", err, strings.TrimSpace(stderr.String()))
	}
	return strings.TrimSpace(stdout.String())
}

func seedTasks(t *testing.T, container, domain, capKey string, specs []seedSpec, base time.Time) []seededTask {
	t.Helper()
	tasks := make([]seededTask, 0, len(specs))
	recordValues := make([]string, 0, len(specs))
	taskValues := make([]string, 0, len(specs))
	for i, sp := range specs {
		task := seededTask{
			TaskID:     newUUID(),
			RecordID:   newUUID(),
			RevisionID: newUUID(),
			Priority:   sp.Priority,
			Seq:        sp.Seq,
		}
		tasks = append(tasks, task)
		ts := base.Add(time.Duration(sp.Seq) * time.Millisecond).UTC().Format(time.RFC3339Nano)
		recordValues = append(recordValues, fmt.Sprintf(
			"('%s','%s',%d,1,'%s','submit','algorithm','stdin_stdout','cpp','queued',1,1,'%s')",
			task.RecordID, domain, i+1, task.RevisionID, ts,
		))
		taskValues = append(taskValues, fmt.Sprintf(
			"('%s','%s','%s',1,0,'pending',%d,'%s','v1','sha-1','{}'::jsonb,'%s','%s','%s')",
			task.TaskID, domain, task.RecordID, task.Priority, capKey, ts, ts, ts,
		))
	}
	sql := "INSERT INTO submission.records (id, domain_id, uid, pid, revision_id, purpose, pillar, mode, runtime_id, lifecycle, generation, sequence, created_at) VALUES " +
		strings.Join(recordValues, ",") + "; " +
		"INSERT INTO judging.tasks (id, domain_id, record_id, generation, attempt, status, priority, capability_key, executor_version, runtime_digest, job_payload, available_at, created_at, updated_at) VALUES " +
		strings.Join(taskValues, ",") + ";"
	psqlQuery(t, container, sql)
	return tasks
}

func waitFor(timeout time.Duration, interval time.Duration, fn func() bool) bool {
	deadline := time.Now().Add(timeout)
	for {
		if fn() {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(interval)
	}
}

// observeFreeSlotPublish polls the live heartbeat row until it publishes free_slots=1 or the
// window expires.
//
// The published value is only written on heartbeats: the worker's completion heartbeat (with the
// slot released), the periodic TTL/3 ticker, and shutdown (which deliberately publishes 0). Because
// the idle loop takes a gate reservation around every claim round trip, the ticker can stamp 0 if
// it fires inside a reservation. This samples every ~25ms across at least two ticker periods and
// stops as soon as a post-completion 1 is observed.
func observeFreeSlotPublish(t *testing.T, container, slotCap string, window time.Duration) bool {
	t.Helper()
	deadline := time.Now().Add(window)
	for {
		free := atoiOrZero(strings.Split(psqlQuery(t, container, fmt.Sprintf("SELECT free_slots FROM judging.executor_capabilities WHERE capability_key='%s' AND instance_id='tc47-slot-inst'", slotCap)), "|")[0])
		if free == 1 {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func atoiOrZero(s string) int {
	var n int
	if _, err := fmt.Sscanf(strings.TrimSpace(s), "%d", &n); err != nil {
		return 0
	}
	return n
}

func rawPost(ctx context.Context, baseURL, pathName string, body any, headers map[string]string) (int, map[string]any, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+pathName, bytes.NewReader(raw))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	var decoded map[string]any
	if len(data) > 0 {
		_ = json.Unmarshal(data, &decoded)
	}
	return resp.StatusCode, decoded, nil
}

func errorCodeOf(decoded map[string]any) string {
	if decoded == nil {
		return ""
	}
	errObj, ok := decoded["error"].(map[string]any)
	if !ok {
		return ""
	}
	code, _ := errObj["code"].(string)
	return code
}

func resultPayload(task springclient.ClaimedTask, revisionID string) springclient.ResultPayload {
	score := 100.0
	stars := 3
	return springclient.ResultPayload{
		TaskID:        task.TaskID,
		Attempt:       task.Attempt,
		LeaseHash:     task.LeaseHash,
		RevisionID:    revisionID,
		Verdict:       "AC",
		Score:         &score,
		Stars:         &stars,
		PublicResult:  map[string]any{"passed": 5},
		PrivateResult: map[string]any{"ok": true},
	}
}

func TestLiveSpringQueueProbe(t *testing.T) {
	baseURL := strings.TrimRight(os.Getenv("CODENAVI_TC47_SPRING_URL"), "/")
	token := os.Getenv("CODENAVI_TC47_WORKER_TOKEN")
	container := os.Getenv("CODENAVI_TC47_PG_CONTAINER")
	resultPath := os.Getenv("CODENAVI_TC47_RESULT_JSON")
	if baseURL == "" || token == "" || container == "" || resultPath == "" {
		t.Skip("live Spring probe requires CODENAVI_TC47_SPRING_URL, CODENAVI_TC47_WORKER_TOKEN, CODENAVI_TC47_PG_CONTAINER, CODENAVI_TC47_RESULT_JSON")
	}

	suffix := newUUID()[:8]
	domain := "tc47-dom-" + suffix
	capKey := "tc47:probe:" + suffix
	baseTime := time.Now().UTC().Add(-time.Hour)

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	report := LiveReport{}

	// --- 1. Authentication rejection ---
	claimBody := map[string]any{
		"workerId": "tc47-auth", "capabilityKey": capKey, "executorVersion": "v1", "runtimeDigest": "sha-1",
	}
	missingStatus, missingBody, err := rawPost(ctx, baseURL, "/internal/judging/claim", claimBody, nil)
	if err != nil {
		t.Fatalf("raw missing-token claim failed: %v", err)
	}
	wrongStatus, wrongBody, err := rawPost(ctx, baseURL, "/internal/judging/claim", claimBody, map[string]string{springclient.TokenHeader: "wrong-token"})
	if err != nil {
		t.Fatalf("raw wrong-token claim failed: %v", err)
	}
	authCode := errorCodeOf(wrongBody)
	if authCode == "" {
		authCode = errorCodeOf(missingBody)
	}
	wrongClient, err := springclient.NewClient(springclient.Config{
		BaseURL: baseURL, Token: "wrong-token", WorkerID: "tc47-auth", CapabilityKey: capKey,
		TotalSlots: 1, HTTPTimeout: 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("wrong token client: %v", err)
	}
	hbErr := wrongClient.Heartbeat(ctx, 1)
	_, claimErr := wrongClient.Claim(ctx)
	var unauthorizedExecuted atomic.Bool
	wrongLoop := springclient.NewWorkerLoop(wrongClient, func(context.Context, springclient.ClaimedTask) (springclient.ResultPayload, error) {
		unauthorizedExecuted.Store(true)
		return springclient.ResultPayload{}, nil
	})
	loopErr := wrongLoop.Run(ctx)
	report.Auth = AuthReport{
		MissingTokenStatus:          missingStatus,
		WrongTokenStatus:            wrongStatus,
		ErrorCode:                   authCode,
		ClientHeartbeatUnauthorized: errors.Is(hbErr, springclient.ErrUnauthorized),
		ClientClaimUnauthorized:     errors.Is(claimErr, springclient.ErrUnauthorized),
		LoopRunUnauthorized:         errors.Is(loopErr, springclient.ErrUnauthorized),
		UnauthorizedLoopExecuted:    unauthorizedExecuted.Load(),
	}

	// --- 2. Heartbeat registration, empty claim, priority + FIFO, renew/result/stale replay ---
	prioSpecs := []seedSpec{
		{Priority: 10, Seq: 1},
		{Priority: 1, Seq: 2},
		{Priority: 5, Seq: 3},
		{Priority: 1, Seq: 4},
		{Priority: 10, Seq: 5},
		{Priority: 5, Seq: 6},
	}
	prioTasks := seedTasks(t, container, domain, capKey, prioSpecs, baseTime)
	byID := make(map[string]seededTask, len(prioTasks))
	for _, st := range prioTasks {
		byID[st.TaskID] = st
	}
	prioClient, err := springclient.NewClient(springclient.Config{
		BaseURL: baseURL, Token: token, WorkerID: "tc47-prio-w1", InstanceID: "tc47-prio-inst",
		CapabilityKey: capKey, ExecutorVersion: "v1", RuntimeDigest: "sha-1", ProfileDigest: "prof-1",
		TotalSlots: 1, MaxPriority: 50, LeaseTTLSeconds: 30, HeartbeatTTL: 30, HTTPTimeout: 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("prio client: %v", err)
	}
	hbOK := prioClient.Heartbeat(ctx, 1) == nil
	capRow := psqlQuery(t, container, fmt.Sprintf("SELECT free_slots||'|'||total_slots FROM judging.executor_capabilities WHERE capability_key='%s' AND instance_id='tc47-prio-inst'", capKey))
	hbParts := strings.Split(capRow, "|")
	emptyCapStatus, _, err := rawPost(ctx, baseURL, "/internal/judging/claim", map[string]any{
		"workerId": "tc47-empty", "capabilityKey": capKey + ":empty", "executorVersion": "v1", "runtimeDigest": "sha-1",
	}, map[string]string{springclient.TokenHeader: token})
	if err != nil {
		t.Fatalf("raw empty claim failed: %v", err)
	}

	expectedIDs := []string{
		prioTasks[1].TaskID, // p1 seq2
		prioTasks[3].TaskID, // p1 seq4
		prioTasks[2].TaskID, // p5 seq3
		prioTasks[5].TaskID, // p5 seq6
		prioTasks[0].TaskID, // p10 seq1
		prioTasks[4].TaskID, // p10 seq5
	}
	expectedPriorities := []int{1, 1, 5, 5, 10, 10}
	claimedPriorities := make([]int, 0, len(expectedIDs))
	orderMatches := true
	renewOK := false
	resultAccepted := false
	replayStale := false
	replayCode := ""
	for i := 0; i < len(expectedIDs); i++ {
		task, claimErr := prioClient.Claim(ctx)
		if claimErr != nil || task == nil {
			t.Fatalf("priority claim %d failed: task=%v err=%v", i, task, claimErr)
		}
		claimedPriorities = append(claimedPriorities, task.Priority)
		if task.TaskID != expectedIDs[i] || task.Priority != expectedPriorities[i] {
			orderMatches = false
		}
		if i == 0 {
			leaseUntil, rErr := prioClient.Renew(ctx, task.TaskID, task.Attempt, task.LeaseHash)
			renewOK = rErr == nil && leaseUntil != ""
		}
		payload := resultPayload(*task, byID[task.TaskID].RevisionID)
		rErr := prioClient.ReportResult(ctx, payload)
		if rErr != nil {
			t.Fatalf("priority result %d rejected: %v", i, rErr)
		}
		resultAccepted = true
		if i == 0 {
			replayErr := prioClient.ReportResult(ctx, payload)
			replayStale = errors.Is(replayErr, springclient.ErrStaleRejected)
			if replayErr != nil {
				replayCode = replayErr.Error()
			}
		}
	}
	trailing, err := prioClient.Claim(ctx)
	if err != nil {
		t.Fatalf("trailing claim failed: %v", err)
	}
	firstRecordRow := psqlQuery(t, container, fmt.Sprintf("SELECT lifecycle||'|'||coalesce(verdict,'') FROM submission.records WHERE id='%s'", prioTasks[1].RecordID))
	firstTaskRow := psqlQuery(t, container, fmt.Sprintf("SELECT status||'|'||attempt FROM judging.tasks WHERE id='%s'", prioTasks[1].TaskID))
	firstTaskParts := strings.Split(firstTaskRow, "|")
	firstRecParts := strings.Split(firstRecordRow, "|")
	report.QueueProtocol = QueueProtocolReport{
		HeartbeatOK:         hbOK,
		HeartbeatFreeSlots:  atoiOrZero(hbParts[0]),
		HeartbeatTotalSlots: atoiOrZero(hbParts[len(hbParts)-1]),
		EmptyClaimStatus:    emptyCapStatus,
		RenewLeaseOK:        renewOK,
		ResultAccepted:      resultAccepted && trailing == nil,
		ReplayStaleRejected: replayStale,
		ReplayCode:          replayCode,
		RecordLifecycle:     firstRecParts[0],
		RecordVerdict:       firstRecParts[len(firstRecParts)-1],
		CompletedTaskStatus: firstTaskParts[0],
	}
	report.Priority = PriorityReport{
		ClaimedPriorityOrder:        claimedPriorities,
		ClaimedOrderMatchesExpected: orderMatches,
		FifoWithinPriority:          orderMatches,
	}

	// --- 3. maxAllowedPriority enforcement ---
	maxCap := capKey + ":max1"
	maxTasks := seedTasks(t, container, domain, maxCap, []seedSpec{
		{Priority: 1, Seq: 1}, {Priority: 5, Seq: 2}, {Priority: 10, Seq: 3},
	}, baseTime)
	maxClient, err := springclient.NewClient(springclient.Config{
		BaseURL: baseURL, Token: token, WorkerID: "tc47-max-w1", CapabilityKey: maxCap,
		ExecutorVersion: "v1", RuntimeDigest: "sha-1", ProfileDigest: "prof-1",
		TotalSlots: 1, MaxPriority: 1, LeaseTTLSeconds: 30, HeartbeatTTL: 30, HTTPTimeout: 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("max priority client: %v", err)
	}
	maxClaimed, err := maxClient.Claim(ctx)
	if err != nil || maxClaimed == nil {
		t.Fatalf("max priority claim failed: task=%v err=%v", maxClaimed, err)
	}
	if rErr := maxClient.ReportResult(ctx, resultPayload(*maxClaimed, maxTasks[0].RevisionID)); rErr != nil {
		t.Fatalf("max priority result failed: %v", rErr)
	}
	secondMax, err := maxClient.Claim(ctx)
	if err != nil {
		t.Fatalf("second max priority claim failed: %v", err)
	}
	blockedPending := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FROM judging.tasks WHERE capability_key='%s' AND status='pending' AND priority > 1", maxCap)))
	report.Priority.MaxPriorityClaimedCount = 1
	if secondMax != nil {
		report.Priority.MaxPriorityClaimedCount = 2
	}
	if maxClaimed.TaskID != maxTasks[0].TaskID {
		report.Priority.MaxPriorityClaimedCount = 0
	}
	report.Priority.MaxPriorityBlockedPending = blockedPending
	report.Priority.MaxPriorityOnlyPriority1 = maxClaimed.Priority == 1 && maxClaimed.TaskID == maxTasks[0].TaskID && secondMax == nil && blockedPending == 2

	// --- 4. Concurrent workers: no duplicate claims ---
	concCap := capKey + ":conc"
	concSpecs := []seedSpec{
		{Priority: 5, Seq: 1}, {Priority: 1, Seq: 2}, {Priority: 5, Seq: 3}, {Priority: 10, Seq: 4},
		{Priority: 1, Seq: 5}, {Priority: 5, Seq: 6}, {Priority: 10, Seq: 7}, {Priority: 1, Seq: 8},
	}
	concTasks := seedTasks(t, container, domain, concCap, concSpecs, baseTime)
	concByID := make(map[string]seededTask, len(concTasks))
	for _, st := range concTasks {
		concByID[st.TaskID] = st
	}
	const concWorkers = 2
	clients := make([]*springclient.Client, 0, concWorkers)
	for i := 0; i < concWorkers; i++ {
		c, cErr := springclient.NewClient(springclient.Config{
			BaseURL: baseURL, Token: token, WorkerID: fmt.Sprintf("tc47-conc-w%d", i+1),
			CapabilityKey: concCap, ExecutorVersion: "v1", RuntimeDigest: "sha-1", ProfileDigest: "prof-1",
			TotalSlots: 1, MaxPriority: 50, LeaseTTLSeconds: 30, HeartbeatTTL: 30, HTTPTimeout: 5 * time.Second,
		})
		if cErr != nil {
			t.Fatalf("concurrent client %d: %v", i, cErr)
		}
		clients = append(clients, c)
	}
	var mu sync.Mutex
	claimedIDs := make([]string, 0, len(concTasks))
	var accepted atomic.Int64
	var claimErrs []string
	start := make(chan struct{})
	var wg sync.WaitGroup
	for _, c := range clients {
		wg.Add(1)
		go func(cl *springclient.Client) {
			defer wg.Done()
			<-start
			for {
				task, cErr := cl.Claim(ctx)
				if cErr != nil {
					mu.Lock()
					claimErrs = append(claimErrs, cErr.Error())
					mu.Unlock()
					return
				}
				if task == nil {
					return
				}
				mu.Lock()
				claimedIDs = append(claimedIDs, task.TaskID)
				mu.Unlock()
				if rErr := cl.ReportResult(ctx, resultPayload(*task, concByID[task.TaskID].RevisionID)); rErr != nil {
					mu.Lock()
					claimErrs = append(claimErrs, rErr.Error())
					mu.Unlock()
					return
				}
				accepted.Add(1)
			}
		}(c)
	}
	close(start)
	wg.Wait()
	unique := make(map[string]bool, len(claimedIDs))
	for _, id := range claimedIDs {
		unique[id] = true
	}
	concCompleted := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FROM judging.tasks WHERE capability_key='%s' AND status='completed'", concCap)))
	concMaxAttempts := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT coalesce(max(attempt),0) FROM judging.tasks WHERE capability_key='%s'", concCap)))
	if len(claimErrs) > 0 {
		t.Fatalf("concurrent claims reported errors: %v", claimErrs)
	}
	report.Concurrency = ConcurrencyReport{
		Workers:            concWorkers,
		SeededTasks:        len(concTasks),
		TotalClaims:        len(claimedIDs),
		UniqueClaims:       len(unique),
		DuplicateClaims:    len(claimedIDs) - len(unique),
		MaxAttemptsPerTask: concMaxAttempts,
		CompletedTasks:     concCompleted,
		ResultsAccepted:    int(accepted.Load()),
	}

	// --- 5. Lease expiry with silent worker ---
	expCap := capKey + ":exp"
	expTasks := seedTasks(t, container, domain, expCap, []seedSpec{{Priority: 5, Seq: 1}}, baseTime)
	expClient, err := springclient.NewClient(springclient.Config{
		BaseURL: baseURL, Token: token, WorkerID: "tc47-exp-w1", CapabilityKey: expCap,
		ExecutorVersion: "v1", RuntimeDigest: "sha-1", ProfileDigest: "prof-1",
		TotalSlots: 1, MaxPriority: 50, LeaseTTLSeconds: 1, HeartbeatTTL: 30, HTTPTimeout: 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("expiry client: %v", err)
	}
	expTask, err := expClient.Claim(ctx)
	if err != nil || expTask == nil {
		t.Fatalf("expiry claim failed: task=%v err=%v", expTask, err)
	}
	expired := waitFor(4*time.Second, 40*time.Millisecond, func() bool {
		return psqlQuery(t, container, fmt.Sprintf("SELECT (lease_until < now()) FROM judging.tasks WHERE id='%s'", expTask.TaskID)) == "t"
	})
	if !expired {
		t.Fatalf("lease did not expire in time")
	}
	// Observe the expired-lease state BEFORE the stale worker writes, in ONE statement so the
	// task row and its attempt rows come from a single snapshot: a claim recovering the expired
	// lease closes the previous attempt and starts a new one, so per-statement reads could see a
	// half-transitioned pair. The invariant is about the state the stale worker writes against.
	expParts := strings.Split(psqlQuery(t, container, fmt.Sprintf(`
		SELECT t.status || '|' || t.attempt || '|' || (t.lease_until < now()) || '|' ||
		       coalesce((SELECT count(*) FROM judging.task_attempts a
		                 WHERE a.task_id = t.id AND a.finished_at IS NULL), -1) || '|' ||
		       coalesce((SELECT count(*) FROM judging.task_attempts a WHERE a.task_id = t.id), -1)
		FROM judging.tasks t WHERE t.id = '%s'`, expTask.TaskID)), "|")
	if len(expParts) != 5 {
		t.Fatalf("expired lease snapshot malformed: %q", strings.Join(expParts, "|"))
	}
	expRow := expParts[:3]
	openAttempts := atoiOrZero(expParts[3])
	if openAttempts != 1 {
		t.Logf("expired lease attempt rows: total=%s open=%s (task status=%s attempt=%s expired=%s)",
			expParts[4], expParts[3], expParts[0], expParts[1], expParts[2])
	}
	_, renewExpErr := expClient.Renew(ctx, expTask.TaskID, expTask.Attempt, expTask.LeaseHash)
	resultExpErr := expClient.ReportResult(ctx, resultPayload(*expTask, expTasks[0].RevisionID))
	expSecond, err := springclient.NewClient(springclient.Config{
		BaseURL: baseURL, Token: token, WorkerID: "tc47-exp-w2", CapabilityKey: expCap,
		ExecutorVersion: "v1", RuntimeDigest: "sha-1", ProfileDigest: "prof-1",
		TotalSlots: 1, MaxPriority: 50, LeaseTTLSeconds: 30, HeartbeatTTL: 30, HTTPTimeout: 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("expiry second client: %v", err)
	}
	claimAfterExpiry, err := expSecond.Claim(ctx)
	if err != nil {
		t.Fatalf("claim after expiry failed: %v", err)
	}
	codes := make([]string, 0, 2)
	if renewExpErr != nil {
		codes = append(codes, renewExpErr.Error())
	}
	if resultExpErr != nil {
		codes = append(codes, resultExpErr.Error())
	}
	report.LeaseExpiry = LeaseExpiryReport{
		ExpireRenewReturnsLeaseExpired:   errors.Is(renewExpErr, springclient.ErrLeaseExpired),
		ExpireResultReturnsStaleRejected: errors.Is(resultExpErr, springclient.ErrStaleRejected),
		TaskStillLeased:                  len(expRow) >= 3 && expRow[0] == "leased" && expRow[2] == "true",
		AutoRequeue:                      claimAfterExpiry != nil,
		ClaimAfterExpiryEmpty:            claimAfterExpiry == nil,
		OpenAttemptCount:                 openAttempts,
		RejectedCodes:                    codes,
	}

	// --- 6. Slot gating through the real springclient.WorkerLoop ---
	slotCap := capKey + ":slot"
	// Single source for the slot client heartbeat TTL: the republish path for a released slot is
	// the periodic heartbeat at TTL/3, so the observation window below is derived from it.
	const slotHeartbeatTTLSeconds = 30
	const slotHeartbeatTick = time.Duration(slotHeartbeatTTLSeconds) * time.Second / 3
	// Idle poll interval. The loop takes a one-slot gate reservation around every claim round trip
	// and republishes free_slots from that live gate state, so a 15ms poll makes the gate look busy
	// for most of the wall clock and a heartbeat tick can legitimately stamp free_slots=0. A
	// production-paced 1s poll keeps the idle reservation duty cycle ~1%, so a released slot is
	// actually observable in the heartbeat row instead of being republished as 0.
	const slotPollInterval = 1 * time.Second
	slotTasks := seedTasks(t, container, domain, slotCap, []seedSpec{{Priority: 5, Seq: 1}, {Priority: 5, Seq: 2}}, baseTime)
	slotByID := make(map[string]seededTask, len(slotTasks))
	for _, st := range slotTasks {
		slotByID[st.TaskID] = st
	}
	slotClient, err := springclient.NewClient(springclient.Config{
		BaseURL: baseURL, Token: token, WorkerID: "tc47-slot-w1", InstanceID: "tc47-slot-inst",
		CapabilityKey: slotCap, ExecutorVersion: "v1", RuntimeDigest: "sha-1", ProfileDigest: "prof-1",
		TotalSlots: 1, MaxPriority: 50, LeaseTTLSeconds: 30, HeartbeatTTL: slotHeartbeatTTLSeconds, PollInterval: slotPollInterval, HTTPTimeout: 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("slot client: %v", err)
	}
	startedFirst := make(chan string, 2)
	releaseFirst := make(chan struct{})
	var active, peak atomic.Int64
	var releaseOnce sync.Once
	slotLoop := springclient.NewWorkerLoop(slotClient, func(execCtx context.Context, task springclient.ClaimedTask) (springclient.ResultPayload, error) {
		cur := active.Add(1)
		for {
			prev := peak.Load()
			if cur <= prev || peak.CompareAndSwap(prev, cur) {
				break
			}
		}
		defer active.Add(-1)
		startedFirst <- task.TaskID
		if task.TaskID == slotTasks[0].TaskID {
			select {
			case <-releaseFirst:
			case <-execCtx.Done():
				return springclient.ResultPayload{}, execCtx.Err()
			}
		}
		return resultPayload(task, slotByID[task.TaskID].RevisionID), nil
	})
	loopCtx, loopCancel := context.WithCancel(context.Background())
	loopDone := make(chan error, 1)
	go func() { loopDone <- slotLoop.Run(loopCtx) }()
	var firstID string
	select {
	case firstID = <-startedFirst:
	case <-time.After(6 * time.Second):
		t.Fatalf("worker loop did not start first task")
	}
	busyReady := waitFor(4*time.Second, 25*time.Millisecond, func() bool {
		row := psqlQuery(t, container, fmt.Sprintf("SELECT free_slots||'|'||total_slots FROM judging.executor_capabilities WHERE capability_key='%s' AND instance_id='tc47-slot-inst'", slotCap))
		return row == "0|1"
	})
	if !busyReady {
		t.Fatalf("heartbeat did not report freeSlots=0 while slot busy")
	}
	busyCapRow := strings.Split(psqlQuery(t, container, fmt.Sprintf("SELECT free_slots||'|'||total_slots FROM judging.executor_capabilities WHERE capability_key='%s' AND instance_id='tc47-slot-inst'", slotCap)), "|")
	busyRow := strings.Split(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FILTER (WHERE status='leased')||'|'||count(*) FILTER (WHERE status='pending') FROM judging.tasks WHERE capability_key='%s'", slotCap)), "|")
	busyAttempts := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FROM judging.task_attempts ta JOIN judging.tasks t ON t.id=ta.task_id WHERE t.capability_key='%s'", slotCap)))
	time.Sleep(200 * time.Millisecond)
	stableRow := strings.Split(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FILTER (WHERE status='leased')||'|'||count(*) FILTER (WHERE status='pending') FROM judging.tasks WHERE capability_key='%s'", slotCap)), "|")
	stableAttempts := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FROM judging.task_attempts ta JOIN judging.tasks t ON t.id=ta.task_id WHERE t.capability_key='%s'", slotCap)))
	secondWhileBusy := psqlQuery(t, container, fmt.Sprintf("SELECT status FROM judging.tasks WHERE id='%s'", slotTasks[1].TaskID)) != "pending"
	releaseFirstOnce := func() { releaseOnce.Do(func() { close(releaseFirst) }) }
	releaseFirstOnce()
	completedReady := waitFor(6*time.Second, 30*time.Millisecond, func() bool {
		return atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FROM judging.tasks WHERE capability_key='%s' AND status='completed'", slotCap))) == 2
	})
	if !completedReady {
		t.Fatalf("worker loop did not complete both tasks")
	}
	// The completion heartbeat publishes free_slots=1 with the slot released, but the idle loop's
	// per-claim gate reservation can make a later ticker republish 0, so a single read can race that
	// overwrite. observeFreeSlotPublish samples every ~25ms across two ticker periods (2*TTL/3+2s)
	// and stops at the first post-completion 1, which is only publishable if the slot was released.
	finalHbReady := observeFreeSlotPublish(t, container, slotCap, 2*slotHeartbeatTick+2*time.Second)
	loopCancel()
	select {
	case runErr := <-loopDone:
		if runErr != nil {
			t.Fatalf("worker loop exited with error: %v", runErr)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("worker loop did not drain after cancel")
	}
	finalSlots := slotLoop.FreeSlots()
	finalHbSlots := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT free_slots FROM judging.executor_capabilities WHERE capability_key='%s' AND instance_id='tc47-slot-inst'", slotCap)))
	completedAttempts := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FROM judging.task_attempts ta JOIN judging.tasks t ON t.id=ta.task_id WHERE t.capability_key='%s' AND ta.outcome='completed'", slotCap)))
	maxAttempts := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT coalesce(max(attempt),0) FROM judging.tasks WHERE capability_key='%s'", slotCap)))
	report.SlotGating = SlotGatingReport{
		TotalSlots:                  1,
		PeakInUse:                   int(slotLoop.PeakInUse()),
		PeakNeverExceededTotal:      slotLoop.PeakInUse() <= 1,
		BusyLeasedCount:             atoiOrZero(busyRow[0]),
		BusyPendingCount:            atoiOrZero(busyRow[len(busyRow)-1]),
		BusyAttemptRows:             busyAttempts,
		FreeSlotsWhileBusy:          atoiOrZero(busyCapRow[0]),
		ClaimsWhileBusy:             stableAttempts - busyAttempts,
		SecondTaskClaimedWhileBusy:  secondWhileBusy,
		StableWhileBusy:             busyRow[0] == stableRow[0] && busyRow[len(busyRow)-1] == stableRow[len(stableRow)-1] && busyAttempts == stableAttempts,
		TasksCompleted:              2,
		CompletedAttempts:           completedAttempts,
		MaxAttemptsPerTask:          maxAttempts,
		FinalFreeSlots:              finalSlots,
		FinalHeartbeatFreeSlots:     finalHbSlots,
		SlotFreedAfterCleanup:       finalSlots == 1 && finalHbReady && completedAttempts == 2,
		FirstClaimedTaskMatchesFIFO: firstID == slotTasks[0].TaskID,
	}

	// --- 7. Probe-level host RAM budget coupled with local slots + live claims ---
	memCap := capKey + ":mem"
	memTasks := seedTasks(t, container, domain, memCap, []seedSpec{
		{Priority: 5, Seq: 1}, {Priority: 5, Seq: 2}, {Priority: 5, Seq: 3}, {Priority: 5, Seq: 4},
	}, baseTime)
	memByID := make(map[string]seededTask, len(memTasks))
	for _, st := range memTasks {
		memByID[st.TaskID] = st
	}
	memClient, err := springclient.NewClient(springclient.Config{
		BaseURL: baseURL, Token: token, WorkerID: "tc47-mem-w1", CapabilityKey: memCap,
		ExecutorVersion: "v1", RuntimeDigest: "sha-1", ProfileDigest: "prof-1",
		TotalSlots: 4, MaxPriority: 50, LeaseTTLSeconds: 30, HeartbeatTTL: 30, HTTPTimeout: 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("memory client: %v", err)
	}
	memSched := runner.NewScheduler(runner.SchedulerConfig{Slots: 4, CompileBudget: 4, RunBudget: 4})
	defer memSched.Close()
	memBudget := NewHostBudget(HostMemoryLimitBytes)
	gate := NewAdmissionGate(memSched, memBudget)
	memCtx, memCancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer memCancel()

	_, relA, err := gate.Acquire(memCtx, "mem-job-1", TaskReservationBytes)
	if err != nil {
		t.Fatalf("gate A acquire: %v", err)
	}
	claimA, err := memClient.Claim(memCtx)
	if err != nil || claimA == nil {
		t.Fatalf("memory claim A failed: task=%v err=%v", claimA, err)
	}
	type gateResult struct {
		release func()
		task    *springclient.ClaimedTask
		err     error
	}
	acquiredB := make(chan gateResult, 1)
	go func() {
		_, rel, gErr := gate.Acquire(memCtx, "mem-job-2", TaskReservationBytes)
		if gErr != nil {
			acquiredB <- gateResult{err: gErr}
			return
		}
		task, cErr := memClient.Claim(memCtx)
		acquiredB <- gateResult{release: rel, task: task, err: cErr}
	}()
	blockedReady := waitFor(4*time.Second, 25*time.Millisecond, func() bool {
		row := psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FILTER (WHERE status='leased')||'|'||count(*) FILTER (WHERE status='pending') FROM judging.tasks WHERE capability_key='%s'", memCap))
		attempts := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FROM judging.task_attempts ta JOIN judging.tasks t ON t.id=ta.task_id WHERE t.capability_key='%s'", memCap)))
		return memBudget.Rejected() >= 1 && row == "1|3" && attempts == 1
	})
	if !blockedReady {
		t.Fatalf("memory budget did not block second claim: rejected=%d", memBudget.Rejected())
	}
	time.Sleep(150 * time.Millisecond)
	memRow := strings.Split(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FILTER (WHERE status='leased')||'|'||count(*) FILTER (WHERE status='pending') FROM judging.tasks WHERE capability_key='%s'", memCap)), "|")
	memAttempts := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FROM judging.task_attempts ta JOIN judging.tasks t ON t.id=ta.task_id WHERE t.capability_key='%s'", memCap)))
	select {
	case early := <-acquiredB:
		t.Fatalf("second worker bypassed memory budget early: %+v", early)
	default:
	}
	peakReserved := memBudget.Peak()
	rejectionsWhileFull := memBudget.Rejected()
	if rErr := memClient.ReportResult(memCtx, resultPayload(*claimA, memByID[claimA.TaskID].RevisionID)); rErr != nil {
		t.Fatalf("memory result A failed: %v", rErr)
	}
	relA()
	relA() // idempotent double release
	var bRes gateResult
	select {
	case bRes = <-acquiredB:
	case <-time.After(5 * time.Second):
		t.Fatalf("second worker did not acquire after budget release")
	}
	if bRes.err != nil || bRes.task == nil {
		t.Fatalf("second worker claim failed: task=%v err=%v", bRes.task, bRes.err)
	}
	if rErr := memClient.ReportResult(memCtx, resultPayload(*bRes.task, memByID[bRes.task.TaskID].RevisionID)); rErr != nil {
		t.Fatalf("memory result B failed: %v", rErr)
	}
	bRes.release()
	bRes.release()
	remaining := 2
	seq := 3
	for remaining > 0 {
		taskID := fmt.Sprintf("mem-job-%d", seq)
		_, rel, gErr := gate.Acquire(memCtx, taskID, TaskReservationBytes)
		if gErr != nil {
			t.Fatalf("gate acquire %s: %v", taskID, gErr)
		}
		task, cErr := memClient.Claim(memCtx)
		if cErr != nil || task == nil {
			rel()
			t.Fatalf("memory claim %s failed: task=%v err=%v", taskID, task, cErr)
		}
		if rErr := memClient.ReportResult(memCtx, resultPayload(*task, memByID[task.TaskID].RevisionID)); rErr != nil {
			rel()
			t.Fatalf("memory result %s failed: %v", taskID, rErr)
		}
		rel()
		rel()
		remaining--
		seq++
	}
	memCompleted := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT count(*) FROM judging.tasks WHERE capability_key='%s' AND status='completed'", memCap)))
	memMaxAttempts := atoiOrZero(psqlQuery(t, container, fmt.Sprintf("SELECT coalesce(max(attempt),0) FROM judging.tasks WHERE capability_key='%s'", memCap)))
	report.MemoryBudget = MemoryBudgetReport{
		Scope:                       "probe-level-budget-policy",
		SlotLimit:                   4,
		HostMemoryLimitBytes:        HostMemoryLimitBytes,
		TaskReservationBytes:        TaskReservationBytes,
		PeakReservedBytes:           peakReserved,
		PeakReservedWithinLimit:     peakReserved <= HostMemoryLimitBytes,
		LeasedWhileMemoryFull:       atoiOrZero(memRow[0]),
		PendingWhileMemoryFull:      atoiOrZero(memRow[len(memRow)-1]),
		ClaimsWhileMemoryBudgetFull: memAttempts - 1,
		BudgetRejections:            rejectionsWhileFull,
		StableWhileBlocked:          atoiOrZero(memRow[0]) == 1 && atoiOrZero(memRow[len(memRow)-1]) == 3 && memAttempts == 1,
		TasksCompleted:              memCompleted,
		MaxAttemptsPerTask:          memMaxAttempts,
		FinalUsedBytes:              memBudget.Used(),
		FinalSlotsInUse:             memSched.InUse(),
		FinalFreeSlots:              memSched.FreeSlots(),
		ReleaseExactlyOnce:          memBudget.Released() == 4 && memBudget.Used() == 0 && memSched.InUse() == 0,
	}

	// --- 8. Deterministic probe-level policy measurements ---
	policy, err := MeasurePolicy()
	if err != nil {
		t.Fatalf("MeasurePolicy failed: %v", err)
	}
	report.Policy = policy

	raw, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		t.Fatalf("marshal report: %v", err)
	}
	if err := os.WriteFile(resultPath, append(raw, '\n'), 0o600); err != nil {
		t.Fatalf("write report: %v", err)
	}
}

func equalInts(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
