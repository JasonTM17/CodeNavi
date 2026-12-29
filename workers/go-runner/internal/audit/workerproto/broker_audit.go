//go:build audit

package workerprotoaudit

import (
	"codenavi.dev/workers/go-runner/internal/workerproto"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
)

// Phase 16 audit constants. The clock instant matches the frozen fixtures /
// Node reference / Python codec default NOW ("2027-01-01T00:00:00.000Z").
const (
	phase16NowLiteral   = "2027-01-01T00:00:00.000Z"
	phase16MaxBytes     = 1 << 20
	phase16DeadlineFmt  = "2006-01-02T15:04:05.000Z"
	phase16LeaseMs      = int64(30000)
	phase16FixtureLimit = int64(64)
)

var phase16Secret = []byte("phase16-job-broker-audit-secret-32b")

// Phase16ProtocolAnchor records the frozen Phase 09 / milestone 04 contract
// references used by this independent trial broker audit.
type Phase16ProtocolAnchor struct {
	Phase09JobSchema             string   `json:"phase09JobSchema"`
	Phase09SchemaVersion         string   `json:"phase09SchemaVersion"`
	Phase09FixturesManifest      string   `json:"phase09FixturesManifest"`
	Milestone04LifecycleProtocol string   `json:"milestone04LifecycleProtocol"`
	Milestone04IsolationProfiles string   `json:"milestone04IsolationProfiles"`
	BrokerImplementation         string   `json:"brokerImplementation"`
	BrokerMode                   string   `json:"brokerMode"`
	EndpointsVerified            []string `json:"endpointsVerified"`
	EndpointCount                int      `json:"endpointCount"`
	ListenerHost                 string   `json:"listenerHost"`
	EphemeralPortAllocated       bool     `json:"ephemeralPortAllocated"`
	ForbiddenPort8888Used        bool     `json:"forbiddenPort8888Used"`
}

// Phase16FixtureDecision is one codec verdict for one manifest fixture.
type Phase16FixtureDecision struct {
	File            string `json:"file"`
	Envelope        string `json:"envelope"`
	ExpectValid     bool   `json:"expectValid"`
	Accepted        bool   `json:"accepted"`
	Code            string `json:"code"`
	MatchesManifest bool   `json:"matchesManifest"`
}

// Phase16FixtureSummary aggregates the Go codec fixture verdicts.
type Phase16FixtureSummary struct {
	Total                  int      `json:"total"`
	ExpectedValidCount     int      `json:"expectedValidCount"`
	ExpectedInvalidCount   int      `json:"expectedInvalidCount"`
	GoAcceptedCount        int      `json:"goAcceptedCount"`
	GoRejectedCount        int      `json:"goRejectedCount"`
	GoMatchesManifestCount int      `json:"goMatchesManifestCount"`
	GoDistinctCodesSorted  []string `json:"goDistinctCodesSorted"`
}

// Phase16LimitCheck is one measured broker limit or guard observation.
type Phase16LimitCheck struct {
	ID         string `json:"id"`
	Surface    string `json:"surface"`
	HTTPStatus int    `json:"httpStatus"`
	Code       string `json:"code"`
	Detail     string `json:"detail"`
	Passed     bool   `json:"passed"`
}

// Phase16LimitSummary counts measured limit checks.
type Phase16LimitSummary struct {
	Total  int `json:"total"`
	Passed int `json:"passed"`
	Failed int `json:"failed"`
}

// Phase16RoundTrip captures the claim ticket -> job-v1 -> result-v1 round trip.
type Phase16RoundTrip struct {
	ClaimedJobPassesJobV1               bool   `json:"claimedJobPassesJobV1"`
	ClaimedJobCode                      string `json:"claimedJobCode"`
	ClaimedJobMaxBytesCode              string `json:"claimedJobMaxBytesCode"`
	LeaseTokenLength                    int    `json:"leaseTokenLength"`
	AttemptIDLength                     int    `json:"attemptIdLength"`
	JobGeneration                       int64  `json:"jobGeneration"`
	JobSequence                         int64  `json:"jobSequence"`
	RenewGrantedLeaseMs                 int64  `json:"renewGrantedLeaseMs"`
	ResultEnvelopePassesResultV1        bool   `json:"resultEnvelopePassesResultV1"`
	ResultEnvelopeCode                  string `json:"resultEnvelopeCode"`
	ResultAccepted                      bool   `json:"resultAccepted"`
	ResultAcceptedVerdict               string `json:"resultAcceptedVerdict"`
	AppliedResultCountAfterFirstResult  int    `json:"appliedResultCountAfterFirstResult"`
	ReplayIdempotent                    bool   `json:"replayIdempotent"`
	ConflictRejected                    bool   `json:"conflictRejected"`
	ConflictCode                        string `json:"conflictCode"`
	AppliedResultCountAfterConflict     int    `json:"appliedResultCountAfterConflict"`
	PublicRunningLeaksWorkerOnly        bool   `json:"publicRunningLeaksWorkerOnly"`
	PublicFinishedLeaksWorkerOnly       bool   `json:"publicFinishedLeaksWorkerOnly"`
	PublicFinishedState                 string `json:"publicFinishedState"`
	PublicFinishedVerdict               string `json:"publicFinishedVerdict"`
	InfraRawWaRejectedByContract        bool   `json:"infraRawWaRejectedByContract"`
	InfraRawWaContractCode              string `json:"infraRawWaContractCode"`
	InfraNormalizedSeAcceptedByContract bool   `json:"infraNormalizedSeAcceptedByContract"`
	InfraNormalizedSeContractCode       string `json:"infraNormalizedSeContractCode"`
	InfraServerNormalizedVerdict        string `json:"infraServerNormalizedVerdict"`
	InfraPublicReasonCode               string `json:"infraPublicReasonCode"`
}

// Phase16CancelConsistency captures the two-phase cancel / late result race.
type Phase16CancelConsistency struct {
	RequestPhaseState                string `json:"requestPhaseState"`
	RequestPhaseCancelRequested      bool   `json:"requestPhaseCancelRequested"`
	HeartbeatCancelSignaled          bool   `json:"heartbeatCancelSignaled"`
	HeartbeatLeaseValid              bool   `json:"heartbeatLeaseValid"`
	ResultDuringCancelStatus         int    `json:"resultDuringCancelStatus"`
	ResultDuringCancelCode           string `json:"resultDuringCancelCode"`
	ConfirmPhaseState                string `json:"confirmPhaseState"`
	ConfirmPhaseCancelRequested      bool   `json:"confirmPhaseCancelRequested"`
	LateResultStatus                 int    `json:"lateResultStatus"`
	LateResultCode                   string `json:"lateResultCode"`
	RenewAfterCancelStatus           int    `json:"renewAfterCancelStatus"`
	RenewAfterCancelCode             string `json:"renewAfterCancelCode"`
	AppliedResultCount               int    `json:"appliedResultCount"`
	PublicStateAfterCancel           string `json:"publicStateAfterCancel"`
	PublicHasVerdictAfterCancel      bool   `json:"publicHasVerdictAfterCancel"`
	PublicLeaksWorkerOnlyAfterCancel bool   `json:"publicLeaksWorkerOnlyAfterCancel"`
	SlotReusableAfterConfirm         bool   `json:"slotReusableAfterConfirm"`
}

// Phase16SizeCaps captures pre-decode max-bytes and HTTP body size caps.
type Phase16SizeCaps struct {
	JobFixtureFile              string `json:"jobFixtureFile"`
	JobFixtureBytes             int    `json:"jobFixtureBytes"`
	JobAtExactLimitCode         string `json:"jobAtExactLimitCode"`
	JobOverLimitByOneCode       string `json:"jobOverLimitByOneCode"`
	ResultFixtureFile           string `json:"resultFixtureFile"`
	ResultFixtureBytes          int    `json:"resultFixtureBytes"`
	ResultAtExactLimitCode      string `json:"resultAtExactLimitCode"`
	ResultOverLimitByOneCode    string `json:"resultOverLimitByOneCode"`
	CodecMaxBytesBoundaryPassed bool   `json:"codecMaxBytesBoundaryPassed"`
	HTTPBodyMaxBytesLimit       int    `json:"httpBodyMaxBytesLimit"`
	HTTPBodyOver1MiBStatus      int    `json:"httpBodyOver1MiBStatus"`
	HTTPBodyOver1MiBCode        string `json:"httpBodyOver1MiBCode"`
}

// Phase16Boundaries lists explicit NOT_RUN and scope boundaries.
type Phase16Boundaries struct {
	SpringLive                 string `json:"springLive"`
	ExternalSandboxLinux       string `json:"externalSandboxLinux"`
	G6Certification            string `json:"g6Certification"`
	GitHubActionsCi            string `json:"githubActionsCi"`
	HumanStudy                 string `json:"humanStudy"`
	BrokerPersistence          string `json:"brokerPersistence"`
	ForbiddenPort8888Used      bool   `json:"forbiddenPort8888Used"`
	UntrackedAppsServerTouched bool   `json:"untrackedAppsServerTouched"`
}

// BrokerPhase16Audit is the deterministic, JSON-able Phase 16 item 0 audit result.
type BrokerPhase16Audit struct {
	SchemaVersion     int                      `json:"schemaVersion"`
	EvidenceClass     string                   `json:"evidenceClass"`
	ProtocolAnchor    Phase16ProtocolAnchor    `json:"protocolAnchor"`
	FixtureDecisions  []Phase16FixtureDecision `json:"fixtureDecisions"`
	FixtureSummary    Phase16FixtureSummary    `json:"fixtureSummary"`
	Limits            []Phase16LimitCheck      `json:"limits"`
	LimitSummary      Phase16LimitSummary      `json:"limitSummary"`
	RoundTrip         Phase16RoundTrip         `json:"roundTrip"`
	CancelConsistency Phase16CancelConsistency `json:"cancelConsistency"`
	SizeCaps          Phase16SizeCaps          `json:"sizeCaps"`
	Boundaries        Phase16Boundaries        `json:"boundaries"`
}

type phase16ManifestCase struct {
	File        string `json:"file"`
	Envelope    string `json:"envelope"`
	ExpectValid bool   `json:"expectValid"`
}

type phase16Manifest struct {
	Contract      string                `json:"contract"`
	SchemaVersion string                `json:"schemaVersion"`
	Cases         []phase16ManifestCase `json:"cases"`
}

type phase16Env struct {
	srv    *workerproto.Server
	ts     *httptest.Server
	url    string
	client *http.Client
}

func phase16Now() time.Time {
	t, _ := time.Parse("2006-01-02T15:04:05.000Z", phase16NowLiteral)
	return t
}

func normalizePhase16LF(raw []byte) []byte {
	return bytes.ReplaceAll(raw, []byte("\r\n"), []byte("\n"))
}

func newPhase16Env() (*phase16Env, error) {
	srv, err := workerproto.NewServer(workerproto.ServerConfig{
		Secret:              phase16Secret,
		CertifiedProfiles:   []string{"sysdesign_sim", "python"},
		LeaseDurationMs:     phase16LeaseMs,
		HeartbeatIntervalMs: 5000,
	})
	if err != nil {
		return nil, err
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	host, port, err := net.SplitHostPort(ln.Addr().String())
	if err != nil || host != "127.0.0.1" || port == "8888" || port == "" {
		_ = ln.Close()
		return nil, errors.New("phase16 listener must be 127.0.0.1 ephemeral and never port 8888")
	}
	ts := httptest.NewUnstartedServer(srv.Handler())
	_ = ts.Listener.Close()
	ts.Listener = ln
	ts.Start()
	return &phase16Env{
		srv:    srv,
		ts:     ts,
		url:    ts.URL,
		client: &http.Client{Timeout: 15 * time.Second},
	}, nil
}

func (e *phase16Env) close() {
	if e != nil && e.ts != nil {
		e.ts.Close()
	}
}

func (e *phase16Env) token(workerID string, profiles []string) (string, error) {
	now := e.srv.Clock().Now().Unix()
	return contract.SignServiceToken(contract.ServiceTokenClaims{
		WorkerID:         workerID,
		ProfileAllowlist: profiles,
		IssuedAtUnix:     now,
		ExpiresAtUnix:    now + 180,
	}, phase16Secret)
}

func (e *phase16Env) postRaw(path, token string, raw []byte) (int, []byte, error) {
	req, err := http.NewRequest(http.MethodPost, e.url+path, bytes.NewReader(raw))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := e.client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, nil, err
	}
	return resp.StatusCode, body, nil
}

func (e *phase16Env) postJSON(path, token string, payload any) (int, []byte, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return 0, nil, err
	}
	return e.postRaw(path, token, raw)
}

func (e *phase16Env) get(path string) (int, []byte, error) {
	resp, err := e.client.Get(e.url + path)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, nil, err
	}
	return resp.StatusCode, body, nil
}

func phase16ErrorCode(body []byte) string {
	var er workerproto.ErrorResponse
	if err := json.Unmarshal(body, &er); err == nil && er.Code != "" {
		return er.Code
	}
	return ""
}

func phase16BaseJob(jobID string) contract.JobEnvelopeV1 {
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

func (e *phase16Env) register(workerID, profile string, slots int, allowProfiles []string) (int, []byte, error) {
	tok, err := e.token(workerID, allowProfiles)
	if err != nil {
		return 0, nil, err
	}
	return e.postJSON("/worker-lifecycle/v1/register", tok, workerproto.RegisterRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: workerID, Profile: profile},
		Slots:       slots,
	})
}

func (e *phase16Env) registerOK(workerID, profile string, slots int) error {
	st, body, err := e.register(workerID, profile, slots, []string{profile})
	if err != nil {
		return err
	}
	if st != 200 {
		return fmt.Errorf("register %s: status %d body %s", workerID, st, string(body))
	}
	return nil
}

func (e *phase16Env) claim(workerID, profile string, maxJobs int) (int, []byte, error) {
	tok, err := e.token(workerID, []string{profile})
	if err != nil {
		return 0, nil, err
	}
	return e.postJSON("/worker-lifecycle/v1/claim", tok, workerproto.ClaimRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: workerID, Profile: profile},
		MaxJobs:     maxJobs,
	})
}

func (e *phase16Env) claimOne(workerID string, maxJobs int) (workerproto.ClaimResponse, int, []byte, error) {
	var out workerproto.ClaimResponse
	st, body, err := e.claim(workerID, "sysdesign_sim", maxJobs)
	if err != nil {
		return out, st, body, err
	}
	if st == 200 {
		_ = json.Unmarshal(body, &out)
	}
	return out, st, body, nil
}

func phase16HasWorkerOnlyLeak(body []byte, leaseToken string) bool {
	if leaseToken != "" && bytes.Contains(body, []byte(leaseToken)) {
		return true
	}
	lower := strings.ToLower(string(body))
	for _, key := range workerproto.WorkerOnlyFieldDenylist {
		if strings.Contains(lower, `"`+strings.ToLower(key)+`":`) {
			return true
		}
	}
	return strings.Contains(lower, "sandbox")
}

func runPhase16Fixtures(rootDir string) ([]Phase16FixtureDecision, error) {
	dir := filepath.Join(rootDir, "packages", "contracts", "fixtures", "judging")
	manifestRaw, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return nil, err
	}
	var manifest phase16Manifest
	if err := json.Unmarshal(manifestRaw, &manifest); err != nil {
		return nil, err
	}
	now := phase16Now()
	decisions := make([]Phase16FixtureDecision, 0, len(manifest.Cases))
	for _, c := range manifest.Cases {
		rawFile, err := os.ReadFile(filepath.Join(dir, c.File))
		if err != nil {
			return nil, err
		}
		raw := normalizePhase16LF(rawFile)
		var code string
		switch c.Envelope {
		case "JobEnvelopeV1":
			_, code = contract.DecodeAndValidateJobMaxBytes(raw, now, phase16MaxBytes)
		case "ResultEnvelopeV1":
			_, code = contract.ValidateResultMaxBytes(raw, phase16MaxBytes)
		default:
			return nil, fmt.Errorf("unknown fixture envelope %q for %s", c.Envelope, c.File)
		}
		accepted := code == contract.CodeOK
		decisions = append(decisions, Phase16FixtureDecision{
			File:            c.File,
			Envelope:        c.Envelope,
			ExpectValid:     c.ExpectValid,
			Accepted:        accepted,
			Code:            code,
			MatchesManifest: accepted == c.ExpectValid,
		})
	}
	return decisions, nil
}

func summarizePhase16Fixtures(decisions []Phase16FixtureDecision) Phase16FixtureSummary {
	summary := Phase16FixtureSummary{
		Total:                 len(decisions),
		GoDistinctCodesSorted: []string{},
	}
	seen := map[string]bool{}
	for _, d := range decisions {
		if d.ExpectValid {
			summary.ExpectedValidCount++
		} else {
			summary.ExpectedInvalidCount++
		}
		if d.Accepted {
			summary.GoAcceptedCount++
		} else {
			summary.GoRejectedCount++
		}
		if d.MatchesManifest {
			summary.GoMatchesManifestCount++
		}
		if !seen[d.Code] {
			seen[d.Code] = true
			summary.GoDistinctCodesSorted = append(summary.GoDistinctCodesSorted, d.Code)
		}
	}
	sort.Strings(summary.GoDistinctCodesSorted)
	return summary
}

func runPhase16AuthChecks() ([]Phase16LimitCheck, error) {
	env, err := newPhase16Env()
	if err != nil {
		return nil, err
	}
	defer env.close()

	checks := make([]Phase16LimitCheck, 0, 12)

	// 1. Missing token -> 401 ERR_SERVICE_AUTH.
	st, body, err := env.postJSON("/worker-lifecycle/v1/heartbeat", "", workerproto.HeartbeatRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
	})
	if err != nil {
		return nil, err
	}
	code := phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "auth_missing_token_rejected", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("missingAuthorizationHeader;status=%d;code=%s", st, code),
		Passed: st == 401 && code == workerproto.ErrAuthRequired,
	})

	// 2. Forged token signed with a different secret -> 401 ERR_SERVICE_AUTH.
	now := env.srv.Clock().Now().Unix()
	forged, err := contract.SignServiceToken(contract.ServiceTokenClaims{
		WorkerID: "worker-a", ProfileAllowlist: []string{"sysdesign_sim"},
		IssuedAtUnix: now, ExpiresAtUnix: now + 180,
	}, []byte("wrong-secret-phase16-audit-32bytes"))
	if err != nil {
		return nil, err
	}
	st, body, err = env.postJSON("/worker-lifecycle/v1/heartbeat", forged, workerproto.HeartbeatRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
	})
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "auth_forged_token_rejected", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("wrongHmacSecret;status=%d;code=%s", st, code),
		Passed: st == 401 && code == workerproto.ErrAuthRequired,
	})

	if err := env.registerOK("worker-a", "sysdesign_sim", 2); err != nil {
		return nil, err
	}

	// 3. Valid token for worker-a presented with body workerId=worker-b -> 403 mismatch, 0 jobs.
	tokA, err := env.token("worker-a", []string{"sysdesign_sim"})
	if err != nil {
		return nil, err
	}
	st, body, err = env.postJSON("/worker-lifecycle/v1/claim", tokA, workerproto.ClaimRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-b", Profile: "sysdesign_sim"},
		MaxJobs:     1,
	})
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	leakedJob := bytes.Contains(body, []byte(`"jobs":[{`))
	checks = append(checks, Phase16LimitCheck{
		ID: "auth_worker_binding_mismatch_rejected", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("tokenWorker=worker-a;bodyWorker=worker-b;status=%d;code=%s;jobsReturned=%t", st, code, leakedJob),
		Passed: st == 403 && code == "ERR_AUTH_WORKER_MISMATCH" && !leakedJob,
	})

	// 4. Token profileAllowlist lacks requested profile -> 403 ERR_AUTH_PROFILE_FORBIDDEN.
	tokWrongProfile, err := env.token("worker-a", []string{"python"})
	if err != nil {
		return nil, err
	}
	st, body, err = env.postJSON("/worker-lifecycle/v1/claim", tokWrongProfile, workerproto.ClaimRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
		MaxJobs:     1,
	})
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "auth_token_profile_allowlist_enforced", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("tokenAllowlist=[python];requestedProfile=sysdesign_sim;status=%d;code=%s", st, code),
		Passed: st == 403 && code == "ERR_AUTH_PROFILE_FORBIDDEN",
	})

	// 5. Token allows mysql, host only certifies sysdesign_sim/python -> 403.
	st, body, err = env.register("worker-u", "mysql", 1, []string{"mysql"})
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "auth_host_uncertified_profile_rejected", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("tokenAllowlist=[mysql];hostCertified=[python,sysdesign_sim];status=%d;code=%s", st, code),
		Passed: st == 403 && code == "ERR_AUTH_PROFILE_FORBIDDEN",
	})

	// 6. Token allows python (certified) but worker-a registered only sysdesign_sim -> 403.
	st, body, err = env.postJSON("/worker-lifecycle/v1/claim", tokWrongProfile, workerproto.ClaimRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-a", Profile: "python"},
		MaxJobs:     1,
	})
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "claim_profile_not_in_worker_registered_profiles", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("workerRegistered=[sysdesign_sim];claimProfile=python;status=%d;code=%s", st, code),
		Passed: st == 403 && code == "ERR_AUTH_PROFILE_FORBIDDEN",
	})

	// 7. Valid token for unregistered worker -> 409 ERR_WORKER_NOT_REGISTERED.
	tokX, err := env.token("worker-x", []string{"sysdesign_sim"})
	if err != nil {
		return nil, err
	}
	st, body, err = env.postJSON("/worker-lifecycle/v1/claim", tokX, workerproto.ClaimRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-x", Profile: "sysdesign_sim"},
		MaxJobs:     1,
	})
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "claim_unregistered_worker_rejected", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("workerRegistered=false;status=%d;code=%s", st, code),
		Passed: st == 409 && code == workerproto.CodeWorkerNotRegistered,
	})

	// 8. Unknown lifecycle schemaVersion -> 400 ERR_UNSUPPORTED_VERSION.
	st, body, err = env.postRaw("/worker-lifecycle/v1/claim", tokA, []byte(
		`{"schemaVersion":"worker-lifecycle-v99","workerId":"worker-a","profile":"sysdesign_sim","maxJobs":1}`,
	))
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "lifecycle_unknown_schema_version_rejected", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("schemaVersion=worker-lifecycle-v99;status=%d;code=%s", st, code),
		Passed: st == 400 && code == contract.ErrUnsupportedVersion,
	})

	// 9. Missing workerId -> 400 ERR_MISSING_FIELD.
	st, body, err = env.postRaw("/worker-lifecycle/v1/heartbeat", tokA, []byte(
		`{"schemaVersion":"worker-lifecycle-v1","profile":"sysdesign_sim"}`,
	))
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "lifecycle_missing_worker_id_rejected", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("workerId=absent;status=%d;code=%s", st, code),
		Passed: st == 400 && code == contract.ErrMissingField,
	})

	// 10. Unknown extra field -> 400 ERR_INVALID_FIELD (strict DisallowUnknownFields).
	hbRaw, err := json.Marshal(workerproto.HeartbeatRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-a", Profile: "sysdesign_sim"},
	})
	if err != nil {
		return nil, err
	}
	hbMap := map[string]any{}
	if err := json.Unmarshal(hbRaw, &hbMap); err != nil {
		return nil, err
	}
	hbMap["unexpectedAdminFlag"] = true
	st, body, err = env.postJSON("/worker-lifecycle/v1/heartbeat", tokA, hbMap)
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "lifecycle_unknown_field_rejected", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("extraField=unexpectedAdminFlag;status=%d;code=%s", st, code),
		Passed: st == 400 && code == contract.ErrInvalidField,
	})

	// 11. Register slots outside 1..64 -> 400 ERR_INVALID_FIELD.
	st, body, err = env.register("worker-s0", "sysdesign_sim", 0, []string{"sysdesign_sim"})
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "register_slots_out_of_range_rejected", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("slots=0;allowedRange=1..%d;status=%d;code=%s", phase16FixtureLimit, st, code),
		Passed: st == 400 && code == contract.ErrInvalidField,
	})

	// 12. Claim maxJobs outside 0..8 -> 400 ERR_INVALID_FIELD.
	st, body, err = env.claim("worker-a", "sysdesign_sim", 9)
	if err != nil {
		return nil, err
	}
	code = phase16ErrorCode(body)
	checks = append(checks, Phase16LimitCheck{
		ID: "claim_max_jobs_out_of_range_rejected", Surface: "http", HTTPStatus: st, Code: code,
		Detail: fmt.Sprintf("maxJobs=9;allowedRange=0..8;status=%d;code=%s", st, code),
		Passed: st == 400 && code == contract.ErrInvalidField,
	})

	// 13. SeedJob with unapproved runtimeId "c" rejected by frozen job-v1 codec.
	badRuntime := phase16BaseJob("a1b2c3d4e5f60718293a4b5c")
	badRuntime.RuntimeID = "c"
	seedErr := env.srv.SeedJob(badRuntime)
	seedCode := ""
	if seedErr != nil {
		for _, candidate := range []string{
			contract.ErrInvalidField, contract.ErrUnsupportedVersion, contract.ErrDeadlineExpired,
		} {
			if strings.Contains(seedErr.Error(), candidate) {
				seedCode = candidate
				break
			}
		}
	}
	claimAfterBad, claimSt, _, err := env.claimOne("worker-a", 1)
	if err != nil {
		return nil, err
	}
	checks = append(checks, Phase16LimitCheck{
		ID: "seed_job_unapproved_runtime_rejected", Surface: "seed", HTTPStatus: 0, Code: seedCode,
		Detail: fmt.Sprintf("runtimeId=c;seedErr=%t;subsequentClaimStatus=%d;claimJobs=%d", seedErr != nil, claimSt, len(claimAfterBad.Jobs)),
		Passed: seedErr != nil && seedCode == contract.ErrInvalidField && claimSt == 200 && len(claimAfterBad.Jobs) == 0,
	})

	// 14. SeedJob with unknown job schemaVersion rejected.
	badVersion := phase16BaseJob("b2c3d4e5f60718293a4b5c6d")
	badVersion.SchemaVersion = "job-v2"
	seedErr2 := env.srv.SeedJob(badVersion)
	seedCode2 := ""
	if seedErr2 != nil && strings.Contains(seedErr2.Error(), contract.ErrUnsupportedVersion) {
		seedCode2 = contract.ErrUnsupportedVersion
	}
	checks = append(checks, Phase16LimitCheck{
		ID: "seed_job_unknown_schema_version_rejected", Surface: "seed", HTTPStatus: 0, Code: seedCode2,
		Detail: fmt.Sprintf("schemaVersion=job-v2;seedErr=%t;code=%s", seedErr2 != nil, seedCode2),
		Passed: seedErr2 != nil && seedCode2 == contract.ErrUnsupportedVersion,
	})

	return checks, nil
}

func runPhase16SlotAndRenewChecks() ([]Phase16LimitCheck, error) {
	checks := make([]Phase16LimitCheck, 0, 6)

	// A. Per-worker slot limit caps claim to free slots and returns empty jobs (not an error).
	{
		env, err := newPhase16Env()
		if err != nil {
			return nil, err
		}
		if err := env.registerOK("worker-s", "sysdesign_sim", 1); err != nil {
			env.close()
			return nil, err
		}
		if err := env.srv.SeedJob(phase16BaseJob("d4d4d4d4d4d4d4d4d4d4d4d4")); err != nil {
			env.close()
			return nil, err
		}
		if err := env.srv.SeedJob(phase16BaseJob("d5d5d5d5d5d5d5d5d5d5d5d5")); err != nil {
			env.close()
			return nil, err
		}
		first, st1, _, err := env.claimOne("worker-s", 8)
		if err != nil {
			env.close()
			return nil, err
		}
		second, st2, _, err := env.claimOne("worker-s", 1)
		if err != nil {
			env.close()
			return nil, err
		}
		afterResultJobs := 0
		if len(first.Jobs) == 1 {
			ticket := first.Jobs[0]
			tok, err := env.token("worker-s", []string{"sysdesign_sim"})
			if err != nil {
				env.close()
				return nil, err
			}
			stRes, bodyRes, err := env.postJSON("/worker-lifecycle/v1/result", tok, workerproto.ResultRequest{
				BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-s", Profile: "sysdesign_sim"},
				Result: workerproto.ResultReport{
					JobID: ticket.Job.JobID, RecordID: ticket.Job.RecordID, AttemptID: ticket.Job.AttemptID,
					Generation: ticket.Job.Generation, LeaseToken: ticket.LeaseToken, Sequence: 10,
					Mode: "system_design", Verdict: "AC", ReasonCode: "ACCEPTED",
				},
				IdempotencyKey: "phase16-slot-result-1",
			})
			if err != nil {
				env.close()
				return nil, err
			}
			if stRes != 200 {
				env.close()
				return nil, fmt.Errorf("slot result status %d body %s", stRes, string(bodyRes))
			}
			third, _, _, err := env.claimOne("worker-s", 1)
			if err != nil {
				env.close()
				return nil, err
			}
			afterResultJobs = len(third.Jobs)
		}
		env.close()
		checks = append(checks, Phase16LimitCheck{
			ID: "claim_slot_limit_caps_to_free_slots", Surface: "http", HTTPStatus: st1, Code: "OK",
			Detail: fmt.Sprintf("slots=1;queued=2;maxJobs=8;firstClaimStatus=%d;firstClaimJobs=%d;secondClaimStatus=%d;secondClaimJobs=%d;afterResultClaimJobs=%d;noSlotErrorCodeEmitted=true",
				st1, len(first.Jobs), st2, len(second.Jobs), afterResultJobs),
			Passed: st1 == 200 && len(first.Jobs) == 1 && st2 == 200 && len(second.Jobs) == 0 && afterResultJobs == 1,
		})
	}

	// B. Lease renewal capped by jobDeadlineMs hard deadline.
	{
		env, err := newPhase16Env()
		if err != nil {
			return nil, err
		}
		if err := env.registerOK("worker-r", "sysdesign_sim", 1); err != nil {
			env.close()
			return nil, err
		}
		job := phase16BaseJob("e6e6e6e6e6e6e6e6e6e6e6e6")
		dl := env.srv.Clock().Now().Add(8 * time.Second).UTC().Format(phase16DeadlineFmt)
		job.DeadlineAt = &dl
		if err := env.srv.SeedJob(job); err != nil {
			env.close()
			return nil, err
		}
		ticketResp, stClaim, _, err := env.claimOne("worker-r", 1)
		if err != nil || stClaim != 200 || len(ticketResp.Jobs) != 1 {
			env.close()
			return nil, fmt.Errorf("deadline claim failed: st=%d err=%v", stClaim, err)
		}
		ticket := ticketResp.Jobs[0]
		tok, err := env.token("worker-r", []string{"sysdesign_sim"})
		if err != nil {
			env.close()
			return nil, err
		}
		nowMs := env.srv.Clock().Now().UnixMilli()
		makeRenew := func(seq int64) workerproto.RenewRequest {
			return workerproto.RenewRequest{
				BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-r", Profile: "sysdesign_sim"},
				JobID:       job.JobID, AttemptID: ticket.Job.AttemptID, Generation: ticket.Job.Generation,
				LeaseToken: ticket.LeaseToken, Sequence: seq,
			}
		}
		var ren1 workerproto.RenewResponse
		st1, body1, err := env.postJSON("/worker-lifecycle/v1/renew", tok, makeRenew(1))
		if err != nil {
			env.close()
			return nil, err
		}
		if st1 == 200 {
			_ = json.Unmarshal(body1, &ren1)
		}
		env.close()
		checks = append(checks, Phase16LimitCheck{
			ID: "renew_lease_capped_by_job_deadline", Surface: "http", HTTPStatus: st1, Code: "OK",
			Detail: fmt.Sprintf("leaseDurationMs=%d;jobDeadlineRemainingMs=8000;status=%d;grantedLeaseMs=%d;leaseExpiresAtEqualsDeadline=%t",
				phase16LeaseMs, st1, ren1.GrantedLeaseMs, ren1.LeaseExpiresAtMs == nowMs+8000),
			Passed: st1 == 200 && ren1.GrantedLeaseMs == 8000 && ren1.LeaseExpiresAtMs == nowMs+8000,
		})

		// Advance to T+7s: remaining lease must shrink to 1000ms (still capped by deadline).
		env2, err := newPhase16Env()
		if err != nil {
			return nil, err
		}
		if err := env2.registerOK("worker-r", "sysdesign_sim", 1); err != nil {
			env2.close()
			return nil, err
		}
		job2 := phase16BaseJob("e7e7e7e7e7e7e7e7e7e7e7e7")
		dl2 := env2.srv.Clock().Now().Add(8 * time.Second).UTC().Format(phase16DeadlineFmt)
		job2.DeadlineAt = &dl2
		if err := env2.srv.SeedJob(job2); err != nil {
			env2.close()
			return nil, err
		}
		tr2, _, _, err := env2.claimOne("worker-r", 1)
		if err != nil || len(tr2.Jobs) != 1 {
			env2.close()
			return nil, fmt.Errorf("deadline2 claim failed: %v", err)
		}
		t2 := tr2.Jobs[0]
		tok2, err := env2.token("worker-r", []string{"sysdesign_sim"})
		if err != nil {
			env2.close()
			return nil, err
		}
		env2.srv.Clock().Advance(7 * time.Second)
		var ren2 workerproto.RenewResponse
		st2, body2, err := env2.postJSON("/worker-lifecycle/v1/renew", tok2, workerproto.RenewRequest{
			BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-r", Profile: "sysdesign_sim"},
			JobID:       job2.JobID, AttemptID: t2.Job.AttemptID, Generation: t2.Job.Generation,
			LeaseToken: t2.LeaseToken, Sequence: 2,
		})
		if err != nil {
			env2.close()
			return nil, err
		}
		if st2 == 200 {
			_ = json.Unmarshal(body2, &ren2)
		}
		env2.srv.Clock().Advance(2 * time.Second)
		st3, body3, err := env2.postJSON("/worker-lifecycle/v1/renew", tok2, workerproto.RenewRequest{
			BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-r", Profile: "sysdesign_sim"},
			JobID:       job2.JobID, AttemptID: t2.Job.AttemptID, Generation: t2.Job.Generation,
			LeaseToken: t2.LeaseToken, Sequence: 3,
		})
		if err != nil {
			env2.close()
			return nil, err
		}
		code3 := phase16ErrorCode(body3)
		env2.close()
		checks = append(checks, Phase16LimitCheck{
			ID: "renew_cannot_extend_past_deadline", Surface: "http", HTTPStatus: st3, Code: code3,
			Detail: fmt.Sprintf("renewAtT7sStatus=%d;renewAtT7sGrantedMs=%d;renewAfterDeadlineStatus=%d;renewAfterDeadlineCode=%s",
				st2, ren2.GrantedLeaseMs, st3, code3),
			Passed: st2 == 200 && ren2.GrantedLeaseMs == 1000 && st3 == 409 && code3 == workerproto.ErrLeaseExpired,
		})
	}

	// C. Renew rejects replayed sequence.
	{
		env, err := newPhase16Env()
		if err != nil {
			return nil, err
		}
		if err := env.registerOK("worker-q", "sysdesign_sim", 1); err != nil {
			env.close()
			return nil, err
		}
		job := phase16BaseJob("a8a8a8a8a8a8a8a8a8a8a8a8")
		if err := env.srv.SeedJob(job); err != nil {
			env.close()
			return nil, err
		}
		tr, _, _, err := env.claimOne("worker-q", 1)
		if err != nil || len(tr.Jobs) != 1 {
			env.close()
			return nil, fmt.Errorf("stale renew claim failed: %v", err)
		}
		ticket := tr.Jobs[0]
		tok, err := env.token("worker-q", []string{"sysdesign_sim"})
		if err != nil {
			env.close()
			return nil, err
		}
		req := workerproto.RenewRequest{
			BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-q", Profile: "sysdesign_sim"},
			JobID:       job.JobID, AttemptID: ticket.Job.AttemptID, Generation: ticket.Job.Generation,
			LeaseToken: ticket.LeaseToken, Sequence: 5,
		}
		st1, _, err := env.postJSON("/worker-lifecycle/v1/renew", tok, req)
		if err != nil {
			env.close()
			return nil, err
		}
		st2, body2, err := env.postJSON("/worker-lifecycle/v1/renew", tok, req)
		if err != nil {
			env.close()
			return nil, err
		}
		code := phase16ErrorCode(body2)
		env.close()
		checks = append(checks, Phase16LimitCheck{
			ID: "renew_rejects_replayed_sequence", Surface: "http", HTTPStatus: st2, Code: code,
			Detail: fmt.Sprintf("firstRenewStatus=%d;replaySequence=5;replayStatus=%d;replayCode=%s", st1, st2, code),
			Passed: st1 == 200 && st2 == 409 && code == workerproto.ErrStaleSequence,
		})
	}

	// D. Claim skips/drops a queued job whose deadline already elapsed.
	{
		env, err := newPhase16Env()
		if err != nil {
			return nil, err
		}
		if err := env.registerOK("worker-e", "sysdesign_sim", 1); err != nil {
			env.close()
			return nil, err
		}
		job := phase16BaseJob("c9c9c9c9c9c9c9c9c9c9c9c9")
		dl := env.srv.Clock().Now().Add(5 * time.Second).UTC().Format(phase16DeadlineFmt)
		job.DeadlineAt = &dl
		if err := env.srv.SeedJob(job); err != nil {
			env.close()
			return nil, err
		}
		env.srv.Clock().Advance(6 * time.Second)
		resp, st, _, err := env.claimOne("worker-e", 1)
		if err != nil {
			env.close()
			return nil, err
		}
		queueLen := env.srv.QueueLen()
		env.close()
		checks = append(checks, Phase16LimitCheck{
			ID: "claim_never_leases_expired_deadline_job", Surface: "http", HTTPStatus: st, Code: "OK",
			Detail: fmt.Sprintf("seededDeadlineMs=5000;advancedMs=6000;claimStatus=%d;claimJobs=%d;queueLenAfterClaim=%d",
				st, len(resp.Jobs), queueLen),
			Passed: st == 200 && len(resp.Jobs) == 0 && queueLen == 0,
		})
	}

	return checks, nil
}

func runPhase16CancelChecks() (Phase16CancelConsistency, []Phase16LimitCheck, error) {
	out := Phase16CancelConsistency{}
	checks := make([]Phase16LimitCheck, 0, 4)
	env, err := newPhase16Env()
	if err != nil {
		return out, nil, err
	}
	defer env.close()
	if err := env.registerOK("worker-c", "sysdesign_sim", 1); err != nil {
		return out, nil, err
	}
	job := phase16BaseJob("c3c3c3c3c3c3c3c3c3c3c3c3")
	if err := env.srv.SeedJob(job); err != nil {
		return out, nil, err
	}
	tr, _, _, err := env.claimOne("worker-c", 1)
	if err != nil || len(tr.Jobs) != 1 {
		return out, nil, fmt.Errorf("cancel claim failed: %v", err)
	}
	ticket := tr.Jobs[0]
	tok, err := env.token("worker-c", []string{"sysdesign_sim"})
	if err != nil {
		return out, nil, err
	}

	// Public running status must not leak worker-only fields.
	stPubRunning, pubRunning, err := env.get("/worker-lifecycle/v1/public-jobs/" + job.JobID)
	if err != nil {
		return out, nil, err
	}
	runningLeak := stPubRunning != 200 || phase16HasWorkerOnlyLeak(pubRunning, ticket.LeaseToken) || !bytes.Contains(pubRunning, []byte(`"state":"running"`))

	// Unknown public job -> 404 ERR_JOB_NOT_FOUND.
	stUnknown, bodyUnknown, err := env.get("/worker-lifecycle/v1/public-jobs/000000000000000000000000")
	if err != nil {
		return out, nil, err
	}
	codeUnknown := phase16ErrorCode(bodyUnknown)
	checks = append(checks, Phase16LimitCheck{
		ID: "public_job_unknown_returns_404", Surface: "http", HTTPStatus: stUnknown, Code: codeUnknown,
		Detail: fmt.Sprintf("unknownJobId;status=%d;code=%s", stUnknown, codeUnknown),
		Passed: stUnknown == 404 && codeUnknown == workerproto.ErrJobNotFound,
	})

	// Cancel request phase (confirm=false).
	var cancelReq workerproto.CancelResponse
	stReq, bodyReq, err := env.postJSON("/worker-lifecycle/v1/cancel", tok, workerproto.CancelRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
		JobID:       job.JobID, AttemptID: ticket.Job.AttemptID, Confirm: false, ReasonCode: "USER_CANCEL",
	})
	if err != nil {
		return out, nil, err
	}
	if stReq == 200 {
		_ = json.Unmarshal(bodyReq, &cancelReq)
	}
	out.RequestPhaseState = cancelReq.State
	out.RequestPhaseCancelRequested = cancelReq.CancelRequested

	// Heartbeat signals cancelRequested and lease valid.
	var hb workerproto.HeartbeatResponse
	stHb, bodyHb, err := env.postJSON("/worker-lifecycle/v1/heartbeat", tok, workerproto.HeartbeatRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
		ActiveLeases: []workerproto.LeaseRef{{
			JobID: job.JobID, AttemptID: ticket.Job.AttemptID, Generation: ticket.Job.Generation,
			LeaseToken: ticket.LeaseToken, Sequence: 2,
		}},
	})
	if err != nil {
		return out, nil, err
	}
	if stHb == 200 {
		_ = json.Unmarshal(bodyHb, &hb)
	}
	if len(hb.Acks) == 1 {
		out.HeartbeatCancelSignaled = hb.Acks[0].CancelRequested
		out.HeartbeatLeaseValid = hb.Acks[0].LeaseValid
	}

	// Result arriving while cancelling is rejected ERR_CANCEL_IN_PROGRESS.
	makeResult := func(seq int64, verdict, reason, idem string) workerproto.ResultRequest {
		return workerproto.ResultRequest{
			BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
			Result: workerproto.ResultReport{
				JobID: job.JobID, RecordID: job.RecordID, AttemptID: ticket.Job.AttemptID,
				Generation: ticket.Job.Generation, LeaseToken: ticket.LeaseToken, Sequence: seq,
				Mode: "system_design", Verdict: verdict, ReasonCode: reason,
			},
			IdempotencyKey: idem,
		}
	}
	stMid, bodyMid, err := env.postJSON("/worker-lifecycle/v1/result", tok, makeResult(3, "AC", "ACCEPTED", "phase16-cancel-mid"))
	if err != nil {
		return out, nil, err
	}
	out.ResultDuringCancelStatus = stMid
	out.ResultDuringCancelCode = phase16ErrorCode(bodyMid)

	// Cancel confirm phase (confirm=true) -> terminal cancelled.
	var cancelConf workerproto.CancelResponse
	stConf, bodyConf, err := env.postJSON("/worker-lifecycle/v1/cancel", tok, workerproto.CancelRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
		JobID:       job.JobID, AttemptID: ticket.Job.AttemptID, Confirm: true, ReasonCode: "USER_CANCEL",
	})
	if err != nil {
		return out, nil, err
	}
	if stConf == 200 {
		_ = json.Unmarshal(bodyConf, &cancelConf)
	}
	out.ConfirmPhaseState = cancelConf.State
	out.ConfirmPhaseCancelRequested = cancelConf.CancelRequested

	// Late result after cancel -> 409 ERR_ATTEMPT_CANCELLED, applied count stays 0.
	stLate, bodyLate, err := env.postJSON("/worker-lifecycle/v1/result", tok, makeResult(4, "AC", "ACCEPTED", "phase16-cancel-late"))
	if err != nil {
		return out, nil, err
	}
	out.LateResultStatus = stLate
	out.LateResultCode = phase16ErrorCode(bodyLate)

	// Renew after cancel -> 409 ERR_ATTEMPT_CANCELLED.
	stRen, bodyRen, err := env.postJSON("/worker-lifecycle/v1/renew", tok, workerproto.RenewRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-c", Profile: "sysdesign_sim"},
		JobID:       job.JobID, AttemptID: ticket.Job.AttemptID, Generation: ticket.Job.Generation,
		LeaseToken: ticket.LeaseToken, Sequence: 7,
	})
	if err != nil {
		return out, nil, err
	}
	out.RenewAfterCancelStatus = stRen
	out.RenewAfterCancelCode = phase16ErrorCode(bodyRen)
	out.AppliedResultCount = env.srv.AppliedResultCount()

	// Public projection after cancel: cancelled, no verdict, no worker-only leak.
	stPubCancel, pubCancel, err := env.get("/worker-lifecycle/v1/public-jobs/" + job.JobID)
	if err != nil {
		return out, nil, err
	}
	var pubView workerproto.PublicJobStatusView
	if stPubCancel == 200 {
		_ = json.Unmarshal(pubCancel, &pubView)
	}
	out.PublicStateAfterCancel = pubView.State
	out.PublicHasVerdictAfterCancel = bytes.Contains(pubCancel, []byte(`"verdict"`))
	cancelLeak := phase16HasWorkerOnlyLeak(pubCancel, ticket.LeaseToken)
	out.PublicLeaksWorkerOnlyAfterCancel = cancelLeak

	// Slot must be reusable cleanly for another job after cancel confirm.
	if err := env.srv.SeedJob(phase16BaseJob("c4c4c4c4c4c4c4c4c4c4c4c4")); err != nil {
		return out, nil, err
	}
	next, stNext, _, err := env.claimOne("worker-c", 1)
	if err != nil {
		return out, nil, err
	}
	out.SlotReusableAfterConfirm = stNext == 200 && len(next.Jobs) == 1

	checks = append(checks, Phase16LimitCheck{
		ID: "cancel_race_blocks_result_and_late_result", Surface: "http", HTTPStatus: stMid, Code: out.ResultDuringCancelCode,
		Detail: fmt.Sprintf("requestState=%s;heartbeatCancelSignaled=%t;resultDuringCancel=%d/%s;confirmState=%s;lateResult=%d/%s;renewAfterCancel=%d/%s;appliedResults=%d;slotReusable=%t",
			out.RequestPhaseState, out.HeartbeatCancelSignaled, out.ResultDuringCancelStatus, out.ResultDuringCancelCode,
			out.ConfirmPhaseState, out.LateResultStatus, out.LateResultCode, out.RenewAfterCancelStatus, out.RenewAfterCancelCode,
			out.AppliedResultCount, out.SlotReusableAfterConfirm),
		Passed: out.RequestPhaseState == "cancelling" && out.RequestPhaseCancelRequested &&
			out.HeartbeatCancelSignaled && out.HeartbeatLeaseValid &&
			out.ResultDuringCancelStatus == 409 && out.ResultDuringCancelCode == workerproto.ErrCancelInProgress &&
			out.ConfirmPhaseState == "cancelled" && out.ConfirmPhaseCancelRequested &&
			out.LateResultStatus == 409 && out.LateResultCode == workerproto.ErrAttemptCancelled &&
			out.RenewAfterCancelStatus == 409 && out.RenewAfterCancelCode == workerproto.ErrAttemptCancelled &&
			out.AppliedResultCount == 0 && out.SlotReusableAfterConfirm,
	})
	checks = append(checks, Phase16LimitCheck{
		ID: "public_job_status_projection_clean", Surface: "http", HTTPStatus: stPubRunning, Code: "OK",
		Detail: fmt.Sprintf("runningLeak=%t;cancelledState=%s;cancelledHasVerdict=%t;cancelledLeak=%t",
			runningLeak, out.PublicStateAfterCancel, out.PublicHasVerdictAfterCancel, cancelLeak),
		Passed: !runningLeak && out.PublicStateAfterCancel == "cancelled" && !out.PublicHasVerdictAfterCancel && !cancelLeak,
	})
	return out, checks, nil
}

func phase16ResultEnvelope(job contract.JobEnvelopeV1, leaseToken string, sequence int64, verdict, reasonCode string, infra *string) contract.ResultEnvelopeV1 {
	runPhase := 10.0
	domainID := job.DomainID
	return contract.ResultEnvelopeV1{
		SchemaVersion:  contract.SchemaVersionV1,
		JobID:          job.JobID,
		RecordID:       job.RecordID,
		DomainID:       &domainID,
		AttemptID:      job.AttemptID,
		Generation:     job.Generation,
		LeaseToken:     leaseToken,
		Sequence:       sequence,
		Verdict:        verdict,
		ReasonCode:     reasonCode,
		InfraErrorCode: infra,
		PhaseTimingsMs: contract.PhaseTimingsMs{Run: &runPhase, Total: 12},
	}
}

func runPhase16RoundTrip() (Phase16RoundTrip, []Phase16LimitCheck, error) {
	out := Phase16RoundTrip{}
	checks := make([]Phase16LimitCheck, 0, 3)
	env, err := newPhase16Env()
	if err != nil {
		return out, nil, err
	}
	defer env.close()
	if err := env.registerOK("worker-h", "sysdesign_sim", 2); err != nil {
		return out, nil, err
	}
	job := phase16BaseJob("a1a1a1a1a1a1a1a1a1a1a1a1")
	if err := env.srv.SeedJob(job); err != nil {
		return out, nil, err
	}
	tr, stClaim, _, err := env.claimOne("worker-h", 1)
	if err != nil || stClaim != 200 || len(tr.Jobs) != 1 {
		return out, nil, fmt.Errorf("roundtrip claim failed: st=%d jobs=%d err=%v", stClaim, len(tr.Jobs), err)
	}
	ticket := tr.Jobs[0]
	out.LeaseTokenLength = len(ticket.LeaseToken)
	out.AttemptIDLength = len(ticket.Job.AttemptID)
	out.JobGeneration = ticket.Job.Generation
	out.JobSequence = ticket.Job.Sequence

	jobRaw, err := json.Marshal(ticket.Job)
	if err != nil {
		return out, nil, err
	}
	_, out.ClaimedJobCode = contract.DecodeAndValidateJob(jobRaw, env.srv.Clock().Now())
	_, out.ClaimedJobMaxBytesCode = contract.DecodeAndValidateJobMaxBytes(jobRaw, env.srv.Clock().Now(), phase16MaxBytes)
	out.ClaimedJobPassesJobV1 = out.ClaimedJobCode == contract.CodeOK && out.ClaimedJobMaxBytesCode == contract.CodeOK

	// Public running projection must never leak worker-only fields or the lease token.
	stPubRun, pubRun, err := env.get("/worker-lifecycle/v1/public-jobs/" + job.JobID)
	if err != nil {
		return out, nil, err
	}
	out.PublicRunningLeaksWorkerOnly = stPubRun != 200 ||
		phase16HasWorkerOnlyLeak(pubRun, ticket.LeaseToken) ||
		!bytes.Contains(pubRun, []byte(`"state":"running"`))

	// Renew sequence 5 then submit result sequence 10 (>= LastRenewSeq, > job sequence).
	tok, err := env.token("worker-h", []string{"sysdesign_sim"})
	if err != nil {
		return out, nil, err
	}
	var ren workerproto.RenewResponse
	stRen, bodyRen, err := env.postJSON("/worker-lifecycle/v1/renew", tok, workerproto.RenewRequest{
		BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-h", Profile: "sysdesign_sim"},
		JobID:       job.JobID, AttemptID: ticket.Job.AttemptID, Generation: ticket.Job.Generation,
		LeaseToken: ticket.LeaseToken, Sequence: 5,
	})
	if err != nil {
		return out, nil, err
	}
	if stRen == 200 {
		_ = json.Unmarshal(bodyRen, &ren)
	}
	out.RenewGrantedLeaseMs = ren.GrantedLeaseMs

	resultEnv := phase16ResultEnvelope(ticket.Job, ticket.LeaseToken, ticket.Job.Sequence+9, "AC", "ACCEPTED", nil)
	resEnvRaw, err := json.Marshal(resultEnv)
	if err != nil {
		return out, nil, err
	}
	_, out.ResultEnvelopeCode = contract.ValidateResult(resEnvRaw)
	out.ResultEnvelopePassesResultV1 = out.ResultEnvelopeCode == contract.CodeOK

	makeResultReq := func(verdict, reason, idem string, infra *string) workerproto.ResultRequest {
		return workerproto.ResultRequest{
			BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-h", Profile: "sysdesign_sim"},
			Result: workerproto.ResultReport{
				JobID: job.JobID, RecordID: job.RecordID, AttemptID: ticket.Job.AttemptID,
				Generation: ticket.Job.Generation, LeaseToken: ticket.LeaseToken, Sequence: 10,
				Mode: "system_design", Verdict: verdict, ReasonCode: reason, InfraErrorCode: infra,
			},
			IdempotencyKey: idem,
		}
	}
	var resResp workerproto.ResultResponse
	stRes, bodyRes, err := env.postJSON("/worker-lifecycle/v1/result", tok, makeResultReq("AC", "ACCEPTED", "phase16-res-1", nil))
	if err != nil {
		return out, nil, err
	}
	if stRes == 200 {
		_ = json.Unmarshal(bodyRes, &resResp)
	}
	out.ResultAccepted = resResp.Accepted
	out.ResultAcceptedVerdict = resResp.Verdict
	out.AppliedResultCountAfterFirstResult = env.srv.AppliedResultCount()

	var replayResp workerproto.ResultResponse
	stReplay, bodyReplay, err := env.postJSON("/worker-lifecycle/v1/result", tok, makeResultReq("AC", "ACCEPTED", "phase16-res-1", nil))
	if err != nil {
		return out, nil, err
	}
	if stReplay == 200 {
		_ = json.Unmarshal(bodyReplay, &replayResp)
	}
	out.ReplayIdempotent = stReplay == 200 && replayResp.IdempotentReplay

	stConflict, bodyConflict, err := env.postJSON("/worker-lifecycle/v1/result", tok, makeResultReq("WA", "WRONG_ANSWER", "phase16-res-1", nil))
	if err != nil {
		return out, nil, err
	}
	out.ConflictCode = phase16ErrorCode(bodyConflict)
	out.ConflictRejected = stConflict == 409 && out.ConflictCode == workerproto.ErrResultConflict
	out.AppliedResultCountAfterConflict = env.srv.AppliedResultCount()

	checks = append(checks, Phase16LimitCheck{
		ID: "result_idempotent_replay_and_conflict", Surface: "http", HTTPStatus: stConflict, Code: out.ConflictCode,
		Detail: fmt.Sprintf("firstStatus=%d;appliedAfterFirst=%d;replayStatus=%d;replayIdempotent=%t;conflictStatus=%d;conflictCode=%s;appliedAfterConflict=%d",
			stRes, out.AppliedResultCountAfterFirstResult, stReplay, out.ReplayIdempotent, stConflict, out.ConflictCode, out.AppliedResultCountAfterConflict),
		Passed: stRes == 200 && out.ResultAccepted && out.AppliedResultCountAfterFirstResult == 1 &&
			out.ReplayIdempotent && stConflict == 409 && out.ConflictCode == workerproto.ErrResultConflict &&
			out.AppliedResultCountAfterConflict == 1,
	})

	// Public finished view must be clean and carry final verdict AC.
	stPubFin, pubFin, err := env.get("/worker-lifecycle/v1/public-jobs/" + job.JobID)
	if err != nil {
		return out, nil, err
	}
	out.PublicFinishedLeaksWorkerOnly = phase16HasWorkerOnlyLeak(pubFin, ticket.LeaseToken)
	var pubFinView workerproto.PublicJobStatusView
	if stPubFin == 200 {
		_ = json.Unmarshal(pubFin, &pubFinView)
	}
	out.PublicFinishedState = pubFinView.State
	if pubFinView.Verdict != nil {
		out.PublicFinishedVerdict = *pubFinView.Verdict
	}

	// Wrong mode result on owned attempt -> 400 ERR_UNKNOWN_MODE.
	wrongMode := makeResultReq("AC", "ACCEPTED", "phase16-wrong-mode", nil)
	wrongMode.Result.Mode = "sql_query"
	stMode, bodyMode, err := env.postJSON("/worker-lifecycle/v1/result", tok, wrongMode)
	if err != nil {
		return out, nil, err
	}
	codeMode := phase16ErrorCode(bodyMode)
	checks = append(checks, Phase16LimitCheck{
		ID: "result_wrong_mode_rejected", Surface: "http", HTTPStatus: stMode, Code: codeMode,
		Detail: fmt.Sprintf("jobMode=system_design;reportedMode=sql_query;status=%d;code=%s", stMode, codeMode),
		Passed: stMode == 400 && codeMode == contract.ErrUnknownMode,
	})

	// Infra error must never be a learner verdict: contract rejects WA+infra; broker normalizes to SE.
	{
		infraEnv, err := newPhase16Env()
		if err != nil {
			return out, nil, err
		}
		if err := infraEnv.registerOK("worker-i", "sysdesign_sim", 1); err != nil {
			infraEnv.close()
			return out, nil, err
		}
		infraJob := phase16BaseJob("b2b2b2b2b2b2b2b2b2b2b2b2")
		if err := infraEnv.srv.SeedJob(infraJob); err != nil {
			infraEnv.close()
			return out, nil, err
		}
		itr, _, _, err := infraEnv.claimOne("worker-i", 1)
		if err != nil || len(itr.Jobs) != 1 {
			infraEnv.close()
			return out, nil, fmt.Errorf("infra claim failed: %v", err)
		}
		iticket := itr.Jobs[0]
		rawInfra := "GOJUDGE_UNAVAILABLE"
		rawEnv := phase16ResultEnvelope(iticket.Job, iticket.LeaseToken, 10, "WA", "SANDBOX_TIMEOUT", &rawInfra)
		rawEnvBytes, err := json.Marshal(rawEnv)
		if err != nil {
			infraEnv.close()
			return out, nil, err
		}
		_, out.InfraRawWaContractCode = contract.ValidateResult(rawEnvBytes)
		out.InfraRawWaRejectedByContract = out.InfraRawWaContractCode == contract.ErrInfraVerdictConflict

		itok, err := infraEnv.token("worker-i", []string{"sysdesign_sim"})
		if err != nil {
			infraEnv.close()
			return out, nil, err
		}
		var iresp workerproto.ResultResponse
		stInfra, bodyInfra, err := infraEnv.postJSON("/worker-lifecycle/v1/result", itok, workerproto.ResultRequest{
			BaseRequest: workerproto.BaseRequest{SchemaVersion: workerproto.SchemaVersion, WorkerID: "worker-i", Profile: "sysdesign_sim"},
			Result: workerproto.ResultReport{
				JobID: infraJob.JobID, RecordID: infraJob.RecordID, AttemptID: iticket.Job.AttemptID,
				Generation: iticket.Job.Generation, LeaseToken: iticket.LeaseToken, Sequence: 10,
				Mode: "system_design", Verdict: "WA", ReasonCode: "SANDBOX_TIMEOUT", InfraErrorCode: &rawInfra,
			},
			IdempotencyKey: "phase16-infra-1",
		})
		if err != nil {
			infraEnv.close()
			return out, nil, err
		}
		if stInfra == 200 {
			_ = json.Unmarshal(bodyInfra, &iresp)
		}
		out.InfraServerNormalizedVerdict = iresp.Verdict

		normEnv := phase16ResultEnvelope(iticket.Job, iticket.LeaseToken, 10, "SE", "INFRA_ERROR", &rawInfra)
		normBytes, err := json.Marshal(normEnv)
		if err != nil {
			infraEnv.close()
			return out, nil, err
		}
		_, out.InfraNormalizedSeContractCode = contract.ValidateResult(normBytes)
		out.InfraNormalizedSeAcceptedByContract = out.InfraNormalizedSeContractCode == contract.CodeOK

		_, pubInfra, err := infraEnv.get("/worker-lifecycle/v1/public-jobs/" + infraJob.JobID)
		if err != nil {
			infraEnv.close()
			return out, nil, err
		}
		var pubInfraView workerproto.PublicJobStatusView
		_ = json.Unmarshal(pubInfra, &pubInfraView)
		if pubInfraView.ReasonCode != nil {
			out.InfraPublicReasonCode = *pubInfraView.ReasonCode
		}
		infraEnv.close()
		checks = append(checks, Phase16LimitCheck{
			ID: "result_infra_error_normalizes_to_se", Surface: "http", HTTPStatus: stInfra, Code: out.InfraRawWaContractCode,
			Detail: fmt.Sprintf("rawWaPlusInfraContractCode=%s;serverVerdict=%s;publicReasonCode=%s;normalizedSeContractCode=%s",
				out.InfraRawWaContractCode, out.InfraServerNormalizedVerdict, out.InfraPublicReasonCode, out.InfraNormalizedSeContractCode),
			Passed: out.InfraRawWaRejectedByContract && out.InfraServerNormalizedVerdict == "SE" &&
				out.InfraPublicReasonCode == "INFRA_ERROR" && out.InfraNormalizedSeAcceptedByContract,
		})
	}

	return out, checks, nil
}

func runPhase16SizeCaps(rootDir string) (Phase16SizeCaps, error) {
	out := Phase16SizeCaps{
		JobFixtureFile:    "valid-submit-job.json",
		ResultFixtureFile: "valid-ac-result.json",
	}
	dir := filepath.Join(rootDir, "packages", "contracts", "fixtures", "judging")
	jobRawFile, err := os.ReadFile(filepath.Join(dir, out.JobFixtureFile))
	if err != nil {
		return out, err
	}
	jobRaw := normalizePhase16LF(jobRawFile)
	out.JobFixtureBytes = len(jobRaw)
	_, out.JobAtExactLimitCode = contract.DecodeAndValidateJobMaxBytes(jobRaw, phase16Now(), out.JobFixtureBytes)
	_, out.JobOverLimitByOneCode = contract.DecodeAndValidateJobMaxBytes(jobRaw, phase16Now(), out.JobFixtureBytes-1)

	resRawFile, err := os.ReadFile(filepath.Join(dir, out.ResultFixtureFile))
	if err != nil {
		return out, err
	}
	resRaw := normalizePhase16LF(resRawFile)
	out.ResultFixtureBytes = len(resRaw)
	_, out.ResultAtExactLimitCode = contract.ValidateResultMaxBytes(resRaw, out.ResultFixtureBytes)
	_, out.ResultOverLimitByOneCode = contract.ValidateResultMaxBytes(resRaw, out.ResultFixtureBytes-1)

	out.CodecMaxBytesBoundaryPassed = out.JobAtExactLimitCode == contract.CodeOK &&
		out.JobOverLimitByOneCode == contract.ErrPayloadTooLarge &&
		out.ResultAtExactLimitCode == contract.CodeOK &&
		out.ResultOverLimitByOneCode == contract.ErrPayloadTooLarge

	// Real HTTP body > 1 MiB -> 413 ERR_PAYLOAD_TOO_LARGE from MaxBytesReader.
	out.HTTPBodyMaxBytesLimit = phase16MaxBytes
	env, err := newPhase16Env()
	if err != nil {
		return out, err
	}
	defer env.close()
	tok, err := env.token("worker-body", []string{"sysdesign_sim"})
	if err != nil {
		return out, err
	}
	large := append([]byte(`{"schemaVersion":"worker-lifecycle-v1","workerId":"worker-body","profile":"sysdesign_sim","pad":"`),
		bytes.Repeat([]byte("x"), phase16MaxBytes)...)
	large = append(large, []byte(`"}`)...)
	st, body, err := env.postRaw("/worker-lifecycle/v1/heartbeat", tok, large)
	if err != nil {
		return out, err
	}
	out.HTTPBodyOver1MiBStatus = st
	out.HTTPBodyOver1MiBCode = phase16ErrorCode(body)
	return out, nil
}

// RunBrokerPhase16Audit runs the independent trial job broker over real HTTP on
// 127.0.0.1:0, measures the broker limits/guards, and validates every frozen
// job-v1 manifest fixture with the Go contract codec. The returned struct is
// deterministic (no wall-clock times, ports, or random lease tokens).
func RunBrokerPhase16Audit(rootDir string) (*BrokerPhase16Audit, error) {
	if strings.TrimSpace(rootDir) == "" {
		return nil, errors.New("rootDir is required")
	}
	decisions, err := runPhase16Fixtures(rootDir)
	if err != nil {
		return nil, err
	}

	limits := make([]Phase16LimitCheck, 0, 24)
	authChecks, err := runPhase16AuthChecks()
	if err != nil {
		return nil, err
	}
	limits = append(limits, authChecks...)
	slotChecks, err := runPhase16SlotAndRenewChecks()
	if err != nil {
		return nil, err
	}
	limits = append(limits, slotChecks...)
	cancelConsistency, cancelChecks, err := runPhase16CancelChecks()
	if err != nil {
		return nil, err
	}
	limits = append(limits, cancelChecks...)
	roundTrip, rtChecks, err := runPhase16RoundTrip()
	if err != nil {
		return nil, err
	}
	limits = append(limits, rtChecks...)
	sizeCaps, err := runPhase16SizeCaps(rootDir)
	if err != nil {
		return nil, err
	}

	sort.Slice(limits, func(i, j int) bool { return limits[i].ID < limits[j].ID })
	limitSummary := Phase16LimitSummary{Total: len(limits)}
	for _, c := range limits {
		if c.Passed {
			limitSummary.Passed++
		} else {
			limitSummary.Failed++
		}
	}

	audit := &BrokerPhase16Audit{
		SchemaVersion: 1,
		EvidenceClass: "phase16-independent-http-job-broker-limits-and-job-v1-codec-fixtures",
		ProtocolAnchor: Phase16ProtocolAnchor{
			Phase09JobSchema:             "packages/contracts/judging/job-v1.schema.json",
			Phase09SchemaVersion:         contract.SchemaVersionV1,
			Phase09FixturesManifest:      "packages/contracts/fixtures/judging/manifest.json",
			Milestone04LifecycleProtocol: workerproto.SchemaVersion,
			Milestone04IsolationProfiles: "packages/contracts/judging/isolation-profiles-v1.json",
			BrokerImplementation:         "workers/go-runner/internal/workerproto/server.go",
			BrokerMode:                   "in-memory trial coordinator (not production Spring/PostgreSQL)",
			EndpointsVerified: []string{
				"GET /worker-lifecycle/v1/public-jobs/{jobID}",
				"POST /worker-lifecycle/v1/cancel",
				"POST /worker-lifecycle/v1/claim",
				"POST /worker-lifecycle/v1/heartbeat",
				"POST /worker-lifecycle/v1/register",
				"POST /worker-lifecycle/v1/renew",
				"POST /worker-lifecycle/v1/result",
			},
			EndpointCount:          7,
			ListenerHost:           "127.0.0.1",
			EphemeralPortAllocated: true,
			ForbiddenPort8888Used:  false,
		},
		FixtureDecisions:  decisions,
		FixtureSummary:    summarizePhase16Fixtures(decisions),
		Limits:            limits,
		LimitSummary:      limitSummary,
		RoundTrip:         roundTrip,
		CancelConsistency: cancelConsistency,
		SizeCaps:          sizeCaps,
		Boundaries: Phase16Boundaries{
			SpringLive:                 "NOT_RUN",
			ExternalSandboxLinux:       "NOT_RUN_EXTERNAL_SANDBOX",
			G6Certification:            "NOT_RUN",
			GitHubActionsCi:            "NOT_RUN_CI",
			HumanStudy:                 "NOT_RUN_HUMAN_STUDY",
			BrokerPersistence:          "in-memory Go trial coordinator (server.go), not PostgreSQL production queue",
			ForbiddenPort8888Used:      false,
			UntrackedAppsServerTouched: false,
		},
	}

	// Add codec size-cap check into limits as a codec-surface row.
	audit.Limits = append(audit.Limits, Phase16LimitCheck{
		ID: "codec_max_bytes_exact_boundary", Surface: "codec", HTTPStatus: 0, Code: "OK",
		Detail: fmt.Sprintf("jobBytes=%d;jobAtLimit=%s;jobOverByOne=%s;resultBytes=%d;resultAtLimit=%s;resultOverByOne=%s;httpBodyLimit=%d;httpBodyOverLimitStatus=%d;httpBodyOverLimitCode=%s",
			sizeCaps.JobFixtureBytes, sizeCaps.JobAtExactLimitCode, sizeCaps.JobOverLimitByOneCode,
			sizeCaps.ResultFixtureBytes, sizeCaps.ResultAtExactLimitCode, sizeCaps.ResultOverLimitByOneCode,
			sizeCaps.HTTPBodyMaxBytesLimit, sizeCaps.HTTPBodyOver1MiBStatus, sizeCaps.HTTPBodyOver1MiBCode),
		Passed: sizeCaps.CodecMaxBytesBoundaryPassed &&
			sizeCaps.HTTPBodyOver1MiBStatus == 413 && sizeCaps.HTTPBodyOver1MiBCode == workerproto.ErrMaxBodyExceeded,
	})
	sort.Slice(audit.Limits, func(i, j int) bool { return audit.Limits[i].ID < audit.Limits[j].ID })
	audit.LimitSummary = Phase16LimitSummary{Total: len(audit.Limits)}
	for _, c := range audit.Limits {
		if c.Passed {
			audit.LimitSummary.Passed++
		} else {
			audit.LimitSummary.Failed++
		}
	}
	return audit, nil
}
