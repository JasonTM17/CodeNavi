package vn.codenavi.leaderboard.domain

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

class ContestOiUpgradeTest {
    @Test
    fun `OI upgrades partial AC to 100 on null score AC and allows later score improvements`() {
        val start = Instant.parse("2027-01-04T10:00:00Z")
        val spec = ContestProjectionSpec(
            contestId = UUID.randomUUID(),
            startAt = start,
            freezeAt = null,
            endAt = start.plusSeconds(3600),
            problemIds = listOf(1),
            penaltyMinutes = 20,
            scoringMode = "oi",
        )
        val regs = listOf(ContestRegistrationInput(uid = 1L, joinedAt = start))
        fun rec(id: Int, verdict: String, score: String?, offset: Long) = ContestRecordInput(
            recordId = UUID.fromString("01943000-0000-7000-8000-${id.toString().padStart(12, '0')}"),
            uid = 1L,
            pid = 1,
            verdict = verdict,
            score = score?.let { BigDecimal(it) },
            createdAt = start.plusSeconds(offset),
        )
        val records = listOf(
            rec(1, "WA", "60.00", 60),
            rec(2, "AC", null, 120),
            rec(3, "AC", "90.00", 180),
        )
        val rows = ContestStandingsProjection.compute(spec, regs, records, spec.endAt)
        assertThat(rows.single().totalScore).isEqualByComparingTo("100.00")
        assertThat(rows.single().solvedCount).isEqualTo(1)
    }
}
