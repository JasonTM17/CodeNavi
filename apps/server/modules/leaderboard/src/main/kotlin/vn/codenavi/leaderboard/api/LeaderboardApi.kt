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
    val lastAcAt: Instant? = null,
    val detail: Map<String, Any?> = emptyMap(),
)

data class StandingWriteRow(
    val uid: Long,
    val solvedCount: Int,
    val totalScore: BigDecimal,
    val penaltySec: Long,
    val lastAcAt: Instant?,
    val detail: Map<String, Any?> = emptyMap(),
)

/** Narrow projection of one finished contest submit record (uses idx_records_contest_scoreboard). */
data class ContestRecordRow(
    val id: UUID,
    val uid: Long,
    val pid: Int,
    val verdict: String?,
    val score: BigDecimal?,
    val createdAt: Instant,
)

/** Narrow projection of one finished submit record for the practice leaderboard (no source/result blobs). */
data class PracticeRecordRow(
    val uid: Long,
    val pid: Int,
    val verdict: String?,
    val createdAt: Instant,
)

/** API-level contest standings projection contract so contest module never imports leaderboard.domain. */
data class ContestProjectionRequest(
    val contestId: UUID,
    val startAt: Instant,
    val freezeAt: Instant?,
    val endAt: Instant,
    val problemIds: List<Int>,
    val penaltyMinutes: Int,
    val scoringMode: String = "acm",
)

data class ContestRegistrationEntry(
    val uid: Long,
    val joinedAt: Instant,
)

data class ContestRecordEntry(
    val recordId: UUID,
    val uid: Long,
    val pid: Int,
    val verdict: String?,
    val score: BigDecimal?,
    val createdAt: Instant,
    val purpose: String = "submit",
    val lifecycle: String = "finished",
)

data class ProjectedStandingEntry(
    val rank: Int,
    val uid: Long,
    val solvedCount: Int,
    val totalScore: BigDecimal,
    val penaltySec: Long,
    val lastAcAt: Instant?,
    val attempts: Int,
    val detail: Map<String, Any?>,
)

/** Port for computing deterministic contest standings without exposing leaderboard.domain types. */
interface ContestStandingsPort {
    fun project(
        request: ContestProjectionRequest,
        registrations: List<ContestRegistrationEntry>,
        records: List<ContestRecordEntry>,
        cutoffAt: Instant,
    ): List<ProjectedStandingEntry>
}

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

    fun getStandings(
        domainId: String,
        contestId: UUID,
        viewScope: String,
        limit: Int,
        scoringMode: String,
    ): List<StandingRow> = getStandings(domainId, contestId, viewScope, limit)

    /** Finished submit records bound to this contest, ordered by (created_at ASC, id ASC). */
    fun listContestRecords(domainId: String, contestId: UUID): List<ContestRecordRow> = emptyList()

    /** Atomically replaces all standings rows for one (domain, contest, view_scope) and returns the new epoch. */
    fun replaceStandingsScope(
        domainId: String,
        contestId: UUID,
        viewScope: String,
        rows: List<StandingWriteRow>,
        now: Instant,
    ): Long = throw UnsupportedOperationException("replaceStandingsScope not implemented")

    /** Finished submit records whose problem is published in this domain, oldest first. */
    fun listPracticeRecords(domainId: String): List<PracticeRecordRow>

    /** Display names keyed by uid; users without a public name are absent. */
    fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String>

    /** Display-name overrides stored strictly inside leaderboard.user_profiles. */
    fun findProfileDisplayNameOverrides(domainId: String, uids: List<Long>): Map<Long, String> = emptyMap()
}
