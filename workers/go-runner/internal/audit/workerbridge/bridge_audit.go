//go:build audit

package workerbridgeaudit

import (
	"codenavi.dev/workers/go-runner/internal/workerbridge"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"time"

	"codenavi.dev/workers/go-runner/internal/contract"
	"codenavi.dev/workers/go-runner/internal/sandbox"
	"codenavi.dev/workers/go-runner/internal/workerproto"
)

// Phase 16 item 4 bridge audit scope label.
const BridgeAuditScopeLabel = "windows-host-real-os-processes-approved-profiles-python-javascript-cpp"

var bridgeAuditSecret = []byte("phase16-worker-bridge-audit-secret-32b")

// Deterministic summary structs (no wall ms, random ports, tokens or paths).

type BridgeProtocolSummary struct {
	SchemaVersion          string   `json:"schemaVersion"`
	ListenerHost           string   `json:"listenerHost"`
	EphemeralPortAllocated bool     `json:"ephemeralPortAllocated"`
	ForbiddenPort8888Used  bool     `json:"forbiddenPort8888Used"`
	RealHTTPClient         bool     `json:"realHTTPClient"`
	ServiceTokenAuth       string   `json:"serviceTokenAuth"`
	EndpointsUsed          []string `json:"endpointsUsed"`
	EndpointCount          int      `json:"endpointCount"`
	BrokerMode             string   `json:"brokerMode"`
}

type BridgeLimitsSummary struct {
	CPUQuotaMs       int64  `json:"cpuQuotaMs"`
	WallMs           int64  `json:"wallMs"`
	MemoryLimitBytes int64  `json:"memoryLimitBytes"`
	PidsLimit        int64  `json:"pidsLimit"`
	FsizeBytes       int64  `json:"fsizeBytes"`
	Nofile           int64  `json:"nofile"`
	Network          string `json:"network"`
	ReadonlyRootfs   bool   `json:"readonlyRootfs"`
}

type BridgeArgvProfile struct {
	RuntimeID   string   `json:"runtimeId"`
	Profile     string   `json:"profile"`
	HasCompile  bool     `json:"hasCompile"`
	CompileArgv []string `json:"compileArgv"`
	RunArgv     []string `json:"runArgv"`
}

type BridgeApprovedConfigSummary struct {
	ExecutedRuntimesSorted              []string            `json:"executedRuntimesSorted"`
	ExecutedRuntimeCount                int                 `json:"executedRuntimeCount"`
	ResolvedApprovedProfilesSorted      []string            `json:"resolvedApprovedProfilesSorted"`
	ResolvedApprovedProfileCount        int                 `json:"resolvedApprovedProfileCount"`
	CompiledAndRanRuntimesSorted        []string            `json:"compiledAndRanRuntimesSorted"`
	RunPhaseVerifiedRuntimesSorted      []string            `json:"runPhaseVerifiedRuntimesSorted"`
	ApprovedArgvProfiles                []BridgeArgvProfile `json:"approvedArgvProfiles"`
	FixedLimits                         BridgeLimitsSummary `json:"fixedLimits"`
	FixedLimitsLabel                    string              `json:"fixedLimitsLabel"`
	HostToolchainTranslations           []string            `json:"hostToolchainTranslations"`
	BuilderUsesSandboxBuildArgv         bool                `json:"builderUsesSandboxBuildArgv"`
	UnapprovedRuntimeRejected           bool                `json:"unapprovedRuntimeRejected"`
	UnapprovedRuntimeID                 string              `json:"unapprovedRuntimeId"`
	UnapprovedRuntimeCode               string              `json:"unapprovedRuntimeCode"`
	MismatchedProfileRejected           bool                `json:"mismatchedProfileRejected"`
	MismatchedProfileCode               string              `json:"mismatchedProfileCode"`
	MismatchedLimitsRejected            bool                `json:"mismatchedLimitsRejected"`
	MismatchedLimitsCode                string              `json:"mismatchedLimitsCode"`
	HTTPUnapprovedRuntimeRegisterStatus int                 `json:"httpUnapprovedRuntimeRegisterStatus"`
	HTTPUnapprovedRuntimeRegisterCode   string              `json:"httpUnapprovedRuntimeRegisterCode"`
	HTTPMismatchedProfileClaimStatus    int                 `json:"httpMismatchedProfileClaimStatus"`
	HTTPMismatchedProfileClaimCode      string              `json:"httpMismatchedProfileClaimCode"`
}

type BridgeLeaseSummary struct {
	LeaseTokenLength                       int    `json:"leaseTokenLength"`
	AttemptIDLength                        int    `json:"attemptIdLength"`
	RecordIDLength                         int    `json:"recordIdLength"`
	Generation                             int64  `json:"generation"`
	JobSequence                            int64  `json:"jobSequence"`
	RenewSequence                          int64  `json:"renewSequence"`
	ResultSequence                         int64  `json:"resultSequence"`
	ResultSequenceExceedsJobSequence       bool   `json:"resultSequenceExceedsJobSequence"`
	AllCasesLeaseShapeMatches              bool   `json:"allCasesLeaseShapeMatches"`
	RenewGrantedLeaseMs                    int64  `json:"renewGrantedLeaseMs"`
	AllMainHeartbeatsLeaseValid            bool   `json:"allMainHeartbeatsLeaseValid"`
	AllMainHeartbeatsCancelFalse           bool   `json:"allMainHeartbeatsCancelFalse"`
	HeartbeatAckCode                       string `json:"heartbeatAckCode"`
	AllResultEnvelopesValid                bool   `json:"allResultEnvelopesValid"`
	ResultValidationCode                   string `json:"resultValidationCode"`
	AllResultTimingsTotalGteSubPhases      bool   `json:"allResultTimingsTotalGteSubPhases"`
	AllResultBindingsMatchLease            bool   `json:"allResultBindingsMatchLease"`
	AllInfraNullUnlessSE                   bool   `json:"allInfraNullUnlessSE"`
	WrongGenerationSubmitStatus            int    `json:"wrongGenerationSubmitStatus"`
	WrongGenerationSubmitCode              string `json:"wrongGenerationSubmitCode"`
	WrongLeaseTokenSubmitStatus            int    `json:"wrongLeaseTokenSubmitStatus"`
	WrongLeaseTokenSubmitCode              string `json:"wrongLeaseTokenSubmitCode"`
	ExpiredHeartbeatStatus                 int    `json:"expiredHeartbeatStatus"`
	ExpiredHeartbeatLeaseValid             bool   `json:"expiredHeartbeatLeaseValid"`
	ExpiredHeartbeatCode                   string `json:"expiredHeartbeatCode"`
	ExpiredLeaseSubmitStatus               int    `json:"expiredLeaseSubmitStatus"`
	ExpiredLeaseSubmitCode                 string `json:"expiredLeaseSubmitCode"`
	RejectedSubmitsAppliedDelta            int    `json:"rejectedSubmitsAppliedDelta"`
	AllPostResultHeartbeatsLeaseValidFalse bool   `json:"allPostResultHeartbeatsLeaseValidFalse"`
	PostResultHeartbeatCode                string `json:"postResultHeartbeatCode"`
	AllPostResultRenewsRejected            bool   `json:"allPostResultRenewsRejected"`
	PostResultRenewStatus                  int    `json:"postResultRenewStatus"`
	PostResultRenewCode                    string `json:"postResultRenewCode"`
}

type BridgeCaseSummary struct {
	CaseID                          string   `json:"caseId"`
	RuntimeID                       string   `json:"runtimeId"`
	Profile                         string   `json:"profile"`
	Mode                            string   `json:"mode"`
	JobEnvelopeValidated            bool     `json:"jobEnvelopeValidated"`
	JobValidationCode               string   `json:"jobValidationCode"`
	ClaimedJobCount                 int      `json:"claimedJobCount"`
	ApprovedConfigResolved          bool     `json:"approvedConfigResolved"`
	CompileArgv                     []string `json:"compileArgv"`
	RunArgv                         []string `json:"runArgv"`
	FixedLimitsApplied              bool     `json:"fixedLimitsApplied"`
	LeaseBoundToLifecycle           bool     `json:"leaseBoundToLifecycle"`
	Verdict                         string   `json:"verdict"`
	ReasonCode                      string   `json:"reasonCode"`
	InfraErrorCodePresent           bool     `json:"infraErrorCodePresent"`
	InfraErrorCode                  string   `json:"infraErrorCode"`
	CompileAttempted                bool     `json:"compileAttempted"`
	RunAttempted                    bool     `json:"runAttempted"`
	ChildProcessExited              bool     `json:"childProcessExited"`
	OutputLimitExceeded             bool     `json:"outputLimitExceeded"`
	ResultEnvelopeValid             bool     `json:"resultEnvelopeValid"`
	ResultValidationCode            string   `json:"resultValidationCode"`
	ResultBindsLeaseIdentity        bool     `json:"resultBindsLeaseIdentity"`
	SequenceExceedsJobSequence      bool     `json:"sequenceExceedsJobSequence"`
	TimingsTotalGteSubPhases        bool     `json:"timingsTotalGteSubPhases"`
	InfraNullUnlessSE               bool     `json:"infraNullUnlessSE"`
	CompileTimingPresent            bool     `json:"compileTimingPresent"`
	RunTimingPresent                bool     `json:"runTimingPresent"`
	CleanupTimingPresent            bool     `json:"cleanupTimingPresent"`
	BrokerAccepted                  bool     `json:"brokerAccepted"`
	BrokerVerdict                   string   `json:"brokerVerdict"`
	BrokerState                     string   `json:"brokerState"`
	AppliedResultCountAfterFirst    int      `json:"appliedResultCountAfterFirst"`
	ReplayStatus                    int      `json:"replayStatus"`
	ReplayIdempotent                bool     `json:"replayIdempotent"`
	ReplayAccepted                  bool     `json:"replayAccepted"`
	ReplaySameVerdict               bool     `json:"replaySameVerdict"`
	AppliedResultCountAfterReplay   int      `json:"appliedResultCountAfterReplay"`
	SettledOnce                     bool     `json:"settledOnce"`
	CleanupConfirmed                bool     `json:"cleanupConfirmed"`
	SlotReleased                    bool     `json:"slotReleased"`
	SlotQuarantined                 bool     `json:"slotQuarantined"`
	SlotID                          string   `json:"slotId"`
	SlotStateAfter                  string   `json:"slotStateAfter"`
	StateAfterWorkspaceExists       bool     `json:"stateAfterWorkspaceExists"`
	CleanupUnconfirmedMetric        int64    `json:"cleanupUnconfirmedMetric"`
	SlotAllocatedEvents             int      `json:"slotAllocatedEvents"`
	SlotReleasedEvents              int      `json:"slotReleasedEvents"`
	SlotReleasedCleanupConfirmed    bool     `json:"slotReleasedCleanupConfirmed"`
	SlotQuarantinedEvents           int      `json:"slotQuarantinedEvents"`
	JournalEventCount               int      `json:"journalEventCount"`
	JournalSlotReleasedCleanupOK    bool     `json:"journalSlotReleasedCleanupConfirmed"`
	IndependentWorkspaceExists      bool     `json:"independentWorkspaceExists"`
	IndependentWorkspaceEntryCount  int      `json:"independentWorkspaceEntryCount"`
	IndependentWorkspaceLeftoverDir int      `json:"independentWorkspaceLeftoverDir"`
	IndependentCleanupConfirmed     bool     `json:"independentCleanupConfirmed"`
	PostResultHeartbeatStatus       int      `json:"postResultHeartbeatStatus"`
	PostResultHeartbeatLeaseValid   bool     `json:"postResultHeartbeatLeaseValid"`
	PostResultHeartbeatCode         string   `json:"postResultHeartbeatCode"`
	PostResultRenewStatus           int      `json:"postResultRenewStatus"`
	PostResultRenewCode             string   `json:"postResultRenewCode"`
}

type BridgeExecutionSummary struct {
	ExecutedCaseCount              int                 `json:"executedCaseCount"`
	AcceptedVerdictCount           int                 `json:"acceptedVerdictCount"`
	CompileErrorCount              int                 `json:"compileErrorCount"`
	CompiledAndRanCaseCount        int                 `json:"compiledAndRanCaseCount"`
	RunAttemptedCaseCount          int                 `json:"runAttemptedCaseCount"`
	RuntimesExecutedSorted         []string            `json:"runtimesExecutedSorted"`
	AllJobsValid                   bool                `json:"allJobsValid"`
	AllApprovedConfigsResolved     bool                `json:"allApprovedConfigsResolved"`
	AllLeaseBoundToLifecycle       bool                `json:"allLeaseBoundToLifecycle"`
	AllResultEnvelopesValid        bool                `json:"allResultEnvelopesValid"`
	AllResultBindingsMatchLease    bool                `json:"allResultBindingsMatchLease"`
	AllSequencesExceedJobSequence  bool                `json:"allSequencesExceedJobSequence"`
	AllTimingsTotalGteSubPhases    bool                `json:"allTimingsTotalGteSubPhases"`
	AllInfraNullUnlessSE           bool                `json:"allInfraNullUnlessSE"`
	AllBrokerSettledOnce           bool                `json:"allBrokerSettledOnce"`
	AllReplaysIdempotent           bool                `json:"allReplaysIdempotent"`
	AllCleanupConfirmed            bool                `json:"allCleanupConfirmed"`
	AllSlotsReleased               bool                `json:"allSlotsReleased"`
	AllSlotsIdleAfter              bool                `json:"allSlotsIdleAfter"`
	AllIndependentWorkspaceRemoved bool                `json:"allIndependentWorkspaceRemoved"`
	AllJournalCleanupConfirmed     bool                `json:"allJournalCleanupConfirmed"`
	PYCFileCount                   int                 `json:"pycFileCount"`
	Cases                          []BridgeCaseSummary `json:"cases"`
}

type BridgeCleanupFaultSummary struct {
	FaultInjected                      bool   `json:"faultInjected"`
	Profile                            string `json:"profile"`
	Verdict                            string `json:"verdict"`
	ReasonCode                         string `json:"reasonCode"`
	InfraErrorCode                     string `json:"infraErrorCode"`
	ResultEnvelopeValid                bool   `json:"resultEnvelopeValid"`
	ResultValidationCode               string `json:"resultValidationCode"`
	BrokerFaultReportStatus            int    `json:"brokerFaultReportStatus"`
	BrokerFaultReportAccepted          bool   `json:"brokerFaultReportAccepted"`
	BrokerFaultReportVerdict           string `json:"brokerFaultReportVerdict"`
	BrokerFaultReportState             string `json:"brokerFaultReportState"`
	AppliedResultCountAfterFaultReport int    `json:"appliedResultCountAfterFaultReport"`
	CleanupConfirmed                   bool   `json:"cleanupConfirmed"`
	SlotQuarantined                    bool   `json:"slotQuarantined"`
	SlotReleased                       bool   `json:"slotReleased"`
	SlotID                             string `json:"slotId"`
	SlotStateAfter                     string `json:"slotStateAfter"`
	QuarantinedSlotCount               int    `json:"quarantinedSlotCount"`
	QuarantineCode                     string `json:"quarantineCode"`
	QuarantineCount                    int    `json:"quarantineCount"`
	CleanupUnconfirmedMetric           int64  `json:"cleanupUnconfirmedMetric"`
	WorkspaceStillExists               bool   `json:"workspaceStillExists"`
	IndependentWorkspaceEntryCount     int    `json:"independentWorkspaceEntryCount"`
	IndependentCleanupConfirmed        bool   `json:"independentCleanupConfirmed"`
	SlotQuarantinedEvents              int    `json:"slotQuarantinedEvents"`
	SlotReleasedEvents                 int    `json:"slotReleasedEvents"`
	QuarantineJournalEventPresent      bool   `json:"quarantineJournalEventPresent"`
	QuarantineEventCleanupConfirmed    bool   `json:"quarantineEventCleanupConfirmed"`
	SlotAllocatedEventsAfterFault      int    `json:"slotAllocatedEventsAfterFault"`
	SubsequentRunBlocked               bool   `json:"subsequentRunBlocked"`
	SubsequentRunError                 string `json:"subsequentRunError"`
	SlotStateRemainsQuarantined        bool   `json:"slotStateRemainsQuarantined"`
	SubsequentAttemptWorkspaceExists   bool   `json:"subsequentAttemptWorkspaceExists"`
	SlotReusedAfterQuarantine          bool   `json:"slotReusedAfterQuarantine"`
	NoCleanSlotFalselyReturned         bool   `json:"noCleanSlotFalselyReturned"`
}

type BridgeBoundaries struct {
	SpringLive                 string `json:"springLive"`
	ExternalSandboxLinux       string `json:"externalSandboxLinux"`
	G6Certification            string `json:"g6Certification"`
	GitHubActionsCi            string `json:"githubActionsCi"`
	HumanStudy                 string `json:"humanStudy"`
	BrokerPersistence          string `json:"brokerPersistence"`
	SandboxIsolation           string `json:"sandboxIsolation"`
	JavaProfileExecution       string `json:"javaProfileExecution"`
	ForbiddenPort8888Used      bool   `json:"forbiddenPort8888Used"`
	UntrackedAppsServerTouched bool   `json:"untrackedAppsServerTouched"`
}

// BridgePhase16Audit is the deterministic Phase 16 item 4 bridge summary.
type BridgePhase16Audit struct {
	SchemaVersion int                         `json:"schemaVersion"`
	EvidenceClass string                      `json:"evidenceClass"`
	ScopeLabel    string                      `json:"scopeLabel"`
	SpringReal    bool                        `json:"springReal"`
	Protocol      BridgeProtocolSummary       `json:"protocol"`
	Approved      BridgeApprovedConfigSummary `json:"approvedConfig"`
	Lease         BridgeLeaseSummary          `json:"leaseBinding"`
	Executions    BridgeExecutionSummary      `json:"executions"`
	CleanupFault  BridgeCleanupFaultSummary   `json:"cleanupFault"`
	Boundaries    BridgeBoundaries            `json:"boundaries"`
}

// --- broker HTTP harness ---

type bridgeBrokerEnv struct {
	server *workerproto.Server
	ts     *httptest.Server
	client *workerbridge.BrokerClient
	secret []byte
}

func newBridgeBrokerEnv() (*bridgeBrokerEnv, error) {
	srv, err := workerproto.NewServer(workerproto.ServerConfig{
		Secret:              bridgeAuditSecret,
		CertifiedProfiles:   []string{"cpp", "javascript", "python"},
		LeaseDurationMs:     workerbridge.BridgeLeaseDurationMs,
		HeartbeatIntervalMs: workerbridge.BridgeHeartbeatIntervalMs,
	})
	if err != nil {
		return nil, err
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	host, port, err := net.SplitHostPort(ln.Addr().String())
	if err != nil || host != "127.0.0.1" || port == "" || port == "8888" {
		_ = ln.Close()
		return nil, errors.New("bridge broker listener must be 127.0.0.1:0 and never port 8888")
	}
	ts := httptest.NewUnstartedServer(srv.Handler())
	_ = ts.Listener.Close()
	ts.Listener = ln
	ts.Start()
	env := &bridgeBrokerEnv{server: srv, ts: ts, secret: bridgeAuditSecret}
	hc := &http.Client{Timeout: 15 * time.Second}
	env.client = workerbridge.NewBrokerClient(ts.URL, hc, func(workerID, profile string) (string, error) {
		return workerbridge.SignWorkerToken(env.secret, workerID, profile, env.server.Clock().Now())
	})
	return env, nil
}

func (e *bridgeBrokerEnv) close() {
	if e != nil && e.ts != nil {
		e.ts.Close()
	}
}

// --- job fixtures ---

type bridgeCaseSpec struct {
	CaseID                 string
	RuntimeID              string
	Source                 string
	ExpectVerdict          string
	ExpectReason           string
	ExpectCompileAttempted bool
	ExpectRunAttempted     bool
}

const (
	cppOKSource = "#include <cstdio>\nint main(){ std::puts(\"p16b-ok\"); return 0; }\n"
	cppCESource = "int main( { syntax error for real g++ CE fixture\n"
	jsOKSource  = "process.stdout.write('p16b-ok\\n');\n"
	pyOKSource  = "print(\"p16b-ok\")\n"
)

var bridgeCaseSpecs = []bridgeCaseSpec{
	{CaseID: "cpp_ac", RuntimeID: "cpp", Source: cppOKSource, ExpectVerdict: "AC", ExpectReason: "ALL_TESTS_MATCH", ExpectCompileAttempted: true, ExpectRunAttempted: true},
	{CaseID: "cpp_ce", RuntimeID: "cpp", Source: cppCESource, ExpectVerdict: "CE", ExpectReason: "COMPILE_ERROR", ExpectCompileAttempted: true, ExpectRunAttempted: false},
	{CaseID: "javascript_ac", RuntimeID: "javascript", Source: jsOKSource, ExpectVerdict: "AC", ExpectReason: "ALL_TESTS_MATCH", ExpectCompileAttempted: false, ExpectRunAttempted: true},
	{CaseID: "python_ac", RuntimeID: "python", Source: pyOKSource, ExpectVerdict: "AC", ExpectReason: "ALL_TESTS_MATCH", ExpectCompileAttempted: false, ExpectRunAttempted: true},
}

func baseBridgeJob(jobNumber int, runtimeID string) contract.JobEnvelopeV1 {
	pillar := "algorithm"
	limits := workerbridge.FixedJobLimits()
	return contract.JobEnvelopeV1{
		SchemaVersion: contract.SchemaVersionV1,
		JobID:         fmt.Sprintf("160b%020x", jobNumber),
		RecordID:      fmt.Sprintf("160c%020x", jobNumber),
		DomainID:      "default",
		Mode:          "stdin_stdout",
		Pillar:        &pillar,
		Purpose:       "submit",
		RuntimeID:     runtimeID,
		RevisionID:    "rev-phase16b-001",
		Limits:        &limits,
	}
}

// --- event/journal helpers ---

func countEventType(events []sandbox.ResourceEvent, typ string) int {
	n := 0
	for _, ev := range events {
		if ev.Type == typ {
			n++
		}
	}
	return n
}

func findEvent(events []sandbox.ResourceEvent, typ string) (sandbox.ResourceEvent, bool) {
	for _, ev := range events {
		if ev.Type == typ {
			return ev, true
		}
	}
	return sandbox.ResourceEvent{}, false
}

func readJournalEvents(path string) ([]sandbox.ResourceEvent, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	normalized := strings.ReplaceAll(string(raw), "\r\n", "\n")
	var out []sandbox.ResourceEvent
	for _, line := range strings.Split(normalized, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var ev sandbox.ResourceEvent
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			return nil, err
		}
		out = append(out, ev)
	}
	return out, nil
}

func countFilesWithExt(root, ext string) (int, error) {
	count := 0
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && strings.EqualFold(filepath.Ext(d.Name()), ext) {
			count++
		}
		return nil
	})
	if err != nil && !os.IsNotExist(err) {
		return 0, err
	}
	return count, nil
}

func requireInvariant(cond bool, format string, args ...any) error {
	if cond {
		return nil
	}
	return fmt.Errorf(format, args...)
}

// --- approved configuration audit ---

var auditApprovedJobProfiles = map[string]string{
	"cpp":        "main.cpp",
	"java":       "Main.java",
	"javascript": "main.js",
	"python":     "main.py",
}

func copyStrings(in []string) []string {
	out := make([]string, len(in))
	copy(out, in)
	return out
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

func runApprovedConfigAudit() (BridgeApprovedConfigSummary, error) {
	runtimeOrder := workerbridge.ApprovedJobRuntimeIDs()
	out := BridgeApprovedConfigSummary{
		ExecutedRuntimesSorted:         []string{"cpp", "javascript", "python"},
		ExecutedRuntimeCount:           3,
		ResolvedApprovedProfilesSorted: runtimeOrder,
		ResolvedApprovedProfileCount:   len(runtimeOrder),
		CompiledAndRanRuntimesSorted:   []string{"cpp"},
		RunPhaseVerifiedRuntimesSorted: []string{"cpp", "javascript", "python"},
		ApprovedArgvProfiles:           make([]BridgeArgvProfile, 0, len(runtimeOrder)),
		HostToolchainTranslations:      workerbridge.HostToolchainTranslations(),
		BuilderUsesSandboxBuildArgv:    true,
	}
	fixed := workerbridge.FixedJobLimits()
	out.FixedLimits = BridgeLimitsSummary{
		CPUQuotaMs:       fixed.CPUQuotaMs,
		WallMs:           fixed.WallMs,
		MemoryLimitBytes: fixed.MemoryLimitBytes,
		PidsLimit:        fixed.PidsLimit,
		FsizeBytes:       fixed.FsizeBytes,
		Nofile:           fixed.Nofile,
		Network:          fixed.Network,
		ReadonlyRootfs:   fixed.ReadonlyRootfs != nil && *fixed.ReadonlyRootfs,
	}
	out.FixedLimitsLabel = workerbridge.FixedLimitsLabel()

	for i, runtimeID := range runtimeOrder {
		job := baseBridgeJob(900+i, runtimeID)
		cfg, err := workerbridge.BuildApprovedConfig(job, runtimeID)
		if err != nil {
			return out, fmt.Errorf("approved runtime %s config failed: %w", runtimeID, err)
		}
		if err := requireInvariant(cfg.Profile == runtimeID && cfg.RuntimeID == runtimeID && cfg.SourceFile == auditApprovedJobProfiles[runtimeID],
			"approved config identity mismatch for %s", runtimeID); err != nil {
			return out, err
		}
		if err := requireInvariant(limitsEqual(cfg.Limits, fixed), "approved config limits mismatch for %s", runtimeID); err != nil {
			return out, err
		}
		// Cross-check argv equals sandbox.BuildArgv output for both phases.
		wantCompile, err := sandbox.BuildArgv(runtimeID, sandbox.PhaseCompile)
		if err != nil {
			return out, err
		}
		wantRun, err := sandbox.BuildArgv(runtimeID, sandbox.PhaseRun)
		if err != nil {
			return out, err
		}
		if err := requireInvariant(strings.Join(cfg.CompileArgv, "\x00") == strings.Join(wantCompile, "\x00") &&
			strings.Join(cfg.RunArgv, "\x00") == strings.Join(wantRun, "\x00"),
			"approved argv mismatch for %s", runtimeID); err != nil {
			return out, err
		}
		out.ApprovedArgvProfiles = append(out.ApprovedArgvProfiles, BridgeArgvProfile{
			RuntimeID:   runtimeID,
			Profile:     cfg.Profile,
			HasCompile:  cfg.HasCompile,
			CompileArgv: copyStrings(cfg.CompileArgv),
			RunArgv:     copyStrings(cfg.RunArgv),
		})
	}

	// Negative control 1: job-v1 valid runtime without a sandbox profile.
	out.UnapprovedRuntimeID = "postgresql"
	unapprovedJob := baseBridgeJob(910, "postgresql")
	_, err := workerbridge.BuildApprovedConfig(unapprovedJob, "postgresql")
	out.UnapprovedRuntimeCode = workerbridge.ConfigErrorCode(err)
	out.UnapprovedRuntimeRejected = err != nil && out.UnapprovedRuntimeCode == contract.ErrInvalidField
	if err := requireInvariant(out.UnapprovedRuntimeRejected, "unapproved runtime must be rejected, got err=%v code=%s", err, out.UnapprovedRuntimeCode); err != nil {
		return out, err
	}

	// Negative control 2: claimed profile disagrees with job runtimeId.
	mismatchJob := baseBridgeJob(911, "python")
	_, err = workerbridge.BuildApprovedConfig(mismatchJob, "javascript")
	out.MismatchedProfileCode = workerbridge.ConfigErrorCode(err)
	out.MismatchedProfileRejected = err != nil && out.MismatchedProfileCode == contract.ErrInvalidField
	if err := requireInvariant(out.MismatchedProfileRejected, "mismatched profile must be rejected, got err=%v code=%s", err, out.MismatchedProfileCode); err != nil {
		return out, err
	}

	// Negative control 3: job limits differ from fixed approved limits.
	badLimitsJob := baseBridgeJob(912, "python")
	badLimits := workerbridge.FixedJobLimits()
	badLimits.WallMs++
	badLimitsJob.Limits = &badLimits
	_, err = workerbridge.BuildApprovedConfig(badLimitsJob, "python")
	out.MismatchedLimitsCode = workerbridge.ConfigErrorCode(err)
	out.MismatchedLimitsRejected = err != nil && out.MismatchedLimitsCode == contract.ErrInvalidField
	if err := requireInvariant(out.MismatchedLimitsRejected, "mismatched limits must be rejected, got err=%v code=%s", err, out.MismatchedLimitsCode); err != nil {
		return out, err
	}

	// Negative controls over real HTTP: unapproved runtime register and
	// mismatched profile claim must both be rejected by the broker.
	env, err := newBridgeBrokerEnv()
	if err != nil {
		return out, err
	}
	defer env.close()

	stUnapproved, codeUnapproved, _, err := env.client.Register("p16b-worker-unapproved", "postgresql", 1)
	if err != nil {
		return out, err
	}
	out.HTTPUnapprovedRuntimeRegisterStatus = stUnapproved
	out.HTTPUnapprovedRuntimeRegisterCode = codeUnapproved
	if err := requireInvariant(stUnapproved == 403 && codeUnapproved == "ERR_AUTH_PROFILE_FORBIDDEN",
		"HTTP unapproved runtime register expected 403 ERR_AUTH_PROFILE_FORBIDDEN, got %d %s", stUnapproved, codeUnapproved); err != nil {
		return out, err
	}

	stReg, codeReg, regResp, err := env.client.Register("p16b-worker-profile-mismatch", "python", 1)
	if err != nil {
		return out, err
	}
	if err := requireInvariant(stReg == 200 && codeReg == contract.CodeOK && regResp.State == "idle",
		"mismatch-control worker register failed: %d %s", stReg, codeReg); err != nil {
		return out, err
	}
	stClaim, codeClaim, _, err := env.client.Claim("p16b-worker-profile-mismatch", "javascript", 1)
	if err != nil {
		return out, err
	}
	out.HTTPMismatchedProfileClaimStatus = stClaim
	out.HTTPMismatchedProfileClaimCode = codeClaim
	if err := requireInvariant(stClaim == 403 && codeClaim == "ERR_AUTH_PROFILE_FORBIDDEN",
		"HTTP mismatched profile claim expected 403 ERR_AUTH_PROFILE_FORBIDDEN, got %d %s", stClaim, codeClaim); err != nil {
		return out, err
	}
	return out, nil
}

// --- main per-case execution audit ---

func runBridgeCase(spec bridgeCaseSpec, jobNumber int, workspaceRoot, baseDir string, tc *workerbridge.HostToolchain) (BridgeCaseSummary, BridgeLeaseShape, error) {
	var out BridgeCaseSummary
	var shape BridgeLeaseShape

	env, err := newBridgeBrokerEnv()
	if err != nil {
		return out, shape, err
	}
	defer env.close()

	workerID := "p16b-worker-" + spec.CaseID
	runtimeID := spec.RuntimeID
	job := baseBridgeJob(jobNumber, runtimeID)

	stReg, codeReg, regResp, err := env.client.Register(workerID, runtimeID, 1)
	if err != nil {
		return out, shape, err
	}
	if err := requireInvariant(stReg == 200 && codeReg == contract.CodeOK && regResp.WorkerID == workerID &&
		regResp.State == "idle" && regResp.LeaseDurationMs == workerbridge.BridgeLeaseDurationMs,
		"%s register unexpected: %d %s state=%s lease=%d", spec.CaseID, stReg, codeReg, regResp.State, regResp.LeaseDurationMs); err != nil {
		return out, shape, err
	}
	if err := env.server.SeedJob(job); err != nil {
		return out, shape, fmt.Errorf("%s SeedJob: %w", spec.CaseID, err)
	}
	stClaim, codeClaim, claimResp, err := env.client.Claim(workerID, runtimeID, 1)
	if err != nil {
		return out, shape, err
	}
	if err := requireInvariant(stClaim == 200 && codeClaim == contract.CodeOK && len(claimResp.Jobs) == 1,
		"%s claim unexpected: %d %s jobs=%d", spec.CaseID, stClaim, codeClaim, len(claimResp.Jobs)); err != nil {
		return out, shape, err
	}
	ticket := claimResp.Jobs[0]

	// Claimed job envelope must pass the frozen job-v1 codec at broker clock.
	jobRaw, err := json.Marshal(ticket.Job)
	if err != nil {
		return out, shape, err
	}
	_, jobCode := contract.DecodeAndValidateJob(jobRaw, env.server.Clock().Now())
	out.JobValidationCode = jobCode
	out.JobEnvelopeValidated = jobCode == contract.CodeOK
	if err := requireInvariant(out.JobEnvelopeValidated, "%s claimed job invalid: %s", spec.CaseID, jobCode); err != nil {
		return out, shape, err
	}
	out.ClaimedJobCount = len(claimResp.Jobs)
	out.CaseID = spec.CaseID
	out.RuntimeID = runtimeID
	out.Profile = ticket.Profile
	out.Mode = ticket.Job.Mode

	binding, err := workerbridge.BindLease(ticket, workerID, runtimeID)
	if err != nil {
		return out, shape, fmt.Errorf("%s BindLease: %w", spec.CaseID, err)
	}
	shape = BridgeLeaseShape{
		LeaseTokenLength: len(binding.LeaseToken),
		AttemptIDLength:  len(binding.AttemptID),
		RecordIDLength:   len(binding.RecordID),
		Generation:       binding.Generation,
		JobSequence:      binding.JobSequence,
		RenewSequence:    binding.RenewSequence,
		ResultSequence:   binding.ResultSequence,
	}

	cfg, err := workerbridge.BuildApprovedConfig(ticket.Job, ticket.Profile)
	if err != nil {
		return out, shape, fmt.Errorf("%s BuildApprovedConfig: %w", spec.CaseID, err)
	}
	out.ApprovedConfigResolved = cfg.RuntimeID == runtimeID && cfg.Profile == runtimeID && len(cfg.RunArgv) > 0
	out.CompileArgv = copyStrings(cfg.CompileArgv)
	out.RunArgv = copyStrings(cfg.RunArgv)
	out.FixedLimitsApplied = limitsEqual(cfg.Limits, workerbridge.FixedJobLimits())
	if err := requireInvariant(out.ApprovedConfigResolved && out.FixedLimitsApplied, "%s approved config not resolved/fixed", spec.CaseID); err != nil {
		return out, shape, err
	}

	// Heartbeat with the active lease before execution.
	stHB, codeHB, hbResp, err := env.client.Heartbeat(workerID, runtimeID, []workerproto.LeaseRef{binding.LeaseRef(binding.JobSequence)})
	if err != nil {
		return out, shape, err
	}
	if err := requireInvariant(stHB == 200 && codeHB == contract.CodeOK && len(hbResp.Acks) == 1,
		"%s heartbeat unexpected: %d %s acks=%d", spec.CaseID, stHB, codeHB, len(hbResp.Acks)); err != nil {
		return out, shape, err
	}
	ack := hbResp.Acks[0]
	shape.MainHeartbeatLeaseValid = ack.LeaseValid
	shape.MainHeartbeatCancelRequested = ack.CancelRequested
	shape.MainHeartbeatAckCode = ack.Code
	if err := requireInvariant(ack.Code == contract.CodeOK && ack.LeaseValid && !ack.CancelRequested &&
		ack.JobID == binding.JobID && ack.AttemptID == binding.AttemptID && hbResp.State == "running",
		"%s heartbeat ack invalid: %+v state=%s", spec.CaseID, ack, hbResp.State); err != nil {
		return out, shape, err
	}

	// Renew the lease with a fresh sequence.
	stRenew, codeRenew, renewResp, err := env.client.Renew(workerID, runtimeID, binding.LeaseRef(binding.RenewSequence))
	if err != nil {
		return out, shape, err
	}
	shape.RenewGrantedLeaseMs = renewResp.GrantedLeaseMs
	if err := requireInvariant(stRenew == 200 && codeRenew == contract.CodeOK &&
		renewResp.GrantedLeaseMs == workerbridge.BridgeLeaseDurationMs && !renewResp.CancelRequested &&
		renewResp.WorkerState == "running" && renewResp.JobID == binding.JobID && renewResp.AttemptID == binding.AttemptID,
		"%s renew unexpected: %d %s granted=%d state=%s", spec.CaseID, stRenew, codeRenew, renewResp.GrantedLeaseMs, renewResp.WorkerState); err != nil {
		return out, shape, err
	}

	// Real OS child process execution through sandbox.LifecycleRunner.
	wm, err := sandbox.NewWorkspaceManager(workspaceRoot)
	if err != nil {
		return out, shape, err
	}
	journalPath := filepath.Join(baseDir, "journal-"+spec.CaseID+".jsonl")
	runner, err := sandbox.NewLifecycleRunner(wm, workerbridge.NewApprovedLocalSandbox(tc), 1, journalPath)
	if err != nil {
		return out, shape, err
	}
	defer runner.Close()
	runner.AfterCreateHook = func(attemptID, ws string) error {
		if attemptID != binding.AttemptID {
			return fmt.Errorf("unexpected attempt workspace hook: %s", attemptID)
		}
		return os.WriteFile(filepath.Join(ws, cfg.SourceFile), []byte(spec.Source), 0o600)
	}
	lifecycleSpec := binding.LifecycleSpec(cfg)
	out.LeaseBoundToLifecycle = lifecycleSpec.JobID == binding.JobID && lifecycleSpec.AttemptID == binding.AttemptID &&
		lifecycleSpec.Generation == binding.Generation && lifecycleSpec.LeaseToken == binding.LeaseToken &&
		lifecycleSpec.Sequence == binding.ResultSequence && lifecycleSpec.JobSequence == binding.JobSequence &&
		lifecycleSpec.RuntimeID == cfg.RuntimeID
	if err := requireInvariant(out.LeaseBoundToLifecycle, "%s lease binding not projected into lifecycle spec", spec.CaseID); err != nil {
		return out, shape, err
	}
	outcome, runErr := runner.RunLifecycle(context.Background(), lifecycleSpec)
	if runErr != nil {
		return out, shape, fmt.Errorf("%s RunLifecycle: %w", spec.CaseID, runErr)
	}
	if err := runner.Close(); err != nil {
		return out, shape, err
	}

	out.Verdict = outcome.Result.Verdict
	out.ReasonCode = outcome.Result.ReasonCode
	out.InfraErrorCodePresent = outcome.Result.InfraErrorCode != nil
	if outcome.Result.InfraErrorCode != nil {
		out.InfraErrorCode = *outcome.Result.InfraErrorCode
	}
	out.CompileAttempted = outcome.CompileAttempted
	out.RunAttempted = outcome.RunAttempted
	out.ChildProcessExited = outcome.ChildProcessExited
	out.OutputLimitExceeded = outcome.OutputLimitExceeded
	out.CleanupConfirmed = outcome.CleanupConfirmed
	out.SlotReleased = outcome.SlotReleased
	out.SlotQuarantined = outcome.SlotQuarantined
	out.SlotID = outcome.SlotID
	out.SlotStateAfter = runner.SlotState(out.SlotID)
	out.StateAfterWorkspaceExists = outcome.StateAfter.WorkspaceExists

	if err := requireInvariant(out.Verdict == spec.ExpectVerdict && out.ReasonCode == spec.ExpectReason,
		"%s verdict/reason expected %s/%s got %s/%s", spec.CaseID, spec.ExpectVerdict, spec.ExpectReason, out.Verdict, out.ReasonCode); err != nil {
		return out, shape, err
	}
	if err := requireInvariant(!out.InfraErrorCodePresent, "%s learner verdict must have null infraErrorCode, got %s", spec.CaseID, out.InfraErrorCode); err != nil {
		return out, shape, err
	}
	if err := requireInvariant(out.CompileAttempted == spec.ExpectCompileAttempted && out.RunAttempted == spec.ExpectRunAttempted &&
		out.ChildProcessExited && !out.OutputLimitExceeded,
		"%s phase flags mismatch: compile=%t run=%t exited=%t ole=%t", spec.CaseID, out.CompileAttempted, out.RunAttempted, out.ChildProcessExited, out.OutputLimitExceeded); err != nil {
		return out, shape, err
	}
	if err := requireInvariant(out.CleanupConfirmed && out.SlotReleased && !out.SlotQuarantined &&
		out.SlotStateAfter == sandbox.SlotStateIdle && !out.StateAfterWorkspaceExists,
		"%s lifecycle cleanup/slot mismatch: confirmed=%t released=%t quarantined=%t state=%s wsExists=%t",
		spec.CaseID, out.CleanupConfirmed, out.SlotReleased, out.SlotQuarantined, out.SlotStateAfter, out.StateAfterWorkspaceExists); err != nil {
		return out, shape, err
	}

	// Independent cleanup confirmation outside the lifecycle runner.
	inspection, err := workerbridge.VerifyCleanupIndependently(workspaceRoot, binding.AttemptID)
	if err != nil {
		return out, shape, err
	}
	out.IndependentWorkspaceExists = inspection.WorkspaceExists
	out.IndependentWorkspaceEntryCount = inspection.WorkspaceEntryCount
	out.IndependentWorkspaceLeftoverDir = inspection.WorkspaceRootLeftoverDirs
	out.IndependentCleanupConfirmed = inspection.IndependentConfirmed
	if err := requireInvariant(!inspection.WorkspaceExists && inspection.WorkspaceEntryCount == 0 &&
		inspection.WorkspaceRootLeftoverDirs == 0 && inspection.IndependentConfirmed,
		"%s independent cleanup check failed: exists=%t entries=%d leftover=%d confirmed=%t",
		spec.CaseID, inspection.WorkspaceExists, inspection.WorkspaceEntryCount, inspection.WorkspaceRootLeftoverDirs, inspection.IndependentConfirmed); err != nil {
		return out, shape, err
	}

	// Resource events and JSONL journal confirmation.
	events := runner.EventsSnapshot()
	out.SlotAllocatedEvents = countEventType(events, "slot_allocated")
	out.SlotReleasedEvents = countEventType(events, "slot_released")
	out.SlotQuarantinedEvents = countEventType(events, "slot_quarantined")
	releasedEv, foundRelease := findEvent(events, "slot_released")
	out.SlotReleasedCleanupConfirmed = foundRelease && releasedEv.CleanupConfirmed &&
		releasedEv.SlotID == out.SlotID && releasedEv.AttemptID == binding.AttemptID &&
		releasedEv.Verdict == out.Verdict && releasedEv.ReasonCode == out.ReasonCode
	if err := requireInvariant(out.SlotAllocatedEvents == 1 && out.SlotReleasedEvents == 1 &&
		out.SlotQuarantinedEvents == 0 && out.SlotReleasedCleanupConfirmed,
		"%s event journal mismatch: alloc=%d release=%d quarantine=%d confirmed=%t",
		spec.CaseID, out.SlotAllocatedEvents, out.SlotReleasedEvents, out.SlotQuarantinedEvents, out.SlotReleasedCleanupConfirmed); err != nil {
		return out, shape, err
	}
	journalEvents, err := readJournalEvents(journalPath)
	if err != nil {
		return out, shape, err
	}
	out.JournalEventCount = len(journalEvents)
	journalRelease, journalFound := findEvent(journalEvents, "slot_released")
	out.JournalSlotReleasedCleanupOK = journalFound && journalRelease.CleanupConfirmed &&
		journalRelease.AttemptID == binding.AttemptID && journalRelease.Verdict == out.Verdict
	metrics := runner.MetricsSnapshot()
	out.CleanupUnconfirmedMetric = metrics[sandbox.MetricCleanupUnconfirmed]
	quarantinedSlots := runner.QuarantinedSlots()
	if err := requireInvariant(out.JournalEventCount == len(events) && out.JournalSlotReleasedCleanupOK &&
		out.CleanupUnconfirmedMetric == 0 && len(quarantinedSlots) == 0,
		"%s journal/metric/quarantine mismatch: journal=%d events=%d releaseOK=%t metric=%d quarantined=%d",
		spec.CaseID, out.JournalEventCount, len(events), out.JournalSlotReleasedCleanupOK, out.CleanupUnconfirmedMetric, len(quarantinedSlots)); err != nil {
		return out, shape, err
	}

	// ResultEnvelopeV1 validation and lease binding.
	resultEnv := workerbridge.FinalizeResult(binding, outcome)
	parsed, validationCode, err := workerbridge.ValidateResultBinding(binding, resultEnv)
	out.ResultValidationCode = validationCode
	out.ResultEnvelopeValid = validationCode == contract.CodeOK && err == nil
	if err != nil {
		return out, shape, fmt.Errorf("%s result binding validation: %w", spec.CaseID, err)
	}
	if err := requireInvariant(out.ResultEnvelopeValid, "%s result envelope invalid: %s", spec.CaseID, validationCode); err != nil {
		return out, shape, err
	}
	out.ResultBindsLeaseIdentity = parsed.JobID == binding.JobID && parsed.RecordID == binding.RecordID &&
		parsed.AttemptID == binding.AttemptID && parsed.Generation == binding.Generation &&
		parsed.LeaseToken == binding.LeaseToken && parsed.Sequence == binding.ResultSequence
	out.SequenceExceedsJobSequence = parsed.Sequence > binding.JobSequence
	out.TimingsTotalGteSubPhases = resultTimingsBracketOK(parsed)
	out.InfraNullUnlessSE = parsed.InfraErrorCode == nil || parsed.Verdict == "SE"
	out.CompileTimingPresent = parsed.PhaseTimingsMs.Compile != nil
	out.RunTimingPresent = parsed.PhaseTimingsMs.Run != nil
	out.CleanupTimingPresent = parsed.PhaseTimingsMs.Cleanup != nil
	if err := requireInvariant(out.ResultBindsLeaseIdentity && out.SequenceExceedsJobSequence && out.TimingsTotalGteSubPhases &&
		out.InfraNullUnlessSE && out.CleanupTimingPresent && parsed.PhaseTimingsMs.Total >= 1 &&
		out.CompileTimingPresent == spec.ExpectCompileAttempted && out.RunTimingPresent == spec.ExpectRunAttempted,
		"%s result invariants failed: bind=%t seq=%t timings=%t infra=%t compileTiming=%t runTiming=%t cleanupTiming=%t total=%v",
		spec.CaseID, out.ResultBindsLeaseIdentity, out.SequenceExceedsJobSequence, out.TimingsTotalGteSubPhases, out.InfraNullUnlessSE,
		out.CompileTimingPresent, out.RunTimingPresent, out.CleanupTimingPresent, parsed.PhaseTimingsMs.Total); err != nil {
		return out, shape, err
	}

	// Submit result over real HTTP and verify single settlement + idempotent replay.
	report := workerbridge.ResultReportFor(binding, parsed)
	idemKey := "p16b-" + spec.CaseID + "-result"
	stResult, codeResult, resp, err := env.client.SubmitResult(workerID, runtimeID, report, idemKey)
	if err != nil {
		return out, shape, err
	}
	out.BrokerAccepted = resp.Accepted
	out.BrokerVerdict = resp.Verdict
	out.BrokerState = resp.State
	out.AppliedResultCountAfterFirst = env.server.AppliedResultCount()
	if err := requireInvariant(stResult == 200 && codeResult == contract.CodeOK && resp.Accepted && !resp.IdempotentReplay &&
		resp.Verdict == parsed.Verdict && resp.State == "finished" && resp.JobID == binding.JobID &&
		resp.AttemptID == binding.AttemptID && out.AppliedResultCountAfterFirst == 1,
		"%s result submit unexpected: %d %s accepted=%t verdict=%s state=%s applied=%d",
		spec.CaseID, stResult, codeResult, resp.Accepted, resp.Verdict, resp.State, out.AppliedResultCountAfterFirst); err != nil {
		return out, shape, err
	}
	stReplay, codeReplay, replay, err := env.client.SubmitResult(workerID, runtimeID, report, idemKey)
	if err != nil {
		return out, shape, err
	}
	out.ReplayStatus = stReplay
	out.ReplayIdempotent = replay.IdempotentReplay
	out.ReplayAccepted = replay.Accepted
	out.ReplaySameVerdict = replay.Verdict == resp.Verdict && replay.State == resp.State && replay.JobID == resp.JobID && replay.AttemptID == resp.AttemptID
	out.AppliedResultCountAfterReplay = env.server.AppliedResultCount()
	out.SettledOnce = out.AppliedResultCountAfterFirst == 1 && out.AppliedResultCountAfterReplay == 1 && replay.IdempotentReplay
	if err := requireInvariant(stReplay == 200 && codeReplay == contract.CodeOK && replay.Accepted && replay.IdempotentReplay &&
		out.ReplaySameVerdict && out.SettledOnce,
		"%s replay unexpected: %d %s accepted=%t idempotent=%t same=%t applied=%d",
		spec.CaseID, stReplay, codeReplay, replay.Accepted, replay.IdempotentReplay, out.ReplaySameVerdict, out.AppliedResultCountAfterReplay); err != nil {
		return out, shape, err
	}

	// Heartbeat and renew after settlement must not resurrect the lease.
	stPostHB, codePostHB, postHB, err := env.client.Heartbeat(workerID, runtimeID, []workerproto.LeaseRef{binding.LeaseRef(binding.RenewSequence)})
	if err != nil {
		return out, shape, err
	}
	out.PostResultHeartbeatStatus = stPostHB
	if len(postHB.Acks) == 1 {
		out.PostResultHeartbeatLeaseValid = postHB.Acks[0].LeaseValid
		out.PostResultHeartbeatCode = postHB.Acks[0].Code
	}
	if err := requireInvariant(stPostHB == 200 && codePostHB == contract.CodeOK && len(postHB.Acks) == 1 &&
		!out.PostResultHeartbeatLeaseValid && out.PostResultHeartbeatCode == workerproto.ErrAttemptNotFound,
		"%s post-result heartbeat unexpected: %d %s acks=%d valid=%t code=%s",
		spec.CaseID, stPostHB, codePostHB, len(postHB.Acks), out.PostResultHeartbeatLeaseValid, out.PostResultHeartbeatCode); err != nil {
		return out, shape, err
	}
	stPostRenew, codePostRenew, _, err := env.client.Renew(workerID, runtimeID, binding.LeaseRef(binding.RenewSequence+1))
	if err != nil {
		return out, shape, err
	}
	out.PostResultRenewStatus = stPostRenew
	out.PostResultRenewCode = codePostRenew
	if err := requireInvariant(stPostRenew == 409 && codePostRenew == workerproto.ErrInvalidWorkerState,
		"%s post-result renew unexpected: %d %s", spec.CaseID, stPostRenew, codePostRenew); err != nil {
		return out, shape, err
	}
	return out, shape, nil
}

// BridgeLeaseShape captures per-case structural lease fields for aggregation.
type BridgeLeaseShape struct {
	LeaseTokenLength             int
	AttemptIDLength              int
	RecordIDLength               int
	Generation                   int64
	JobSequence                  int64
	RenewSequence                int64
	ResultSequence               int64
	RenewGrantedLeaseMs          int64
	MainHeartbeatLeaseValid      bool
	MainHeartbeatCancelRequested bool
	MainHeartbeatAckCode         string
}

func resultTimingsBracketOK(parsed contract.ResultEnvelopeV1) bool {
	total := parsed.PhaseTimingsMs.Total
	if total < 0 {
		return false
	}
	for _, sub := range []*float64{
		parsed.PhaseTimingsMs.Compile,
		parsed.PhaseTimingsMs.Run,
		parsed.PhaseTimingsMs.Check,
		parsed.PhaseTimingsMs.Cleanup,
	} {
		if sub != nil && (*sub < 0 || *sub > total) {
			return false
		}
	}
	return true
}

// --- lease mismatch / expiry negative audit ---

type leaseNegativeResult struct {
	WrongGenerationSubmitStatus int
	WrongGenerationSubmitCode   string
	WrongLeaseTokenSubmitStatus int
	WrongLeaseTokenSubmitCode   string
	ExpiredHeartbeatStatus      int
	ExpiredHeartbeatLeaseValid  bool
	ExpiredHeartbeatCode        string
	ExpiredLeaseSubmitStatus    int
	ExpiredLeaseSubmitCode      string
	RejectedSubmitsAppliedDelta int
}

func syntheticResultForBinding(binding workerbridge.LeaseBinding) contract.ResultEnvelopeV1 {
	run := 1.0
	domainID := binding.DomainID
	return contract.ResultEnvelopeV1{
		SchemaVersion:  contract.SchemaVersionV1,
		JobID:          binding.JobID,
		RecordID:       binding.RecordID,
		DomainID:       &domainID,
		AttemptID:      binding.AttemptID,
		Generation:     binding.Generation,
		LeaseToken:     binding.LeaseToken,
		Sequence:       binding.ResultSequence,
		Verdict:        "AC",
		ReasonCode:     "ALL_TESTS_MATCH",
		InfraErrorCode: nil,
		PhaseTimingsMs: contract.PhaseTimingsMs{Run: &run, Total: run},
	}
}

func flipLeaseToken(token string) string {
	b := []byte(token)
	if len(b) == 0 {
		return strings.Repeat("0", 64)
	}
	if b[0] == 'a' {
		b[0] = 'b'
	} else {
		b[0] = 'a'
	}
	return string(b)
}

func runLeaseNegativeAudit() (leaseNegativeResult, error) {
	var out leaseNegativeResult
	env, err := newBridgeBrokerEnv()
	if err != nil {
		return out, err
	}
	defer env.close()

	workerID := "p16b-worker-lease-negative"
	runtimeID := "python"
	job := baseBridgeJob(5, runtimeID)

	stReg, codeReg, _, err := env.client.Register(workerID, runtimeID, 1)
	if err != nil {
		return out, err
	}
	if err := requireInvariant(stReg == 200 && codeReg == contract.CodeOK, "lease-negative register: %d %s", stReg, codeReg); err != nil {
		return out, err
	}
	if err := env.server.SeedJob(job); err != nil {
		return out, err
	}
	stClaim, codeClaim, claimResp, err := env.client.Claim(workerID, runtimeID, 1)
	if err != nil {
		return out, err
	}
	if err := requireInvariant(stClaim == 200 && codeClaim == contract.CodeOK && len(claimResp.Jobs) == 1,
		"lease-negative claim: %d %s jobs=%d", stClaim, codeClaim, len(claimResp.Jobs)); err != nil {
		return out, err
	}
	binding, err := workerbridge.BindLease(claimResp.Jobs[0], workerID, runtimeID)
	if err != nil {
		return out, err
	}
	baseEnv := syntheticResultForBinding(binding)
	parsed, code, err := workerbridge.ValidateResultBinding(binding, baseEnv)
	if err != nil || code != contract.CodeOK {
		return out, fmt.Errorf("lease-negative base result invalid: code=%s err=%v", code, err)
	}

	// Wrong generation must be rejected (409 ERR_INVALID_GENERATION).
	reportWrongGen := workerbridge.ResultReportFor(binding, parsed)
	reportWrongGen.Generation = binding.Generation + 1
	stWG, codeWG, _, err := env.client.SubmitResult(workerID, runtimeID, reportWrongGen, "p16b-neg-wrong-generation")
	if err != nil {
		return out, err
	}
	out.WrongGenerationSubmitStatus = stWG
	out.WrongGenerationSubmitCode = codeWG
	if err := requireInvariant(stWG == 409 && codeWG == contract.ErrInvalidGeneration,
		"wrong generation submit expected 409 %s, got %d %s", contract.ErrInvalidGeneration, stWG, codeWG); err != nil {
		return out, err
	}

	// Wrong lease token must be rejected (409 ERR_LEASE_TOKEN_MISMATCH).
	reportWrongToken := workerbridge.ResultReportFor(binding, parsed)
	reportWrongToken.LeaseToken = flipLeaseToken(binding.LeaseToken)
	stWT, codeWT, _, err := env.client.SubmitResult(workerID, runtimeID, reportWrongToken, "p16b-neg-wrong-token")
	if err != nil {
		return out, err
	}
	out.WrongLeaseTokenSubmitStatus = stWT
	out.WrongLeaseTokenSubmitCode = codeWT
	if err := requireInvariant(stWT == 409 && codeWT == workerproto.ErrLeaseTokenMismatch,
		"wrong lease token submit expected 409 %s, got %d %s", workerproto.ErrLeaseTokenMismatch, stWT, codeWT); err != nil {
		return out, err
	}

	// Advance broker clock beyond the lease window: heartbeat expires and a
	// structurally valid submit is rejected with 409 ERR_LEASE_EXPIRED.
	env.server.Clock().Advance(time.Duration(workerbridge.BridgeLeaseDurationMs+1) * time.Millisecond)
	stHB, codeHB, hbResp, err := env.client.Heartbeat(workerID, runtimeID, []workerproto.LeaseRef{binding.LeaseRef(binding.JobSequence)})
	if err != nil {
		return out, err
	}
	out.ExpiredHeartbeatStatus = stHB
	if len(hbResp.Acks) == 1 {
		out.ExpiredHeartbeatLeaseValid = hbResp.Acks[0].LeaseValid
		out.ExpiredHeartbeatCode = hbResp.Acks[0].Code
	}
	if err := requireInvariant(stHB == 200 && codeHB == contract.CodeOK && len(hbResp.Acks) == 1 &&
		!out.ExpiredHeartbeatLeaseValid && out.ExpiredHeartbeatCode == workerproto.ErrLeaseExpired,
		"expired heartbeat expected LeaseValid=false code=%s, got status=%d acks=%d valid=%t code=%s",
		workerproto.ErrLeaseExpired, stHB, len(hbResp.Acks), out.ExpiredHeartbeatLeaseValid, out.ExpiredHeartbeatCode); err != nil {
		return out, err
	}
	stExp, codeExp, _, err := env.client.SubmitResult(workerID, runtimeID, workerbridge.ResultReportFor(binding, parsed), "p16b-neg-expired-lease")
	if err != nil {
		return out, err
	}
	out.ExpiredLeaseSubmitStatus = stExp
	out.ExpiredLeaseSubmitCode = codeExp
	if err := requireInvariant(stExp == 409 && codeExp == workerproto.ErrLeaseExpired,
		"expired lease submit expected 409 %s, got %d %s", workerproto.ErrLeaseExpired, stExp, codeExp); err != nil {
		return out, err
	}
	out.RejectedSubmitsAppliedDelta = env.server.AppliedResultCount()
	if err := requireInvariant(out.RejectedSubmitsAppliedDelta == 0,
		"rejected submits must not settle, applied=%d", out.RejectedSubmitsAppliedDelta); err != nil {
		return out, err
	}
	return out, nil
}

// --- cleanup fault negative audit ---

func runCleanupFaultAudit(workspaceRoot, journalPath string, tc *workerbridge.HostToolchain) (BridgeCleanupFaultSummary, error) {
	var out BridgeCleanupFaultSummary
	out.FaultInjected = true
	out.Profile = "python"

	env, err := newBridgeBrokerEnv()
	if err != nil {
		return out, err
	}
	defer env.close()

	workerID := "p16b-worker-cleanup-fault"
	runtimeID := "python"
	job := baseBridgeJob(6, runtimeID)
	stReg, codeReg, _, err := env.client.Register(workerID, runtimeID, 1)
	if err != nil {
		return out, err
	}
	if err := requireInvariant(stReg == 200 && codeReg == contract.CodeOK, "fault register: %d %s", stReg, codeReg); err != nil {
		return out, err
	}
	if err := env.server.SeedJob(job); err != nil {
		return out, err
	}
	stClaim, codeClaim, claimResp, err := env.client.Claim(workerID, runtimeID, 1)
	if err != nil {
		return out, err
	}
	if err := requireInvariant(stClaim == 200 && codeClaim == contract.CodeOK && len(claimResp.Jobs) == 1,
		"fault claim: %d %s jobs=%d", stClaim, codeClaim, len(claimResp.Jobs)); err != nil {
		return out, err
	}
	binding, err := workerbridge.BindLease(claimResp.Jobs[0], workerID, runtimeID)
	if err != nil {
		return out, err
	}
	cfg, err := workerbridge.BuildApprovedConfig(claimResp.Jobs[0].Job, claimResp.Jobs[0].Profile)
	if err != nil {
		return out, err
	}

	wm, err := sandbox.NewWorkspaceManager(workspaceRoot)
	if err != nil {
		return out, err
	}
	inner := workerbridge.NewApprovedLocalSandbox(tc)
	faultSandbox := &sandbox.FaultSandbox{
		Inner: inner,
		CleanupFunc: func(ctx context.Context, ws string) error {
			return errors.New("phase16b injected cleanup failure")
		},
	}
	runner, err := sandbox.NewLifecycleRunner(wm, faultSandbox, 1, journalPath)
	if err != nil {
		return out, err
	}
	defer runner.Close()
	runner.AfterCreateHook = func(attemptID, ws string) error {
		if attemptID != binding.AttemptID {
			return fmt.Errorf("unexpected fault workspace attempt: %s", attemptID)
		}
		return os.WriteFile(filepath.Join(ws, cfg.SourceFile), []byte(pyOKSource), 0o600)
	}
	outcome, runErr := runner.RunLifecycle(context.Background(), binding.LifecycleSpec(cfg))
	if runErr != nil {
		return out, fmt.Errorf("fault lifecycle run: %w", runErr)
	}
	if err := runner.Close(); err != nil {
		return out, err
	}

	out.Verdict = outcome.Result.Verdict
	out.ReasonCode = outcome.Result.ReasonCode
	if outcome.Result.InfraErrorCode != nil {
		out.InfraErrorCode = *outcome.Result.InfraErrorCode
	}
	out.CleanupConfirmed = outcome.CleanupConfirmed
	out.SlotQuarantined = outcome.SlotQuarantined
	out.SlotReleased = outcome.SlotReleased
	out.SlotID = outcome.SlotID
	out.SlotStateAfter = runner.SlotState(out.SlotID)
	if err := requireInvariant(out.Verdict == "SE" && out.ReasonCode == "CLEANUP_FAILED" && out.InfraErrorCode == "CLEANUP_FAILED" &&
		!out.CleanupConfirmed && out.SlotQuarantined && !out.SlotReleased && out.SlotStateAfter == sandbox.SlotStateQuarantined,
		"fault outcome mismatch: verdict=%s reason=%s infra=%s confirmed=%t quarantined=%t released=%t state=%s",
		out.Verdict, out.ReasonCode, out.InfraErrorCode, out.CleanupConfirmed, out.SlotQuarantined, out.SlotReleased, out.SlotStateAfter); err != nil {
		return out, err
	}

	qslots := runner.QuarantinedSlots()
	out.QuarantinedSlotCount = len(qslots)
	if len(qslots) > 0 {
		out.QuarantineCode = qslots[0].QuarantineCode
		out.QuarantineCount = qslots[0].QuarantineCnt
	}
	if err := requireInvariant(len(qslots) == 1 && qslots[0].SlotID == "slot-0" && qslots[0].State == sandbox.SlotStateQuarantined &&
		qslots[0].QuarantineCode == "CLEANUP_FAILED" && qslots[0].QuarantineCnt == 1,
		"quarantined slot info mismatch: %+v", qslots); err != nil {
		return out, err
	}
	metrics := runner.MetricsSnapshot()
	out.CleanupUnconfirmedMetric = metrics[sandbox.MetricCleanupUnconfirmed]
	if err := requireInvariant(out.CleanupUnconfirmedMetric == 1, "cleanupUnconfirmed metric expected 1 got %d", out.CleanupUnconfirmedMetric); err != nil {
		return out, err
	}

	events := runner.EventsSnapshot()
	out.SlotQuarantinedEvents = countEventType(events, "slot_quarantined")
	out.SlotReleasedEvents = countEventType(events, "slot_released")
	qEv, qFound := findEvent(events, "slot_quarantined")
	out.QuarantineEventCleanupConfirmed = qFound && qEv.CleanupConfirmed
	out.SlotAllocatedEventsAfterFault = countEventType(events, "slot_allocated")
	if err := requireInvariant(out.SlotQuarantinedEvents == 1 && out.SlotReleasedEvents == 0 &&
		qFound && !out.QuarantineEventCleanupConfirmed && out.SlotAllocatedEventsAfterFault == 1,
		"fault event journal mismatch: quarantine=%d release=%d found=%t cleanupConfirmed=%t alloc=%d",
		out.SlotQuarantinedEvents, out.SlotReleasedEvents, qFound, out.QuarantineEventCleanupConfirmed, out.SlotAllocatedEventsAfterFault); err != nil {
		return out, err
	}
	journalEvents, err := readJournalEvents(journalPath)
	if err != nil {
		return out, err
	}
	jq, jqFound := findEvent(journalEvents, "slot_quarantined")
	out.QuarantineJournalEventPresent = jqFound && jq.ReasonCode == "CLEANUP_FAILED" && jq.InfraErrorCode == "CLEANUP_FAILED"
	if err := requireInvariant(out.QuarantineJournalEventPresent, "fault journal missing slot_quarantined event"); err != nil {
		return out, err
	}

	inspection, err := workerbridge.VerifyCleanupIndependently(workspaceRoot, binding.AttemptID)
	if err != nil {
		return out, err
	}
	out.WorkspaceStillExists = inspection.WorkspaceExists
	out.IndependentWorkspaceEntryCount = inspection.WorkspaceEntryCount
	out.IndependentCleanupConfirmed = inspection.IndependentConfirmed
	if err := requireInvariant(inspection.WorkspaceExists && inspection.WorkspaceEntryCount > 0 && !inspection.IndependentConfirmed,
		"fault independent cleanup expected dirty workspace, got exists=%t entries=%d confirmed=%t",
		inspection.WorkspaceExists, inspection.WorkspaceEntryCount, inspection.IndependentConfirmed); err != nil {
		return out, err
	}

	// The SE/CLEANUP_FAILED result must itself validate and settle over HTTP.
	faultEnv := workerbridge.FinalizeResult(binding, outcome)
	parsed, validationCode, err := workerbridge.ValidateResultBinding(binding, faultEnv)
	out.ResultValidationCode = validationCode
	out.ResultEnvelopeValid = validationCode == contract.CodeOK && err == nil
	if err != nil {
		return out, fmt.Errorf("fault result binding validation: %w", err)
	}
	if err := requireInvariant(out.ResultEnvelopeValid && parsed.Verdict == "SE" && parsed.InfraErrorCode != nil &&
		*parsed.InfraErrorCode == "CLEANUP_FAILED" && parsed.ReasonCode == "CLEANUP_FAILED",
		"fault result envelope mismatch: code=%s verdict=%s reason=%s", validationCode, parsed.Verdict, parsed.ReasonCode); err != nil {
		return out, err
	}
	stReport, codeReport, resp, err := env.client.SubmitResult(workerID, runtimeID, workerbridge.ResultReportFor(binding, parsed), "p16b-fault-result")
	if err != nil {
		return out, err
	}
	out.BrokerFaultReportStatus = stReport
	out.BrokerFaultReportAccepted = resp.Accepted
	out.BrokerFaultReportVerdict = resp.Verdict
	out.BrokerFaultReportState = resp.State
	out.AppliedResultCountAfterFaultReport = env.server.AppliedResultCount()
	if err := requireInvariant(stReport == 200 && codeReport == contract.CodeOK && resp.Accepted &&
		resp.Verdict == "SE" && resp.State == "finished" && out.AppliedResultCountAfterFaultReport == 1,
		"fault report submit unexpected: %d %s accepted=%t verdict=%s state=%s applied=%d",
		stReport, codeReport, resp.Accepted, resp.Verdict, resp.State, out.AppliedResultCountAfterFaultReport); err != nil {
		return out, err
	}

	// A subsequent run with only the quarantined slot must block, never reuse it.
	secondSpec := binding.LifecycleSpec(cfg)
	secondSpec.AttemptID = "p16b-second-attempt-blocked-0001"
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	_, secondErr := runner.RunLifecycle(ctx, secondSpec)
	out.SubsequentRunBlocked = secondErr != nil && errors.Is(secondErr, context.DeadlineExceeded)
	if secondErr != nil {
		out.SubsequentRunError = secondErr.Error()
	}
	if err := requireInvariant(out.SubsequentRunBlocked && out.SubsequentRunError == "context deadline exceeded",
		"subsequent run expected context deadline exceeded, got err=%v", secondErr); err != nil {
		return out, err
	}

	eventsAfter := runner.EventsSnapshot()
	allocAfter := countEventType(eventsAfter, "slot_allocated")
	qAfter := runner.QuarantinedSlots()
	stateAfter := runner.SlotState("slot-0")
	metricsAfter := runner.MetricsSnapshot()
	out.SlotStateRemainsQuarantined = stateAfter == sandbox.SlotStateQuarantined
	secondWS, err := sandbox.SafeWorkspaceDir(wm.Root, secondSpec.AttemptID)
	if err != nil {
		return out, err
	}
	_, wsStatErr := os.Stat(secondWS)
	out.SubsequentAttemptWorkspaceExists = wsStatErr == nil
	out.SlotReusedAfterQuarantine = allocAfter > 1 || out.SubsequentAttemptWorkspaceExists || !out.SlotStateRemainsQuarantined
	out.NoCleanSlotFalselyReturned = out.SlotStateRemainsQuarantined && allocAfter == 1 &&
		!out.SubsequentAttemptWorkspaceExists && len(qAfter) == 1 &&
		metricsAfter[sandbox.MetricCleanupUnconfirmed] == 1 && metricsAfter[sandbox.MetricCleanupUnconfirmed] == out.CleanupUnconfirmedMetric
	if err := requireInvariant(!out.SlotReusedAfterQuarantine && out.NoCleanSlotFalselyReturned,
		"quarantined slot was reused/falsely returned: allocAfter=%d state=%s secondWS=%t quarantined=%d metric=%d",
		allocAfter, stateAfter, out.SubsequentAttemptWorkspaceExists, len(qAfter), metricsAfter[sandbox.MetricCleanupUnconfirmed]); err != nil {
		return out, err
	}
	out.SlotAllocatedEventsAfterFault = allocAfter
	return out, nil
}

// RunBridgePhase16Audit runs the complete real HTTP + real OS process bridge
// audit and returns a deterministic summary (no wall ms, random ports, tokens
// or filesystem paths).
func RunBridgePhase16Audit(baseDir string) (*BridgePhase16Audit, error) {
	if strings.TrimSpace(baseDir) == "" {
		return nil, errors.New("baseDir is required")
	}
	if err := os.MkdirAll(baseDir, 0o700); err != nil {
		return nil, err
	}
	tc, err := workerbridge.DetectHostToolchain()
	if err != nil {
		return nil, err
	}

	approved, err := runApprovedConfigAudit()
	if err != nil {
		return nil, err
	}

	workspaceRoot := filepath.Join(baseDir, "workspaces")
	if _, err := sandbox.NewWorkspaceManager(workspaceRoot); err != nil {
		return nil, err
	}

	cases := make([]BridgeCaseSummary, 0, len(bridgeCaseSpecs))
	var firstShape BridgeLeaseShape
	allShapesSame := true
	allHeartbeatValid := true
	allHeartbeatCancelFalse := true
	allHeartbeatAckOK := true
	allRenewGrantedSame := true
	allResultValid := true
	allResultValidationOK := true
	allTimingsOK := true
	allBindingsOK := true
	allInfraOK := true
	allPostHBFalse := true
	allPostHBCode := true
	allPostRenewRejected := true
	allPostRenewStatus := true
	allPostRenewCode := true

	for i, spec := range bridgeCaseSpecs {
		c, shape, err := runBridgeCase(spec, i+1, workspaceRoot, baseDir, tc)
		if err != nil {
			return nil, err
		}
		cases = append(cases, c)
		if i == 0 {
			firstShape = shape
		} else if shape != firstShape {
			allShapesSame = false
		}
		allHeartbeatValid = allHeartbeatValid && shape.MainHeartbeatLeaseValid
		allHeartbeatCancelFalse = allHeartbeatCancelFalse && !shape.MainHeartbeatCancelRequested
		allHeartbeatAckOK = allHeartbeatAckOK && shape.MainHeartbeatAckCode == contract.CodeOK
		allRenewGrantedSame = allRenewGrantedSame && shape.RenewGrantedLeaseMs == workerbridge.BridgeLeaseDurationMs
		allResultValid = allResultValid && c.ResultEnvelopeValid
		allResultValidationOK = allResultValidationOK && c.ResultValidationCode == contract.CodeOK
		allTimingsOK = allTimingsOK && c.TimingsTotalGteSubPhases
		allBindingsOK = allBindingsOK && c.ResultBindsLeaseIdentity
		allInfraOK = allInfraOK && c.InfraNullUnlessSE
		allPostHBFalse = allPostHBFalse && c.PostResultHeartbeatStatus == 200 && !c.PostResultHeartbeatLeaseValid
		allPostHBCode = allPostHBCode && c.PostResultHeartbeatCode == workerproto.ErrAttemptNotFound
		allPostRenewRejected = allPostRenewRejected && c.PostResultRenewStatus == 409
		allPostRenewStatus = allPostRenewStatus && c.PostResultRenewStatus == 409
		allPostRenewCode = allPostRenewCode && c.PostResultRenewCode == workerproto.ErrInvalidWorkerState
	}
	if err := requireInvariant(allShapesSame && allHeartbeatValid && allHeartbeatCancelFalse && allHeartbeatAckOK &&
		allRenewGrantedSame && allResultValid && allResultValidationOK && allTimingsOK && allBindingsOK && allInfraOK &&
		allPostHBFalse && allPostHBCode && allPostRenewRejected && allPostRenewStatus && allPostRenewCode,
		"aggregate bridge lease invariants failed"); err != nil {
		return nil, err
	}

	leaseNeg, err := runLeaseNegativeAudit()
	if err != nil {
		return nil, err
	}

	faultWorkspaceRoot := filepath.Join(baseDir, "fault-workspaces")
	faultJournal := filepath.Join(baseDir, "fault-journal.jsonl")
	fault, err := runCleanupFaultAudit(faultWorkspaceRoot, faultJournal, tc)
	if err != nil {
		return nil, err
	}

	pycCount, err := countFilesWithExt(baseDir, ".pyc")
	if err != nil {
		return nil, err
	}
	if err := requireInvariant(pycCount == 0, "expected 0 .pyc files in sandbox base dir, found %d", pycCount); err != nil {
		return nil, err
	}

	// Aggregate execution summary.
	execSummary := BridgeExecutionSummary{
		ExecutedCaseCount:              len(cases),
		CompiledAndRanCaseCount:        0,
		RunAttemptedCaseCount:          0,
		RuntimesExecutedSorted:         []string{"cpp", "javascript", "python"},
		AllJobsValid:                   true,
		AllApprovedConfigsResolved:     true,
		AllLeaseBoundToLifecycle:       true,
		AllResultEnvelopesValid:        true,
		AllResultBindingsMatchLease:    true,
		AllSequencesExceedJobSequence:  true,
		AllTimingsTotalGteSubPhases:    true,
		AllInfraNullUnlessSE:           true,
		AllBrokerSettledOnce:           true,
		AllReplaysIdempotent:           true,
		AllCleanupConfirmed:            true,
		AllSlotsReleased:               true,
		AllSlotsIdleAfter:              true,
		AllIndependentWorkspaceRemoved: true,
		AllJournalCleanupConfirmed:     true,
		PYCFileCount:                   pycCount,
		Cases:                          cases,
	}
	for _, c := range cases {
		if c.Verdict == "AC" {
			execSummary.AcceptedVerdictCount++
		}
		if c.Verdict == "CE" {
			execSummary.CompileErrorCount++
		}
		if c.CompileAttempted && c.RunAttempted {
			execSummary.CompiledAndRanCaseCount++
		}
		if c.RunAttempted {
			execSummary.RunAttemptedCaseCount++
		}
		execSummary.AllJobsValid = execSummary.AllJobsValid && c.JobEnvelopeValidated
		execSummary.AllApprovedConfigsResolved = execSummary.AllApprovedConfigsResolved && c.ApprovedConfigResolved
		execSummary.AllLeaseBoundToLifecycle = execSummary.AllLeaseBoundToLifecycle && c.LeaseBoundToLifecycle
		execSummary.AllResultEnvelopesValid = execSummary.AllResultEnvelopesValid && c.ResultEnvelopeValid
		execSummary.AllResultBindingsMatchLease = execSummary.AllResultBindingsMatchLease && c.ResultBindsLeaseIdentity
		execSummary.AllSequencesExceedJobSequence = execSummary.AllSequencesExceedJobSequence && c.SequenceExceedsJobSequence
		execSummary.AllTimingsTotalGteSubPhases = execSummary.AllTimingsTotalGteSubPhases && c.TimingsTotalGteSubPhases
		execSummary.AllInfraNullUnlessSE = execSummary.AllInfraNullUnlessSE && c.InfraNullUnlessSE
		execSummary.AllBrokerSettledOnce = execSummary.AllBrokerSettledOnce && c.SettledOnce
		execSummary.AllReplaysIdempotent = execSummary.AllReplaysIdempotent && c.ReplayIdempotent
		execSummary.AllCleanupConfirmed = execSummary.AllCleanupConfirmed && c.CleanupConfirmed
		execSummary.AllSlotsReleased = execSummary.AllSlotsReleased && c.SlotReleased
		execSummary.AllSlotsIdleAfter = execSummary.AllSlotsIdleAfter && c.SlotStateAfter == sandbox.SlotStateIdle
		execSummary.AllIndependentWorkspaceRemoved = execSummary.AllIndependentWorkspaceRemoved && !c.IndependentWorkspaceExists && c.IndependentCleanupConfirmed
		execSummary.AllJournalCleanupConfirmed = execSummary.AllJournalCleanupConfirmed && c.JournalSlotReleasedCleanupOK
	}
	if err := requireInvariant(execSummary.AcceptedVerdictCount == 3 && execSummary.CompileErrorCount == 1 &&
		execSummary.CompiledAndRanCaseCount == 1 && execSummary.RunAttemptedCaseCount == 3 &&
		execSummary.AllJobsValid && execSummary.AllApprovedConfigsResolved && execSummary.AllLeaseBoundToLifecycle &&
		execSummary.AllResultEnvelopesValid && execSummary.AllResultBindingsMatchLease &&
		execSummary.AllSequencesExceedJobSequence && execSummary.AllTimingsTotalGteSubPhases &&
		execSummary.AllInfraNullUnlessSE && execSummary.AllBrokerSettledOnce && execSummary.AllReplaysIdempotent &&
		execSummary.AllCleanupConfirmed && execSummary.AllSlotsReleased && execSummary.AllSlotsIdleAfter &&
		execSummary.AllIndependentWorkspaceRemoved && execSummary.AllJournalCleanupConfirmed,
		"execution summary invariants failed: %+v", execSummary); err != nil {
		return nil, err
	}

	audit := &BridgePhase16Audit{
		SchemaVersion: 1,
		EvidenceClass: "phase16-job-bridge-approved-config-lease-report-independent-cleanup",
		ScopeLabel:    BridgeAuditScopeLabel,
		SpringReal:    false,
		Protocol: BridgeProtocolSummary{
			SchemaVersion:          workerproto.SchemaVersion,
			ListenerHost:           "127.0.0.1",
			EphemeralPortAllocated: true,
			ForbiddenPort8888Used:  false,
			RealHTTPClient:         true,
			ServiceTokenAuth:       "hmac-sha256-bearer-bound-worker-profile",
			EndpointsUsed:          []string{"claim", "heartbeat", "register", "renew", "result"},
			EndpointCount:          5,
			BrokerMode:             "in-memory trial coordinator (server.go) on 127.0.0.1:0, not production Spring/PostgreSQL",
		},
		Approved: approved,
		Lease: BridgeLeaseSummary{
			LeaseTokenLength:                       firstShape.LeaseTokenLength,
			AttemptIDLength:                        firstShape.AttemptIDLength,
			RecordIDLength:                         firstShape.RecordIDLength,
			Generation:                             firstShape.Generation,
			JobSequence:                            firstShape.JobSequence,
			RenewSequence:                          firstShape.RenewSequence,
			ResultSequence:                         firstShape.ResultSequence,
			ResultSequenceExceedsJobSequence:       firstShape.ResultSequence > firstShape.JobSequence,
			AllCasesLeaseShapeMatches:              allShapesSame,
			RenewGrantedLeaseMs:                    firstShape.RenewGrantedLeaseMs,
			AllMainHeartbeatsLeaseValid:            allHeartbeatValid,
			AllMainHeartbeatsCancelFalse:           allHeartbeatCancelFalse,
			HeartbeatAckCode:                       firstShape.MainHeartbeatAckCode,
			AllResultEnvelopesValid:                allResultValid,
			ResultValidationCode:                   contract.CodeOK,
			AllResultTimingsTotalGteSubPhases:      allTimingsOK,
			AllResultBindingsMatchLease:            allBindingsOK,
			AllInfraNullUnlessSE:                   allInfraOK,
			WrongGenerationSubmitStatus:            leaseNeg.WrongGenerationSubmitStatus,
			WrongGenerationSubmitCode:              leaseNeg.WrongGenerationSubmitCode,
			WrongLeaseTokenSubmitStatus:            leaseNeg.WrongLeaseTokenSubmitStatus,
			WrongLeaseTokenSubmitCode:              leaseNeg.WrongLeaseTokenSubmitCode,
			ExpiredHeartbeatStatus:                 leaseNeg.ExpiredHeartbeatStatus,
			ExpiredHeartbeatLeaseValid:             leaseNeg.ExpiredHeartbeatLeaseValid,
			ExpiredHeartbeatCode:                   leaseNeg.ExpiredHeartbeatCode,
			ExpiredLeaseSubmitStatus:               leaseNeg.ExpiredLeaseSubmitStatus,
			ExpiredLeaseSubmitCode:                 leaseNeg.ExpiredLeaseSubmitCode,
			RejectedSubmitsAppliedDelta:            leaseNeg.RejectedSubmitsAppliedDelta,
			AllPostResultHeartbeatsLeaseValidFalse: allPostHBFalse && allPostHBCode,
			PostResultHeartbeatCode:                workerproto.ErrAttemptNotFound,
			AllPostResultRenewsRejected:            allPostRenewRejected && allPostRenewCode,
			PostResultRenewStatus:                  409,
			PostResultRenewCode:                    workerproto.ErrInvalidWorkerState,
		},
		Executions:   execSummary,
		CleanupFault: fault,
		Boundaries: BridgeBoundaries{
			SpringLive:                 "NOT_RUN_SPRING_LIVE",
			ExternalSandboxLinux:       "NOT_RUN_EXTERNAL_SANDBOX",
			G6Certification:            "NOT_RUN",
			GitHubActionsCi:            "NOT_RUN_CI",
			HumanStudy:                 "NOT_RUN_HUMAN_STUDY",
			BrokerPersistence:          "in-memory Go trial coordinator (server.go), not PostgreSQL production queue",
			SandboxIsolation:           "local-windows-host-os-child-processes-no-cgroups-seccomp-namespaces",
			JavaProfileExecution:       "NOT_RUN",
			ForbiddenPort8888Used:      false,
			UntrackedAppsServerTouched: false,
		},
	}
	return audit, nil
}
