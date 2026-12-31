package vn.codenavi.leaderboard.service

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.api.PracticeBoardSnapshot
import vn.codenavi.leaderboard.api.PracticeRecordRow
import vn.codenavi.leaderboard.api.PracticeStandingEntry
import vn.codenavi.leaderboard.api.StandingRow
import java.math.BigDecimal
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

/**
 * A14 regression: the public `/leaderboard` read must use the bounded SQL aggregate instead of
 * pulling the whole finished-submit history into the JVM. `listPracticeRecords` intentionally
 * fails, so any regression to the full-history path turns this red.
 */
class LeaderboardServiceBoundedBoardTest {

    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)

    private val entries = listOf(
        PracticeStandingEntry(1, 11L, 9, 10, 9, 90.0, now.minusSeconds(60)),
        PracticeStandingEntry(1, 12L, 9, 10, 9, 90.0, now.minusSeconds(120)),
        PracticeStandingEntry(3, 13L, 4, 20, 5, 25.0, now.minusSeconds(30)),
    )

    private fun api(
        snapshot: PracticeBoardSnapshot?,
        names: Map<Long, String> = mapOf(11L to "alice", 12L to "bob"),
    ) = object : LeaderboardApi {
        override fun upsertStanding(
            domainId: String,
            contestId: UUID,
            viewScope: String,
            uid: Long,
            solvedCount: Int,
            totalScore: BigDecimal,
            penaltySec: Long,
            lastAcAt: Instant?,
            epoch: Long,
            now: Instant,
        ) = Unit

        override fun getStandings(domainId: String, contestId: UUID, viewScope: String, limit: Int): List<StandingRow> =
            emptyList()

        // A14: the only supported production path is the bounded aggregate.
        override fun listPracticeRecords(domainId: String): List<PracticeRecordRow> =
            error("full-history practice read must not run")

        override fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String> =
            names.filterKeys { it in uids }

        override fun practiceBoard(domainId: String, limit: Int): PracticeBoardSnapshot? = snapshot
    }

    @Test
    fun `board comes from the bounded aggregate with the real authoritative count`() {
        val service = LeaderboardService(
            api(PracticeBoardSnapshot(entries, authoritativeRecords = 912_345)),
            clock,
        )
        val board = service.practice("default", "10")
        assertThat(board.items).hasSize(3)
        assertThat(board.items.map { it.uid }).containsExactly(11L, 12L, 13L)
        assertThat(board.items[0].displayName).isEqualTo("alice")
        assertThat(board.items[2].displayName).isNull()
        assertThat(board.projection?.authoritativeRecords).isEqualTo(912_345L)
    }

    @Test
    fun `limit slices the pre-aggregated rows and ties keep the dense rank`() {
        val service = LeaderboardService(api(PracticeBoardSnapshot(entries, 3)), clock)
        val board = service.practice("default", "2")
        assertThat(board.items).hasSize(2)
        assertThat(board.items.map { it.rank }).containsExactly(1, 1)
    }

    @Test
    fun `second call inside the TTL reuses the aggregate`() {
        var calls = 0
        val counting = object : LeaderboardApi {
            override fun upsertStanding(
                domainId: String,
                contestId: UUID,
                viewScope: String,
                uid: Long,
                solvedCount: Int,
                totalScore: BigDecimal,
                penaltySec: Long,
                lastAcAt: Instant?,
                epoch: Long,
                now: Instant,
            ) = Unit

            override fun getStandings(domainId: String, contestId: UUID, viewScope: String, limit: Int): List<StandingRow> =
                emptyList()

            override fun listPracticeRecords(domainId: String): List<PracticeRecordRow> =
                error("full-history practice read must not run")

            override fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String> = emptyMap()

            override fun practiceBoard(domainId: String, limit: Int): PracticeBoardSnapshot {
                calls += 1
                return PracticeBoardSnapshot(entries, entries.size.toLong())
            }
        }
        val service = LeaderboardService(counting, clock)
        service.practice("default", null)
        service.practice("default", null)
        assertThat(calls).isEqualTo(1)
    }
}
