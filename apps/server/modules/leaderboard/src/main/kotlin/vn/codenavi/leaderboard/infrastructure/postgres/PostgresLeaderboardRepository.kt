package vn.codenavi.leaderboard.infrastructure.postgres

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.leaderboard.api.ContestRecordRow
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.api.PracticeRecordRow
import vn.codenavi.leaderboard.api.StandingRow
import vn.codenavi.leaderboard.api.StandingWriteRow
import vn.codenavi.platform.postgres.AdvisoryLocks
import java.math.BigDecimal
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

open class PostgresLeaderboardRepository(
    private val jdbc: JdbcClient,
    private val objectMapper: ObjectMapper = ObjectMapper(),
) : LeaderboardApi {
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

    override fun listContestRecords(domainId: String, contestId: UUID): List<ContestRecordRow> {
        return jdbc.sql(
            """
            SELECT id, uid, pid, verdict, score, created_at
            FROM submission.records
            WHERE domain_id = :domainId
              AND purpose = 'submit'
              AND contest_id = :contestId
              AND lifecycle = 'finished'
            ORDER BY created_at ASC, id ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .query { rs, _ ->
                ContestRecordRow(
                    id = rs.getObject("id", UUID::class.java),
                    uid = rs.getLong("uid"),
                    pid = rs.getInt("pid"),
                    verdict = rs.getString("verdict"),
                    score = rs.getBigDecimal("score"),
                    createdAt = rs.getTimestamp("created_at").toInstant(),
                )
            }
            .list()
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
        return jdbc.sql(
            """
            SELECT r.uid, r.pid, r.verdict, r.created_at
            FROM submission.records r
            JOIN catalog.problems p
              ON p.domain_id = r.domain_id AND p.doc_id = r.pid AND p.visibility = 'published'
            WHERE r.domain_id = :domainId
              AND r.purpose = 'submit'
              AND r.lifecycle = 'finished'
            ORDER BY r.created_at ASC, r.id ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .query { rs, _ ->
                PracticeRecordRow(
                    uid = rs.getLong("uid"),
                    pid = rs.getInt("pid"),
                    verdict = rs.getString("verdict"),
                    createdAt = rs.getTimestamp("created_at").toInstant(),
                )
            }
            .list()
    }

    override fun profileDisplayNames(domainId: String, uids: List<Long>): Map<Long, String> {
        if (uids.isEmpty()) return emptyMap()
        val out = linkedMapOf<Long, String>()
        jdbc.sql(
            """
            SELECT u.uid,
                   COALESCE(NULLIF(p.summary->>'displayName', ''), NULLIF(u.display_name, '')) AS display_name
            FROM identity.users u
            LEFT JOIN leaderboard.user_profiles p
              ON p.domain_id = u.domain_id AND p.uid = u.uid
            WHERE u.domain_id = :domainId
              AND u.uid = ANY(:uids::BIGINT[])
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uids", uids.toTypedArray())
            .query { rs, _ -> rs.getLong("uid") to rs.getString("display_name") }
            .list()
            .forEach { (uid, name) -> if (!name.isNullOrBlank()) out[uid] = name }
        return out
    }
}
