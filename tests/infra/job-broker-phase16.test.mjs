import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAudit, canonicalJson, EVIDENCE_REL } from '../../infra/release/job-broker-phase16-audit.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Phase 16 item 0: independent HTTP job broker limits and three-codec job-v1 fixture agreement reproduce canonical evidence on clean tree', { timeout: 118000 }, async () => {
    const committedText = fs.readFileSync(path.join(rootDir, EVIDENCE_REL), 'utf8').replace(/\r\n/g, '\n');
    const committed = JSON.parse(committedText);
    const live = await runAudit({ rootDir });

    assert.deepEqual(live, committed);
    assert.equal(canonicalJson(live), committedText, 'canonical evidence JSON matches live audit byte-for-byte');

    // Go test -race single run with phase16 + existing Phase46 tests and zero failures/skips.
    assert.deepEqual(live.goTest.goVetCommand, ['go', 'vet', '-tags=audit', './internal/audit/workerproto/...', './internal/workerproto/...', './internal/contract/...']);
    assert.deepEqual(live.goTest.goTestRaceCommand, ['go', 'test', '-tags=audit', '-race', '-count=1', '-json', './internal/audit/workerproto/...', './internal/workerproto/...', './internal/contract/...']);
    assert.equal(live.goTest.goVetExitCode, 0);
    assert.equal(live.goTest.goTestRaceExitCode, 0);
    assert.equal(live.goTest.raceDetectorEnabled, true);
    assert.equal(live.goTest.workerprotoPackagePassed, true);
    assert.equal(live.goTest.contractPackagePassed, true);
    assert.equal(live.goTest.topLevelTestsFailedCount, 0);
    assert.equal(live.goTest.topLevelTestsSkippedCount, 0);
    assert.equal(live.goTest.phase16TopLevelTestCount, 3);
    assert.deepEqual(live.goTest.phase16TopLevelTestNamesSorted, [
        'TestPhase16BrokerAuditLimits',
        'TestPhase16DeterministicBrokerSummary',
        'TestPhase16FixtureManifestAgreement',
    ]);
    assert.equal(live.goTest.existingPhase46TopLevelTestsPresent, true);

    // Broker limits: 26 measured checks, all pass, real HTTP on loopback ephemeral port.
    const goAudit = live.goBrokerAudit;
    assert.deepEqual(goAudit.limitSummary, { total: 26, passed: 26, failed: 0 });
    assert.equal(goAudit.limits.length, 26);
    for (const check of goAudit.limits) assert.equal(check.passed, true, `${check.id}: ${check.detail}`);
    const byId = new Map(goAudit.limits.map((c) => [c.id, c]));

    assert.deepEqual(byId.get('auth_missing_token_rejected'), {
        id: 'auth_missing_token_rejected',
        surface: 'http',
        httpStatus: 401,
        code: 'ERR_SERVICE_AUTH',
        detail: 'missingAuthorizationHeader;status=401;code=ERR_SERVICE_AUTH',
        passed: true,
    });
    assert.equal(byId.get('auth_forged_token_rejected').httpStatus, 401);
    assert.equal(byId.get('auth_worker_binding_mismatch_rejected').httpStatus, 403);
    assert.equal(byId.get('auth_worker_binding_mismatch_rejected').code, 'ERR_AUTH_WORKER_MISMATCH');
    assert.equal(byId.get('auth_token_profile_allowlist_enforced').code, 'ERR_AUTH_PROFILE_FORBIDDEN');
    assert.equal(byId.get('auth_host_uncertified_profile_rejected').code, 'ERR_AUTH_PROFILE_FORBIDDEN');
    assert.equal(byId.get('claim_profile_not_in_worker_registered_profiles').code, 'ERR_AUTH_PROFILE_FORBIDDEN');
    assert.equal(byId.get('claim_unregistered_worker_rejected').httpStatus, 409);
    assert.equal(byId.get('claim_unregistered_worker_rejected').code, 'ERR_WORKER_NOT_REGISTERED');
    assert.equal(byId.get('lifecycle_unknown_schema_version_rejected').code, 'ERR_UNSUPPORTED_VERSION');
    assert.equal(byId.get('lifecycle_missing_worker_id_rejected').code, 'ERR_MISSING_FIELD');
    assert.equal(byId.get('lifecycle_unknown_field_rejected').code, 'ERR_INVALID_FIELD');
    assert.equal(byId.get('register_slots_out_of_range_rejected').code, 'ERR_INVALID_FIELD');
    assert.equal(byId.get('claim_max_jobs_out_of_range_rejected').code, 'ERR_INVALID_FIELD');
    assert.equal(byId.get('seed_job_unapproved_runtime_rejected').surface, 'seed');
    assert.equal(byId.get('seed_job_unapproved_runtime_rejected').code, 'ERR_INVALID_FIELD');
    assert.equal(byId.get('seed_job_unknown_schema_version_rejected').code, 'ERR_UNSUPPORTED_VERSION');

    // Per-worker slot cap: 200 with ticket count capped to free slots (no ERR_NO_SLOT_AVAILABLE emitted).
    const slot = byId.get('claim_slot_limit_caps_to_free_slots');
    assert.equal(slot.httpStatus, 200);
    assert.equal(slot.code, 'OK');
    assert.equal(
        slot.detail,
        'slots=1;queued=2;maxJobs=8;firstClaimStatus=200;firstClaimJobs=1;secondClaimStatus=200;secondClaimJobs=0;afterResultClaimJobs=1;noSlotErrorCodeEmitted=true',
    );

    // Lease expiry / deadline cap.
    assert.equal(byId.get('renew_lease_capped_by_job_deadline').httpStatus, 200);
    assert.equal(byId.get('renew_lease_capped_by_job_deadline').detail, 'leaseDurationMs=30000;jobDeadlineRemainingMs=8000;status=200;grantedLeaseMs=8000;leaseExpiresAtEqualsDeadline=true');
    assert.equal(byId.get('renew_cannot_extend_past_deadline').httpStatus, 409);
    assert.equal(byId.get('renew_cannot_extend_past_deadline').code, 'ERR_LEASE_EXPIRED');
    assert.equal(byId.get('renew_cannot_extend_past_deadline').detail, 'renewAtT7sStatus=200;renewAtT7sGrantedMs=1000;renewAfterDeadlineStatus=409;renewAfterDeadlineCode=ERR_LEASE_EXPIRED');
    assert.equal(byId.get('renew_rejects_replayed_sequence').code, 'ERR_STALE_SEQUENCE');
    assert.equal(byId.get('claim_never_leases_expired_deadline_job').detail, 'seededDeadlineMs=5000;advancedMs=6000;claimStatus=200;claimJobs=0;queueLenAfterClaim=0');

    // Cancel race and late result consistency.
    assert.equal(byId.get('cancel_race_blocks_result_and_late_result').httpStatus, 409);
    assert.equal(byId.get('cancel_race_blocks_result_and_late_result').code, 'ERR_CANCEL_IN_PROGRESS');
    assert.deepEqual(goAudit.cancelConsistency, {
        requestPhaseState: 'cancelling',
        requestPhaseCancelRequested: true,
        heartbeatCancelSignaled: true,
        heartbeatLeaseValid: true,
        resultDuringCancelStatus: 409,
        resultDuringCancelCode: 'ERR_CANCEL_IN_PROGRESS',
        confirmPhaseState: 'cancelled',
        confirmPhaseCancelRequested: true,
        lateResultStatus: 409,
        lateResultCode: 'ERR_ATTEMPT_CANCELLED',
        renewAfterCancelStatus: 409,
        renewAfterCancelCode: 'ERR_ATTEMPT_CANCELLED',
        appliedResultCount: 0,
        publicStateAfterCancel: 'cancelled',
        publicHasVerdictAfterCancel: false,
        publicLeaksWorkerOnlyAfterCancel: false,
        slotReusableAfterConfirm: true,
    });
    assert.equal(byId.get('public_job_status_projection_clean').passed, true);
    assert.equal(byId.get('public_job_unknown_returns_404').code, 'ERR_JOB_NOT_FOUND');

    // Result idempotency, conflict, wrong mode, infra normalization to SE.
    assert.equal(byId.get('result_idempotent_replay_and_conflict').code, 'ERR_RESULT_CONFLICT');
    assert.equal(byId.get('result_wrong_mode_rejected').httpStatus, 400);
    assert.equal(byId.get('result_wrong_mode_rejected').code, 'ERR_UNKNOWN_MODE');
    assert.equal(byId.get('result_infra_error_normalizes_to_se').passed, true);

    // Claim ticket -> job-v1 -> ResultEnvelopeV1 round trip.
    assert.equal(goAudit.roundTrip.claimedJobPassesJobV1, true);
    assert.equal(goAudit.roundTrip.claimedJobCode, 'OK');
    assert.equal(goAudit.roundTrip.claimedJobMaxBytesCode, 'OK');
    assert.equal(goAudit.roundTrip.leaseTokenLength, 64);
    assert.equal(goAudit.roundTrip.attemptIdLength, 36);
    assert.equal(goAudit.roundTrip.jobGeneration, 1);
    assert.equal(goAudit.roundTrip.jobSequence, 1);
    assert.equal(goAudit.roundTrip.renewGrantedLeaseMs, 30000);
    assert.equal(goAudit.roundTrip.resultEnvelopePassesResultV1, true);
    assert.equal(goAudit.roundTrip.resultEnvelopeCode, 'OK');
    assert.equal(goAudit.roundTrip.resultAccepted, true);
    assert.equal(goAudit.roundTrip.resultAcceptedVerdict, 'AC');
    assert.equal(goAudit.roundTrip.appliedResultCountAfterFirstResult, 1);
    assert.equal(goAudit.roundTrip.replayIdempotent, true);
    assert.equal(goAudit.roundTrip.conflictRejected, true);
    assert.equal(goAudit.roundTrip.conflictCode, 'ERR_RESULT_CONFLICT');
    assert.equal(goAudit.roundTrip.appliedResultCountAfterConflict, 1);
    assert.equal(goAudit.roundTrip.publicRunningLeaksWorkerOnly, false);
    assert.equal(goAudit.roundTrip.publicFinishedLeaksWorkerOnly, false);
    assert.equal(goAudit.roundTrip.publicFinishedState, 'finished');
    assert.equal(goAudit.roundTrip.publicFinishedVerdict, 'AC');
    assert.equal(goAudit.roundTrip.infraRawWaRejectedByContract, true);
    assert.equal(goAudit.roundTrip.infraRawWaContractCode, 'ERR_INFRA_VERDICT_CONFLICT');
    assert.equal(goAudit.roundTrip.infraNormalizedSeAcceptedByContract, true);
    assert.equal(goAudit.roundTrip.infraNormalizedSeContractCode, 'OK');
    assert.equal(goAudit.roundTrip.infraServerNormalizedVerdict, 'SE');
    assert.equal(goAudit.roundTrip.infraPublicReasonCode, 'INFRA_ERROR');

    // Pre-decode max-bytes boundaries and 1 MiB HTTP body cap.
    assert.deepEqual(goAudit.sizeCaps, {
        jobFixtureFile: 'valid-submit-job.json',
        jobFixtureBytes: 795,
        jobAtExactLimitCode: 'OK',
        jobOverLimitByOneCode: 'ERR_PAYLOAD_TOO_LARGE',
        resultFixtureFile: 'valid-ac-result.json',
        resultFixtureBytes: 573,
        resultAtExactLimitCode: 'OK',
        resultOverLimitByOneCode: 'ERR_PAYLOAD_TOO_LARGE',
        codecMaxBytesBoundaryPassed: true,
        httpBodyMaxBytesLimit: 1048576,
        httpBodyOver1MiBStatus: 413,
        httpBodyOver1MiBCode: 'ERR_PAYLOAD_TOO_LARGE',
    });
    assert.equal(byId.get('codec_max_bytes_exact_boundary').httpStatus, 0);
    assert.equal(byId.get('codec_max_bytes_exact_boundary').passed, true);

    // Protocol anchors and scope boundaries.
    assert.equal(goAudit.protocolAnchor.phase09JobSchema, 'packages/contracts/judging/job-v1.schema.json');
    assert.equal(goAudit.protocolAnchor.phase09SchemaVersion, 'job-v1');
    assert.equal(goAudit.protocolAnchor.milestone04LifecycleProtocol, 'worker-lifecycle-v1');
    assert.equal(goAudit.protocolAnchor.endpointCount, 7);
    assert.equal(goAudit.protocolAnchor.listenerHost, '127.0.0.1');
    assert.equal(goAudit.protocolAnchor.ephemeralPortAllocated, true);
    assert.equal(goAudit.protocolAnchor.forbiddenPort8888Used, false);
    assert.deepEqual(live.boundaries, {
        springLive: 'NOT_RUN',
        externalSandboxLinux: 'NOT_RUN_EXTERNAL_SANDBOX',
        g6Certification: 'NOT_RUN',
        githubActionsCi: 'NOT_RUN_CI',
        humanStudy: 'NOT_RUN_HUMAN_STUDY',
        brokerPersistence: 'in-memory Go trial coordinator (server.go), not PostgreSQL production queue',
        forbiddenPort8888Used: false,
        untrackedAppsServerTouched: false,
    });
    assert.equal(live.contractAnchors.springReal, false);
    assert.equal(live.contractAnchors.phase09FrozenFixtureCount, 17);

    // Three-codec fixture agreement counts and matrix.
    assert.deepEqual(goAudit.fixtureSummary, {
        total: 17,
        expectedValidCount: 6,
        expectedInvalidCount: 11,
        goAcceptedCount: 6,
        goRejectedCount: 11,
        goMatchesManifestCount: 17,
        goDistinctCodesSorted: [
            'ERR_INFRA_VERDICT_CONFLICT',
            'ERR_INVALID_FIELD',
            'ERR_INVALID_GENERATION',
            'ERR_MISSING_FIELD',
            'ERR_UNKNOWN_MODE',
            'ERR_UNSUPPORTED_VERSION',
            'OK',
        ],
    });
    const cc = live.crossCodec;
    assert.equal(cc.fixtureCount, 17);
    assert.equal(cc.validFixtureCount, 6);
    assert.equal(cc.invalidFixtureCount, 11);
    assert.equal(cc.allThreeCodecsAgreeCount, 17);
    assert.equal(cc.matchesManifestValidityCount, 17);
    assert.equal(cc.allThreeAgreeOnAllFixtures, true);
    assert.equal(cc.allMatchManifestValidity, true);
    assert.deepEqual(cc.distinctCodesSorted, [
        'ERR_INFRA_VERDICT_CONFLICT',
        'ERR_INVALID_FIELD',
        'ERR_INVALID_GENERATION',
        'ERR_MISSING_FIELD',
        'ERR_UNKNOWN_MODE',
        'ERR_UNSUPPORTED_VERSION',
        'OK',
    ]);
    assert.equal(cc.codecModules.nodeReference, 'tests/contracts/job-v1-reference.mjs');
    assert.equal(cc.codecModules.goContract, 'workers/go-runner/internal/contract/contract.go');
    assert.equal(cc.codecModules.python, 'workers/go-runner/tools/python_codec.py');
    assert.deepEqual(cc.pythonInvocation, { executable: 'python', flags: ['-B', '-S'], bytecodeDisabled: true });
    assert.equal(cc.matrix.length, 17);
    assert.equal(cc.matrix.filter((row) => row.envelope === 'JobEnvelopeV1').length, 9);
    assert.equal(cc.matrix.filter((row) => row.envelope === 'ResultEnvelopeV1').length, 8);
    for (const row of cc.matrix) {
        assert.equal(row.allThreeAgree, true, `${row.file} codecs disagree`);
        assert.equal(row.matchesManifestValidity, true, `${row.file} manifest validity mismatch`);
        assert.deepEqual(row.node, row.go);
        assert.deepEqual(row.go, row.python);
        assert.equal(row.go.accepted, row.expectValid);
    }
    const infraWa = cc.matrix.find((row) => row.file === 'invalid-infra-as-wa.json');
    assert.deepEqual(infraWa.go, { accepted: false, code: 'ERR_INFRA_VERDICT_CONFLICT' });
    assert.deepEqual(infraWa.node, infraWa.go);
    assert.deepEqual(infraWa.python, infraWa.go);

    // Node packages/contracts/index.cjs has no direct job-v1 envelope validator; enums cross-checked.
    const idx = cc.nodeIndexCrossCheck;
    assert.equal(idx.module, 'packages/contracts/index.cjs');
    assert.equal(idx.directJobEnvelopeValidatorExportPresent, false);
    assert.equal(idx.contractVersion, 1);
    assert.equal(idx.runtimeEnumMatchesSchema, true);
    assert.equal(idx.verdictEnumMatchesSchema, true);
    assert.equal(idx.modeEnumMatchesSchema, true);
    assert.equal(idx.purposeEnumMatchesSchema, false);
    assert.deepEqual(idx.indexPurposesSorted, ['run', 'submit', 'validate']);
    assert.deepEqual(idx.schemaPurposesSorted, ['run', 'submit']);
    assert.equal(idx.nodeInternalOnlyValidatePurposePresent, true);
    assert.equal(idx.modeRuntimeMapKeysMatchSchemaModeEnum, true);
    assert.equal(idx.allModeRuntimeValuesInSchemaRuntimeEnum, true);

    // No host paths, wall times or random tokens in canonical evidence.
    assert.equal(/D:[\\/]+CodeNavi|C:[\\/]+Users/i.test(committedText), false);
});
