// Package workerbridge connects the independent worker-lifecycle-v1 broker to
// approved sandbox runtime profiles, lease-bound lifecycle execution,
// ResultEnvelopeV1 reporting and independent cleanup verification.
//
// Scope: benign local OS child processes on the host (g++ / CPython / Node.js)
// through sandbox.LifecycleRunner. Linux go-judge isolation is
// NOT_RUN_EXTERNAL_SANDBOX and Spring queue ownership is NOT_RUN_SPRING_LIVE.
package workerbridge

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
	"codenavi.dev/workers/go-runner/internal/sandbox"
	"codenavi.dev/workers/go-runner/internal/workerproto"
)

// Fixed approved resource limits and phase budgets for every bridged job.
const (
	FixedCPUQuotaMs       int64 = 5000
	FixedWallMs           int64 = 10000
	FixedMemoryLimitBytes int64 = 256 * 1024 * 1024
	FixedPidsLimit        int64 = 64
	FixedFsizeBytes       int64 = 8 * 1024 * 1024
	FixedNofile           int64 = 64
	FixedNetwork                = "none"

	FixedCompileTimeout       = 15 * time.Second
	FixedCleanupTimeout       = 2 * time.Second
	FixedMaxOutputBytes int64 = 64 * 1024

	BridgeLeaseDurationMs     int64 = 30000
	BridgeHeartbeatIntervalMs int64 = 5000
	BridgeServiceTokenTTLMs   int64 = 180000
)

// Bridge configuration errors map to ERR_INVALID_FIELD for rejected jobs.
var (
	ErrUnapprovedRuntime     = errors.New("runtimeId is not an approved job profile")
	ErrProfileMismatch       = errors.New("claimed profile does not match job runtimeId")
	ErrLimitsNotApproved     = errors.New("job limits do not match the fixed approved limits")
	ErrInvalidLeaseBinding   = errors.New("lease binding is invalid")
	ErrResultBindingMismatch = errors.New("result envelope does not match lease binding")
	ErrResultInfraVerdict    = errors.New("result infraErrorCode is only valid with verdict SE")
	ErrResultTimingBracket   = errors.New("result phaseTimingsMs total is smaller than a sub-phase")
)

var (
	reHex24 = regexp.MustCompile(`^[a-f0-9]{24}$`)
	reHex64 = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

// approvedJobProfiles is the intersection of job-v1 runtimes and the sandbox
// approved profile table, sorted lexicographically. Toolchain execution in this
// audit covers cpp/javascript/python; java resolves its argv but is NOT_RUN.
var approvedJobProfiles = map[string]string{
	"cpp":        "main.cpp",
	"java":       "Main.java",
	"javascript": "main.js",
	"python":     "main.py",
}

var approvedJobRuntimeOrder = []string{"cpp", "java", "javascript", "python"}

// ApprovedJobRuntimeIDs returns the sorted approved bridge runtime IDs.
func ApprovedJobRuntimeIDs() []string {
	return append([]string(nil), approvedJobRuntimeOrder...)
}

// FixedJobLimits returns a fresh copy of the fixed approved job-v1 limits.
func FixedJobLimits() contract.LimitsV1 {
	readonly := true
	return contract.LimitsV1{
		CPUQuotaMs:       FixedCPUQuotaMs,
		WallMs:           FixedWallMs,
		MemoryLimitBytes: FixedMemoryLimitBytes,
		PidsLimit:        FixedPidsLimit,
		FsizeBytes:       FixedFsizeBytes,
		Nofile:           FixedNofile,
		Network:          FixedNetwork,
		ReadonlyRootfs:   &readonly,
	}
}

// FixedLimitsLabel renders the fixed limits as a deterministic label.
func FixedLimitsLabel() string {
	return fmt.Sprintf(
		"cpuQuotaMs=%d;wallMs=%d;memoryLimitBytes=%d;pidsLimit=%d;fsizeBytes=%d;nofile=%d;network=%s;readonlyRootfs=true",
		FixedCPUQuotaMs, FixedWallMs, FixedMemoryLimitBytes, FixedPidsLimit, FixedFsizeBytes, FixedNofile, FixedNetwork,
	)
}

func limitsEqual(a, b contract.LimitsV1) bool {
	if a.CPUQuotaMs != b.CPUQuotaMs || a.WallMs != b.WallMs ||
		a.MemoryLimitBytes != b.MemoryLimitBytes || a.PidsLimit != b.PidsLimit ||
		a.FsizeBytes != b.FsizeBytes || a.Nofile != b.Nofile || a.Network != b.Network {
		return false
	}
	av := a.ReadonlyRootfs != nil && *a.ReadonlyRootfs
	bv := b.ReadonlyRootfs != nil && *b.ReadonlyRootfs
	return av == bv
}

// ApprovedExecutionConfig is the immutable configuration derived from a
// claimed job-v1 envelope and the approved local profile table.
type ApprovedExecutionConfig struct {
	RuntimeID      string
	Profile        string
	Mode           string
	SourceFile     string
	HasCompile     bool
	CompileArgv    []string
	RunArgv        []string
	Limits         contract.LimitsV1
	WallTimeout    time.Duration
	CompileTimeout time.Duration
	CleanupTimeout time.Duration
	MaxOutputBytes int64
}

func copyStrings(in []string) []string {
	out := make([]string, len(in))
	copy(out, in)
	return out
}

// BuildApprovedConfig converts a claimed job-v1 envelope into the approved
// execution configuration. The argv is produced ONLY by sandbox.BuildArgv from
// the fixed profile table; runtime/profile/limits mismatches are rejected.
func BuildApprovedConfig(job contract.JobEnvelopeV1, claimedProfile string) (ApprovedExecutionConfig, error) {
	if job.SchemaVersion != contract.SchemaVersionV1 {
		return ApprovedExecutionConfig{}, fmt.Errorf("%w: schemaVersion", ErrUnapprovedRuntime)
	}
	sourceFile, approved := approvedJobProfiles[job.RuntimeID]
	if !approved {
		return ApprovedExecutionConfig{}, fmt.Errorf("%w: %s", ErrUnapprovedRuntime, job.RuntimeID)
	}
	if strings.TrimSpace(claimedProfile) == "" || claimedProfile != job.RuntimeID {
		return ApprovedExecutionConfig{}, fmt.Errorf("%w: claimed=%s runtime=%s", ErrProfileMismatch, claimedProfile, job.RuntimeID)
	}
	compileArgv, err := sandbox.BuildArgv(job.RuntimeID, sandbox.PhaseCompile)
	if err != nil {
		return ApprovedExecutionConfig{}, fmt.Errorf("%w: compile: %v", ErrUnapprovedRuntime, err)
	}
	runArgv, err := sandbox.BuildArgv(job.RuntimeID, sandbox.PhaseRun)
	if err != nil {
		return ApprovedExecutionConfig{}, fmt.Errorf("%w: run: %v", ErrUnapprovedRuntime, err)
	}
	fixed := FixedJobLimits()
	if job.Limits != nil && !limitsEqual(*job.Limits, fixed) {
		return ApprovedExecutionConfig{}, fmt.Errorf("%w: wallMs=%d", ErrLimitsNotApproved, job.Limits.WallMs)
	}
	compileArgv = copyStrings(compileArgv)
	runArgv = copyStrings(runArgv)
	return ApprovedExecutionConfig{
		RuntimeID:      job.RuntimeID,
		Profile:        job.RuntimeID,
		Mode:           job.Mode,
		SourceFile:     sourceFile,
		HasCompile:     len(compileArgv) > 0,
		CompileArgv:    compileArgv,
		RunArgv:        runArgv,
		Limits:         fixed,
		WallTimeout:    time.Duration(fixed.WallMs) * time.Millisecond,
		CompileTimeout: FixedCompileTimeout,
		CleanupTimeout: FixedCleanupTimeout,
		MaxOutputBytes: FixedMaxOutputBytes,
	}, nil
}

// ConfigErrorCode maps an approved-config rejection to the canonical contract
// code (ERR_INVALID_FIELD) or OK when err is nil.
func ConfigErrorCode(err error) string {
	if err == nil {
		return contract.CodeOK
	}
	if errors.Is(err, ErrUnapprovedRuntime) || errors.Is(err, ErrProfileMismatch) ||
		errors.Is(err, ErrLimitsNotApproved) || errors.Is(err, sandbox.ErrUnknownRuntime) ||
		errors.Is(err, sandbox.ErrUnsupportedPhase) {
		return contract.ErrInvalidField
	}
	return contract.ErrInvalidField
}

// LeaseBinding ties one claimed broker attempt to its worker, lease token,
// generation, attempt ID and sequence numbers for execution and reporting.
type LeaseBinding struct {
	WorkerID       string
	Profile        string
	JobID          string
	RecordID       string
	DomainID       string
	Mode           string
	AttemptID      string
	Generation     int64
	LeaseToken     string
	JobSequence    int64
	RenewSequence  int64
	ResultSequence int64
}

// BindLease validates the broker ticket identity and binds the lease fields.
func BindLease(ticket workerproto.WorkerOnlyJobTicket, workerID, profile string) (LeaseBinding, error) {
	job := ticket.Job
	if strings.TrimSpace(workerID) == "" || strings.TrimSpace(profile) == "" {
		return LeaseBinding{}, fmt.Errorf("%w: missing worker or profile", ErrInvalidLeaseBinding)
	}
	if ticket.Profile != profile || job.RuntimeID != profile {
		return LeaseBinding{}, fmt.Errorf("%w: ticketProfile=%s jobRuntime=%s claimProfile=%s", ErrInvalidLeaseBinding, ticket.Profile, job.RuntimeID, profile)
	}
	if job.SchemaVersion != contract.SchemaVersionV1 {
		return LeaseBinding{}, fmt.Errorf("%w: schemaVersion", ErrInvalidLeaseBinding)
	}
	if !reHex24.MatchString(job.JobID) || !reHex24.MatchString(job.RecordID) {
		return LeaseBinding{}, fmt.Errorf("%w: jobId/recordId must be 24 hex", ErrInvalidLeaseBinding)
	}
	if len(job.AttemptID) < 16 || len(job.AttemptID) > 128 {
		return LeaseBinding{}, fmt.Errorf("%w: attemptId length", ErrInvalidLeaseBinding)
	}
	if !reHex64.MatchString(ticket.LeaseToken) || ticket.LeaseToken != job.LeaseToken {
		return LeaseBinding{}, fmt.Errorf("%w: leaseToken must be 64 hex and match job", ErrInvalidLeaseBinding)
	}
	if job.Generation < 1 || job.Sequence < 0 {
		return LeaseBinding{}, fmt.Errorf("%w: generation/sequence", ErrInvalidLeaseBinding)
	}
	return LeaseBinding{
		WorkerID:       workerID,
		Profile:        profile,
		JobID:          job.JobID,
		RecordID:       job.RecordID,
		DomainID:       job.DomainID,
		Mode:           job.Mode,
		AttemptID:      job.AttemptID,
		Generation:     job.Generation,
		LeaseToken:     ticket.LeaseToken,
		JobSequence:    job.Sequence,
		RenewSequence:  job.Sequence + 1,
		ResultSequence: job.Sequence + 2,
	}, nil
}

// LeaseRef returns the heartbeat/renew reference bound to this attempt.
func (b LeaseBinding) LeaseRef(sequence int64) workerproto.LeaseRef {
	return workerproto.LeaseRef{
		JobID:      b.JobID,
		AttemptID:  b.AttemptID,
		Generation: b.Generation,
		LeaseToken: b.LeaseToken,
		Sequence:   sequence,
	}
}

// LifecycleSpec projects the approved config and lease binding into the
// sandbox lifecycle spec so the lease travels with the real run.
func (b LeaseBinding) LifecycleSpec(cfg ApprovedExecutionConfig) sandbox.LifecycleSpec {
	return sandbox.LifecycleSpec{
		JobID:          b.JobID,
		AttemptID:      b.AttemptID,
		Generation:     b.Generation,
		LeaseToken:     b.LeaseToken,
		Sequence:       b.ResultSequence,
		JobSequence:    b.JobSequence,
		RuntimeID:      cfg.RuntimeID,
		WallTimeout:    cfg.WallTimeout,
		CompileTimeout: cfg.CompileTimeout,
		CleanupTimeout: cfg.CleanupTimeout,
		MaxOutputBytes: cfg.MaxOutputBytes,
	}
}

// FinalizeResult binds the lifecycle result to the claimed job identity.
func FinalizeResult(b LeaseBinding, outcome sandbox.LifecycleOutcome) contract.ResultEnvelopeV1 {
	res := outcome.Result
	domainID := b.DomainID
	res.SchemaVersion = contract.SchemaVersionV1
	res.JobID = b.JobID
	res.RecordID = b.RecordID
	res.DomainID = &domainID
	res.AttemptID = b.AttemptID
	res.Generation = b.Generation
	res.LeaseToken = b.LeaseToken
	res.Sequence = b.ResultSequence
	return res
}

// ValidateResultBinding validates a ResultEnvelopeV1 with contract.ValidateResult
// and verifies lease identity, sequence, infra/verdict separation and timing
// brackets. It returns the parsed envelope and canonical code.
func ValidateResultBinding(b LeaseBinding, env contract.ResultEnvelopeV1) (contract.ResultEnvelopeV1, string, error) {
	raw, err := json.Marshal(env)
	if err != nil {
		return contract.ResultEnvelopeV1{}, contract.ErrInvalidField, err
	}
	parsedPtr, code := contract.ValidateResult(raw)
	if code != contract.CodeOK || parsedPtr == nil {
		return contract.ResultEnvelopeV1{}, code, fmt.Errorf("%w: contract code %s", ErrResultBindingMismatch, code)
	}
	parsed := *parsedPtr
	if parsed.JobID != b.JobID || parsed.RecordID != b.RecordID || parsed.AttemptID != b.AttemptID ||
		parsed.Generation != b.Generation || parsed.LeaseToken != b.LeaseToken ||
		parsed.Sequence != b.ResultSequence || parsed.Sequence <= b.JobSequence {
		return parsed, code, fmt.Errorf("%w: identity/sequence mismatch", ErrResultBindingMismatch)
	}
	if parsed.InfraErrorCode != nil && parsed.Verdict != "SE" {
		return parsed, code, fmt.Errorf("%w: verdict=%s", ErrResultInfraVerdict, parsed.Verdict)
	}
	total := parsed.PhaseTimingsMs.Total
	if total < 0 {
		return parsed, code, fmt.Errorf("%w: negative total", ErrResultTimingBracket)
	}
	for _, sub := range []*float64{
		parsed.PhaseTimingsMs.Compile,
		parsed.PhaseTimingsMs.Run,
		parsed.PhaseTimingsMs.Check,
		parsed.PhaseTimingsMs.Cleanup,
	} {
		if sub != nil && (*sub < 0 || *sub > total) {
			return parsed, code, fmt.Errorf("%w: subPhase=%v total=%v", ErrResultTimingBracket, *sub, total)
		}
	}
	return parsed, code, nil
}

// ResultReportFor converts a validated result envelope into the broker report.
func ResultReportFor(b LeaseBinding, parsed contract.ResultEnvelopeV1) workerproto.ResultReport {
	return workerproto.ResultReport{
		JobID:          parsed.JobID,
		RecordID:       parsed.RecordID,
		AttemptID:      parsed.AttemptID,
		Generation:     parsed.Generation,
		LeaseToken:     parsed.LeaseToken,
		Sequence:       parsed.Sequence,
		Mode:           b.Mode,
		Verdict:        parsed.Verdict,
		ReasonCode:     parsed.ReasonCode,
		InfraErrorCode: parsed.InfraErrorCode,
	}
}

// CleanupInspection is the independent filesystem check after cleanup.
type CleanupInspection struct {
	AttemptID                 string
	WorkspaceExists           bool
	WorkspaceEntryCount       int
	WorkspaceRootLeftoverDirs int
	IndependentConfirmed      bool
}

// VerifyCleanupIndependently checks the filesystem outside the lifecycle
// runner: the attempt workspace must be removed (or empty) and no attempt-<id>
// directory may remain in the workspace root.
func VerifyCleanupIndependently(workspaceRoot, attemptID string) (CleanupInspection, error) {
	ws, err := sandbox.SafeWorkspaceDir(workspaceRoot, attemptID)
	if err != nil {
		return CleanupInspection{}, err
	}
	out := CleanupInspection{AttemptID: attemptID}
	info, statErr := os.Stat(ws)
	if statErr == nil {
		out.WorkspaceExists = true
		if info.IsDir() {
			entries, rdErr := os.ReadDir(ws)
			if rdErr != nil {
				return out, rdErr
			}
			out.WorkspaceEntryCount = len(entries)
		} else {
			out.WorkspaceEntryCount = 1
		}
	} else if !os.IsNotExist(statErr) {
		return out, statErr
	}
	entries, rdErr := os.ReadDir(workspaceRoot)
	if rdErr == nil {
		prefix := "attempt-" + attemptID
		for _, entry := range entries {
			if entry.Name() == prefix {
				out.WorkspaceRootLeftoverDirs++
			}
		}
	} else if !os.IsNotExist(rdErr) {
		return out, rdErr
	}
	out.IndependentConfirmed = (statErr != nil || out.WorkspaceEntryCount == 0) && out.WorkspaceRootLeftoverDirs == 0
	return out, nil
}

// HostToolchain holds resolved host executables used to translate approved argv.
type HostToolchain struct {
	GPP    string
	Python string
	Node   string
}

// DetectHostToolchain resolves the real host compilers/interpreters.
func DetectHostToolchain() (*HostToolchain, error) {
	gpp, err := exec.LookPath("g++")
	if err != nil {
		return nil, fmt.Errorf("host toolchain missing g++: %w", err)
	}
	python, err := lookupFirst("python", "python3")
	if err != nil {
		return nil, fmt.Errorf("host toolchain missing python: %w", err)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		return nil, fmt.Errorf("host toolchain missing node: %w", err)
	}
	return &HostToolchain{GPP: gpp, Python: python, Node: node}, nil
}

func lookupFirst(names ...string) (string, error) {
	for _, name := range names {
		if p, err := exec.LookPath(name); err == nil {
			return p, nil
		}
	}
	return "", errors.New("none of the candidate executables exist on PATH")
}

// NewApprovedLocalSandbox maps approved profile argv to real host executables.
// Only the fixed approved argv heads are translated; learner source never enters
// argv. Python gets -B so no bytecode file is written (0 .pyc).
func NewApprovedLocalSandbox(tc *HostToolchain) *sandbox.LocalSandbox {
	return &sandbox.LocalSandbox{
		CommandFn: func(approvedArgv []string, workspace string) []string {
			if tc == nil || len(approvedArgv) == 0 {
				return nil
			}
			switch approvedArgv[0] {
			case "python3":
				out := make([]string, 0, len(approvedArgv)+1)
				out = append(out, tc.Python, "-B")
				out = append(out, approvedArgv[1:]...)
				return out
			case "node":
				out := make([]string, 0, len(approvedArgv))
				out = append(out, tc.Node)
				out = append(out, approvedArgv[1:]...)
				return out
			case "g++":
				out := make([]string, 0, len(approvedArgv))
				out = append(out, tc.GPP)
				out = append(out, approvedArgv[1:]...)
				return out
			case "./main":
				if _, err := os.Stat(filepath.Join(workspace, "main.exe")); err == nil {
					return []string{"./main.exe"}
				}
				return []string{"./main"}
			default:
				return nil
			}
		},
	}
}

// HostToolchainTranslations returns the deterministic host argv translation
// labels used by the audit evidence.
func HostToolchainTranslations() []string {
	return []string{
		"cppCompile: g++ -std=c++17 -O2 main.cpp -o main",
		"cppRun: ./main (./main.exe on Windows when MinGW emits .exe)",
		"javascriptRun: node main.js",
		"pythonRun: python -B -I main.py",
	}
}

// Broker routes used by the HTTP client.
const (
	RouteRegister  = "/worker-lifecycle/v1/register"
	RouteHeartbeat = "/worker-lifecycle/v1/heartbeat"
	RouteClaim     = "/worker-lifecycle/v1/claim"
	RouteRenew     = "/worker-lifecycle/v1/renew"
	RouteResult    = "/worker-lifecycle/v1/result"
)

// SignWorkerToken signs a worker-lifecycle-v1 service token for one profile.
func SignWorkerToken(secret []byte, workerID, profile string, now time.Time) (string, error) {
	return contract.SignServiceToken(contract.ServiceTokenClaims{
		WorkerID:         workerID,
		ProfileAllowlist: []string{profile},
		IssuedAtUnix:     now.Unix(),
		ExpiresAtUnix:    now.Unix() + BridgeServiceTokenTTLMs/1000,
	}, secret)
}

// BrokerClient sends real HTTP requests to the worker-lifecycle-v1 broker.
type BrokerClient struct {
	BaseURL string
	HTTP    *http.Client
	TokenFn func(workerID, profile string) (string, error)
}

// NewBrokerClient creates a broker HTTP client.
func NewBrokerClient(baseURL string, hc *http.Client, tokenFn func(workerID, profile string) (string, error)) *BrokerClient {
	if hc == nil {
		hc = &http.Client{Timeout: 15 * time.Second}
	}
	return &BrokerClient{BaseURL: baseURL, HTTP: hc, TokenFn: tokenFn}
}

func baseRequest(workerID, profile string) workerproto.BaseRequest {
	return workerproto.BaseRequest{
		SchemaVersion: workerproto.SchemaVersion,
		WorkerID:      workerID,
		Profile:       profile,
	}
}

func parseBrokerErrorCode(body []byte) string {
	var er workerproto.ErrorResponse
	if err := json.Unmarshal(body, &er); err != nil {
		return ""
	}
	return er.Code
}

func (c *BrokerClient) post(route, workerID, profile string, payload any) (int, string, []byte, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return 0, "", nil, err
	}
	req, err := http.NewRequest(http.MethodPost, c.BaseURL+route, bytes.NewReader(raw))
	if err != nil {
		return 0, "", nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.TokenFn != nil {
		token, terr := c.TokenFn(workerID, profile)
		if terr != nil {
			return 0, "", nil, terr
		}
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, "", nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, "", nil, err
	}
	if resp.StatusCode == http.StatusOK {
		return resp.StatusCode, contract.CodeOK, body, nil
	}
	return resp.StatusCode, parseBrokerErrorCode(body), body, nil
}

// Register performs POST register.
func (c *BrokerClient) Register(workerID, profile string, slots int) (int, string, workerproto.RegisterResponse, error) {
	var out workerproto.RegisterResponse
	st, code, body, err := c.post(RouteRegister, workerID, profile, workerproto.RegisterRequest{
		BaseRequest: baseRequest(workerID, profile),
		Slots:       slots,
	})
	if err != nil {
		return st, code, out, err
	}
	if st == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			return st, code, out, err
		}
	}
	return st, code, out, nil
}

// Claim performs POST claim.
func (c *BrokerClient) Claim(workerID, profile string, maxJobs int) (int, string, workerproto.ClaimResponse, error) {
	var out workerproto.ClaimResponse
	st, code, body, err := c.post(RouteClaim, workerID, profile, workerproto.ClaimRequest{
		BaseRequest: baseRequest(workerID, profile),
		MaxJobs:     maxJobs,
	})
	if err != nil {
		return st, code, out, err
	}
	if st == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			return st, code, out, err
		}
	}
	return st, code, out, nil
}

// Heartbeat performs POST heartbeat with active leases.
func (c *BrokerClient) Heartbeat(workerID, profile string, leases []workerproto.LeaseRef) (int, string, workerproto.HeartbeatResponse, error) {
	var out workerproto.HeartbeatResponse
	st, code, body, err := c.post(RouteHeartbeat, workerID, profile, workerproto.HeartbeatRequest{
		BaseRequest:  baseRequest(workerID, profile),
		ActiveLeases: leases,
	})
	if err != nil {
		return st, code, out, err
	}
	if st == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			return st, code, out, err
		}
	}
	return st, code, out, nil
}

// Renew performs POST renew for a lease reference.
func (c *BrokerClient) Renew(workerID, profile string, ref workerproto.LeaseRef) (int, string, workerproto.RenewResponse, error) {
	var out workerproto.RenewResponse
	st, code, body, err := c.post(RouteRenew, workerID, profile, workerproto.RenewRequest{
		BaseRequest: baseRequest(workerID, profile),
		JobID:       ref.JobID,
		AttemptID:   ref.AttemptID,
		Generation:  ref.Generation,
		LeaseToken:  ref.LeaseToken,
		Sequence:    ref.Sequence,
	})
	if err != nil {
		return st, code, out, err
	}
	if st == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			return st, code, out, err
		}
	}
	return st, code, out, nil
}

// SubmitResult performs POST result with an idempotency key.
func (c *BrokerClient) SubmitResult(workerID, profile string, report workerproto.ResultReport, idempotencyKey string) (int, string, workerproto.ResultResponse, error) {
	var out workerproto.ResultResponse
	st, code, body, err := c.post(RouteResult, workerID, profile, workerproto.ResultRequest{
		BaseRequest:    baseRequest(workerID, profile),
		Result:         report,
		IdempotencyKey: idempotencyKey,
	})
	if err != nil {
		return st, code, out, err
	}
	if st == http.StatusOK {
		if err := json.Unmarshal(body, &out); err != nil {
			return st, code, out, err
		}
	}
	return st, code, out, nil
}
