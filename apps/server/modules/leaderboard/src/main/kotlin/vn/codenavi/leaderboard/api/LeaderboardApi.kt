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

/**
 * A14: bounded practice leaderboard produced by a single SQL aggregate (`GROUP BY uid` +
 * `dense_rank` + `LIMIT`). `authoritativeRecords` is the exact finished-submit count used by the
 * projection footer, so clients see the real scale without the server reading every row.
 */
data class PracticeStandingEntry(
    val rank: Int,
    val uid: Long,
    val solved: Int,
    val submissions: Int,
    val accepted: Int,
    val acceptanceRate: Double,
    val lastActivityAt: Instant,
)

data class PracticeBoardSnapshot(
    val entries: List<PracticeStandingEntry>,
    val authoritativeRecords: Long,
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

    /** A13: finished-submit count for one contest, used by the scoreboard projection footer. */
    fun contestRecordCount(domainId: String, contestId: UUID): Long = 0L

    /**
     * A23: exact number of standing rows in one (contest, view scope) projection, so a paginated
     * scoreboard read reports the true participant count and a truthful `hasMore` instead of
     * inferring both from a truncated row window. Returns 0 when unknown; callers fall back to the
     * number of rows they actually read.
     */
    fun contestStandingCount(domainId: String, contestId: UUID, viewScope: String): Long = 0L

    /**
     * Atomically replaces all standings rows for one (domain, contest, view_scope) and returns the new epoch.
     *
     * Not supported for every variant: the persistence-backed repository owns this write path, and the
     * default fails loudly rather than leaving a scoreboard projection silently unwritten.
     */
    fun replaceStandingsScope(
        domainId: String,
        contestId: UUID,
        viewScope: String,
        rows: List<StandingWriteRow>,
        now: Instant,
    ): Long = throw UnsupportedOperationException(
        "LeaderboardApi.replaceStandingsScope is not supported by this LeaderboardApi variant; " +
            "wire the persistence-backed Postgres implementation",
    )

    /** Finished submit records whose problem is published in this domain, oldest first. */
    fun listPracticeRecords(domainId: String): List<PracticeRecordRow>

    /**
     * A14: top-`limit` practice standings computed in SQL over published problems only. Returns
     * `null` when the implementation has no bounded aggregate, so the service can fall back to the
     * legacy reducer instead of silently returning an empty board.
     */
    fun practiceBoard(domainId: String, limit: Int): PracticeBoardSnapshot? = null

    /** Display names keyed by uid; users without a public name are absent. */
    fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String>

    /** Display-name overrides stored strictly inside leaderboard.user_profiles. */
    fun findProfileDisplayNameOverrides(domainId: String, uids: List<Long>): Map<Long, String> = emptyMap()
}
