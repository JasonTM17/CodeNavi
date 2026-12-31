package vn.codenavi.judging.api

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.util.UUID

class JobV1StarsDerivationTest {
    private fun envelope(verdict: String, passed: Long?, total: Long?) = ResultEnvelopeV1(
        jobId = UUID.randomUUID().toString(),
        recordId = UUID.randomUUID().toString(),
        domainId = "default",
        attemptId = "0192f1aa-0000-7000-8000-000000000001-a1",
        generation = 1L,
        leaseToken = "a".repeat(64),
        sequence = 2L,
        verdict = verdict,
        reasonCode = "ALL_PASSED",
        infraErrorCode = null,
        phaseTimingsMs = PhaseTimingsV1(total = 1.0),
        passed = passed,
        total = total,
    )

    @Test
    fun `bounded stars are derived from rubric ratio and publicResult values`() {
        val (_, partialStars) = JobV1EnvelopeAdapter.deriveScoreAndStars(envelope("AC", 1, 4))
        assertThat(partialStars).isEqualTo(1)
        val (_, fullStars) = JobV1EnvelopeAdapter.deriveScoreAndStars(envelope("AC", null, null))
        assertThat(fullStars).isEqualTo(3)
        val (_, explicitPublic) = JobV1EnvelopeAdapter.deriveScoreAndStars(
            envelope("AC", null, null),
            publicResult = mapOf("stars" to 2),
        )
        assertThat(explicitPublic).isEqualTo(2)
        val (_, sysdesignStars) = JobV1EnvelopeAdapter.deriveScoreAndStars(
            envelope("AC", null, null),
            publicResult = mapOf("monthlyCostUsd" to 25),
        )
        assertThat(sysdesignStars).isEqualTo(3)
        assertThat(JobV1EnvelopeAdapter.validatePublicStars(mapOf("stars" to 4))).isFalse()
        assertThat(JobV1EnvelopeAdapter.validatePublicStars(mapOf("stars" to 1.5))).isFalse()
    }
}
