//go:build audit

package workerbridgeaudit

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"codenavi.dev/workers/go-runner/internal/contract"
	"codenavi.dev/workers/go-runner/internal/sandbox"
	"codenavi.dev/workers/go-runner/internal/workerproto"
)

func assertTrue(t *testing.T, cond bool, format string, args ...any) {
	t.Helper()
	if !cond {
		t.Fatalf(format, args...)
	}
}

func assertEqual[T comparable](t *testing.T, got, want T, label string) {
	t.Helper()
	if got != want {
		t.Fatalf("%s: got %v, want %v", label, got, want)
	}
}

func assertStringsEqual(t *testing.T, got, want []string, label string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: len got %d want %d (%v vs %v)", label, len(got), len(want), got, want)
	}
	for i := range got {
		if got[i] != want[i] {
			t.Fatalf("%s[%d]: got %q want %q", label, i, got[i], want[i])
		}
	}
}

func TestPhase16BridgeAuditApprovedConfigLeaseReportCleanup(t *testing.T) {
	baseDir := t.TempDir()
	audit, err := RunBridgePhase16Audit(baseDir)
	if err != nil {
		t.Fatalf("RunBridgePhase16Audit: %v", err)
	}
	assertEqual(t, audit.SchemaVersion, 1, "schemaVersion")
	assertEqual(t, audit.EvidenceClass, "phase16-job-bridge-approved-config-lease-report-independent-cleanup", "evidenceClass")
	assertEqual(t, audit.ScopeLabel, "windows-host-real-os-processes-approved-profiles-python-javascript-cpp", "scopeLabel")
	assertEqual(t, audit.SpringReal, false, "springReal")

	// Protocol: real HTTP loopback worker-lifecycle-v1 broker on ephemeral port.
	p := audit.Protocol
	assertEqual(t, p.SchemaVersion, workerproto.SchemaVersion, "protocol schema")
	assertEqual(t, p.ListenerHost, "127.0.0.1", "listener host")
	assertEqual(t, p.EphemeralPortAllocated, true, "ephemeral port")
	assertEqual(t, p.ForbiddenPort8888Used, false, "port 8888")
	assertEqual(t, p.RealHTTPClient, true, "real HTTP client")
	assertEqual(t, p.ServiceTokenAuth, "hmac-sha256-bearer-bound-worker-profile", "service token auth")
	assertStringsEqual(t, p.EndpointsUsed, []string{"claim", "heartbeat", "register", "renew", "result"}, "endpoints")
	assertEqual(t, p.EndpointCount, 5, "endpoint count")
	assertTrue(t, strings.Contains(p.BrokerMode, "in-memory trial coordinator"), "broker mode scope: %s", p.BrokerMode)

	// Approved config: BuildArgv profiles, fixed limits, negative controls.
	a := audit.Approved
	assertStringsEqual(t, a.ExecutedRuntimesSorted, []string{"cpp", "javascript", "python"}, "executed runtimes")
	assertEqual(t, a.ExecutedRuntimeCount, 3, "executed runtime count")
	assertStringsEqual(t, a.ResolvedApprovedProfilesSorted, []string{"cpp", "java", "javascript", "python"}, "resolved profiles")
	assertEqual(t, a.ResolvedApprovedProfileCount, 4, "resolved profile count")
	assertStringsEqual(t, a.CompiledAndRanRuntimesSorted, []string{"cpp"}, "compiled and ran")
	assertStringsEqual(t, a.RunPhaseVerifiedRuntimesSorted, []string{"cpp", "javascript", "python"}, "run verified")
	assertEqual(t, a.BuilderUsesSandboxBuildArgv, true, "builder uses BuildArgv")
	assertEqual(t, len(a.ApprovedArgvProfiles), 4, "argv profile count")
	wantProfiles := []BridgeArgvProfile{
		{RuntimeID: "cpp", Profile: "cpp", HasCompile: true, CompileArgv: []string{"g++", "-std=c++17", "-O2", "main.cpp", "-o", "main"}, RunArgv: []string{"./main"}},
		{RuntimeID: "java", Profile: "java", HasCompile: true, CompileArgv: []string{"javac", "-encoding", "UTF-8", "Main.java"}, RunArgv: []string{"java", "-XX:+UseSerialGC", "-Xmx256m", "-XX:MaxMetaspaceSize=96m", "-XX:-UsePerfData", "-Dfile.encoding=UTF-8", "Main"}},
		{RuntimeID: "javascript", Profile: "javascript", HasCompile: false, CompileArgv: []string{}, RunArgv: []string{"node", "main.js"}},
		{RuntimeID: "python", Profile: "python", HasCompile: false, CompileArgv: []string{}, RunArgv: []string{"python3", "-I", "main.py"}},
	}
	for i, want := range wantProfiles {
		got := a.ApprovedArgvProfiles[i]
		assertEqual(t, got.RuntimeID, want.RuntimeID, "argv runtime")
		assertEqual(t, got.Profile, want.Profile, "argv profile")
		assertEqual(t, got.HasCompile, want.HasCompile, "argv hasCompile")
		assertStringsEqual(t, got.CompileArgv, want.CompileArgv, want.RuntimeID+" compile argv")
		assertStringsEqual(t, got.RunArgv, want.RunArgv, want.RuntimeID+" run argv")
	}
	assertEqual(t, a.FixedLimits, BridgeLimitsSummary{
		CPUQuotaMs: 5000, WallMs: 10000, MemoryLimitBytes: 268435456, PidsLimit: 64,
		FsizeBytes: 8388608, Nofile: 64, Network: "none", ReadonlyRootfs: true,
	}, "fixed limits")
	assertEqual(t, a.FixedLimitsLabel, "cpuQuotaMs=5000;wallMs=10000;memoryLimitBytes=268435456;pidsLimit=64;fsizeBytes=8388608;nofile=64;network=none;readonlyRootfs=true", "fixed limits label")
	assertEqual(t, len(a.HostToolchainTranslations), 4, "host translations")
	assertEqual(t, a.UnapprovedRuntimeID, "postgresql", "unapproved runtime id")
	assertEqual(t, a.UnapprovedRuntimeRejected, true, "unapproved runtime rejected")
	assertEqual(t, a.UnapprovedRuntimeCode, contract.ErrInvalidField, "unapproved runtime code")
	assertEqual(t, a.MismatchedProfileRejected, true, "mismatched profile rejected")
	assertEqual(t, a.MismatchedProfileCode, contract.ErrInvalidField, "mismatched profile code")
	assertEqual(t, a.MismatchedLimitsRejected, true, "mismatched limits rejected")
	assertEqual(t, a.MismatchedLimitsCode, contract.ErrInvalidField, "mismatched limits code")
	assertEqual(t, a.HTTPUnapprovedRuntimeRegisterStatus, 403, "HTTP unapproved register status")
	assertEqual(t, a.HTTPUnapprovedRuntimeRegisterCode, "ERR_AUTH_PROFILE_FORBIDDEN", "HTTP unapproved register code")
	assertEqual(t, a.HTTPMismatchedProfileClaimStatus, 403, "HTTP mismatched claim status")
	assertEqual(t, a.HTTPMismatchedProfileClaimCode, "ERR_AUTH_PROFILE_FORBIDDEN", "HTTP mismatched claim code")

	// Lease binding shape and negative lease rejection/expiry behavior.
	l := audit.Lease
	assertEqual(t, l.LeaseTokenLength, 64, "lease token length")
	assertEqual(t, l.AttemptIDLength, 36, "attemptId length")
	assertEqual(t, l.RecordIDLength, 24, "recordId length")
	assertEqual(t, l.Generation, int64(1), "generation")
	assertEqual(t, l.JobSequence, int64(1), "job sequence")
	assertEqual(t, l.RenewSequence, int64(2), "renew sequence")
	assertEqual(t, l.ResultSequence, int64(3), "result sequence")
	assertEqual(t, l.ResultSequenceExceedsJobSequence, true, "result sequence > job sequence")
	assertEqual(t, l.AllCasesLeaseShapeMatches, true, "lease shape match")
	assertEqual(t, l.RenewGrantedLeaseMs, int64(30000), "renew granted lease ms")
	assertEqual(t, l.AllMainHeartbeatsLeaseValid, true, "main heartbeat lease valid")
	assertEqual(t, l.AllMainHeartbeatsCancelFalse, true, "main heartbeat cancel false")
	assertEqual(t, l.HeartbeatAckCode, contract.CodeOK, "heartbeat ack code")
	assertEqual(t, l.AllResultEnvelopesValid, true, "result envelopes valid")
	assertEqual(t, l.ResultValidationCode, contract.CodeOK, "result validation code")
	assertEqual(t, l.AllResultTimingsTotalGteSubPhases, true, "timings bracket")
	assertEqual(t, l.AllResultBindingsMatchLease, true, "result lease binding")
	assertEqual(t, l.AllInfraNullUnlessSE, true, "infra null unless SE")
	assertEqual(t, l.WrongGenerationSubmitStatus, 409, "wrong gen status")
	assertEqual(t, l.WrongGenerationSubmitCode, contract.ErrInvalidGeneration, "wrong gen code")
	assertEqual(t, l.WrongLeaseTokenSubmitStatus, 409, "wrong token status")
	assertEqual(t, l.WrongLeaseTokenSubmitCode, workerproto.ErrLeaseTokenMismatch, "wrong token code")
	assertEqual(t, l.ExpiredHeartbeatStatus, 200, "expired heartbeat status")
	assertEqual(t, l.ExpiredHeartbeatLeaseValid, false, "expired heartbeat lease valid")
	assertEqual(t, l.ExpiredHeartbeatCode, workerproto.ErrLeaseExpired, "expired heartbeat code")
	assertEqual(t, l.ExpiredLeaseSubmitStatus, 409, "expired submit status")
	assertEqual(t, l.ExpiredLeaseSubmitCode, workerproto.ErrLeaseExpired, "expired submit code")
	assertEqual(t, l.RejectedSubmitsAppliedDelta, 0, "rejected submits applied delta")
	assertEqual(t, l.AllPostResultHeartbeatsLeaseValidFalse, true, "post result heartbeat")
	assertEqual(t, l.PostResultHeartbeatCode, workerproto.ErrAttemptNotFound, "post result heartbeat code")
	assertEqual(t, l.AllPostResultRenewsRejected, true, "post result renew rejected")
	assertEqual(t, l.PostResultRenewStatus, 409, "post result renew status")
	assertEqual(t, l.PostResultRenewCode, workerproto.ErrInvalidWorkerState, "post result renew code")

	// Executions: 4 real cases (3 AC + 1 real CE) across cpp/javascript/python.
	e := audit.Executions
	assertEqual(t, e.ExecutedCaseCount, 4, "executed case count")
	assertEqual(t, e.AcceptedVerdictCount, 3, "AC count")
	assertEqual(t, e.CompileErrorCount, 1, "CE count")
	assertEqual(t, e.CompiledAndRanCaseCount, 1, "compile+run case count")
	assertEqual(t, e.RunAttemptedCaseCount, 3, "run attempted case count")
	assertStringsEqual(t, e.RuntimesExecutedSorted, []string{"cpp", "javascript", "python"}, "executed runtimes sorted")
	assertEqual(t, e.AllJobsValid, true, "all jobs valid")
	assertEqual(t, e.AllApprovedConfigsResolved, true, "all approved configs")
	assertEqual(t, e.AllLeaseBoundToLifecycle, true, "all lease bound")
	assertEqual(t, e.AllResultEnvelopesValid, true, "all result envelopes valid")
	assertEqual(t, e.AllResultBindingsMatchLease, true, "all result bindings match")
	assertEqual(t, e.AllSequencesExceedJobSequence, true, "all sequences exceed")
	assertEqual(t, e.AllTimingsTotalGteSubPhases, true, "all timing brackets")
	assertEqual(t, e.AllInfraNullUnlessSE, true, "all infra null unless SE")
	assertEqual(t, e.AllBrokerSettledOnce, true, "all settled once")
	assertEqual(t, e.AllReplaysIdempotent, true, "all replay idempotent")
	assertEqual(t, e.AllCleanupConfirmed, true, "all cleanup confirmed")
	assertEqual(t, e.AllSlotsReleased, true, "all slots released")
	assertEqual(t, e.AllSlotsIdleAfter, true, "all slots idle after")
	assertEqual(t, e.AllIndependentWorkspaceRemoved, true, "all independent workspace removed")
	assertEqual(t, e.AllJournalCleanupConfirmed, true, "all journal cleanup confirmed")
	assertEqual(t, e.PYCFileCount, 0, "pyc file count")
	assertEqual(t, len(e.Cases), 4, "cases length")

	expectedCases := map[string]struct {
		verdict        string
		reason         string
		compile        bool
		run            bool
		runArgv        []string
		compileArgv    []string
		journalEvents  int
		expectedSlotEv int
	}{
		"cpp_ac":        {"AC", "ALL_TESTS_MATCH", true, true, []string{"./main"}, []string{"g++", "-std=c++17", "-O2", "main.cpp", "-o", "main"}, 8, 8},
		"cpp_ce":        {"CE", "COMPILE_ERROR", true, false, []string{"./main"}, []string{"g++", "-std=c++17", "-O2", "main.cpp", "-o", "main"}, 6, 6},
		"javascript_ac": {"AC", "ALL_TESTS_MATCH", false, true, []string{"node", "main.js"}, []string{}, 6, 6},
		"python_ac":     {"AC", "ALL_TESTS_MATCH", false, true, []string{"python3", "-I", "main.py"}, []string{}, 6, 6},
	}
	for i, c := range e.Cases {
		want, ok := expectedCases[c.CaseID]
		assertTrue(t, ok, "unexpected caseId %s", c.CaseID)
		assertEqual(t, c.RuntimeID, strings.Split(c.CaseID, "_")[0], "runtimeId "+c.CaseID)
		assertEqual(t, c.Profile, c.RuntimeID, "profile "+c.CaseID)
		assertEqual(t, c.Mode, "stdin_stdout", "mode "+c.CaseID)
		assertEqual(t, c.JobEnvelopeValidated, true, "job valid "+c.CaseID)
		assertEqual(t, c.JobValidationCode, contract.CodeOK, "job code "+c.CaseID)
		assertEqual(t, c.ClaimedJobCount, 1, "claimed count "+c.CaseID)
		assertEqual(t, c.ApprovedConfigResolved, true, "config resolved "+c.CaseID)
		assertStringsEqual(t, c.CompileArgv, want.compileArgv, c.CaseID+" compile argv")
		assertStringsEqual(t, c.RunArgv, want.runArgv, c.CaseID+" run argv")
		assertEqual(t, c.FixedLimitsApplied, true, "fixed limits "+c.CaseID)
		assertEqual(t, c.LeaseBoundToLifecycle, true, "lease bound "+c.CaseID)
		assertEqual(t, c.Verdict, want.verdict, "verdict "+c.CaseID)
		assertEqual(t, c.ReasonCode, want.reason, "reason "+c.CaseID)
		assertEqual(t, c.InfraErrorCodePresent, false, "infra present "+c.CaseID)
		assertEqual(t, c.InfraErrorCode, "", "infra code "+c.CaseID)
		assertEqual(t, c.CompileAttempted, want.compile, "compile attempted "+c.CaseID)
		assertEqual(t, c.RunAttempted, want.run, "run attempted "+c.CaseID)
		assertEqual(t, c.ChildProcessExited, true, "child exited "+c.CaseID)
		assertEqual(t, c.OutputLimitExceeded, false, "ole "+c.CaseID)
		assertEqual(t, c.ResultEnvelopeValid, true, "result valid "+c.CaseID)
		assertEqual(t, c.ResultValidationCode, contract.CodeOK, "result code "+c.CaseID)
		assertEqual(t, c.ResultBindsLeaseIdentity, true, "result binding "+c.CaseID)
		assertEqual(t, c.SequenceExceedsJobSequence, true, "sequence "+c.CaseID)
		assertEqual(t, c.TimingsTotalGteSubPhases, true, "timings "+c.CaseID)
		assertEqual(t, c.InfraNullUnlessSE, true, "infra rule "+c.CaseID)
		assertEqual(t, c.CompileTimingPresent, want.compile, "compile timing "+c.CaseID)
		assertEqual(t, c.RunTimingPresent, want.run, "run timing "+c.CaseID)
		assertEqual(t, c.CleanupTimingPresent, true, "cleanup timing "+c.CaseID)
		assertEqual(t, c.BrokerAccepted, true, "broker accepted "+c.CaseID)
		assertEqual(t, c.BrokerVerdict, want.verdict, "broker verdict "+c.CaseID)
		assertEqual(t, c.BrokerState, "finished", "broker state "+c.CaseID)
		assertEqual(t, c.AppliedResultCountAfterFirst, 1, "applied first "+c.CaseID)
		assertEqual(t, c.ReplayStatus, 200, "replay status "+c.CaseID)
		assertEqual(t, c.ReplayIdempotent, true, "replay idempotent "+c.CaseID)
		assertEqual(t, c.ReplayAccepted, true, "replay accepted "+c.CaseID)
		assertEqual(t, c.ReplaySameVerdict, true, "replay same "+c.CaseID)
		assertEqual(t, c.AppliedResultCountAfterReplay, 1, "applied replay "+c.CaseID)
		assertEqual(t, c.SettledOnce, true, "settled once "+c.CaseID)
		assertEqual(t, c.CleanupConfirmed, true, "cleanup confirmed "+c.CaseID)
		assertEqual(t, c.SlotReleased, true, "slot released "+c.CaseID)
		assertEqual(t, c.SlotQuarantined, false, "slot quarantined "+c.CaseID)
		assertEqual(t, c.SlotID, "slot-0", "slot id "+c.CaseID)
		assertEqual(t, c.SlotStateAfter, sandbox.SlotStateIdle, "slot state "+c.CaseID)
		assertEqual(t, c.StateAfterWorkspaceExists, false, "state after ws "+c.CaseID)
		assertEqual(t, c.CleanupUnconfirmedMetric, int64(0), "cleanup metric "+c.CaseID)
		assertEqual(t, c.SlotAllocatedEvents, 1, "alloc events "+c.CaseID)
		assertEqual(t, c.SlotReleasedEvents, 1, "release events "+c.CaseID)
		assertEqual(t, c.SlotReleasedCleanupConfirmed, true, "release event confirmed "+c.CaseID)
		assertEqual(t, c.SlotQuarantinedEvents, 0, "quarantine events "+c.CaseID)
		assertEqual(t, c.JournalEventCount, want.expectedSlotEv, "journal events "+c.CaseID)
		assertEqual(t, c.JournalSlotReleasedCleanupOK, true, "journal release confirmed "+c.CaseID)
		assertEqual(t, c.IndependentWorkspaceExists, false, "independent ws exists "+c.CaseID)
		assertEqual(t, c.IndependentWorkspaceEntryCount, 0, "independent ws entries "+c.CaseID)
		assertEqual(t, c.IndependentWorkspaceLeftoverDir, 0, "independent leftover dirs "+c.CaseID)
		assertEqual(t, c.IndependentCleanupConfirmed, true, "independent confirmed "+c.CaseID)
		assertEqual(t, c.PostResultHeartbeatStatus, 200, "post hb status "+c.CaseID)
		assertEqual(t, c.PostResultHeartbeatLeaseValid, false, "post hb valid "+c.CaseID)
		assertEqual(t, c.PostResultHeartbeatCode, workerproto.ErrAttemptNotFound, "post hb code "+c.CaseID)
		assertEqual(t, c.PostResultRenewStatus, 409, "post renew status "+c.CaseID)
		assertEqual(t, c.PostResultRenewCode, workerproto.ErrInvalidWorkerState, "post renew code "+c.CaseID)
		if i == 0 {
			assertEqual(t, c.CaseID, "cpp_ac", "first case deterministic order")
		}
		if i == len(e.Cases)-1 {
			assertEqual(t, c.CaseID, "python_ac", "last case deterministic order")
		}
	}
	// Independent cleanup check for the clean tree root: no workspace dirs remain.
	rootEntries, rdErr := os.ReadDir(filepath.Join(baseDir, "workspaces"))
	assertTrue(t, rdErr == nil && len(rootEntries) == 0, "clean sandbox workspace root empty: err=%v entries=%d", rdErr, len(rootEntries))

	// Cleanup fault negative: quarantined slot never returned or reused.
	f := audit.CleanupFault
	assertEqual(t, f.FaultInjected, true, "fault injected")
	assertEqual(t, f.Profile, "python", "fault profile")
	assertEqual(t, f.Verdict, "SE", "fault verdict")
	assertEqual(t, f.ReasonCode, "CLEANUP_FAILED", "fault reason")
	assertEqual(t, f.InfraErrorCode, "CLEANUP_FAILED", "fault infra")
	assertEqual(t, f.ResultEnvelopeValid, true, "fault result valid")
	assertEqual(t, f.ResultValidationCode, contract.CodeOK, "fault result code")
	assertEqual(t, f.BrokerFaultReportStatus, 200, "fault report status")
	assertEqual(t, f.BrokerFaultReportAccepted, true, "fault report accepted")
	assertEqual(t, f.BrokerFaultReportVerdict, "SE", "fault report verdict")
	assertEqual(t, f.BrokerFaultReportState, "finished", "fault report state")
	assertEqual(t, f.AppliedResultCountAfterFaultReport, 1, "fault applied count")
	assertEqual(t, f.CleanupConfirmed, false, "fault cleanup confirmed")
	assertEqual(t, f.SlotQuarantined, true, "fault slot quarantined")
	assertEqual(t, f.SlotReleased, false, "fault slot released")
	assertEqual(t, f.SlotID, "slot-0", "fault slot id")
	assertEqual(t, f.SlotStateAfter, sandbox.SlotStateQuarantined, "fault slot state")
	assertEqual(t, f.QuarantinedSlotCount, 1, "fault quarantined count")
	assertEqual(t, f.QuarantineCode, "CLEANUP_FAILED", "fault quarantine code")
	assertEqual(t, f.QuarantineCount, 1, "fault quarantine count")
	assertEqual(t, f.CleanupUnconfirmedMetric, int64(1), "fault cleanup metric")
	assertEqual(t, f.WorkspaceStillExists, true, "fault workspace still exists")
	assertTrue(t, f.IndependentWorkspaceEntryCount > 0, "fault workspace entries > 0, got %d", f.IndependentWorkspaceEntryCount)
	assertEqual(t, f.IndependentCleanupConfirmed, false, "fault independent confirmed false")
	assertEqual(t, f.SlotQuarantinedEvents, 1, "fault quarantined events")
	assertEqual(t, f.SlotReleasedEvents, 0, "fault released events")
	assertEqual(t, f.QuarantineJournalEventPresent, true, "fault journal event")
	assertEqual(t, f.QuarantineEventCleanupConfirmed, false, "fault quarantine cleanup confirmed")
	assertEqual(t, f.SlotAllocatedEventsAfterFault, 1, "fault alloc events after")
	assertEqual(t, f.SubsequentRunBlocked, true, "fault subsequent blocked")
	assertEqual(t, f.SubsequentRunError, "context deadline exceeded", "fault subsequent error")
	assertEqual(t, f.SlotStateRemainsQuarantined, true, "fault state remains quarantined")
	assertEqual(t, f.SubsequentAttemptWorkspaceExists, false, "fault second workspace absent")
	assertEqual(t, f.SlotReusedAfterQuarantine, false, "fault slot not reused")
	assertEqual(t, f.NoCleanSlotFalselyReturned, true, "fault no clean slot false return")

	// Boundaries.
	b := audit.Boundaries
	assertEqual(t, b.SpringLive, "NOT_RUN_SPRING_LIVE", "spring boundary")
	assertEqual(t, b.ExternalSandboxLinux, "NOT_RUN_EXTERNAL_SANDBOX", "external sandbox boundary")
	assertEqual(t, b.G6Certification, "NOT_RUN", "g6 boundary")
	assertEqual(t, b.GitHubActionsCi, "NOT_RUN_CI", "ci boundary")
	assertEqual(t, b.HumanStudy, "NOT_RUN_HUMAN_STUDY", "human study boundary")
	assertEqual(t, b.SandboxIsolation, "local-windows-host-os-child-processes-no-cgroups-seccomp-namespaces", "sandbox isolation boundary")
	assertEqual(t, b.JavaProfileExecution, "NOT_RUN", "java boundary")
	assertEqual(t, b.ForbiddenPort8888Used, false, "port 8888 boundary")
	assertEqual(t, b.UntrackedAppsServerTouched, false, "apps/server boundary")
}

func TestPhase16BridgeDeterministicSummary(t *testing.T) {
	firstDir := t.TempDir()
	first, err := RunBridgePhase16Audit(firstDir)
	if err != nil {
		t.Fatalf("first audit run: %v", err)
	}
	firstBytes, err := json.Marshal(first)
	if err != nil {
		t.Fatalf("marshal first summary: %v", err)
	}
	secondDir := t.TempDir()
	second, err := RunBridgePhase16Audit(secondDir)
	if err != nil {
		t.Fatalf("second audit run: %v", err)
	}
	secondBytes, err := json.Marshal(second)
	if err != nil {
		t.Fatalf("marshal second summary: %v", err)
	}
	if !bytes.Equal(firstBytes, secondBytes) {
		t.Fatal("Phase 16 bridge audit summary is not deterministic across runs")
	}
	if strings.Contains(string(secondBytes), firstDir) || strings.Contains(string(secondBytes), secondDir) {
		t.Fatal("deterministic summary must not contain temp filesystem paths")
	}
	outBytes, err := json.MarshalIndent(second, "", "  ")
	if err != nil {
		t.Fatalf("marshal indented summary: %v", err)
	}
	if out := os.Getenv("CODENAVI_P16B_SUMMARY_OUT"); out != "" {
		if err := os.WriteFile(out, append(outBytes, '\n'), 0o644); err != nil {
			t.Fatalf("write CODENAVI_P16B_SUMMARY_OUT: %v", err)
		}
	}
}
