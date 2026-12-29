package vn.codenavi.leaderboard.domain

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

class ContestStandingsProjectionTest {
    private val contestId = UUID.fromString("01943000-0000-7000-8000-0000000000aa")
    private val start = Instant.parse("2027-01-04T10:00:00Z")
    private val freeze = Instant.parse("2027-01-04T10:30:00Z")
    private val end = Instant.parse("2027-01-04T11:00:00Z")

    private fun spec(scoringMode: String = "acm") = ContestProjectionSpec(
        contestId = contestId,
        startAt = start,
        freezeAt = freeze,
        endAt = end,
        problemIds = listOf(1, 2),
        penaltyMinutes = 20,
        scoringMode = scoringMode,
    )

    private fun rec(
        suffix: Int,
        uid: Long,
        pid: Int,
        verdict: String?,
        score: String?,
        offsetSec: Long,
        purpose: String = "submit",
        lifecycle: String = "finished",
    ) = ContestRecordInput(
        recordId = UUID.fromString("01943000-0000-7000-8000-${suffix.toString().padStart(12, '0')}"),
        uid = uid,
        pid = pid,
        verdict = verdict,
        score = score?.let { BigDecimal(it) },
        createdAt = start.plusSeconds(offsetSec),
        purpose = purpose,
        lifecycle = lifecycle,
    )

    @Test
    fun `ACM projection applies penalty rules, ignores non-scoring and post-AC, and matches Node tie-break order`() {
        val regs = listOf(
            ContestRegistrationInput(uid = 10L, joinedAt = start.minusSeconds(60)),
            ContestRegistrationInput(uid = 20L, joinedAt = start.minusSeconds(60)),
            ContestRegistrationInput(uid = 30L, joinedAt = start.minusSeconds(60)),
            ContestRegistrationInput(uid = 40L, joinedAt = end), // Excluded: joined at endAt
        )
        val records = listOf(
            // uid 10: CE (non-scoring), WA (penalty), AC at 10m50s (penalty = 10 + 20 = 30m), post-AC WA ignored
            rec(1, 10L, 1, "CE", "0.00", 60),
            rec(2, 10L, 1, "WA", "0.00", 120),
            rec(3, 10L, 1, "AC", "100.00", 650),
            rec(4, 10L, 1, "WA", "0.00", 700),
            // uid 20: AC at 30m10s (no wrong attempts -> penalty = 30m), later lastAcAt than uid 10
            rec(5, 20L, 1, "AC", "100.00", 1810),
            // uid 30: WA at 1m + AC at 10m20s -> penalty = 30m, earlier lastAcAt than uid 10 (620s < 650s).
            rec(6, 30L, 1, "WA", "0.00", 60),
            rec(7, 30L, 1, "AC", "100.00", 620),
            // Unregistered user 99 and run purpose ignored.
            rec(8, 99L, 1, "AC", "100.00", 10),
            rec(9, 10L, 2, "AC", "100.00", 20, purpose = "run"),
            // Late submission at endAt ignored.
            rec(10, 20L, 2, "AC", "100.00", 3600),
        )

        val rows = ContestStandingsProjection.compute(spec("acm"), regs, records, end)
        assertThat(rows.map { it.uid }).containsExactly(30L, 10L, 20L)
        assertThat(rows.map { it.rank }).containsExactly(1, 1, 1) // All tied at solved=1, penaltyMinutes=30
        assertThat(rows.map { it.penaltySec }).containsExactly(1800L, 1800L, 1800L)
        assertThat(rows[1].attempts).isEqualTo(2) // CE + post-AC WA excluded
        assertThat(rows[1].detail["problems"]).isNotNull
    }

    @Test
    fun `ACM sorts solved DESC ignoring higher partial OI score, while OI mode sorts totalScore DESC`() {
        val regs = listOf(
            ContestRegistrationInput(uid = 1L, joinedAt = start),
            ContestRegistrationInput(uid = 2L, joinedAt = start),
        )
        val records = listOf(
            rec(1, 1L, 1, "WA", "90.00", 60),
            rec(2, 1L, 2, "WA", "80.00", 120),
            rec(3, 2L, 1, "AC", "50.00", 180),
        )

        val acm = ContestStandingsProjection.compute(spec("acm"), regs, records, end)
        assertThat(acm.map { it.uid }).containsExactly(2L, 1L)

        val oi = ContestStandingsProjection.compute(spec("oi"), regs, records, end)
        assertThat(oi.map { it.uid }).containsExactly(1L, 2L)
        assertThat(oi[0].totalScore).isEqualByComparingTo("170.00")
        assertThat(oi[1].totalScore).isEqualByComparingTo("50.00")
    }

    @Test
    fun `CE and SE records with non-null scores do not update bestScore`() {
        val regs = listOf(ContestRegistrationInput(uid = 1L, joinedAt = start))
        val records = listOf(
            rec(1, 1L, 1, "CE", "95.00", 60),
            rec(2, 1L, 1, "SE", "100.00", 120),
            rec(3, 1L, 1, "WA", "40.00", 180),
        )
        val oi = ContestStandingsProjection.compute(spec("oi"), regs, records, end)
        assertThat(oi.single().totalScore).isEqualByComparingTo("40.00")
    }

    @Test
    fun `freeze cutoff excludes submissions at and after freezeAt`() {
        val regs = listOf(ContestRegistrationInput(uid = 1L, joinedAt = start))
        val records = listOf(
            rec(1, 1L, 1, "AC", "100.00", 1799), // 10:29:59 < freeze
            rec(2, 1L, 2, "AC", "100.00", 1800), // 10:30:00 == freeze (excluded in frozen scope)
        )

        val frozenRows = ContestStandingsProjection.compute(spec(), regs, records, freeze)
        assertThat(frozenRows.single().solvedCount).isEqualTo(1)

        val liveRows = ContestStandingsProjection.compute(spec(), regs, records, end)
        assertThat(liveRows.single().solvedCount).isEqualTo(2)
    }
}
