package vn.codenavi.submission.infrastructure.postgres

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.submission.api.ContestSubmissionRecord
import vn.codenavi.submission.api.FinalizedRecordResult
import vn.codenavi.submission.api.PracticeStandingRow
import vn.codenavi.submission.api.PracticeSubmissionRecord
import vn.codenavi.submission.api.ProblemBestStars
import vn.codenavi.submission.api.RejudgeSourceInput
import vn.codenavi.submission.api.SubmissionHistoryPage
import vn.codenavi.submission.api.SubmissionJudgeInput
import vn.codenavi.submission.api.SubmissionSummaryView
import vn.codenavi.submission.api.WeeklySubmissionStars
import vn.codenavi.submission.service.PublicPreviewProjection
import java.sql.ResultSet
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

/**
 * Cohesive SQL collaborator extracted from the owning repository (`OVL2-07`). Stateless: it is
 * constructed once by the owning repository singleton with the same Spring-managed `JdbcClient`, so
 * every call runs inside the already-active thread-bound transaction. All `@Transactional` boundaries
 * stay on the repository bean overrides.
 */
internal class PostgresSubmissionQuerySupport(
    private val jdbc: JdbcClient,
    private val objectMapper: ObjectMapper,
) {
    companion object {
        private const val GCM_IV_BYTES = 12
        private const val GCM_TAG_BITS = 128
        private const val MAX_PUBLIC_STREAM_BYTES = 16_384
        private val EMAIL_RANDOM = java.security.SecureRandom()
        private val FAILED_CUSTOM_VERDICTS = setOf("CE", "RE", "TLE", "MLE", "OLE", "SE")
    }

    fun findJudgeInput(domainId: String, recordId: UUID, generation: Int): SubmissionJudgeInput? =
        jdbc.sql(
            """
            SELECT r.pid, r.revision_id, r.mode, r.runtime_id, r.purpose, p.source_code, p.custom_input
            FROM submission.records r
            JOIN submission.record_payloads p ON p.record_id = r.id
            WHERE r.id = :recordId AND r.domain_id = :domainId AND r.generation = :generation
              AND r.lifecycle IN ('queued', 'running') AND p.source_code IS NOT NULL
            """.trimIndent(),
        )
            .param("recordId", recordId)
            .param("domainId", domainId)
            .param("generation", generation)
            .query { rs, _ ->
                SubmissionJudgeInput(
                    problemId = rs.getInt("pid"),
                    revisionId = rs.getObject("revision_id", UUID::class.java),
                    mode = rs.getString("mode"),
                    runtimeId = rs.getString("runtime_id"),
                    purpose = rs.getString("purpose"),
                    source = rs.getString("source_code"),
                    customInput = rs.getString("custom_input"),
                )
            }
            .optional()
            .orElse(null)

    fun findJudgeInputForRejudge(domainId: String, recordId: UUID, generation: Int): RejudgeSourceInput? =
        jdbc.sql(
            """
            SELECT r.uid, r.pid, r.revision_id, r.mode, r.runtime_id, r.purpose, p.source_code, p.custom_input
            FROM submission.records r
            JOIN submission.record_payloads p ON p.record_id = r.id
            WHERE r.id = :recordId AND r.domain_id = :domainId AND r.generation = :generation
              AND r.lifecycle IN ('finished', 'cancelled', 'failed_infra')
              AND p.erased_at IS NULL AND p.source_code IS NOT NULL
            """.trimIndent(),
        )
            .param("recordId", recordId)
            .param("domainId", domainId)
            .param("generation", generation)
            .query { rs, _ ->
                RejudgeSourceInput(
                    uid = rs.getLong("uid"),
                    input = SubmissionJudgeInput(
                        problemId = rs.getInt("pid"),
                        revisionId = rs.getObject("revision_id", UUID::class.java),
                        mode = rs.getString("mode"),
                        runtimeId = rs.getString("runtime_id"),
                        purpose = rs.getString("purpose"),
                        source = rs.getString("source_code"),
                        customInput = rs.getString("custom_input"),
                    ),
                )
            }
            .optional()
            .orElse(null)

    fun existsById(domainId: String, recordId: UUID): Boolean {
        return jdbc.sql("SELECT EXISTS(SELECT 1 FROM submission.records WHERE domain_id = :domainId AND id = :id)")
            .param("domainId", domainId)
            .param("id", recordId)
            .query(Boolean::class.java)
            .single()
    }

    fun listHistory(domainId: String, uid: Long, limit: Int, problemId: Int? = null): List<SubmissionSummaryView> {
        val safeLimit = limit.coerceIn(1, 100)
        return jdbc.sql(
            """
            SELECT id, pid, purpose, run_kind, pillar, mode, runtime_id, lifecycle, verdict, score, stars, generation, sequence, created_at, revision_id
            FROM submission.records
            WHERE domain_id = :domainId
              AND uid = :uid
              AND (CAST(:problemId AS INT) IS NULL OR pid = CAST(:problemId AS INT))
            ORDER BY created_at DESC, id DESC
            LIMIT :limit
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("problemId", problemId)
            .param("limit", safeLimit)
            .query { rs, _ -> mapSummary(rs) }
            .list()
    }

    fun listHistoryPage(domainId: String, uid: Long, problemId: Int?, page: Int, pageSize: Int): SubmissionHistoryPage {
        val safePage = page.coerceAtLeast(1)
        val safeSize = pageSize.coerceIn(1, 100)
        val offset = (safePage - 1).toLong() * safeSize.toLong()
        val total = jdbc.sql(
            """
            SELECT COUNT(*)
            FROM submission.records
            WHERE domain_id = :domainId
              AND uid = :uid
              AND (CAST(:problemId AS INT) IS NULL OR pid = CAST(:problemId AS INT))
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("problemId", problemId)
            .query(Long::class.java)
            .single()

        val items = jdbc.sql(
            """
            SELECT id, pid, purpose, run_kind, pillar, mode, runtime_id, lifecycle, verdict, score, stars, generation, sequence, created_at, revision_id
            FROM submission.records
            WHERE domain_id = :domainId
              AND uid = :uid
              AND (CAST(:problemId AS INT) IS NULL OR pid = CAST(:problemId AS INT))
            ORDER BY created_at DESC, id DESC
            LIMIT :limit OFFSET :offset
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("problemId", problemId)
            .param("limit", safeSize)
            .param("offset", offset)
            .query { rs, _ -> mapSummary(rs) }
            .list()

        return SubmissionHistoryPage(
            items = items,
            page = safePage,
            pageSize = safeSize,
            total = total,
            hasMore = offset + items.size < total,
        )
    }

    fun findPublicSummary(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? {
        return jdbc.sql(
            """
            SELECT id, pid, purpose, run_kind, pillar, mode, runtime_id, lifecycle, verdict, score, stars, generation, sequence, created_at, revision_id
            FROM submission.records
            WHERE domain_id = :domainId AND uid = :uid AND id = :id
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("id", recordId)
            .query { rs, _ -> mapSummary(rs) }
            .optional()
            .orElse(null)
    }

    fun findPublicDetail(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? {
        return jdbc.sql(
            """
            SELECT r.id, r.pid, r.purpose, r.run_kind, r.pillar, r.mode, r.runtime_id, r.lifecycle,
                   r.verdict, r.score, r.stars, r.generation, r.sequence, r.created_at, r.revision_id,
                   res.public_result::text AS public_json,
                   CASE WHEN pay.erased_at IS NULL THEN pay.source_code ELSE NULL END AS source_code
            FROM submission.records r
            LEFT JOIN submission.record_results res
              ON res.record_id = r.id AND res.generation = r.generation
            LEFT JOIN submission.record_payloads pay
              ON pay.record_id = r.id
            WHERE r.domain_id = :domainId AND r.uid = :uid AND r.id = :id
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("id", recordId)
            .query { rs, _ ->
                val base = mapSummary(rs)
                val pub = parseJsonObject(rs.getString("public_json"))
                enrichPublicDetail(base, pub).copy(source = rs.getString("source_code"))
            }
            .optional()
            .orElse(null)
    }

    fun findSummaryById(domainId: String, recordId: UUID): SubmissionSummaryView? {
        return jdbc.sql(
            """
            SELECT id, pid, purpose, run_kind, pillar, mode, runtime_id, lifecycle, verdict, score, stars, generation, sequence, created_at, revision_id
            FROM submission.records
            WHERE domain_id = :domainId AND id = :id
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("id", recordId)
            .query { rs, _ -> mapSummary(rs) }
            .optional()
            .orElse(null)
    }

    fun findFinalizedResult(domainId: String, recordId: UUID, generation: Int): FinalizedRecordResult? {
        return jdbc.sql(
            """
            SELECT h.revision_id, h.verdict, h.score, h.stars,
                   r.public_result::text AS public_json,
                   p.private_result::text AS private_json
            FROM submission.record_histories h
            JOIN submission.records rec ON rec.id = h.record_id AND rec.domain_id = :domainId
            JOIN submission.record_results r ON r.record_id = h.record_id AND r.generation = h.generation
            JOIN submission.record_private_results p ON p.record_id = h.record_id AND p.generation = h.generation
            WHERE h.record_id = :recordId
              AND h.generation = :generation
              AND h.lifecycle IN ('finished', 'failed_infra')
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("recordId", recordId)
            .param("generation", generation)
            .query { rs, _ ->
                FinalizedRecordResult(
                    revisionId = rs.getObject("revision_id", UUID::class.java),
                    verdict = rs.getString("verdict"),
                    score = rs.getBigDecimal("score"),
                    stars = rs.getObject("stars")?.let { (it as Number).toInt() },
                    publicResult = parseJsonObject(rs.getString("public_json")),
                    privateResult = parseJsonObject(rs.getString("private_json")),
                )
            }
            .optional()
            .orElse(null)
    }

    fun listContestRecords(domainId: String, contestId: UUID): List<ContestSubmissionRecord> {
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
                ContestSubmissionRecord(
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

    /** A13: the scoreboard footer count, index-only via `idx_records_contest_scoreboard`. */
    fun countFinishedContestRecords(domainId: String, contestId: UUID): Long {
        return jdbc.sql(
            """
            SELECT COUNT(*)
            FROM submission.records
            WHERE domain_id = :domainId
              AND purpose = 'submit'
              AND contest_id = :contestId
              AND lifecycle = 'finished'
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .query(Long::class.java)
            .single()
    }

    fun listFinishedSubmits(domainId: String): List<PracticeSubmissionRecord> {
        return jdbc.sql(
            """
            SELECT uid, pid, verdict, created_at
            FROM submission.records
            WHERE domain_id = :domainId
              AND purpose = 'submit'
              AND lifecycle = 'finished'
            ORDER BY created_at ASC, id ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .query { rs, _ ->
                PracticeSubmissionRecord(
                    uid = rs.getLong("uid"),
                    pid = rs.getInt("pid"),
                    verdict = rs.getString("verdict"),
                    createdAt = rs.getTimestamp("created_at").toInstant(),
                )
            }
            .list()
    }

    /**
     * A14: one bounded aggregate per public leaderboard read. PostgreSQL does the grouping, the
     * rank ties and the top-N cut; the JVM only receives `limit` rows, so a domain with millions of
     * finished submits can no longer OOM the API process.
     */
    fun practiceStandings(
        domainId: String,
        publishedProblemIds: Collection<Int>,
        limit: Int,
    ): List<PracticeStandingRow> {
        if (publishedProblemIds.isEmpty()) return emptyList()
        return jdbc.sql(
            """
            WITH practice AS (
                SELECT uid,
                       COUNT(DISTINCT pid) FILTER (WHERE verdict = 'AC') AS solved,
                       COUNT(*) AS submissions,
                       COUNT(*) FILTER (WHERE verdict = 'AC') AS accepted,
                       MAX(created_at) AS last_activity_at
                FROM submission.records
                WHERE domain_id = :domainId
                  AND purpose = 'submit'
                  AND lifecycle = 'finished'
                  AND pid = ANY(:publishedIds::INT[])
                GROUP BY uid
            )
            SELECT uid, solved, submissions, accepted,
                   round((accepted::numeric * 1000) / submissions) / 10 AS acceptance_rate,
                   last_activity_at,
                   dense_rank() OVER (ORDER BY solved DESC, submissions ASC) AS rank
            FROM practice
            ORDER BY solved DESC, submissions ASC, last_activity_at ASC, uid ASC
            LIMIT :limit
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("publishedIds", publishedProblemIds.toTypedArray())
            .param("limit", limit)
            .query { rs, _ ->
                PracticeStandingRow(
                    rank = rs.getInt("rank"),
                    uid = rs.getLong("uid"),
                    solved = rs.getInt("solved"),
                    submissions = rs.getInt("submissions"),
                    accepted = rs.getInt("accepted"),
                    acceptanceRate = rs.getBigDecimal("acceptance_rate")?.toDouble() ?: 0.0,
                    lastActivityAt = rs.getTimestamp("last_activity_at").toInstant(),
                )
            }
            .list()
    }

    fun countFinishedSubmits(domainId: String, publishedProblemIds: Collection<Int>): Long {
        if (publishedProblemIds.isEmpty()) return 0L
        return jdbc.sql(
            """
            SELECT COUNT(*)
            FROM submission.records
            WHERE domain_id = :domainId
              AND purpose = 'submit'
              AND lifecycle = 'finished'
              AND pid = ANY(:publishedIds::INT[])
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("publishedIds", publishedProblemIds.toTypedArray())
            .query(Long::class.java)
            .single()
    }

    fun bestStarsByProblem(domainId: String, uid: Long): Map<Int, Int> {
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

    fun bestStarsByPillarAndProblem(domainId: String, uid: Long): List<ProblemBestStars> {
        return jdbc.sql(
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
            .query { rs, _ ->
                ProblemBestStars(
                    pillar = rs.getString("pillar"),
                    pid = rs.getInt("pid"),
                    bestStars = rs.getInt("best_stars"),
                )
            }
            .list()
    }

    fun weeklyBestStars(domainId: String, weekStart: Instant, weekEnd: Instant): List<WeeklySubmissionStars> {
        return jdbc.sql(
            """
            SELECT uid, pid, MAX(stars)::INT AS best_stars
            FROM submission.records
            WHERE domain_id = :domainId
              AND purpose = 'submit'
              AND lifecycle = 'finished'
              AND verdict = 'AC'
              AND created_at >= :weekStart
              AND created_at < :weekEnd
              AND stars > 0
            GROUP BY uid, pid
            ORDER BY uid ASC, pid ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("weekStart", Timestamp.from(weekStart))
            .param("weekEnd", Timestamp.from(weekEnd))
            .query { rs, _ ->
                WeeklySubmissionStars(
                    uid = rs.getLong("uid"),
                    pid = rs.getInt("pid"),
                    bestStars = rs.getInt("best_stars"),
                )
            }
            .list()
    }

    fun countUserRecords(domainId: String, uid: Long): Int {
        return jdbc.sql(
            "SELECT COUNT(*) FROM submission.records WHERE domain_id = :domainId AND uid = :uid",
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query(Int::class.java)
            .single()
    }

    internal fun parseJsonObject(json: String?): Map<String, Any?> {
        if (json.isNullOrBlank()) return emptyMap()
        return objectMapper.readValue(json, object : TypeReference<Map<String, Any?>>() {})
    }

    internal fun mapSummary(rs: ResultSet): SubmissionSummaryView {
        val purpose = rs.getString("purpose")
        val runKind = rs.getString("run_kind")
        val lifecycle = rs.getString("lifecycle")
        val rawVerdict = rs.getString("verdict")
        val isCustomRun = purpose == "run" && runKind == "custom"
        val executionStatus = if (isCustomRun && lifecycle == "finished") {
            if (rawVerdict in FAILED_CUSTOM_VERDICTS) "failed" else "completed"
        } else {
            null
        }
        val publicVerdict = if (isCustomRun && rawVerdict == "AC") null else rawVerdict
        return SubmissionSummaryView(
            recordId = rs.getObject("id", UUID::class.java),
            pid = rs.getInt("pid"),
            purpose = purpose,
            pillar = rs.getString("pillar"),
            runtimeId = rs.getString("runtime_id"),
            lifecycle = lifecycle,
            verdict = publicVerdict,
            score = if (isCustomRun) null else rs.getBigDecimal("score"),
            stars = if (isCustomRun) null else rs.getObject("stars")?.let { (it as Number).toInt() },
            generation = rs.getInt("generation"),
            createdAt = rs.getTimestamp("created_at").toInstant(),
            revisionId = rs.getObject("revision_id", UUID::class.java),
            sequence = rs.getInt("sequence"),
            runKind = runKind,
            executionStatus = executionStatus,
            mode = rs.getString("mode"),
        )
    }

    private fun enrichPublicDetail(base: SubmissionSummaryView, pub: Map<String, Any?>): SubmissionSummaryView {
        if (pub.isEmpty()) return base
        val reasonCode = pub["reasonCode"] as? String
        val timeMs = (pub["timeMs"] as? Number)?.toDouble()
        val memoryKiB = (pub["memoryKiB"] as? Number)?.toLong()
        val runOutput = if (base.purpose == "run" && base.runKind == "custom") {
            buildBoundedRunOutput(pub)
        } else {
            null
        }
        return base.copy(
            reasonCode = reasonCode,
            timeMs = timeMs ?: 0.0,
            memoryKiB = memoryKiB ?: 0,
            runOutput = runOutput,
            // A15: the pillar previews already live in `public_result`; surface them as top-level
            // additive fields so history can render them without re-reading the whole result map.
            preview = PublicPreviewProjection.bounded(objectMapper, pub["preview"]),
            systemDesignPreview = PublicPreviewProjection.bounded(objectMapper, pub["systemDesignPreview"]),
            designPatternPreview = PublicPreviewProjection.bounded(objectMapper, pub["designPatternPreview"]),
        )
    }

    private fun buildBoundedRunOutput(pub: Map<String, Any?>): Map<String, Any?>? {
        val out = linkedMapOf<String, Any?>()
        (pub["stdout"] as? String)?.let { out["stdout"] = boundStream(it) }
        (pub["stderr"] as? String)?.let { out["stderr"] = boundStream(it) }
        (pub["result"] as? String)?.let { out["result"] = boundStream(it) }
        (pub["exitCode"] as? Number)?.toInt()?.let { out["exitCode"] = it }
        (pub["timedOut"] as? Boolean)?.let { out["timedOut"] = it }
        return if (out.isEmpty()) null else out
    }

    private fun boundStream(raw: String): Map<String, Any> {
        val bytes = raw.toByteArray(Charsets.UTF_8)
        if (bytes.size <= MAX_PUBLIC_STREAM_BYTES) {
            return mapOf("text" to raw, "truncated" to false, "bytes" to bytes.size)
        }
        val truncatedText = String(bytes, 0, MAX_PUBLIC_STREAM_BYTES, Charsets.UTF_8)
        return mapOf("text" to truncatedText, "truncated" to true, "bytes" to bytes.size)
    }

}
