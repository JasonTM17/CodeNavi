package vn.codenavi.leaderboard.api

import java.math.BigDecimal
import java.time.Instant
import java.util.UUID

data class StandingRow(
    val uid: Long,
    val solvedCount: Int,
    val totalScore: BigDecimal,
    val penaltySec: Long,
    val viewScope: String,
)

interface LeaderboardApi {
    fun upsertStanding(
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
    )

    fun getStandings(domainId: String, contestId: UUID, viewScope: String, limit: Int): List<StandingRow>
}
