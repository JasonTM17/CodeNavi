package vn.codenavi.judging.api

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.util.UUID

class JobV1EnvelopeAdapterTest {
    @Test
    fun `rejects mismatched mode and runtimeId pair`() {
        val jobId = UUID.randomUUID().toString()
        val recordId = UUID.randomUUID().toString()
        val invalid = JobEnvelopeV1(
            jobId = jobId,
            recordId = recordId,
            domainId = "default",
            attemptId = "$jobId-a1",
            generation = 1L,
            leaseToken = "a".repeat(64),
            sequence = 1L,
            mode = "system_design",
            pillar = "system_design",
            purpose = "submit",
            runtimeId = "postgresql",
            revisionId = UUID.randomUUID().toString(),
        )
        val result = JobV1EnvelopeAdapter.validateJob(invalid)
        assertThat(result).isInstanceOf(JobV1ValidationResult.Err::class.java)
        assertThat((result as JobV1ValidationResult.Err).detail).isEqualTo("runtimeId")

        val valid = invalid.copy(runtimeId = "sysdesign_sim")
        assertThat(JobV1EnvelopeAdapter.validateJob(valid)).isInstanceOf(JobV1ValidationResult.Ok::class.java)
    }
}
