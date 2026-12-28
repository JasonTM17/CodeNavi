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

/** Narrow projection of one finished submit record for the practice leaderboard (no source/result blobs). */
data class PracticeRecordRow(
    val uid: Long,
    val pid: Int,
    val verdict: String?,
    val createdAt: Instant,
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

    /** Finished submit records whose problem is published in this domain, oldest first. */
    fun listPracticeRecords(domainId: String): List<PracticeRecordRow>

    /** Display names keyed by uid; users without a public name are absent. */
    fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String>
}
