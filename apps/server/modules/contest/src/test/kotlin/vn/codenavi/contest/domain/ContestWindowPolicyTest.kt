package vn.codenavi.contest.domain

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.time.Instant

class ContestWindowPolicyTest {
    @Test
    fun `evaluates exact half-open boundary ticks`() {
        val start = Instant.parse("2027-01-04T02:00:00Z")
        val freeze = Instant.parse("2027-01-04T03:00:00Z")
        val end = Instant.parse("2027-01-04T04:00:00Z")

        assertThat(ContestWindowPolicy.evaluate(start, freeze, end, start.minusMillis(1))).isEqualTo(ContestPhase.SCHEDULED)
        assertThat(ContestWindowPolicy.evaluate(start, freeze, end, start)).isEqualTo(ContestPhase.RUNNING)
        assertThat(ContestWindowPolicy.evaluate(start, freeze, end, freeze.minusMillis(1))).isEqualTo(ContestPhase.RUNNING)
        assertThat(ContestWindowPolicy.evaluate(start, freeze, end, freeze)).isEqualTo(ContestPhase.FROZEN)
        assertThat(ContestWindowPolicy.evaluate(start, freeze, end, end.minusMillis(1))).isEqualTo(ContestPhase.FROZEN)
        assertThat(ContestWindowPolicy.evaluate(start, freeze, end, end)).isEqualTo(ContestPhase.ENDED)
    }
}
