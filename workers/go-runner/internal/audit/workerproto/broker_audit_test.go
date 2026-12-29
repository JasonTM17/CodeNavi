//go:build audit

package workerprotoaudit

import (
	"codenavi.dev/workers/go-runner/internal/workerproto"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func phase16RootDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	root := filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", ".."))
	if _, err := os.Stat(filepath.Join(root, "packages", "contracts", "fixtures", "judging", "manifest.json")); err != nil {
		t.Fatalf("phase16 root fixture manifest missing under %s: %v", root, err)
	}
	return root
}

func phase16FindCheck(t *testing.T, audit *BrokerPhase16Audit, id string) Phase16LimitCheck {
	t.Helper()
	for _, c := range audit.Limits {
		if c.ID == id {
			return c
		}
	}
	t.Fatalf("phase16 limit check %q not found", id)
	return Phase16LimitCheck{}
}

func TestPhase16BrokerAuditLimits(t *testing.T) {
	audit, err := RunBrokerPhase16Audit(phase16RootDir(t))
	if err != nil {
		t.Fatalf("RunBrokerPhase16Audit: %v", err)
	}
	if audit.LimitSummary.Total < 20 {
		t.Fatalf("expected at least 20 measured limit checks, got %d", audit.LimitSummary.Total)
	}
	if audit.LimitSummary.Failed != 0 || audit.LimitSummary.Passed != audit.LimitSummary.Total {
		for _, c := range audit.Limits {
			if !c.Passed {
				t.Errorf("limit check failed: %s (%d %s) %s", c.ID, c.HTTPStatus, c.Code, c.Detail)
			}
		}
		t.Fatalf("limit summary = %+v", audit.LimitSummary)
	}

	expectedIDs := []string{
		"auth_missing_token_rejected",
		"auth_forged_token_rejected",
		"auth_worker_binding_mismatch_rejected",
		"auth_token_profile_allowlist_enforced",
		"auth_host_uncertified_profile_rejected",
		"claim_profile_not_in_worker_registered_profiles",
		"claim_unregistered_worker_rejected",
		"lifecycle_unknown_schema_version_rejected",
		"lifecycle_missing_worker_id_rejected",
		"lifecycle_unknown_field_rejected",
		"register_slots_out_of_range_rejected",
		"claim_max_jobs_out_of_range_rejected",
		"seed_job_unapproved_runtime_rejected",
		"seed_job_unknown_schema_version_rejected",
		"claim_slot_limit_caps_to_free_slots",
		"renew_lease_capped_by_job_deadline",
		"renew_cannot_extend_past_deadline",
		"renew_rejects_replayed_sequence",
		"claim_never_leases_expired_deadline_job",
		"cancel_race_blocks_result_and_late_result",
		"public_job_status_projection_clean",
		"public_job_unknown_returns_404",
		"result_idempotent_replay_and_conflict",
		"result_wrong_mode_rejected",
		"result_infra_error_normalizes_to_se",
		"codec_max_bytes_exact_boundary",
	}
	for _, id := range expectedIDs {
		c := phase16FindCheck(t, audit, id)
		if !c.Passed {
			t.Errorf("expected check %s to pass: %+v", id, c)
		}
	}

	// Per-worker slot cap: HTTP 200 with ticket count capped to free slots, never ERR_NO_SLOT_AVAILABLE.
	slot := phase16FindCheck(t, audit, "claim_slot_limit_caps_to_free_slots")
	if slot.HTTPStatus != 200 || slot.Detail != "slots=1;queued=2;maxJobs=8;firstClaimStatus=200;firstClaimJobs=1;secondClaimStatus=200;secondClaimJobs=0;afterResultClaimJobs=1;noSlotErrorCodeEmitted=true" {
		t.Fatalf("unexpected slot cap measurement: %+v", slot)
	}
	// Lease renewal capped by jobDeadlineMs and refused past hard deadline.
	capCheck := phase16FindCheck(t, audit, "renew_lease_capped_by_job_deadline")
	if capCheck.HTTPStatus != 200 || capCheck.Code != "OK" {
		t.Fatalf("unexpected deadline cap check: %+v", capCheck)
	}
	past := phase16FindCheck(t, audit, "renew_cannot_extend_past_deadline")
	if past.HTTPStatus != 409 || past.Code != workerproto.ErrLeaseExpired {
		t.Fatalf("unexpected renew past deadline check: %+v", past)
	}
	// Cancel race: mid-cancel result 409 ERR_CANCEL_IN_PROGRESS, late result 409 ERR_ATTEMPT_CANCELLED, 0 applied.
	cancel := phase16FindCheck(t, audit, "cancel_race_blocks_result_and_late_result")
	if cancel.HTTPStatus != 409 || cancel.Code != workerproto.ErrCancelInProgress {
		t.Fatalf("unexpected cancel race check: %+v", cancel)
	}
	if audit.CancelConsistency.LateResultStatus != 409 || audit.CancelConsistency.LateResultCode != workerproto.ErrAttemptCancelled ||
		audit.CancelConsistency.RenewAfterCancelStatus != 409 || audit.CancelConsistency.RenewAfterCancelCode != workerproto.ErrAttemptCancelled ||
		audit.CancelConsistency.AppliedResultCount != 0 || !audit.CancelConsistency.SlotReusableAfterConfirm {
		t.Fatalf("unexpected cancel consistency: %+v", audit.CancelConsistency)
	}
	// Job-v1 / ResultEnvelopeV1 round trip from a live claim ticket.
	rt := audit.RoundTrip
	if !rt.ClaimedJobPassesJobV1 || rt.ClaimedJobCode != "OK" || rt.ClaimedJobMaxBytesCode != "OK" {
		t.Fatalf("claimed job failed job-v1 round trip: %+v", rt)
	}
	if rt.LeaseTokenLength != 64 || rt.AttemptIDLength != 36 || rt.JobGeneration != 1 || rt.JobSequence != 1 {
		t.Fatalf("unexpected ticket identity shape: %+v", rt)
	}
	if rt.RenewGrantedLeaseMs != phase16LeaseMs {
		t.Fatalf("expected renew grant %d ms, got %d", phase16LeaseMs, rt.RenewGrantedLeaseMs)
	}
	if !rt.ResultEnvelopePassesResultV1 || rt.ResultEnvelopeCode != "OK" || !rt.ResultAccepted || rt.ResultAcceptedVerdict != "AC" {
		t.Fatalf("result envelope round trip failed: %+v", rt)
	}
	if rt.AppliedResultCountAfterFirstResult != 1 || !rt.ReplayIdempotent || !rt.ConflictRejected ||
		rt.ConflictCode != workerproto.ErrResultConflict || rt.AppliedResultCountAfterConflict != 1 {
		t.Fatalf("idempotency/conflict mismatch: %+v", rt)
	}
	if rt.PublicRunningLeaksWorkerOnly || rt.PublicFinishedLeaksWorkerOnly ||
		rt.PublicFinishedState != "finished" || rt.PublicFinishedVerdict != "AC" {
		t.Fatalf("public projection guard mismatch: %+v", rt)
	}
	if !rt.InfraRawWaRejectedByContract || rt.InfraRawWaContractCode != "ERR_INFRA_VERDICT_CONFLICT" ||
		!rt.InfraNormalizedSeAcceptedByContract || rt.InfraNormalizedSeContractCode != "OK" ||
		rt.InfraServerNormalizedVerdict != "SE" || rt.InfraPublicReasonCode != "INFRA_ERROR" {
		t.Fatalf("infra error normalization mismatch: %+v", rt)
	}
	// Max-bytes boundaries.
	sc := audit.SizeCaps
	if !sc.CodecMaxBytesBoundaryPassed || sc.JobAtExactLimitCode != "OK" || sc.JobOverLimitByOneCode != "ERR_PAYLOAD_TOO_LARGE" ||
		sc.ResultAtExactLimitCode != "OK" || sc.ResultOverLimitByOneCode != "ERR_PAYLOAD_TOO_LARGE" ||
		sc.HTTPBodyOver1MiBStatus != 413 || sc.HTTPBodyOver1MiBCode != workerproto.ErrMaxBodyExceeded {
		t.Fatalf("size cap boundary mismatch: %+v", sc)
	}
	if sc.HTTPBodyMaxBytesLimit != 1<<20 || sc.JobFixtureBytes <= 0 || sc.ResultFixtureBytes <= 0 {
		t.Fatalf("size cap metadata mismatch: %+v", sc)
	}
	// Protocol anchors and boundaries.
	pa := audit.ProtocolAnchor
	if pa.Phase09JobSchema != "packages/contracts/judging/job-v1.schema.json" ||
		pa.Phase09SchemaVersion != "job-v1" || pa.Milestone04LifecycleProtocol != "worker-lifecycle-v1" ||
		pa.EndpointCount != 7 || len(pa.EndpointsVerified) != 7 ||
		pa.ListenerHost != "127.0.0.1" || !pa.EphemeralPortAllocated || pa.ForbiddenPort8888Used {
		t.Fatalf("protocol anchor mismatch: %+v", pa)
	}
	b := audit.Boundaries
	if b.SpringLive != "NOT_RUN" || b.ExternalSandboxLinux != "NOT_RUN_EXTERNAL_SANDBOX" ||
		b.G6Certification != "NOT_RUN" || b.GitHubActionsCi != "NOT_RUN_CI" ||
		b.HumanStudy != "NOT_RUN_HUMAN_STUDY" || b.ForbiddenPort8888Used || b.UntrackedAppsServerTouched {
		t.Fatalf("boundaries mismatch: %+v", b)
	}
}

func TestPhase16FixtureManifestAgreement(t *testing.T) {
	audit, err := RunBrokerPhase16Audit(phase16RootDir(t))
	if err != nil {
		t.Fatalf("RunBrokerPhase16Audit: %v", err)
	}
	fs := audit.FixtureSummary
	if fs.Total != 17 || fs.ExpectedValidCount != 6 || fs.ExpectedInvalidCount != 11 ||
		fs.GoAcceptedCount != 6 || fs.GoRejectedCount != 11 || fs.GoMatchesManifestCount != 17 {
		t.Fatalf("fixture summary mismatch: %+v", fs)
	}
	wantCodes := "[ERR_INFRA_VERDICT_CONFLICT ERR_INVALID_FIELD ERR_INVALID_GENERATION ERR_MISSING_FIELD ERR_UNKNOWN_MODE ERR_UNSUPPORTED_VERSION OK]"
	gotCodes := "["
	for i, c := range fs.GoDistinctCodesSorted {
		if i > 0 {
			gotCodes += " "
		}
		gotCodes += c
	}
	gotCodes += "]"
	if gotCodes != wantCodes {
		t.Fatalf("distinct fixture codes = %s, want %s", gotCodes, wantCodes)
	}
	expectedByFile := map[string]struct {
		valid bool
		code  string
	}{
		"valid-submit-job.json":                    {true, "OK"},
		"valid-run-job.json":                       {true, "OK"},
		"valid-ac-result.json":                     {true, "OK"},
		"valid-wa-result.json":                     {true, "OK"},
		"valid-ce-result.json":                     {true, "OK"},
		"valid-infra-timeout-result.json":          {true, "OK"},
		"invalid-missing-attemptId.json":           {false, "ERR_MISSING_FIELD"},
		"invalid-missing-generation.json":          {false, "ERR_MISSING_FIELD"},
		"invalid-wrong-generation-type.json":       {false, "ERR_INVALID_GENERATION"},
		"invalid-stale-lease-empty.json":           {false, "ERR_INVALID_FIELD"},
		"invalid-infra-as-wa.json":                 {false, "ERR_INFRA_VERDICT_CONFLICT"},
		"invalid-infra-as-ce.json":                 {false, "ERR_INFRA_VERDICT_CONFLICT"},
		"invalid-negative-timing.json":             {false, "ERR_INVALID_FIELD"},
		"invalid-unknown-verdict.json":             {false, "ERR_INVALID_FIELD"},
		"invalid-unknown-schema-version.json":      {false, "ERR_UNSUPPORTED_VERSION"},
		"invalid-unknown-mode.json":                {false, "ERR_UNKNOWN_MODE"},
		"invalid-legacy-priority-on-envelope.json": {false, "ERR_INVALID_FIELD"},
	}
	if len(audit.FixtureDecisions) != len(expectedByFile) {
		t.Fatalf("expected %d fixture decisions, got %d", len(expectedByFile), len(audit.FixtureDecisions))
	}
	for _, d := range audit.FixtureDecisions {
		want, ok := expectedByFile[d.File]
		if !ok {
			t.Fatalf("unexpected fixture file %s", d.File)
		}
		if d.ExpectValid != want.valid || d.Accepted != want.valid || d.Code != want.code || !d.MatchesManifest {
			t.Errorf("fixture %s: got accepted=%t code=%s matches=%t, want valid=%t code=%s", d.File, d.Accepted, d.Code, d.MatchesManifest, want.valid, want.code)
		}
	}
}

func TestPhase16DeterministicBrokerSummary(t *testing.T) {
	root := phase16RootDir(t)
	first, err := RunBrokerPhase16Audit(root)
	if err != nil {
		t.Fatalf("first audit run: %v", err)
	}
	firstBytes, err := json.Marshal(first)
	if err != nil {
		t.Fatalf("marshal first audit: %v", err)
	}
	second, err := RunBrokerPhase16Audit(root)
	if err != nil {
		t.Fatalf("second audit run: %v", err)
	}
	secondBytes, err := json.Marshal(second)
	if err != nil {
		t.Fatalf("marshal second audit: %v", err)
	}
	if string(firstBytes) != string(secondBytes) {
		t.Fatal("Phase 16 broker audit summary is not deterministic across runs")
	}
	if out := os.Getenv("CODENAVI_P16_SUMMARY_OUT"); out != "" {
		if err := os.WriteFile(out, append(secondBytes, '\n'), 0o644); err != nil {
			t.Fatalf("write CODENAVI_P16_SUMMARY_OUT: %v", err)
		}
	}
}
