package workerbridge

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
	"codenavi.dev/workers/go-runner/internal/sandbox"
	"codenavi.dev/workers/go-runner/internal/workerproto"
)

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
