package vn.codenavi.submission.infrastructure.postgres

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.submission.api.ContestSubmissionRecord
import vn.codenavi.submission.api.FinalizedRecordResult
import vn.codenavi.submission.api.PracticeSubmissionRecord
import vn.codenavi.submission.api.ProblemBestStars
import vn.codenavi.submission.api.RejudgeSourceInput
import vn.codenavi.submission.api.SubmissionJudgeInput
import vn.codenavi.submission.api.SubmissionSummaryView
import vn.codenavi.submission.api.WeeklySubmissionStars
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
        private val EMAIL_RANDOM = java.security.SecureRandom()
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

    fun listHistory(domainId: String, uid: Long, limit: Int): List<SubmissionSummaryView> {
        val safeLimit = limit.coerceIn(1, 100)
        return jdbc.sql(
            """
            SELECT id, pid, purpose, pillar, runtime_id, lifecycle, verdict, score, stars, generation, created_at, revision_id
            FROM submission.records
            WHERE domain_id = :domainId AND uid = :uid
            ORDER BY created_at DESC, id DESC
            LIMIT :limit
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("limit", safeLimit)
            .query { rs, _ ->
                SubmissionSummaryView(
                    recordId = rs.getObject("id", UUID::class.java),
                    pid = rs.getInt("pid"),
                    purpose = rs.getString("purpose"),
                    pillar = rs.getString("pillar"),
                    runtimeId = rs.getString("runtime_id"),
                    lifecycle = rs.getString("lifecycle"),
                    verdict = rs.getString("verdict"),
                    score = rs.getBigDecimal("score"),
                    stars = rs.getObject("stars")?.let { (it as Number).toInt() },
                    generation = rs.getInt("generation"),
                    createdAt = rs.getTimestamp("created_at").toInstant(),
                    revisionId = rs.getObject("revision_id", UUID::class.java),
                )
            }
            .list()
    }

    fun findPublicSummary(domainId: String, uid: Long, recordId: UUID): SubmissionSummaryView? {
        return jdbc.sql(
            """
            SELECT id, pid, purpose, pillar, runtime_id, lifecycle, verdict, score, stars, generation, created_at, revision_id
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

    fun findSummaryById(domainId: String, recordId: UUID): SubmissionSummaryView? {
        return jdbc.sql(
            """
            SELECT id, pid, purpose, pillar, runtime_id, lifecycle, verdict, score, stars, generation, created_at, revision_id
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
              AND h.lifecycle = 'finished'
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
        return SubmissionSummaryView(
            recordId = rs.getObject("id", UUID::class.java),
            pid = rs.getInt("pid"),
            purpose = rs.getString("purpose"),
            pillar = rs.getString("pillar"),
            runtimeId = rs.getString("runtime_id"),
            lifecycle = rs.getString("lifecycle"),
            verdict = rs.getString("verdict"),
            score = rs.getBigDecimal("score"),
            stars = rs.getObject("stars")?.let { (it as Number).toInt() },
            generation = rs.getInt("generation"),
            createdAt = rs.getTimestamp("created_at").toInstant(),
            revisionId = rs.getObject("revision_id", UUID::class.java),
        )
    }

}
