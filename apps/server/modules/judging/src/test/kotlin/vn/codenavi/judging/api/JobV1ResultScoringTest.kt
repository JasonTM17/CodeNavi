package vn.codenavi.judging.api

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.math.BigDecimal
import java.util.UUID

/**
 * A11 regression: the canonical `/v1/result` envelope carries no score/stars, so Spring must
 * derive them (score = passed/total percentage, stars = 3 only on AC) and must refuse a result
 * whose `recordId`/`domainId` do not belong to the leased task.
 */
class JobV1ResultScoringTest {

    private val taskId = UUID.fromString("0192f1aa-0000-7000-8000-000000000001")
    private val recordId = UUID.fromString("0192f1aa-0000-7000-8000-0000000000aa")
    private val revisionId = UUID.fromString("0192f1aa-0000-7000-8000-0000000000bb")

    private fun envelope(
        verdict: String,
        passed: Long? = null,
        total: Long? = null,
        infraErrorCode: String? = null,
        record: String = recordId.toString(),
        domain: String? = "default",
    ) = ResultEnvelopeV1(
        jobId = taskId.toString(),
        recordId = record,
        domainId = domain,
        attemptId = JobV1EnvelopeAdapter.encodeAttemptId(taskId, 1),
        generation = 1L,
        leaseToken = "a".repeat(64),
        sequence = 2L,
        verdict = verdict,
        reasonCode = if (verdict == "AC") "ALL_PASSED" else "WRONG_ANSWER",
        infraErrorCode = infraErrorCode,
        phaseTimingsMs = PhaseTimingsV1(total = 12.5),
        passed = passed,
        total = total,
    )

    @Test
    fun `accepted result without counts scores full points and three stars`() {
        val command = (JobV1EnvelopeAdapter.toFinalizeCommand(envelope("AC"), revisionId, java.time.Instant.EPOCH)
            as JobV1ValidationResult.Ok).value
        assertThat(command.score).isEqualByComparingTo(BigDecimal("100.00"))
        assertThat(command.stars).isEqualTo(3)
    }

    @Test
    fun `partial verdict scores the passed ratio and never awards stars`() {
        val command = (JobV1EnvelopeAdapter.toFinalizeCommand(
            envelope("WA", passed = 3, total = 8),
            revisionId,
            java.time.Instant.EPOCH,
        ) as JobV1ValidationResult.Ok).value
        assertThat(command.score).isEqualByComparingTo(BigDecimal("37.50"))
        assertThat(command.stars).isNull()
    }

    @Test
    fun `infrastructure failure never awards score or stars`() {
        val command = (JobV1EnvelopeAdapter.toFinalizeCommand(
            envelope("SE", passed = 0, total = 4, infraErrorCode = "SANDBOX_TIMEOUT"),
            revisionId,
            java.time.Instant.EPOCH,
        ) as JobV1ValidationResult.Ok).value
        assertThat(command.score).isNull()
        assertThat(command.stars).isNull()
    }

    @Test
    fun `passed greater than total is rejected`() {
        val result = JobV1EnvelopeAdapter.validateResult(envelope("WA", passed = 5, total = 4))
        assertThat(result).isInstanceOf(JobV1ValidationResult.Err::class.java)
        assertThat((result as JobV1ValidationResult.Err).detail).isEqualTo("passed")
    }

    @Test
    fun `result for a foreign record is refused`() {
        val foreign = UUID.fromString("0192f1aa-0000-7000-8000-0000000000ff").toString()
        val code = JobV1EnvelopeAdapter.ownershipError(envelope("AC", record = foreign), recordId, "default")
        assertThat(code).isEqualTo(JobV1EnvelopeAdapter.ERR_RECORD_OWNERSHIP_MISMATCH)
    }

    @Test
    fun `result for a foreign domain is refused and matching identity passes`() {
        assertThat(
            JobV1EnvelopeAdapter.ownershipError(envelope("AC", domain = "other"), recordId, "default"),
        ).isEqualTo(JobV1EnvelopeAdapter.ERR_DOMAIN_OWNERSHIP_MISMATCH)
        assertThat(JobV1EnvelopeAdapter.ownershipError(envelope("AC"), recordId, "default")).isNull()
    }
}
