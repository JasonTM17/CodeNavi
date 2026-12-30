package vn.codenavi.contracts

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import vn.codenavi.app.worker.JobV1WireCodec
import vn.codenavi.judging.api.ClaimedTask
import vn.codenavi.judging.api.JobV1EnvelopeAdapter
import vn.codenavi.judging.api.JobV1ValidationResult
import vn.codenavi.judging.api.PhaseTimingsV1
import vn.codenavi.judging.api.ResultEnvelopeV1
import java.io.File
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.util.UUID

class JobV1EnvelopeContractTest {
    private val mapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())

    private fun repoRoot(): File {
        var dir: File? = File(System.getProperty("user.dir") ?: ".").absoluteFile
        repeat(12) {
            val current = dir
            if (current != null && File(current, "packages/contracts/fixtures/judging/manifest.json").isFile) {
                return current
            }
            dir = current?.parentFile
        }
        error("Could not locate repo root containing packages/contracts/fixtures/judging/manifest.json")
    }

    @Test
    fun `Kotlin job-v1 codec agrees with all canonical frozen judging fixtures`() {
        val dir = File(repoRoot(), "packages/contracts/fixtures/judging")
        val manifest = mapper.readTree(File(dir, "manifest.json"))
        val cases = manifest.path("cases")
        assertThat(cases.size()).isEqualTo(17)

        for (caseNode in cases) {
            val fileName = caseNode.path("file").asText()
            val envelope = caseNode.path("envelope").asText()
            val expectValid = caseNode.path("expectValid").asBoolean()
            val raw = File(dir, fileName).readText(StandardCharsets.UTF_8)

            val result: JobV1ValidationResult<*> = when (envelope) {
                "JobEnvelopeV1" -> JobV1WireCodec.decodeAndValidateJob(mapper, raw)
                "ResultEnvelopeV1" -> JobV1WireCodec.decodeAndValidateResult(mapper, raw)
                else -> error("Unknown envelope type $envelope in $fileName")
            }
            if (expectValid) {
                assertThat(result)
                    .describedAs("expected valid fixture %s", fileName)
                    .isInstanceOf(JobV1ValidationResult.Ok::class.java)
            } else {
                assertThat(result)
                    .describedAs("expected invalid fixture %s", fileName)
                    .isInstanceOf(JobV1ValidationResult.Err::class.java)
            }
        }
    }

    @Test
    fun `ClaimedTask converts to strict job-v1 JSON and round-trips result to FinalizeTaskResultCommand`() {
        val taskId = UUID.fromString("01950000-0000-7000-8000-000000000201")
        val recordId = UUID.fromString("01950000-0000-7000-8000-000000000202")
        val revId = UUID.fromString("01950000-0000-7000-8000-000000000203")
        val leaseHash = "a".repeat(64)
        val leaseUntil = Instant.parse("2026-12-29T02:00:00.123Z")

        val claimed = ClaimedTask(
            taskId = taskId,
            domainId = "system",
            recordId = recordId,
            generation = 1,
            attempt = 2,
            priority = 5,
            leaseHash = leaseHash,
            leaseUntil = leaseUntil,
            jobPayload = mapOf(
                "mode" to "stdin_stdout",
                "runtimeId" to "cpp",
                "revisionId" to revId.toString(),
                "limits" to mapOf(
                    "cpuQuotaMs" to 2000,
                    "wallMs" to 6000,
                    "memoryLimitBytes" to 268435456,
                    "pidsLimit" to 64,
                    "fsizeBytes" to 8388608,
                    "nofile" to 64,
                    "network" to "none",
                    "readonlyRootfs" to true,
                ),
            ),
        )
        val jobRes = JobV1EnvelopeAdapter.toJobEnvelopeV1(claimed)
        assertThat(jobRes).isInstanceOf(JobV1ValidationResult.Ok::class.java)
        val job = (jobRes as JobV1ValidationResult.Ok).value
        val jobJson = mapper.writeValueAsString(JobV1WireCodec.encodeJob(mapper, job))
        val redecodedJob = JobV1WireCodec.decodeAndValidateJob(mapper, jobJson)
        assertThat(redecodedJob).isEqualTo(JobV1ValidationResult.Ok(job))
        assertThat(job.attemptId).isEqualTo("$taskId-a2")
        assertThat(job.pillar).isEqualTo("algorithm")
        assertThat(job.purpose).isEqualTo("submit")
        assertThat(job.deadlineAt).isEqualTo("2026-12-29T02:00:00.123Z")
        assertThat(jobJson).doesNotContain("\"traceparent\"")

        val resEnv = ResultEnvelopeV1(
            jobId = job.jobId,
            recordId = job.recordId,
            attemptId = job.attemptId,
            generation = job.generation,
            leaseToken = job.leaseToken,
            sequence = job.sequence + 1,
            verdict = "AC",
            reasonCode = "ACCEPTED",
            infraErrorCode = null,
            phaseTimingsMs = PhaseTimingsV1(compile = 40.0, run = 12.5, total = 60.0),
            passed = 5,
            total = 5,
        )
        val resJson = mapper.writeValueAsString(JobV1WireCodec.encodeResult(mapper, resEnv))
        assertThat(resJson).contains("\"infraErrorCode\":null")
        assertThat(resJson).doesNotContain("\"domainId\"")
        assertThat(JobV1WireCodec.decodeAndValidateResult(mapper, resJson)).isEqualTo(JobV1ValidationResult.Ok(resEnv))

        val mapped = JobV1EnvelopeAdapter.toFinalizeCommand(resEnv, revId, leaseUntil)
        assertThat(mapped).isInstanceOf(JobV1ValidationResult.Ok::class.java)
        val cmd = (mapped as JobV1ValidationResult.Ok).value
        assertThat(cmd.taskId).isEqualTo(taskId)
        assertThat(cmd.attempt).isEqualTo(2)
        assertThat(cmd.idempotencyKey).isEqualTo("$taskId-a2:seq2")
        assertThat(cmd.infraErrorCode).isNull()

        val tampered = resEnv.copy(attemptId = "${UUID.fromString("01950000-0000-7000-8000-000000000999")}-a2")
        assertThat(JobV1EnvelopeAdapter.toFinalizeCommand(tampered, revId, leaseUntil))
            .isInstanceOf(JobV1ValidationResult.Err::class.java)

        val missingInfra = resJson.replace("\"infraErrorCode\":null,", "")
        assertThat(JobV1WireCodec.decodeAndValidateResult(mapper, missingInfra))
            .isEqualTo(JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_MISSING_FIELD, "infraErrorCode"))

        // Canonical problemId (reject legacy pid) & canonical canceled (reject legacy cancelled).
        val withProblemId = jobJson.dropLast(1) + ""","problemId":42}"""
        val decodedWithPid = JobV1WireCodec.decodeAndValidateJob(mapper, withProblemId)
        assertThat(decodedWithPid).isInstanceOf(JobV1ValidationResult.Ok::class.java)
        assertThat((decodedWithPid as JobV1ValidationResult.Ok).value.problemId).isEqualTo(42L)

        val legacyPid = jobJson.dropLast(1) + ""","pid":42}"""
        assertThat(JobV1WireCodec.decodeAndValidateJob(mapper, legacyPid))
            .isInstanceOf(JobV1ValidationResult.Err::class.java)

        val canceledRes = resJson.dropLast(1) + ""","lifecycle":"canceled"}"""
        assertThat(JobV1WireCodec.decodeAndValidateResult(mapper, canceledRes))
            .isInstanceOf(JobV1ValidationResult.Ok::class.java)

        val legacyCancelledRes = resJson.dropLast(1) + ""","lifecycle":"cancelled"}"""
        assertThat(JobV1WireCodec.decodeAndValidateResult(mapper, legacyCancelledRes))
            .isEqualTo(JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "lifecycle"))
    }
}
