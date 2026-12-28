package vn.codenavi.game.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.game.api.GameApi
import vn.codenavi.game.api.GameHintRow
import vn.codenavi.game.api.RebuiltProgression
import vn.codenavi.game.api.RunHoldRow
import vn.codenavi.game.api.WeeklyBestRow
import vn.codenavi.game.api.WeeklyStandingRow
import vn.codenavi.platform.domain.NotFoundError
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
    private val problemReadPort: ProblemReadPort,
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

    @Transactional
    override fun reserveRunAuthorized(
        domainId: String,
        uid: Long,
        problemDocId: Int,
        levelId: String,
        designDigest: String,
        dailyLimit: Int,
        includeDrafts: Boolean,
        now: Instant,
    ): RunHoldRow {
        if (!problemReadPort.isAccessible(domainId, problemDocId, includeDrafts)) {
            throw NotFoundError("PROBLEM_NOT_FOUND")
        }
        return reserveRun(domainId, uid, levelId, designDigest, dailyLimit, now)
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

    override fun bestStarsByProblem(domainId: String, uid: Long): Map<Int, Int> {
        val out = linkedMapOf<Int, Int>()
        jdbc.sql(
            """
            SELECT pid, MAX(COALESCE(stars, 0))::INT AS best_stars
            FROM submission.records
            WHERE domain_id = :domainId
              AND uid = :uid
              AND purpose = 'submit'
              AND lifecycle = 'finished'
              AND verdict = 'AC'
            GROUP BY pid
            ORDER BY pid ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query { rs, _ -> rs.getInt("pid") to rs.getInt("best_stars") }
            .list()
            .forEach { (pid, stars) -> out[pid] = stars }
        return out
    }

    override fun weeklyBestRows(domainId: String, weekStart: Instant, weekEnd: Instant): List<WeeklyBestRow> {
        return jdbc.sql(
            """
            WITH best_per_level AS (
                SELECT r.uid, r.pid, MAX(r.stars)::INT AS best_stars
                FROM submission.records r
                WHERE r.domain_id = :domainId
                  AND r.purpose = 'submit'
                  AND r.lifecycle = 'finished'
                  AND r.created_at >= :weekStart
                  AND r.created_at < :weekEnd
                  AND r.stars > 0
                GROUP BY r.uid, r.pid
            )
            SELECT uid, pid, best_stars
            FROM best_per_level
            ORDER BY uid ASC, pid ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("weekStart", Timestamp.from(weekStart))
            .param("weekEnd", Timestamp.from(weekEnd))
            .query { rs, _ ->
                WeeklyBestRow(
                    uid = rs.getLong("uid"),
                    pid = rs.getInt("pid"),
                    bestStars = rs.getInt("best_stars"),
                )
            }
            .list()
    }

    override fun displayNames(domainId: String, uids: List<Long>): Map<Long, String> {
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

    /**
     * Enforces authorizeProblem BEFORE unlocking a hint (fixes Q7 vulnerability).
     */
    override fun unlockHint(
        domainId: String,
        uid: Long,
        problemDocId: Int,
        levelId: String,
        tier: Int,
        includeDrafts: Boolean,
        now: Instant,
    ): Boolean {
        if (!problemReadPort.isAccessible(domainId, problemDocId, includeDrafts)) {
            throw NotFoundError("PROBLEM_NOT_FOUND")
        }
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

    override fun weeklyBoard(domainId: String, bossPids: List<Int>, limit: Int, now: Instant): List<WeeklyStandingRow> {
        val window = VietnamTime.isoWeekWindowOf(now)
        val bossArray = bossPids.toTypedArray()
        return jdbc.sql(
            """
            WITH best_per_level AS (
                SELECT r.uid, r.pid, MAX(r.stars) AS best_stars
                FROM submission.records r
                WHERE r.domain_id = :domainId
                  AND r.purpose = 'submit'
                  AND r.lifecycle = 'finished'
                  AND r.created_at >= :weekStart
                  AND r.created_at < :weekEnd
                  AND r.stars > 0
                GROUP BY r.uid, r.pid
            )
            SELECT uid,
                   SUM(best_stars + CASE WHEN pid = ANY(:bossPids::INT[]) THEN 2 ELSE 0 END)::INT AS weekly_score,
                   COUNT(*)::INT AS cleared_levels
            FROM best_per_level
            GROUP BY uid
            ORDER BY weekly_score DESC, cleared_levels DESC, uid ASC
            LIMIT :limit
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("weekStart", Timestamp.from(window.weekStartUtc))
            .param("weekEnd", Timestamp.from(window.weekEndUtc))
            .param("bossPids", bossArray)
            .param("limit", limit.coerceIn(1, 100))
            .query { rs, _ ->
                WeeklyStandingRow(
                    uid = rs.getLong("uid"),
                    weeklyScore = rs.getInt("weekly_score"),
                    clearedLevels = rs.getInt("cleared_levels"),
                )
            }
            .list()
    }

    /**
     * Rebuilds deterministic per-pillar progression from authoritative finished
     * submission records (max stars per pid, capped at 1 if solution hint unlocked).
     * Replaying or rejudging AC -> WA replaces prior contribution with zero drift (TC-39).
     */
    override fun rebuildProgression(domainId: String, uid: Long): RebuiltProgression {
        data class Row(val pillar: String, val pid: Int, val bestStars: Int)
        val rows = jdbc.sql(
            """
            SELECT pillar, pid, MAX(COALESCE(stars, 0))::INT AS best_stars
            FROM submission.records
            WHERE domain_id = :domainId
              AND uid = :uid
              AND purpose = 'submit'
              AND lifecycle = 'finished'
              AND verdict = 'AC'
            GROUP BY pillar, pid
            ORDER BY pillar ASC, pid ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query { rs, _ -> Row(rs.getString("pillar"), rs.getInt("pid"), rs.getInt("best_stars")) }
            .list()

        val solutionHintLevels = jdbc.sql(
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

        val starsByPillar = linkedMapOf<String, Int>()
        val clearedByPillar = linkedMapOf<String, MutableSet<Int>>()
        var totalStars = 0
        for (row in rows) {
            val effective = if (row.pid.toString() in solutionHintLevels || "lvl-${row.pid}" in solutionHintLevels) {
                minOf(row.bestStars, 1)
            } else {
                row.bestStars
            }
            starsByPillar[row.pillar] = (starsByPillar[row.pillar] ?: 0) + effective
            clearedByPillar.getOrPut(row.pillar) { linkedSetOf() }.add(row.pid)
            totalStars += effective
        }
        return RebuiltProgression(
            domainId = domainId,
            uid = uid,
            totalStars = totalStars,
            starsByPillar = starsByPillar,
            clearedByPillar = clearedByPillar,
        )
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
