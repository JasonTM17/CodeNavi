package vn.codenavi.contest.infrastructure.postgres

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.api.ContestClarification
import vn.codenavi.contest.api.ContestRecord
import vn.codenavi.contest.api.ContestRegistration
import vn.codenavi.contest.api.CreateContestCommand
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.postgres.PgErrors
import java.sql.ResultSet
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

open class PostgresContestRepository(
    private val jdbc: JdbcClient,
    // PROF-01: injected canonical mapper (Kotlin/JavaTime modules + ISO timestamps) so JSONB
    // round-trips stay identical to the bean that serializes HTTP responses.
    private val mapper: ObjectMapper,
) : ContestApi {

    override fun createContest(
        domainId: String,
        slug: String,
        title: String,
        startAt: Instant,
        freezeAt: Instant?,
        endAt: Instant,
        now: Instant,
    ): UUID {
        val id = UuidV7.generate(now)
        try {
            jdbc.sql(
                """
                INSERT INTO contest.contests (
                    id, domain_id, slug, title, status, start_at, freeze_at, end_at, rules, created_at, updated_at
                ) VALUES (
                    :id, :domainId, :slug, :title, 'scheduled', :startAt, :freezeAt, :endAt, '{}'::jsonb, :now, :now
                )
                """.trimIndent(),
            )
                .param("id", id)
                .param("domainId", domainId)
                .param("slug", slug)
                .param("title", title)
                .param("startAt", Timestamp.from(startAt))
                .param("freezeAt", freezeAt?.let { Timestamp.from(it) })
                .param("endAt", Timestamp.from(endAt))
                .param("now", Timestamp.from(now))
                .update()
        } catch (ex: Exception) {
            if (PgErrors.isUniqueViolation(ex)) throw ConflictError("SLUG_CONFLICT")
            throw ex
        }
        return id
    }

    override fun createContestWithRules(command: CreateContestCommand): UUID {
        val id = UuidV7.generate(command.now)
        val slug = buildSlug(command.title, id)
        val scoring = if (command.scoring.lowercase() == "oi") "oi" else "acm"
        val rules = mapper.writeValueAsString(
            linkedMapOf(
                "description" to command.description,
                "problemIds" to command.problemIds,
                "penaltyMinutes" to command.penaltyMinutes,
                "createdByUid" to command.createdByUid,
                "scoring" to scoring,
            ),
        )
        try {
            jdbc.sql(
                """
                INSERT INTO contest.contests (
                    id, domain_id, slug, title, status, start_at, freeze_at, end_at, rules, created_at, updated_at
                ) VALUES (
                    :id, :domainId, :slug, :title, 'scheduled', :startAt, :freezeAt, :endAt, :rules::jsonb, :now, :now
                )
                """.trimIndent(),
            )
                .param("id", id)
                .param("domainId", command.domainId)
                .param("slug", slug)
                .param("title", command.title)
                .param("startAt", Timestamp.from(command.startAt))
                .param("freezeAt", command.freezeAt?.let { Timestamp.from(it) })
                .param("endAt", Timestamp.from(command.endAt))
                .param("rules", rules)
                .param("now", Timestamp.from(command.now))
                .update()
        } catch (ex: Exception) {
            if (PgErrors.isUniqueViolation(ex)) throw ConflictError("SLUG_CONFLICT")
            throw ex
        }
        return id
    }

    override fun register(domainId: String, contestId: UUID, uid: Long, now: Instant): Boolean {
        val inserted = jdbc.sql(
            """
            INSERT INTO contest.registrations (domain_id, contest_id, uid, joined_at)
            VALUES (:domainId, :contestId, :uid, :now)
            ON CONFLICT (domain_id, contest_id, uid) DO NOTHING
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("uid", uid)
            .param("now", Timestamp.from(now))
            .update()
        return inserted == 1
    }

    override fun listContests(domainId: String): List<ContestRecord> {
        return jdbc.sql(
            """
            SELECT id, domain_id, slug, title, status, start_at, freeze_at, end_at, rules, created_at, updated_at
            FROM contest.contests
            WHERE domain_id = :domainId AND status NOT IN ('draft', 'archived')
            ORDER BY start_at DESC, id DESC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .query { rs, _ -> mapContest(rs) }
            .list()
    }

    override fun hasActiveContestCoveringProblem(domainId: String, problemId: Int, now: Instant): Boolean {
        // A23: one time-windowed lookup instead of materialising every contest in the domain. The
        // window predicate uses the existing (domain_id, status, start_at DESC) index; at most a
        // handful of contests overlap any instant, so the scan is naturally bounded.
        return jdbc.sql(
            """
            SELECT EXISTS (
                SELECT 1 FROM contest.contests
                WHERE domain_id = :domainId
                  AND status <> 'archived'
                  AND start_at <= :now
                  AND end_at > :now
                  AND (rules -> 'problemIds' @> jsonb_build_array(:problemId::int))
            )
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("problemId", problemId)
            .param("now", Timestamp.from(now))
            .query(Boolean::class.java)
            .single()
    }

    override fun hasActiveContestRegistration(domainId: String, uid: Long, now: Instant): Boolean {
        return jdbc.sql(
            """
            SELECT EXISTS (
                SELECT 1
                FROM contest.registrations r
                JOIN contest.contests c
                  ON c.domain_id = r.domain_id AND c.id = r.contest_id
                WHERE r.domain_id = :domainId
                  AND r.uid = :uid
                  AND c.status <> 'archived'
                  AND c.start_at <= :now
                  AND c.end_at > :now
            )
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("now", Timestamp.from(now))
            .query(Boolean::class.java)
            .single()
    }

    override fun listContestsPage(domainId: String, offset: Int, limit: Int): List<ContestRecord> {
        return jdbc.sql(
            """
            SELECT id, domain_id, slug, title, status, start_at, freeze_at, end_at, rules, created_at, updated_at
            FROM contest.contests
            WHERE domain_id = :domainId AND status NOT IN ('draft', 'archived')
            ORDER BY start_at DESC, id DESC
            OFFSET :offset LIMIT :limit
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("offset", offset.coerceAtLeast(0))
            .param("limit", limit.coerceIn(1, 100))
            .query { rs, _ -> mapContest(rs) }
            .list()
    }

    override fun countContests(domainId: String): Int {
        return jdbc.sql(
            """
            SELECT COUNT(*) FROM contest.contests
            WHERE domain_id = :domainId AND status NOT IN ('draft', 'archived')
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .query(Int::class.java)
            .single()
    }

    override fun findContest(domainId: String, contestId: UUID): ContestRecord? {
        return jdbc.sql(
            """
            SELECT id, domain_id, slug, title, status, start_at, freeze_at, end_at, rules, created_at, updated_at
            FROM contest.contests
            WHERE domain_id = :domainId AND id = :contestId
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .query { rs, _ -> mapContest(rs) }
            .optional()
            .orElse(null)
    }

    override fun findRegistration(domainId: String, contestId: UUID, uid: Long): Instant? {
        return jdbc.sql(
            """
            SELECT joined_at FROM contest.registrations
            WHERE domain_id = :domainId AND contest_id = :contestId AND uid = :uid
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("uid", uid)
            .query { rs, _ -> rs.getTimestamp("joined_at").toInstant() }
            .optional()
            .orElse(null)
    }

    override fun countRegistrations(domainId: String, contestId: UUID): Int {
        return jdbc.sql(
            "SELECT COUNT(*) FROM contest.registrations WHERE domain_id = :domainId AND contest_id = :contestId",
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .query(Int::class.java)
            .single()
    }

    override fun countRegistrationsByContestIds(domainId: String, contestIds: List<UUID>): Map<UUID, Int> {
        if (contestIds.isEmpty()) return emptyMap()
        val out = linkedMapOf<UUID, Int>()
        jdbc.sql(
            """
            SELECT contest_id, COUNT(*)::INT AS cnt
            FROM contest.registrations
            WHERE domain_id = :domainId
              AND contest_id = ANY(:contestIds::UUID[])
            GROUP BY contest_id
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestIds", contestIds.toTypedArray())
            .query { rs, _ -> rs.getObject("contest_id", UUID::class.java) to rs.getInt("cnt") }
            .list()
            .forEach { (id, cnt) -> out[id] = cnt }
        return out
    }

    override fun listRegisteredContestIds(domainId: String, uid: Long): Set<UUID> {
        return jdbc.sql(
            "SELECT contest_id FROM contest.registrations WHERE domain_id = :domainId AND uid = :uid",
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query(UUID::class.java)
            .list()
            .toSet()
    }

    override fun listRegistrations(domainId: String, contestId: UUID): List<ContestRegistration> {
        return jdbc.sql(
            """
            SELECT uid, joined_at
            FROM contest.registrations
            WHERE domain_id = :domainId AND contest_id = :contestId
            ORDER BY joined_at ASC, uid ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .query { rs, _ ->
                ContestRegistration(
                    uid = rs.getLong("uid"),
                    joinedAt = rs.getTimestamp("joined_at").toInstant(),
                )
            }
            .list()
    }

    override fun archiveContest(domainId: String, contestId: UUID, now: Instant): Boolean {
        val updated = jdbc.sql(
            """
            UPDATE contest.contests
            SET status = 'archived', updated_at = :now
            WHERE domain_id = :domainId AND id = :contestId AND status <> 'archived'
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("now", Timestamp.from(now))
            .update()
        return updated == 1
    }

    override fun listClarifications(domainId: String, contestId: UUID): List<ContestClarification> {
        return jdbc.sql(
            """
            SELECT id, domain_id, contest_id, uid, visibility, question, answer, answered_by_uid, created_at, answered_at
            FROM contest.clarifications
            WHERE domain_id = :domainId AND contest_id = :contestId
            ORDER BY created_at ASC, id ASC
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .query { rs, _ -> mapClarification(rs) }
            .list()
    }

    override fun findClarification(domainId: String, contestId: UUID, clarificationId: UUID): ContestClarification? {
        return jdbc.sql(
            """
            SELECT id, domain_id, contest_id, uid, visibility, question, answer, answered_by_uid, created_at, answered_at
            FROM contest.clarifications
            WHERE domain_id = :domainId AND contest_id = :contestId AND id = :clarificationId
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("clarificationId", clarificationId)
            .query { rs, _ -> mapClarification(rs) }
            .optional()
            .orElse(null)
    }

    override fun createClarification(
        domainId: String,
        contestId: UUID,
        uid: Long,
        visibility: String,
        question: String,
        now: Instant,
    ): ContestClarification {
        val id = UuidV7.generate(now)
        jdbc.sql(
            """
            INSERT INTO contest.clarifications (
                id, domain_id, contest_id, uid, visibility, question, created_at
            ) VALUES (
                :id, :domainId, :contestId, :uid, :visibility, :question, :now
            )
            """.trimIndent(),
        )
            .param("id", id)
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("uid", uid)
            .param("visibility", visibility)
            .param("question", question)
            .param("now", Timestamp.from(now))
            .update()
        return ContestClarification(
            id = id,
            domainId = domainId,
            contestId = contestId,
            uid = uid,
            visibility = visibility,
            question = question,
            answer = null,
            createdAt = now,
            answeredAt = null,
        )
    }

    override fun answerClarification(
        domainId: String,
        contestId: UUID,
        clarificationId: UUID,
        answer: String,
        now: Instant,
    ): ContestClarification? = answerClarification(domainId, contestId, clarificationId, answer, now, null)

    override fun answerClarification(
        domainId: String,
        contestId: UUID,
        clarificationId: UUID,
        answer: String,
        now: Instant,
        answeredByUid: Long?,
    ): ContestClarification? {
        val updated = jdbc.sql(
            """
            UPDATE contest.clarifications
            SET answer = :answer, answered_at = :now, answered_by_uid = :answeredByUid
            WHERE domain_id = :domainId AND contest_id = :contestId AND id = :clarificationId AND answer IS NULL
            """.trimIndent(),
        )
            .param("answer", answer)
            .param("now", Timestamp.from(now))
            .param("answeredByUid", answeredByUid)
            .param("domainId", domainId)
            .param("contestId", contestId)
            .param("clarificationId", clarificationId)
            .update()
        if (updated == 0) return null
        return findClarification(domainId, contestId, clarificationId)
    }

    private fun mapContest(rs: ResultSet): ContestRecord {
        val rules = parseRules(rs.getString("rules"))
        return ContestRecord(
            id = rs.getObject("id", UUID::class.java),
            domainId = rs.getString("domain_id"),
            slug = rs.getString("slug"),
            title = rs.getString("title"),
            status = rs.getString("status"),
            startAt = rs.getTimestamp("start_at").toInstant(),
            freezeAt = rs.getTimestamp("freeze_at")?.toInstant(),
            endAt = rs.getTimestamp("end_at").toInstant(),
            description = rules.path("description").asText(""),
            problemIds = rules.path("problemIds").takeIf { it.isArray }?.map { it.asInt() } ?: emptyList(),
            penaltyMinutes = rules.path("penaltyMinutes").takeIf { it.isNumber }?.asInt() ?: 20,
            createdByUid = rules.path("createdByUid").takeIf { it.isNumber }?.asLong(),
            createdAt = rs.getTimestamp("created_at").toInstant(),
            updatedAt = rs.getTimestamp("updated_at").toInstant(),
            scoring = rules.path("scoring").asText("acm").lowercase().let { if (it == "oi") "oi" else "acm" },
        )
    }

    private fun parseRules(raw: String?): JsonNode {
        if (raw.isNullOrBlank()) return mapper.createObjectNode()
        return try {
            mapper.readTree(raw)
        } catch (_: Exception) {
            mapper.createObjectNode()
        }
    }

    private fun mapClarification(rs: ResultSet): ContestClarification = ContestClarification(
        id = rs.getObject("id", UUID::class.java),
        domainId = rs.getString("domain_id"),
        contestId = rs.getObject("contest_id", UUID::class.java),
        uid = rs.getLong("uid"),
        visibility = rs.getString("visibility"),
        question = rs.getString("question"),
        answer = rs.getString("answer"),
        createdAt = rs.getTimestamp("created_at").toInstant(),
        answeredAt = rs.getTimestamp("answered_at")?.toInstant(),
        // A13: nullable column (V0022); null means legacy rows answered before attribution existed.
        answeredByUid = rs.getObject("answered_by_uid")?.let { (it as Number).toLong() },
    )

    private fun buildSlug(title: String, id: UUID): String {
        val base = title.lowercase()
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
            .take(48)
            .ifBlank { "contest" }
        return "$base-${id.toString().take(8)}"
    }
}
