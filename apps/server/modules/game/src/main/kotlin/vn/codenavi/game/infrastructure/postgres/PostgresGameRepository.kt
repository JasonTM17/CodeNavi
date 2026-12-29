package vn.codenavi.game.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.game.api.GameApi
import vn.codenavi.game.api.GameHintRow
import vn.codenavi.game.api.RunHoldRow
import vn.codenavi.platform.domain.RateLimitedError
import vn.codenavi.platform.domain.VietnamTime
import vn.codenavi.platform.postgres.AdvisoryLocks
import vn.codenavi.submission.api.SubmissionApi
import java.sql.Date
import java.sql.Timestamp
import java.time.Instant
import java.time.LocalDate
import java.util.UUID

open class PostgresGameRepository(
    private val jdbc: JdbcClient,
    private val submissionApi: SubmissionApi,
) : GameApi {

    @Transactional
    override fun reserveRun(
        domainId: String,
        uid: Long,
        levelId: String,
        designDigest: String,
        dailyLimit: Int,
        now: Instant,
    ): RunHoldRow {
        val dayKey = VietnamTime.dayKeyOf(now)
        AdvisoryLocks.lockInTransaction(jdbc, "game:budget:$domainId:$uid:$dayKey")

        val existsSame = jdbc.sql(
            """
            SELECT EXISTS(
                SELECT 1 FROM game.runs
                WHERE domain_id = :domainId AND uid = :uid AND day_key = :dayKey
                  AND level_id = :levelId AND design_digest = :digest
            )
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("dayKey", Date.valueOf(dayKey))
            .param("levelId", levelId)
            .param("digest", designDigest)
            .query(Boolean::class.java)
            .single()

        if (!existsSame) {
            val used = jdbc.sql(
                "SELECT COUNT(*) FROM game.runs WHERE domain_id = :domainId AND uid = :uid AND day_key = :dayKey",
            )
                .param("domainId", domainId)
                .param("uid", uid)
                .param("dayKey", Date.valueOf(dayKey))
                .query(Int::class.java)
                .single()
            if (used >= dailyLimit) throw RateLimitedError("GAME_DAILY_LIMIT")
        }

        return jdbc.sql(
            """
            INSERT INTO game.runs (domain_id, uid, day_key, level_id, design_digest, refs, settled, held_at)
            VALUES (:domainId, :uid, :dayKey, :levelId, :digest, 1, FALSE, :now)
            ON CONFLICT (domain_id, uid, day_key, level_id, design_digest)
            DO UPDATE SET refs = game.runs.refs + 1
            RETURNING domain_id, uid, day_key, level_id, design_digest, refs, settled, record_id
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("dayKey", Date.valueOf(dayKey))
            .param("levelId", levelId)
            .param("digest", designDigest)
            .param("now", Timestamp.from(now))
            .query { rs, _ ->
                RunHoldRow(
                    domainId = rs.getString("domain_id"),
                    uid = rs.getLong("uid"),
                    dayKey = rs.getDate("day_key").toLocalDate(),
                    levelId = rs.getString("level_id"),
                    designDigest = rs.getString("design_digest").trim(),
                    refs = rs.getInt("refs"),
                    settled = rs.getBoolean("settled"),
                    recordId = rs.getObject("record_id", UUID::class.java),
                )
            }
            .single()
    }

    override fun commitRunHold(
        domainId: String,
        uid: Long,
        dayKey: LocalDate,
        levelId: String,
        designDigest: String,
        recordId: UUID,
        now: Instant,
    ) {
        jdbc.sql(
            """
            UPDATE game.runs
            SET settled = TRUE,
                record_id = COALESCE(record_id, :recordId),
                settled_at = :now
            WHERE domain_id = :domainId AND uid = :uid AND day_key = :dayKey
              AND level_id = :levelId AND design_digest = :digest
            """.trimIndent(),
        )
            .param("recordId", recordId)
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("uid", uid)
            .param("dayKey", Date.valueOf(dayKey))
            .param("levelId", levelId)
            .param("digest", designDigest)
            .update()
    }

    /**
     * Compensation counterpart to a reservation: decrements only this holder's ref and deletes the row
     * only when nobody else holds it and admission never settled it. Settled rows are never returned
     * to the daily budget.
     */
    @Transactional
    override fun releaseRunHold(
        domainId: String,
        uid: Long,
        dayKey: LocalDate,
        levelId: String,
        designDigest: String,
        now: Instant,
    ): Boolean {
        AdvisoryLocks.lockInTransaction(jdbc, "game:budget:$domainId:$uid:$dayKey")
        val decremented = jdbc.sql(
            """
            UPDATE game.runs
            SET refs = GREATEST(refs - 1, 0)
            WHERE domain_id = :domainId AND uid = :uid AND day_key = :dayKey
              AND level_id = :levelId AND design_digest = :digest AND settled = FALSE
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("dayKey", Date.valueOf(dayKey))
            .param("levelId", levelId)
            .param("digest", designDigest)
            .update()
        val removed = jdbc.sql(
            """
            DELETE FROM game.runs
            WHERE domain_id = :domainId AND uid = :uid AND day_key = :dayKey
              AND level_id = :levelId AND design_digest = :digest AND settled = FALSE AND refs <= 0
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("dayKey", Date.valueOf(dayKey))
            .param("levelId", levelId)
            .param("digest", designDigest)
            .update()
        return decremented > 0 || removed > 0
    }

    override fun countRunsOnDay(domainId: String, uid: Long, dayKey: LocalDate): Int {
        return jdbc.sql(
            "SELECT COUNT(*) FROM game.runs WHERE domain_id = :domainId AND uid = :uid AND day_key = :dayKey",
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("dayKey", Date.valueOf(dayKey))
            .query(Int::class.java)
            .single()
    }

    override fun hintUnlocksFor(domainId: String, uid: Long): List<GameHintRow> {
        return jdbc.sql(
            """
            SELECT level_id, tier, unlocked_at
            FROM game.hint_unlocks
            WHERE domain_id = :domainId AND uid = :uid
            ORDER BY level_id ASC, tier ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query { rs, _ ->
                GameHintRow(
                    levelId = rs.getString("level_id"),
                    tier = rs.getInt("tier"),
                    unlockedAt = rs.getTimestamp("unlocked_at").toInstant(),
                )
            }
            .list()
    }

    /**
     * Uses fixed idx_game_runs_unsettled (WHERE settled = FALSE) to catch crashed holds even when refs > 0.
     * Reconciles record_id before deleting to prevent Q4 budget loss.
     */
    @Transactional
    override fun sweepAbandonedHolds(cutoff: Instant, limit: Int): Int {
        val candidates = jdbc.sql(
            """
            SELECT domain_id, uid, day_key, level_id, design_digest, record_id
            FROM game.runs
            WHERE settled = FALSE AND held_at <= :cutoff
            ORDER BY held_at ASC
            LIMIT :limit
            FOR UPDATE SKIP LOCKED
            """.trimIndent(),
        )
            .param("cutoff", Timestamp.from(cutoff))
            .param("limit", limit.coerceIn(1, 500))
            .query { rs, _ ->
                CandidateHold(
                    domainId = rs.getString("domain_id"),
                    uid = rs.getLong("uid"),
                    dayKey = rs.getDate("day_key").toLocalDate(),
                    levelId = rs.getString("level_id"),
                    designDigest = rs.getString("design_digest").trim(),
                    recordId = rs.getObject("record_id", UUID::class.java),
                )
            }
            .list()

        var deleted = 0
        for (c in candidates) {
            if (c.recordId != null && submissionApi.existsById(c.domainId, c.recordId)) {
                commitRunHold(c.domainId, c.uid, c.dayKey, c.levelId, c.designDigest, c.recordId, cutoff)
                continue
            }
            deleted += jdbc.sql(
                """
                DELETE FROM game.runs
                WHERE domain_id = :domainId AND uid = :uid AND day_key = :dayKey
                  AND level_id = :levelId AND design_digest = :digest AND settled = FALSE
                """.trimIndent(),
            )
                .param("domainId", c.domainId)
                .param("uid", c.uid)
                .param("dayKey", Date.valueOf(c.dayKey))
                .param("levelId", c.levelId)
                .param("digest", c.designDigest)
                .update()
        }
        return deleted
    }

    override fun unlockHint(
        domainId: String,
        uid: Long,
        levelId: String,
        tier: Int,
        now: Instant,
    ): Boolean {
        val inserted = jdbc.sql(
            """
            INSERT INTO game.hint_unlocks (domain_id, uid, level_id, tier, unlocked_at)
            VALUES (:domainId, :uid, :levelId, :tier, :now)
            ON CONFLICT (domain_id, uid, level_id, tier) DO NOTHING
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("levelId", levelId)
            .param("tier", tier)
            .param("now", Timestamp.from(now))
            .update()
        return inserted == 1
    }

    override fun findSolutionHintLevelIds(domainId: String, uid: Long): Set<String> {
        return jdbc.sql(
            """
            SELECT level_id FROM game.hint_unlocks
            WHERE domain_id = :domainId AND uid = :uid AND tier >= 3
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query(String::class.java)
            .list()
            .toSet()
    }

    override fun findSolutionHintLevelIdsBatch(domainId: String, uids: Collection<Long>): Map<Long, Set<String>> {
        val uniqueUids = uids.distinct()
        if (uniqueUids.isEmpty()) return emptyMap()
        val grouped = linkedMapOf<Long, MutableSet<String>>()
        jdbc.sql(
            """
            SELECT uid, level_id FROM game.hint_unlocks
            WHERE domain_id = :domainId AND uid IN (:uids) AND tier >= 3
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uids", uniqueUids)
            .query { rs, _ ->
                grouped.getOrPut(rs.getLong("uid")) { linkedSetOf() }.add(rs.getString("level_id"))
            }
            .list()
        return grouped
    }

    private data class CandidateHold(
        val domainId: String,
        val uid: Long,
        val dayKey: LocalDate,
        val levelId: String,
        val designDigest: String,
        val recordId: UUID?,
    )
}
