package vn.codenavi.contest.domain

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.time.Instant

class ContestPreflightPolicyTest {
    private val start = Instant.parse("2030-01-01T10:00:00Z")
    private val freeze = Instant.parse("2030-01-01T10:30:00Z")
    private val end = Instant.parse("2030-01-01T11:00:00Z")

    @Test
    fun `rejects inverted window and freeze outside half-open window`() {
        assertThat(ContestWindowPolicy.validationError(start, null, end)).isNull()
        assertThat(ContestWindowPolicy.validationError(start, start, end)).isNull()
        assertThat(ContestWindowPolicy.validationError(start, freeze, end)).isNull()
        assertThat(ContestWindowPolicy.validationError(start, null, start)).isEqualTo("INVALID_CONTEST_WINDOW")
        assertThat(ContestWindowPolicy.validationError(start, end, end)).isEqualTo("INVALID_CONTEST_FREEZE")
        assertThat(ContestWindowPolicy.validationError(start, start.minusSeconds(1), end)).isEqualTo("INVALID_CONTEST_FREEZE")
    }

    @Test
    fun `api state keeps frozen window running while phase exposes FROZEN`() {
        val duringFreeze = freeze.plusMillis(1)
        assertThat(ContestWindowPolicy.state("scheduled", start, end, start.minusSeconds(1))).isEqualTo("upcoming")
        assertThat(ContestWindowPolicy.state("scheduled", start, end, duringFreeze)).isEqualTo("running")
        assertThat(ContestWindowPolicy.state("scheduled", start, end, end)).isEqualTo("ended")
        assertThat(ContestWindowPolicy.state("archived", start, end, start)).isEqualTo("archived")
        assertThat(ContestWindowPolicy.phaseName(start, freeze, end, duringFreeze)).isEqualTo("FROZEN")
    }

    @Test
    fun `projection cutoff freezes public at freezeAt and staff stays live to endAt`() {
        val publicCutoff = ContestWindowPolicy.projectionCutoff(freeze, end, freeze.plusSeconds(1), false)
        assertThat(publicCutoff.first).isEqualTo(freeze)
        assertThat(publicCutoff.second).isTrue()
        val staffCutoff = ContestWindowPolicy.projectionCutoff(freeze, end, freeze.plusSeconds(1), true)
        assertThat(staffCutoff.first).isEqualTo(end)
        assertThat(staffCutoff.second).isFalse()
        val beforeFreeze = ContestWindowPolicy.projectionCutoff(freeze, end, freeze.minusMillis(1), false)
        assertThat(beforeFreeze.first).isEqualTo(end)
        assertThat(beforeFreeze.second).isFalse()
    }
}
