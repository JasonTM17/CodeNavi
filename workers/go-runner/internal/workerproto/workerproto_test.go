package workerproto

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

var testSecret = []byte("phase46-workerproto-hmac-secret-32bytes")

type testEnv struct {
	t   *testing.T
	srv *Server
	ts  *httptest.Server
	url string
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	srv, err := NewServer(ServerConfig{
		Secret:            testSecret,
		CertifiedProfiles: []string{"sysdesign_sim", "python"},
		LeaseDurationMs:   30000,
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen loopback: %v", err)
	}
	ts := httptest.NewUnstartedServer(srv.Handler())
	ts.Listener.Close()
	ts.Listener = ln
	ts.Start()
	t.Cleanup(ts.Close)
	u, err := url.Parse(ts.URL)
	if err != nil {
		t.Fatal(err)
	}
	if u.Hostname() != "127.0.0.1" {
		t.Fatalf("expected 127.0.0.1 listener, got %s", u.Hostname())
	}
	if u.Port() == "8888" {
		t.Fatal("forbidden port 8888 used")
	}
	return &testEnv{t: t, srv: srv, ts: ts, url: ts.URL}
}

func (e *testEnv) token(workerID string, profiles []string) string {
	e.t.Helper()
	now := e.srv.Clock().Now().Unix()
	tok, err := contract.SignServiceToken(contract.ServiceTokenClaims{
		WorkerID:         workerID,
		ProfileAllowlist: profiles,
		IssuedAtUnix:     now,
		ExpiresAtUnix:    now + 180,
	}, testSecret)
	if err != nil {
		e.t.Fatalf("SignServiceToken: %v", err)
	}
	return tok
}

func (e *testEnv) post(path, tok string, payload any) (int, []byte) {
	e.t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		e.t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodPost, e.url+path, bytes.NewReader(raw))
	if err != nil {
		e.t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatalf("POST %s: %v", path, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		e.t.Fatal(err)
	}
	return resp.StatusCode, body
}

func (e *testEnv) postOK(path, tok string, payload any, out any) {
	e.t.Helper()
	st, body := e.post(path, tok, payload)
	if st != 200 {
		e.t.Fatalf("POST %s expected 200 got %d: %s", path, st, string(body))
	}
	if err := json.Unmarshal(body, out); err != nil {
		e.t.Fatalf("decode response: %v (%s)", err, string(body))
	}
}

func (e *testEnv) getPublic(jobID string) (int, []byte) {
	e.t.Helper()
	resp, err := http.Get(e.url + "/worker-lifecycle/v1/public-jobs/" + jobID)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func baseJob(jobID string) contract.JobEnvelopeV1 {
	pillar := "system_design"
	return contract.JobEnvelopeV1{
		SchemaVersion: contract.SchemaVersionV1,
		JobID:         jobID,
		RecordID:      "0123456789abcdef01234567",
		DomainID:      "default",
		Mode:          "system_design",
		Pillar:        &pillar,
		Purpose:       "submit",
		RuntimeID:     "sysdesign_sim",
		RevisionID:    "rev-sysdesign-001",
	}
}

func (e *testEnv) register(workerID string, slots int) {
	e.t.Helper()
	var resp RegisterResponse
	e.postOK("/worker-lifecycle/v1/register", e.token(workerID, []string{"sysdesign_sim"}), RegisterRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: workerID, Profile: "sysdesign_sim"},
		Slots:       slots,
	}, &resp)
	if resp.State != WorkerStateIdle {
		e.t.Fatalf("register state expected idle got %s", resp.State)
	}
}

func (e *testEnv) claimOne(workerID string) WorkerOnlyJobTicket {
	e.t.Helper()
	var resp ClaimResponse
	e.postOK("/worker-lifecycle/v1/claim", e.token(workerID, []string{"sysdesign_sim"}), ClaimRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: workerID, Profile: "sysdesign_sim"},
		MaxJobs:     1,
	}, &resp)
	if len(resp.Jobs) != 1 {
		e.t.Fatalf("expected 1 claimed job, got %d", len(resp.Jobs))
	}
	if resp.State != WorkerStateClaimed {
		e.t.Fatalf("expected claimed worker state, got %s", resp.State)
	}
	return resp.Jobs[0]
}

func TestPhase46WorkerStateTransitionTable(t *testing.T) {
	// All legal edges from the explicit specification succeed.
	legalEdges := [][2]string{
		{WorkerStateRegistered, EventHeartbeat},
		{WorkerStateRegistered, EventClaimGranted},
		{WorkerStateIdle, EventClaimGranted},
		{WorkerStateClaimed, EventExecutionStarted},
		{WorkerStateClaimed, EventLeaseRenewed},
		{WorkerStateRunning, EventLeaseRenewed},
		{WorkerStateRunning, EventCancelRequested},
		{WorkerStateCancelling, EventHeartbeat},
		{WorkerStateCancelling, EventCancelConfirmed},
		{WorkerStateRunning, EventResultAccepted},
		{WorkerStateRunning, EventLeaseLost},
	}
	for _, edge := range legalEdges {
		if next, code := TransitionWorkerState(edge[0], edge[1]); code != contract.CodeOK || next == "" {
			t.Fatalf("legal transition %s + %s rejected: %s", edge[0], edge[1], code)
		}
	}
	// Illegal transitions from terminal or out-of-order states must never silently default.
	illegal := [][2]string{
		{WorkerStateRegistered, EventLeaseRenewed},
		{WorkerStateIdle, EventResultAccepted},
		{WorkerStateRegistered, EventResultAccepted},
		{WorkerStateCancelling, EventResultAccepted},
		{WorkerStateCancelled, EventResultAccepted},
		{WorkerStateCancelled, EventLeaseRenewed},
		{WorkerStateFinished, EventLeaseRenewed},
		{WorkerStateFinished, EventCancelRequested},
		{WorkerStateCancelled, EventCancelRequested},
	}
	for _, edge := range illegal {
		if next, code := TransitionWorkerState(edge[0], edge[1]); code != ErrInvalidWorkerState || next != edge[0] {
			t.Fatalf("illegal transition %s + %s returned (%s, %s)", edge[0], edge[1], next, code)
		}
	}
}

func TestPhase46PublicDTORejectsWorkerOnlyFields(t *testing.T) {
	rec := &attemptRecord{
		Job:                baseJob("9f8e7d6c5b4a39281706f5e4"),
		AttemptID:          "3f2504e0-4f89-4d3a-9a0c-0305e82c3301",
		OwnerWorkerID:      "worker-secret-id",
		LeaseToken:         "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		SandboxWorkdir:     "C:\\private-sandbox\\work\\canary",
		WorkerInternalHost: "host-canary.internal",
		Status:             statusLeased,
	}
	pub := projectPublicStatus(rec)
	if err := AssertPublicValueHasNoWorkerOnlyFields(pub, rec.LeaseToken, rec.SandboxWorkdir, rec.WorkerInternalHost); err != nil {
		t.Fatalf("public projection failed guard: %v", err)
	}
	// Negative test: worker-only ticket struct MUST fail the same guard.
	ticket := WorkerOnlyJobTicket{Job: rec.Job, LeaseToken: rec.LeaseToken, LeaseUntilMs: 1}
	if err := AssertPublicValueHasNoWorkerOnlyFields(ticket); err == nil {
		t.Fatal("negative guard test failed: WorkerOnlyJobTicket passed public guard")
	}
	// Negative test: map with leaseToken key MUST fail.
	if err := AssertPublicValueHasNoWorkerOnlyFields(map[string]any{"leaseToken": "abc"}); err == nil {
		t.Fatal("negative guard test failed: map containing leaseToken passed")
	}
	// Public reason code never forwards lowercase/internal strings.
	low := "sql stack trace password=hunter2"
	pubInfra := projectPublicStatus(&attemptRecord{
		Job: baseJob("9f8e7d6c5b4a39281706f5e4"), Status: statusFinished, Verdict: "SE", ReasonCode: low,
	})
	b, _ := json.Marshal(pubInfra)
	if bytes.Contains(b, []byte("hunter2")) {
		t.Fatal("lowercase internal reason leaked into public JSON")
	}
}

func TestPhase46HTTPLifecycleHappyPathAndJobV1RoundTrip(t *testing.T) {
	env := newTestEnv(t)
	env.register("worker-a", 2)

	// Heartbeat on idle registered worker.
	var hb HeartbeatResponse
	env.postOK("/worker-lifecycle/v1/heartbeat", env.token("worker-a", []string{"sysdesign_sim"}), HeartbeatRequest{
		BaseRequest:  BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
		ActiveLeases: []LeaseRef{},
	}, &hb)
	if hb.State != WorkerStateIdle {
		t.Fatalf("idle heartbeat state: %s", hb.State)
	}

	seed := baseJob("aaaaaaaaaaaaaaaaaaaaaaaa")
	if err := env.srv.SeedJob(seed); err != nil {
		t.Fatalf("SeedJob: %v", err)
	}
	ticket := env.claimOne("worker-a")
	jobBytes, _ := json.Marshal(ticket.Job)
	if _, code := contract.DecodeAndValidateJob(jobBytes, env.srv.Clock().Now()); code != contract.CodeOK {
		t.Fatalf("claimed job failed frozen contract job-v1 codec: %s", code)
	}
	if len(ticket.LeaseToken) != 64 || ticket.Job.LeaseToken != ticket.LeaseToken {
		t.Fatalf("lease token contract mismatch")
	}

	// Public endpoint while running shows state running and zero worker-only data.
	stPub, pubBody := env.getPublic(seed.JobID)
	if stPub != 200 || bytes.Contains(pubBody, []byte(ticket.LeaseToken)) || bytes.Contains(pubBody, []byte(`"leaseToken"`)) || bytes.Contains(pubBody, []byte(`"workerId"`)) {
		t.Fatalf("public running projection leaked worker fields: %d %s", stPub, string(pubBody))
	}

	// Renew over HTTP extends lease capped by deadline; stale sequence rejected.
	nowMs := env.srv.Clock().Now().UnixMilli()
	var ren RenewResponse
	env.postOK("/worker-lifecycle/v1/renew", env.token("worker-a", []string{"sysdesign_sim"}), RenewRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
		JobID:       seed.JobID, AttemptID: ticket.Job.AttemptID, Generation: 1,
		LeaseToken: ticket.LeaseToken, Sequence: 5,
	}, &ren)
	if ren.GrantedLeaseMs != 30000 || ren.LeaseExpiresAtMs != nowMs+30000 {
		t.Fatalf("unexpected lease grant: %+v", ren)
	}
	st, body := env.post("/worker-lifecycle/v1/renew", env.token("worker-a", []string{"sysdesign_sim"}), RenewRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
		JobID:       seed.JobID, AttemptID: ticket.Job.AttemptID, Generation: 1,
		LeaseToken: ticket.LeaseToken, Sequence: 5,
	})
	if st != 409 || !bytes.Contains(body, []byte(ErrStaleSequence)) {
		t.Fatalf("replayed sequence expected 409 %s, got %d %s", ErrStaleSequence, st, string(body))
	}

	// Deadline cap: set job deadline 8s from now -> renew of 30s capped to 8s.
	shortDeadline := env.srv.Clock().Now().Add(8 * time.Second).UTC().Format("2006-01-02T15:04:05.000Z")
	s := env.srv
	s.mu.Lock()
	rec := s.attempts[ticket.Job.AttemptID]
	rec.Job.DeadlineAt = &shortDeadline
	s.mu.Unlock()
	env.postOK("/worker-lifecycle/v1/renew", env.token("worker-a", []string{"sysdesign_sim"}), RenewRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
		JobID:       seed.JobID, AttemptID: ticket.Job.AttemptID, Generation: 1,
		LeaseToken: ticket.LeaseToken, Sequence: 6,
	}, &ren)
	if ren.GrantedLeaseMs != 8000 || ren.LeaseExpiresAtMs > nowMs+9000 {
		t.Fatalf("renew lease was not capped by job deadline: %+v", ren)
	}

	// Heartbeat reports active lease valid and moves claimed->running per state machine.
	env.postOK("/worker-lifecycle/v1/heartbeat", env.token("worker-a", []string{"sysdesign_sim"}), HeartbeatRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
		ActiveLeases: []LeaseRef{{
			JobID: seed.JobID, AttemptID: ticket.Job.AttemptID, Generation: 1,
			LeaseToken: ticket.LeaseToken, Sequence: 1,
		}},
	}, &hb)
	if len(hb.Acks) != 1 || !hb.Acks[0].LeaseValid || hb.Acks[0].CancelRequested {
		t.Fatalf("unexpected heartbeat acks: %+v", hb)
	}
	if hb.State != WorkerStateRunning {
		t.Fatalf("expected running worker state after active heartbeat, got %s", hb.State)
	}

	// Submit result (must have sequence >= last renew seq).
	var resResp ResultResponse
	env.postOK("/worker-lifecycle/v1/result", env.token("worker-a", []string{"sysdesign_sim"}), ResultRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
		Result: ResultReport{
			JobID: seed.JobID, RecordID: seed.RecordID, AttemptID: ticket.Job.AttemptID,
			Generation: 1, LeaseToken: ticket.LeaseToken, Sequence: 10,
			Mode: "system_design", Verdict: "AC", ReasonCode: "ACCEPTED",
		},
		IdempotencyKey: "res-idem-1",
	}, &resResp)
	if !resResp.Accepted || resResp.IdempotentReplay || resResp.Verdict != "AC" {
		t.Fatalf("unexpected result response: %+v", resResp)
	}
	if env.srv.AppliedResultCount() != 1 {
		t.Fatalf("applied result count expected 1, got %d", env.srv.AppliedResultCount())
	}

	// Replay same result with same idempotency key -> idempotent replay, count stays 1.
	env.postOK("/worker-lifecycle/v1/result", env.token("worker-a", []string{"sysdesign_sim"}), ResultRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
		Result: ResultReport{
			JobID: seed.JobID, RecordID: seed.RecordID, AttemptID: ticket.Job.AttemptID,
			Generation: 1, LeaseToken: ticket.LeaseToken, Sequence: 10,
			Mode: "system_design", Verdict: "AC", ReasonCode: "ACCEPTED",
		},
		IdempotencyKey: "res-idem-1",
	}, &resResp)
	if !resResp.IdempotentReplay || env.srv.AppliedResultCount() != 1 {
		t.Fatalf("idempotent replay failed: %+v count=%d", resResp, env.srv.AppliedResultCount())
	}

	// Same idempotency key with different payload verdict -> 409 conflict, original preserved.
	st, body = env.post("/worker-lifecycle/v1/result", env.token("worker-a", []string{"sysdesign_sim"}), ResultRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
		Result: ResultReport{
			JobID: seed.JobID, RecordID: seed.RecordID, AttemptID: ticket.Job.AttemptID,
			Generation: 1, LeaseToken: ticket.LeaseToken, Sequence: 10,
			Mode: "system_design", Verdict: "WA", ReasonCode: "WRONG_ANSWER",
		},
		IdempotencyKey: "res-idem-1",
	})
	if st != 409 || !bytes.Contains(body, []byte(ErrResultConflict)) {
		t.Fatalf("conflicting idempotency key expected 409 %s, got %d %s", ErrResultConflict, st, string(body))
	}

	// Public final projection has AC, no leaseToken / workerId / attemptId / generation / worker host.
	_, pubBody = env.getPublic(seed.JobID)
	for _, forbidden := range [][]byte{[]byte(ticket.LeaseToken), []byte(`"leaseToken"`), []byte(`"workerId"`), []byte(`"attemptId"`), []byte(`"generation"`), []byte("sandbox")} {
		if bytes.Contains(pubBody, forbidden) {
			t.Fatalf("public finished JSON contains forbidden %q: %s", string(forbidden), string(pubBody))
		}
	}
	if !bytes.Contains(pubBody, []byte(`"verdict":"AC"`)) || !bytes.Contains(pubBody, []byte(`"state":"finished"`)) {
		t.Fatalf("public finished JSON missing verdict/state: %s", string(pubBody))
	}
}

func TestPhase46HTTPTwoPhaseCancelRejectsLateResultAndHeartbeatSignalsCancel(t *testing.T) {
	env := newTestEnv(t)
	env.register("worker-c", 1)
	seed := baseJob("bbbbbbbbbbbbbbbbbbbbbbbb")
	_ = env.srv.SeedJob(seed)
	ticket := env.claimOne("worker-c")

	// Cancel request phase (confirm=false) marks cancelRequested without freeing result slot.
	var cRes CancelResponse
	env.postOK("/worker-lifecycle/v1/cancel", env.token("worker-c", []string{"sysdesign_sim"}), CancelRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
		JobID:       seed.JobID, AttemptID: ticket.Job.AttemptID, Confirm: false, ReasonCode: "USER_CANCEL",
	}, &cRes)
	if cRes.State != "cancelling" || !cRes.CancelRequested {
		t.Fatalf("cancel request phase wrong: %+v", cRes)
	}

	// Worker learns cancellation via heartbeat ack.
	var hb HeartbeatResponse
	env.postOK("/worker-lifecycle/v1/heartbeat", env.token("worker-c", []string{"sysdesign_sim"}), HeartbeatRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
		ActiveLeases: []LeaseRef{{
			JobID: seed.JobID, AttemptID: ticket.Job.AttemptID, Generation: 1,
			LeaseToken: ticket.LeaseToken, Sequence: 2,
		}},
	}, &hb)
	if len(hb.Acks) != 1 || !hb.Acks[0].CancelRequested {
		t.Fatalf("heartbeat did not propagate cancelRequested: %+v", hb)
	}

	// Result arriving between cancel request and confirm is rejected (ERR_CANCEL_IN_PROGRESS).
	st, body := env.post("/worker-lifecycle/v1/result", env.token("worker-c", []string{"sysdesign_sim"}), ResultRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
		Result: ResultReport{
			JobID: seed.JobID, RecordID: seed.RecordID, AttemptID: ticket.Job.AttemptID,
			Generation: 1, LeaseToken: ticket.LeaseToken, Sequence: 3,
			Mode: "system_design", Verdict: "AC", ReasonCode: "ACCEPTED",
		},
		IdempotencyKey: "cancel-race-result",
	})
	if st != 409 || !bytes.Contains(body, []byte(ErrCancelInProgress)) {
		t.Fatalf("result during cancelling expected 409 %s, got %d %s", ErrCancelInProgress, st, string(body))
	}

	// Worker confirms cancellation -> terminal cancelled, public state cancelled.
	env.postOK("/worker-lifecycle/v1/cancel", env.token("worker-c", []string{"sysdesign_sim"}), CancelRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
		JobID:       seed.JobID, AttemptID: ticket.Job.AttemptID, Confirm: true, ReasonCode: "USER_CANCEL",
	}, &cRes)
	if cRes.State != "cancelled" {
		t.Fatalf("expected cancelled state, got %+v", cRes)
	}
	_, pubBody := env.getPublic(seed.JobID)
	if !bytes.Contains(pubBody, []byte(`"state":"cancelled"`)) || bytes.Contains(pubBody, []byte(`"verdict"`)) {
		t.Fatalf("cancelled public view wrong: %s", string(pubBody))
	}

	// Late result after cancel confirm rejected 409 ERR_ATTEMPT_CANCELLED and 0 applied results.
	st, body = env.post("/worker-lifecycle/v1/result", env.token("worker-c", []string{"sysdesign_sim"}), ResultRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
		Result: ResultReport{
			JobID: seed.JobID, RecordID: seed.RecordID, AttemptID: ticket.Job.AttemptID,
			Generation: 1, LeaseToken: ticket.LeaseToken, Sequence: 4,
			Mode: "system_design", Verdict: "AC", ReasonCode: "ACCEPTED",
		},
		IdempotencyKey: "late-after-cancel",
	})
	if st != 409 || !bytes.Contains(body, []byte(ErrAttemptCancelled)) || env.srv.AppliedResultCount() != 0 {
		t.Fatalf("late result after cancel not blocked: %d %s count=%d", st, string(body), env.srv.AppliedResultCount())
	}
	// Renew after cancel rejected.
	st, _ = env.post("/worker-lifecycle/v1/renew", env.token("worker-c", []string{"sysdesign_sim"}), RenewRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
		JobID:       seed.JobID, AttemptID: ticket.Job.AttemptID, Generation: 1,
		LeaseToken: ticket.LeaseToken, Sequence: 7,
	})
	if st != 409 {
		t.Fatalf("renew after cancel expected 409, got %d", st)
	}
}

func TestPhase46HTTPLeaseExpiryRequeueBumpsGenerationAndRejectsOldWorker(t *testing.T) {
	env := newTestEnv(t)
	env.register("worker-old", 1)
	env.register("worker-new", 1)
	seed := baseJob("cccccccccccccccccccccccc")
	_ = env.srv.SeedJob(seed)
	oldTicket := env.claimOne("worker-old")

	// Advance clock past 30s lease expiry; old worker renew is rejected ERR_LEASE_EXPIRED.
	env.srv.Clock().Advance(31 * time.Second)
	st, body := env.post("/worker-lifecycle/v1/renew", env.token("worker-old", []string{"sysdesign_sim"}), RenewRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-old", Profile: "sysdesign_sim"},
		JobID:       seed.JobID, AttemptID: oldTicket.Job.AttemptID, Generation: 1,
		LeaseToken: oldTicket.LeaseToken, Sequence: 1,
	})
	if st != 409 || !bytes.Contains(body, []byte(ErrLeaseExpired)) {
		t.Fatalf("expired lease renew expected 409 ERR_LEASE_EXPIRED, got %d %s", st, string(body))
	}

	// Re-seed/requeue the job and claim by another worker -> generation 2 and new leaseToken.
	_ = env.srv.SeedJob(seed)
	newTicket := env.claimOne("worker-new")
	if newTicket.Job.Generation != 2 || newTicket.LeaseToken == oldTicket.LeaseToken {
		t.Fatalf("re-claim did not bump generation or rotate leaseToken: %+v", newTicket)
	}

	// Old worker late result rejected with ERR_INVALID_GENERATION; new worker result accepted.
	st, body = env.post("/worker-lifecycle/v1/result", env.token("worker-old", []string{"sysdesign_sim"}), ResultRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-old", Profile: "sysdesign_sim"},
		Result: ResultReport{
			JobID: seed.JobID, RecordID: seed.RecordID, AttemptID: oldTicket.Job.AttemptID,
			Generation: 1, LeaseToken: oldTicket.LeaseToken, Sequence: 1,
			Mode: "system_design", Verdict: "AC", ReasonCode: "ACCEPTED",
		},
		IdempotencyKey: "old-worker-late",
	})
	if st != 404 && st != 409 {
		t.Fatalf("old attempt result expected 404/409, got %d %s", st, string(body))
	}

	var resRespLocal ResultResponse
	env.postOK("/worker-lifecycle/v1/result", env.token("worker-new", []string{"sysdesign_sim"}), ResultRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-new", Profile: "sysdesign_sim"},
		Result: ResultReport{
			JobID: seed.JobID, RecordID: seed.RecordID, AttemptID: newTicket.Job.AttemptID,
			Generation: 2, LeaseToken: newTicket.LeaseToken, Sequence: 1,
			Mode: "system_design", Verdict: "WA", ReasonCode: "MISMATCH",
		},
		IdempotencyKey: "new-worker-res",
	}, &resRespLocal)
	_ = resRespLocal
	if env.srv.AppliedResultCount() != 1 {
		t.Fatalf("expected 1 applied result, got %d", env.srv.AppliedResultCount())
	}
	verdict, _, _, _ := env.srv.JobRecordSnapshotForTest(seed.JobID)
	if verdict != "WA" {
		t.Fatalf("old worker result overwrote current verdict: %s", verdict)
	}
}

func TestPhase46HTTPAuthWorkerBindingProfileAllowlistAndStrictVersion(t *testing.T) {
	env := newTestEnv(t)
	env.register("worker-auth-1", 1)
	seed := baseJob("dddddddddddddddddddddddd")
	_ = env.srv.SeedJob(seed)
	ticket := env.claimOne("worker-auth-1")

	// Missing token -> 401.
	st, _ := env.post("/worker-lifecycle/v1/heartbeat", "", HeartbeatRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-auth-1", Profile: "sysdesign_sim"},
	})
	if st != 401 {
		t.Fatalf("missing token expected 401 got %d", st)
	}

	// Valid token of worker-auth-1 presented with payload workerId=other -> 403 ERR_AUTH_WORKER_MISMATCH (no claim leak).
	st, body := env.post("/worker-lifecycle/v1/claim", env.token("worker-auth-1", []string{"sysdesign_sim"}), ClaimRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "other-worker", Profile: "sysdesign_sim"}, MaxJobs: 1,
	})
	if st != 403 || !bytes.Contains(body, []byte("ERR_AUTH_WORKER_MISMATCH")) || bytes.Contains(body, []byte(`"jobs":[{`)) {
		t.Fatalf("worker mismatch claim expected 403 without jobs, got %d %s", st, string(body))
	}

	// Token whose profileAllowlist does not include requested profile -> 403 ERR_AUTH_PROFILE_FORBIDDEN.
	st, body = env.post("/worker-lifecycle/v1/claim", env.token("worker-auth-1", []string{"python"}), ClaimRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-auth-1", Profile: "sysdesign_sim"}, MaxJobs: 1,
	})
	if st != 403 || !bytes.Contains(body, []byte("ERR_AUTH_PROFILE_FORBIDDEN")) {
		t.Fatalf("profile allowlist violation expected 403, got %d %s", st, string(body))
	}

	// Profile allowed in token but NOT certified on host -> 403 (G6 uncertified runtime blocked).
	srvUncert, err := NewServer(ServerConfig{
		Secret: testSecret, CertifiedProfiles: []string{"python"}, LeaseDurationMs: 30000,
	})
	if err != nil {
		t.Fatal(err)
	}
	now := srvUncert.Clock().Now().Unix()
	tokUncert, _ := contract.SignServiceToken(contract.ServiceTokenClaims{
		WorkerID: "w-u", ProfileAllowlist: []string{"mysql"}, IssuedAtUnix: now, ExpiresAtUnix: now + 120,
	}, testSecret)
	req, _ := http.NewRequest(http.MethodPost, "/worker-lifecycle/v1/register", bytes.NewReader([]byte(
		`{"schemaVersion":"worker-lifecycle-v1","workerId":"w-u","profile":"mysql","slots":1}`,
	)))
	req.Header.Set("Authorization", "Bearer "+tokUncert)
	rr := httptest.NewRecorder()
	srvUncert.Handler().ServeHTTP(rr, req)
	if rr.Code != 403 {
		t.Fatalf("uncertified host profile expected 403, got %d", rr.Code)
	}

	// Unknown schemaVersion rejected cleanly (never falls into default branch), missing workerId rejected.
	st, body = env.post("/worker-lifecycle/v1/heartbeat", env.token("worker-auth-1", []string{"sysdesign_sim"}), HeartbeatRequest{
		BaseRequest: BaseRequest{SchemaVersion: "worker-lifecycle-v99", WorkerID: "worker-auth-1", Profile: "sysdesign_sim"},
	})
	if st != 400 || !bytes.Contains(body, []byte(contract.ErrUnsupportedVersion)) {
		t.Fatalf("unknown schemaVersion expected 400 ERR_UNSUPPORTED_VERSION, got %d %s", st, string(body))
	}
	st, body = env.post("/worker-lifecycle/v1/heartbeat", env.token("worker-auth-1", []string{"sysdesign_sim"}), map[string]any{
		"schemaVersion": SchemaVersion, "profile": "sysdesign_sim",
	})
	if st != 400 || !bytes.Contains(body, []byte(contract.ErrMissingField)) {
		t.Fatalf("missing workerId expected 400 ERR_MISSING_FIELD, got %d %s", st, string(body))
	}
	// Unknown extra field rejected by strict DisallowUnknownFields.
	raw, _ := json.Marshal(HeartbeatRequest{BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-auth-1", Profile: "sysdesign_sim"}})
	rawMap := map[string]any{}
	_ = json.Unmarshal(raw, &rawMap)
	rawMap["unexpectedAdminFlag"] = true
	bm, _ := json.Marshal(rawMap)
	req2, _ := http.NewRequest(http.MethodPost, env.url+"/worker-lifecycle/v1/heartbeat", bytes.NewReader(bm))
	req2.Header.Set("Authorization", "Bearer "+env.token("worker-auth-1", []string{"sysdesign_sim"}))
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp2.Body.Close()
	if resp2.StatusCode != 400 {
		t.Fatalf("unknown extra field expected 400 got %d", resp2.StatusCode)
	}

	// Wrong mode result rejected with ERR_UNKNOWN_MODE (never grades wrong mode as learner verdict).
	st, body = env.post("/worker-lifecycle/v1/result", env.token("worker-auth-1", []string{"sysdesign_sim"}), ResultRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-auth-1", Profile: "sysdesign_sim"},
		Result: ResultReport{
			JobID: seed.JobID, RecordID: seed.RecordID, AttemptID: ticket.Job.AttemptID,
			Generation: 1, LeaseToken: ticket.LeaseToken, Sequence: 1,
			Mode: "sql_query", Verdict: "AC", ReasonCode: "ACCEPTED",
		},
		IdempotencyKey: "wrong-mode-result",
	})
	if st != 400 || !bytes.Contains(body, []byte(contract.ErrUnknownMode)) {
		t.Fatalf("wrong mode result expected 400 ERR_UNKNOWN_MODE, got %d %s", st, string(body))
	}
}

func TestPhase46HTTPInfraErrorBecomesSENeverLearnerVerdictAndPublicClean(t *testing.T) {
	env := newTestEnv(t)
	env.register("worker-infra", 1)
	seed := baseJob("eeeeeeeeeeeeeeeeeeeeeeee")
	_ = env.srv.SeedJob(seed)
	ticket := env.claimOne("worker-infra")

	// Worker reports WA together with infraErrorCode + secret detail -> normalized to SE + INFRA_ERROR.
	infraCode := "GOJUDGE_UNAVAILABLE"
	secretDetail := "dial tcp 10.0.0.55:9000 password=hunter2 CANARY_SOURCE_SECRET_123"
	s := env.srv
	s.mu.Lock()
	s.attempts[ticket.Job.AttemptID].RawInfraErrorDetail = secretDetail
	s.attempts[ticket.Job.AttemptID].RawStderrSnippet = secretDetail
	s.mu.Unlock()

	var res ResultResponse
	env.postOK("/worker-lifecycle/v1/result", env.token("worker-infra", []string{"sysdesign_sim"}), ResultRequest{
		BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-infra", Profile: "sysdesign_sim"},
		Result: ResultReport{
			JobID: seed.JobID, RecordID: seed.RecordID, AttemptID: ticket.Job.AttemptID,
			Generation: 1, LeaseToken: ticket.LeaseToken, Sequence: 1,
			Mode: "system_design", Verdict: "WA", ReasonCode: "lowercase internal detail secret", InfraErrorCode: &infraCode,
		},
		IdempotencyKey: "infra-1",
	}, &res)
	if res.Verdict != "SE" {
		t.Fatalf("infraErrorCode != null must yield SE, got %s", res.Verdict)
	}
	_, pubBody := env.getPublic(seed.JobID)
	for _, canary := range []string{"hunter2", "CANARY_SOURCE_SECRET_123", "10.0.0.55", infraCode, ticket.LeaseToken, `"leaseToken"`} {
		if strings.Contains(string(pubBody), canary) {
			t.Fatalf("public JSON leaked %q: %s", canary, string(pubBody))
		}
	}
	if !bytes.Contains(pubBody, []byte(`"verdict":"SE"`)) || !bytes.Contains(pubBody, []byte(`"reasonCode":"INFRA_ERROR"`)) {
		t.Fatalf("public SE mapping wrong: %s", string(pubBody))
	}
}

func TestPhase46HTTPConcurrentDuplicateResultCountedOnce(t *testing.T) {
	env := newTestEnv(t)
	env.register("worker-conc", 1)
	seed := baseJob("ffffffffffffffffffffffff")
	_ = env.srv.SeedJob(seed)
	ticket := env.claimOne("worker-conc")

	const goroutines = 24
	var wg sync.WaitGroup
	errs := make(chan error, goroutines)
	var okCount int
	var mu sync.Mutex

	for i := 0; i < goroutines; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			st, body := env.post("/worker-lifecycle/v1/result", env.token("worker-conc", []string{"sysdesign_sim"}), ResultRequest{
				BaseRequest: BaseRequest{SchemaVersion: SchemaVersion, WorkerID: "worker-conc", Profile: "sysdesign_sim"},
				Result: ResultReport{
					JobID: seed.JobID, RecordID: seed.RecordID, AttemptID: ticket.Job.AttemptID,
					Generation: 1, LeaseToken: ticket.LeaseToken, Sequence: 1,
					Mode: "system_design", Verdict: "AC", ReasonCode: "ACCEPTED",
				},
				IdempotencyKey: "concurrent-dup-key",
			})
			if st != 200 {
				errs <- fmt.Errorf("expected 200 got %d: %s", st, string(body))
				return
			}
			var rr ResultResponse
			if err := json.Unmarshal(body, &rr); err != nil {
				errs <- err
				return
			}
			mu.Lock()
			if !rr.IdempotentReplay {
				okCount++
			}
			mu.Unlock()
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
	if okCount != 1 || env.srv.AppliedResultCount() != 1 {
		t.Fatalf("concurrent duplicate result applied %d non-replay responses / total %d, expected 1", okCount, env.srv.AppliedResultCount())
	}
}
