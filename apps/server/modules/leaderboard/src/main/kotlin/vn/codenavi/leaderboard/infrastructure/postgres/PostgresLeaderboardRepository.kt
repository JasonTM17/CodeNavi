package vn.codenavi.leaderboard.infrastructure.postgres

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.leaderboard.api.ContestProjectionRequest
import vn.codenavi.leaderboard.api.ContestRecordEntry
import vn.codenavi.leaderboard.api.ContestRecordRow
import vn.codenavi.leaderboard.api.ContestRegistrationEntry
import vn.codenavi.leaderboard.api.ContestStandingsPort
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.api.PracticeBoardSnapshot
import vn.codenavi.leaderboard.api.PracticeRecordRow
import vn.codenavi.leaderboard.api.PracticeStandingEntry
import vn.codenavi.leaderboard.api.ProjectedStandingEntry
import vn.codenavi.leaderboard.api.StandingRow
import vn.codenavi.leaderboard.api.StandingWriteRow
import vn.codenavi.leaderboard.domain.ContestProjectionSpec
import vn.codenavi.leaderboard.domain.ContestRecordInput
import vn.codenavi.leaderboard.domain.ContestRegistrationInput
import vn.codenavi.leaderboard.domain.ContestStandingsProjection
import vn.codenavi.platform.postgres.AdvisoryLocks
import vn.codenavi.submission.api.ContestRecordReadPort
import vn.codenavi.submission.api.LeaderboardRecordReadPort
import java.math.BigDecimal
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

open class PostgresLeaderboardRepository(
    private val jdbc: JdbcClient,
    private val objectMapper: ObjectMapper = ObjectMapper(),
    private val contestRecordReadPort: ContestRecordReadPort? = null,
    private val leaderboardRecordReadPort: LeaderboardRecordReadPort? = null,
    private val problemReadPort: ProblemReadPort? = null,
    private val identityApi: IdentityApi? = null,
) : LeaderboardApi, ContestStandingsPort {
    private val detailType = object : TypeReference<Map<String, Any?>>() {}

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
    ) {
        jdbc.sql(
            """
            INSERT INTO leaderboard.contest_standings (
                domain_id, contest_id, view_scope, uid, solved_count, total_score, penalty_sec, last_ac_at, detail, epoch, updated_at
            ) VALUES (
                :domainId, :contestId, :viewScope, :uid, :solved, :score, :penalty, :lastAcAt, '{}'::jsonb, :epoch, :now
            )
            ON CONFLICT (domain_id, contest_id, view_scope, uid) DO UPDATE
            SET solved_count = EXCLUDED.solved_count,
                total_score = EXCLUDED.total_score,
                penalty_sec = EXCLUDED.penalty_sec,
                last_ac_at = EXCLUDED.last_ac_at,
                epoch = EXCLUDED.epoch,
                updated_at = EXCLUDED.updated_at
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("viewScope", viewScope)
            .param("uid", uid)
            .param("solved", solvedCount)
            .param("score", totalScore)
            .param("penalty", penaltySec)
            .param("lastAcAt", lastAcAt?.let { Timestamp.from(it) })
            .param("epoch", epoch)
            .param("now", Timestamp.from(now))
            .update()
    }

    override fun getStandings(domainId: String, contestId: UUID, viewScope: String, limit: Int): List<StandingRow> =
        getStandings(domainId, contestId, viewScope, limit, "acm")

    override fun getStandings(
        domainId: String,
        contestId: UUID,
        viewScope: String,
        limit: Int,
        scoringMode: String,
    ): List<StandingRow> {
        val orderBy = if (scoringMode == "oi") {
            "total_score DESC, solved_count DESC, penalty_sec ASC, last_ac_at ASC NULLS LAST, uid ASC"
        } else {
            "solved_count DESC, penalty_sec ASC, last_ac_at ASC NULLS LAST, uid ASC"
        }
        return jdbc.sql(
            """
            SELECT uid, solved_count, total_score, penalty_sec, view_scope, last_ac_at, detail::text AS detail_json
            FROM leaderboard.contest_standings
            WHERE domain_id = :domainId AND contest_id = :contestId AND view_scope = :viewScope
            ORDER BY $orderBy
            LIMIT :limit
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("viewScope", viewScope)
            .param("limit", limit.coerceIn(1, 500))
            .query { rs, _ ->
                StandingRow(
                    uid = rs.getLong("uid"),
                    solvedCount = rs.getInt("solved_count"),
                    totalScore = rs.getBigDecimal("total_score"),
                    penaltySec = rs.getLong("penalty_sec"),
                    viewScope = rs.getString("view_scope"),
                    lastAcAt = rs.getTimestamp("last_ac_at")?.toInstant(),
                    detail = parseDetail(rs.getString("detail_json")),
                )
            }
            .list()
    }

    override fun contestRecordCount(domainId: String, contestId: UUID): Long {
        // A13: a plain COUNT keeps the scoreboard footer independent of the standings row cap.
        return contestRecordReadPort?.countFinishedContestRecords(domainId, contestId) ?: 0L
    }

    /**
     * A23: COUNT over the standings projection itself (not over submission records), so the
     * scoreboard's `participantCount`/`hasMore` stay exact beyond any single read window.
     */
    override fun contestStandingCount(domainId: String, contestId: UUID, viewScope: String): Long =
        jdbc.sql(
            """
            SELECT COUNT(*) FROM leaderboard.contest_standings
            WHERE domain_id = :domainId AND contest_id = :contestId AND view_scope = :viewScope
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("viewScope", viewScope)
            .query(Long::class.java)
            .optional()
            .orElse(0L)

    override fun listContestRecords(domainId: String, contestId: UUID): List<ContestRecordRow> {
        val port = contestRecordReadPort
            ?: error("ContestRecordReadPort is not wired into PostgresLeaderboardRepository")
        return port.listContestRecords(domainId, contestId).map {
            ContestRecordRow(
                id = it.id,
                uid = it.uid,
                pid = it.pid,
                verdict = it.verdict,
                score = it.score,
                createdAt = it.createdAt,
            )
        }
    }

    override fun project(
        request: ContestProjectionRequest,
        registrations: List<ContestRegistrationEntry>,
        records: List<ContestRecordEntry>,
        cutoffAt: Instant,
    ): List<ProjectedStandingEntry> {
        val spec = ContestProjectionSpec(
            contestId = request.contestId,
            startAt = request.startAt,
            freezeAt = request.freezeAt,
            endAt = request.endAt,
            problemIds = request.problemIds,
            penaltyMinutes = request.penaltyMinutes,
            scoringMode = request.scoringMode,
        )
        return ContestStandingsProjection.compute(
            spec = spec,
            registrations = registrations.map { ContestRegistrationInput(it.uid, it.joinedAt) },
            records = records.map {
                ContestRecordInput(
                    recordId = it.recordId,
                    uid = it.uid,
                    pid = it.pid,
                    verdict = it.verdict,
                    score = it.score,
                    createdAt = it.createdAt,
                    purpose = it.purpose,
                    lifecycle = it.lifecycle,
                )
            },
            cutoffAt = cutoffAt,
        ).map {
            ProjectedStandingEntry(
                rank = it.rank,
                uid = it.uid,
                solvedCount = it.solvedCount,
                totalScore = it.totalScore,
                penaltySec = it.penaltySec,
                lastAcAt = it.lastAcAt,
                attempts = it.attempts,
                detail = it.detail,
            )
        }
    }

    @Transactional
    override fun replaceStandingsScope(
        domainId: String,
        contestId: UUID,
        viewScope: String,
        rows: List<StandingWriteRow>,
        now: Instant,
    ): Long {
        require(viewScope in ALLOWED_SCOPES) { "Unsupported contest standings view_scope: $viewScope" }
        AdvisoryLocks.lockInTransaction(jdbc, "contest-standings:$domainId:$contestId:$viewScope")
        val nextEpoch = jdbc.sql(
            """
            SELECT COALESCE(MAX(epoch), 0) + 1
            FROM leaderboard.contest_standings
            WHERE domain_id = :domainId AND contest_id = :contestId AND view_scope = :viewScope
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("viewScope", viewScope)
            .query(Long::class.java)
            .single()

        jdbc.sql(
            """
            DELETE FROM leaderboard.contest_standings
            WHERE domain_id = :domainId AND contest_id = :contestId AND view_scope = :viewScope
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("viewScope", viewScope)
            .update()

        for (row in rows) {
            jdbc.sql(
                """
                INSERT INTO leaderboard.contest_standings (
                    domain_id, contest_id, view_scope, uid, solved_count, total_score, penalty_sec,
                    last_ac_at, detail, epoch, updated_at
                ) VALUES (
                    :domainId, :contestId, :viewScope, :uid, :solved, :score, :penalty,
                    :lastAcAt, :detail::jsonb, :epoch, :now
                )
                """.trimIndent(),
            )
                .param("domainId", domainId)
                .param("contestId", contestId)
                .param("viewScope", viewScope)
                .param("uid", row.uid)
                .param("solved", row.solvedCount)
                .param("score", row.totalScore)
                .param("penalty", row.penaltySec)
                .param("lastAcAt", row.lastAcAt?.let { Timestamp.from(it) })
                .param("detail", objectMapper.writeValueAsString(row.detail))
                .param("epoch", nextEpoch)
                .param("now", Timestamp.from(now))
                .update()
        }
        return nextEpoch
    }

    private fun parseDetail(raw: String?): Map<String, Any?> {
        if (raw.isNullOrBlank()) return emptyMap()
        return try {
            objectMapper.readValue(raw, detailType)
        } catch (_: Exception) {
            emptyMap()
        }
    }

    companion object {
        private val ALLOWED_SCOPES = setOf("public_frozen", "staff_live")
    }

    override fun listPracticeRecords(domainId: String): List<PracticeRecordRow> {
        val recordsPort = leaderboardRecordReadPort
            ?: error("LeaderboardRecordReadPort is not wired into PostgresLeaderboardRepository")
        val catalogPort = problemReadPort
            ?: error("ProblemReadPort is not wired into PostgresLeaderboardRepository")
        val publishedIds = catalogPort.listPublishedDocIds(domainId)
        if (publishedIds.isEmpty()) return emptyList()
        return recordsPort.listFinishedSubmits(domainId)
            .filter { it.pid in publishedIds }
            .map {
                PracticeRecordRow(
                    uid = it.uid,
                    pid = it.pid,
                    verdict = it.verdict,
                    createdAt = it.createdAt,
                )
            }
    }

    /**
     * A14: the public practice board is now one bounded SQL aggregate. The full finished-submit
     * history never crosses into the JVM: PostgreSQL groups by uid, computes the rank ties and cuts
     * to `limit` rows, and the projection counter is a separate `COUNT(*)`.
     */
    @Transactional(readOnly = true)
    override fun practiceBoard(domainId: String, limit: Int): PracticeBoardSnapshot? {
        val recordsPort = leaderboardRecordReadPort ?: return null
        val catalogPort = problemReadPort ?: return null
        val publishedIds = catalogPort.listPublishedDocIds(domainId)
        if (publishedIds.isEmpty()) {
            return PracticeBoardSnapshot(entries = emptyList(), authoritativeRecords = 0)
        }
        val entries = recordsPort.practiceStandings(domainId, publishedIds, limit).map { row ->
            PracticeStandingEntry(
                rank = row.rank,
                uid = row.uid,
                solved = row.solved,
                submissions = row.submissions,
                accepted = row.accepted,
                acceptanceRate = row.acceptanceRate,
                lastActivityAt = row.lastActivityAt,
            )
        }
        return PracticeBoardSnapshot(
            entries = entries,
            authoritativeRecords = recordsPort.countFinishedSubmits(domainId, publishedIds),
        )
    }

    override fun findProfileDisplayNameOverrides(domainId: String, uids: List<Long>): Map<Long, String> {
        if (uids.isEmpty()) return emptyMap()
        val out = linkedMapOf<Long, String>()
        jdbc.sql(
            """
            SELECT uid, NULLIF(summary->>'displayName', '') AS display_name
            FROM leaderboard.user_profiles
            WHERE domain_id = :domainId
              AND uid = ANY(:uids::BIGINT[])
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uids", uids.toTypedArray())
            .query { rs, _ -> rs.getLong("uid") to rs.getString("display_name") }
            .list()
            .forEach { (uid, name) -> if (!name.isNullOrBlank()) out[uid] = name }
        return out
    }

    override fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String> {
        if (uids.isEmpty()) return emptyMap()
        val idApi = identityApi ?: error("IdentityApi is not wired into PostgresLeaderboardRepository")
        val base = idApi.findDisplayNamesByUids(domainId, uids)
        val overrides = findProfileDisplayNameOverrides(domainId, uids)
        val out = linkedMapOf<Long, String>()
        for (uid in uids) {
            val resolved = overrides[uid]?.takeIf { it.isNotBlank() }
                ?: base[uid]?.takeIf { it.isNotBlank() }
            if (resolved != null) out[uid] = resolved
        }
        return out
    }
}
