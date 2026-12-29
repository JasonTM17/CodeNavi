package vn.codenavi.judging.domain

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import vn.codenavi.judging.api.CertificationApi
import vn.codenavi.judging.api.CertificationAttestation
import vn.codenavi.judging.api.CertificationParityEvaluator
import vn.codenavi.judging.api.CertificationParityReport
import vn.codenavi.judging.api.CertificationRecord
import vn.codenavi.judging.api.ClaimedTask
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.FinalizeOutcome
import vn.codenavi.judging.api.FinalizeTaskResultCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.api.LiveCapability
import vn.codenavi.judging.api.RequeueSummary
import vn.codenavi.judging.api.TaskStatusView
import vn.codenavi.judging.api.UpsertAttestationCommand
import vn.codenavi.judging.api.WorkerHeartbeatCommand
import vn.codenavi.judging.service.JudgingService
import vn.codenavi.platform.domain.Principal
import vn.codenavi.submission.api.AcceptedSubmission
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.FinalizeRecordCommand
import vn.codenavi.submission.api.FinalizedRecordResult
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.api.SubmissionCountReadPort
import vn.codenavi.submission.api.SubmissionSummaryView
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

class CapabilityProjectionTest {

    private val now: Instant = Instant.parse("2026-12-29T12:00:00Z")

    private fun live(
        capabilityKey: String,
        instanceId: String = "inst-1",
        executorVersion: String = "v1",
        runtimeDigest: String = "sha256:rt-1",
        profileDigest: String = "sha256:prof-1",
        freeSlots: Int = 2,
    ) = LiveCapability(
        capabilityKey = capabilityKey,
        instanceId = instanceId,
        workerId = "worker-1",
        executorVersion = executorVersion,
        runtimeDigest = runtimeDigest,
        freeSlots = freeSlots,
        totalSlots = 4,
        expiresAt = now.plusSeconds(60),
        profileDigest = profileDigest,
    )

    private fun attestation(
        capabilityKey: String,
        executorVersion: String = "v1",
        runtimeDigest: String = "sha256:rt-1",
        profileDigest: String = "sha256:prof-1",
        revokedAt: Instant? = null,
    ) = CertificationAttestation(
        profileDigest = profileDigest,
        capabilityKey = capabilityKey,
        executorVersion = executorVersion,
        runtimeDigest = runtimeDigest,
        attestationSource = "ci-certification",
        attestedAt = now.minusSeconds(300),
        revokedAt = revokedAt,
        revokedReason = if (revokedAt != null) "revoked" else null,
    )

    @Test
    fun `unattested capabilities fail closed with customRunAvailable false`() {
        val projected = CapabilityProjection.fromLive(
            listOf(
                live("stdin_stdout:cpp", profileDigest = ""),
                live("function:java", profileDigest = "sha256:unattested"),
                live("sql_query:postgresql", profileDigest = "sha256:unattested"),
            ),
        )
        assertThat(projected).hasSize(3)
        assertThat(projected).allSatisfy { cap ->
            assertThat(cap.available).isTrue()
            assertThat(cap.customRunAvailable).isFalse()
        }
    }

    @Test
    fun `attested 4-pillar capabilities project customRunAvailable accurately`() {
        val caps = listOf(
            live("stdin_stdout:cpp", profileDigest = "sha256:algo-cpp"),
            live("function:java", profileDigest = "sha256:algo-java"),
            live("class_sequence:javascript", profileDigest = "sha256:algo-js"),
            live("sql_query:postgresql", profileDigest = "sha256:sql-pg"),
            live("sql_query:mysql", profileDigest = "sha256:sql-my"),
            live("system_design:sysdesign_sim", profileDigest = "sha256:sd"),
            live("design_pattern:python", profileDigest = "sha256:dp-py"),
        )
        val attestations = listOf(
            attestation("stdin_stdout:cpp", profileDigest = "sha256:algo-cpp"),
            attestation("function:java", profileDigest = "sha256:algo-java"),
            attestation("class_sequence:javascript", profileDigest = "sha256:algo-js"),
            attestation("sql_query:postgresql", profileDigest = "sha256:sql-pg"),
            attestation("sql_query:mysql", profileDigest = "sha256:sql-my"),
            attestation("system_design:sysdesign_sim", profileDigest = "sha256:sd"),
            attestation("design_pattern:python", profileDigest = "sha256:dp-py"),
        )

        val projected = CapabilityProjection.fromLive(caps, attestations).associateBy { "${it.mode}:${it.runtimeId}" }
        assertThat(projected["stdin_stdout:cpp"]?.customRunAvailable).isTrue()
        assertThat(projected["function:java"]?.customRunAvailable).isTrue()
        assertThat(projected["class_sequence:javascript"]?.customRunAvailable).isTrue()

        // Non-custom-input pillars stay available=true with customRunAvailable=false per SubmissionService contract
        assertThat(projected["sql_query:postgresql"]?.available).isTrue()
        assertThat(projected["sql_query:postgresql"]?.customRunAvailable).isFalse()
        assertThat(projected["sql_query:mysql"]?.available).isTrue()
        assertThat(projected["sql_query:mysql"]?.customRunAvailable).isFalse()
        assertThat(projected["system_design:sysdesign_sim"]?.available).isTrue()
        assertThat(projected["system_design:sysdesign_sim"]?.customRunAvailable).isFalse()
        assertThat(projected["design_pattern:python"]?.available).isTrue()
        assertThat(projected["design_pattern:python"]?.customRunAvailable).isFalse()
    }

    @Test
    fun `revoked or mismatched attestation fails closed and prefers attested instance`() {
        val caps = listOf(
            live("stdin_stdout:cpp", instanceId = "inst-unattested", executorVersion = "v9", profileDigest = "sha256:rogue"),
            live("stdin_stdout:cpp", instanceId = "inst-attested", executorVersion = "v2", profileDigest = "sha256:good"),
            live("function:python", instanceId = "inst-revoked", executorVersion = "v1", profileDigest = "sha256:revoked"),
            live("class_sequence:javascript", instanceId = "inst-ver-mismatch", executorVersion = "v2", profileDigest = "sha256:ver"),
        )
        val attestations = listOf(
            attestation("stdin_stdout:cpp", executorVersion = "v2", profileDigest = "sha256:good"),
            attestation("function:python", executorVersion = "v1", profileDigest = "sha256:revoked", revokedAt = now.minusSeconds(10)),
            attestation("class_sequence:javascript", executorVersion = "v1", profileDigest = "sha256:ver"),
        )

        val projected = CapabilityProjection.fromLive(caps, attestations).associateBy { "${it.mode}:${it.runtimeId}" }
        assertThat(projected["stdin_stdout:cpp"]?.version).isEqualTo("v2")
        assertThat(projected["stdin_stdout:cpp"]?.customRunAvailable).isTrue()
        assertThat(projected["function:python"]?.customRunAvailable).isFalse()
        assertThat(projected["class_sequence:javascript"]?.customRunAvailable).isFalse()
    }

    @Test
    fun `JudgingService projects certified customRunAvailable and clears limitation when attested`() {
        val liveCaps = mutableListOf(
            live("sql_query:postgresql", profileDigest = "sha256:sql-pg"),
            live("stdin_stdout:cpp", profileDigest = "sha256:algo-cpp"),
        )
        val activeAttestations = mutableListOf<CertificationAttestation>()
        val service = JudgingService(
            judgingApi = FakeJudgingApi(liveCaps),
            submissionApi = FakeSubmissionApi(),
            submissionCountReadPort = object : SubmissionCountReadPort {
                override fun countUserRecords(domainId: String, uid: Long): Int = 0
            },
            clock = Clock.fixed(now, ZoneOffset.UTC),
            certificationApi = FakeCertificationApi(activeAttestations),
        )
        val admin = Principal(
            domainId = "default",
            userId = UUID.fromString("01950000-0000-7000-8000-000000000001"),
            uid = 1L,
            username = "admin",
            roles = setOf("admin"),
            authMethod = "session",
        )

        // Initially unattested -> customRunAvailable=false, CUSTOM_INPUT_NOT_CERTIFIED limitation active
        assertThat(service.capabilities().capabilities.first { it.mode == "stdin_stdout" }.customRunAvailable).isFalse()
        assertThat(service.operations(admin).limitations).containsExactly("CUSTOM_INPUT_NOT_CERTIFIED")

        // After attesting stdin_stdout:cpp -> customRunAvailable=true, limitations cleared
        activeAttestations += attestation("stdin_stdout:cpp", profileDigest = "sha256:algo-cpp")
        val updated = service.capabilities().capabilities.associateBy { "${it.mode}:${it.runtimeId}" }
        assertThat(updated["stdin_stdout:cpp"]?.customRunAvailable).isTrue()
        assertThat(updated["sql_query:postgresql"]?.available).isTrue()
        assertThat(updated["sql_query:postgresql"]?.customRunAvailable).isFalse()
        assertThat(service.operations(admin).limitations).isEmpty()
    }

    private class FakeJudgingApi(private val live: List<LiveCapability>) : JudgingApi {
        override fun enqueueTask(command: EnqueueTaskCommand): UUID = error("unused")
        override fun claimNextTask(
            workerId: String,
            capabilityKey: String,
            executorVersion: String,
            runtimeDigest: String,
            maxAllowedPriority: Int,
            leaseTtlSeconds: Long,
            now: Instant,
        ): ClaimedTask? = null
        override fun renewLease(taskId: UUID, attempt: Int, leaseHash: String, extendSeconds: Long, now: Instant): Instant? = null
        override fun reclaimExpiredLease(taskId: UUID, newWorkerId: String, leaseTtlSeconds: Long, now: Instant): ClaimedTask? = null
        override fun cancelTask(taskId: UUID, now: Instant): Boolean = false
        override fun cancelDispatchedTask(domainId: String, recordId: UUID, generation: Int, now: Instant) = Unit
        override fun finalizeTaskResult(command: FinalizeTaskResultCommand): FinalizeOutcome = FinalizeOutcome.ACCEPTED
        override fun findTaskStatus(taskId: UUID): TaskStatusView? = null
        override fun requeueExpiredTasks(now: Instant): RequeueSummary = RequeueSummary(0, 0)
        override fun recordHeartbeat(command: WorkerHeartbeatCommand) = Unit
        override fun listLiveCapabilities(capabilityKey: String, now: Instant): List<LiveCapability> =
            live.filter { it.capabilityKey == capabilityKey }
        override fun listAllLiveCapabilities(now: Instant): List<LiveCapability> = live
        override fun countActiveTasks(domainId: String): Int = 0
    }

    private class FakeCertificationApi(private val attestations: List<CertificationAttestation>) : CertificationApi {
        override fun upsertAttestation(command: UpsertAttestationCommand) = Unit
        override fun revokeAttestation(profileDigest: String, reason: String, revokedAt: Instant): Boolean = false
        override fun listActiveAttestedProfiles(): Set<String> = attestations.map { it.profileDigest }.toSet()
        override fun listActiveAttestations(): List<CertificationAttestation> = attestations
        override fun recordCertification(record: CertificationRecord) = Unit
        override fun listCertificationRecords(pillar: String?): List<CertificationRecord> = emptyList()
        override fun evaluateParity(expectedKeys: Set<String>, pillar: String?): CertificationParityReport =
            CertificationParityEvaluator.evaluate(expectedKeys, emptyList(), listActiveAttestedProfiles())
    }

    private class FakeSubmissionApi : SubmissionApi {
        override fun admit(command: AdmitSubmissionCommand, now: Instant): AcceptedSubmission = error("unused")
        override fun listHistory(domainId: String, uid: Long, limit: Int): List<SubmissionSummaryView> = emptyList()
        override fun findPublicSummary(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? = null
        override fun existsById(domainId: String, recordId: UUID): Boolean = false
        override fun finalizeRecord(command: FinalizeRecordCommand): Boolean = true
        override fun findFinalizedResult(domainId: String, recordId: UUID, generation: Int): FinalizedRecordResult? = null
        override fun eraseUserPayloads(domainId: String, uid: Long, subjectHash: String, now: Instant): Int = 0
        override fun createRejudgeBatch(
            domainId: String,
            problemId: Int,
            targetRevId: UUID,
            requestedBy: Long,
            reason: String,
            now: Instant,
        ): UUID = error("unused")
    }
}
