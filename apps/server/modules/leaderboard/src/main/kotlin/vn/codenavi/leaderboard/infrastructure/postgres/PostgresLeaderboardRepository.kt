package vn.codenavi.leaderboard.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.leaderboard.api.PracticeRecordRow
import vn.codenavi.leaderboard.api.StandingRow
import java.math.BigDecimal
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

class PostgresLeaderboardRepository(
    private val jdbc: JdbcClient,
) : LeaderboardApi {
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

    override fun getStandings(domainId: String, contestId: UUID, viewScope: String, limit: Int): List<StandingRow> {
        return jdbc.sql(
            """
            SELECT uid, solved_count, total_score, penalty_sec, view_scope
            FROM leaderboard.contest_standings
            WHERE domain_id = :domainId AND contest_id = :contestId AND view_scope = :viewScope
            ORDER BY total_score DESC, solved_count DESC, penalty_sec ASC, last_ac_at ASC, uid ASC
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
                )
            }
            .list()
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
