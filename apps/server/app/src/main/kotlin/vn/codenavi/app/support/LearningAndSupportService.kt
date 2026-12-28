package vn.codenavi.app.support

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.UuidV7
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

sealed interface DraftSyncResult {
    data class Saved(val version: Long, val content: String) : DraftSyncResult
    data class Conflict(
        val serverVersion: Long,
        val serverContent: String,
        val clientCandidateContent: String,
        val deleted: Boolean,
    ) : DraftSyncResult
}

data class SupportTicketView(
    val id: UUID,
    val domainId: String,
    val uid: Long,
    val category: String,
    val status: String,
    val problemId: Int?,
    val summary: String,
    val createdAt: Instant,
)

/**
 * Wires Flyway V0010 (learning.drafts, support.tickets) for Phase 42 (TC-42).
 * Optimistic concurrency preserves both drafts on conflict (never auto-merges code)
 * and prevents stale offline edits from resurrecting deleted drafts.
 */
@Service
open class LearningAndSupportService(
    private val jdbc: JdbcClient,
) {
    @Transactional
    open fun syncDraft(
        domainId: String,
        uid: Long,
        problemId: Int,
        language: String,
        revisionId: UUID,
        baseVersion: Long,
        content: String,
        now: Instant,
    ): DraftSyncResult {
        data class CurrentRow(val version: Long, val content: String, val deleted: Boolean)

        val current = jdbc.sql(
            """
            SELECT version, content, (deleted_at IS NOT NULL) AS deleted
            FROM learning.drafts
            WHERE domain_id = :domainId AND uid = :uid AND problem_id = :problemId
              AND language = :language AND revision_id = :revisionId
            FOR UPDATE
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("problemId", problemId)
            .param("language", language)
            .param("revisionId", revisionId)
            .query { rs, _ -> CurrentRow(rs.getLong("version"), rs.getString("content"), rs.getBoolean("deleted")) }
            .optional()
            .orElse(null)

        if (current == null) {
            if (baseVersion != 0L) {
                return DraftSyncResult.Conflict(0L, "", content, deleted = false)
            }
            jdbc.sql(
                """
                INSERT INTO learning.drafts (domain_id, uid, problem_id, language, revision_id, content, version, updated_at)
                VALUES (:domainId, :uid, :problemId, :language, :revisionId, :content, 1, :now)
                """.trimIndent(),
            )
                .param("domainId", domainId)
                .param("uid", uid)
                .param("problemId", problemId)
                .param("language", language)
                .param("revisionId", revisionId)
                .param("content", content)
                .param("now", Timestamp.from(now))
                .update()
            return DraftSyncResult.Saved(1L, content)
        }

        // Deleted draft can NEVER be resurrected by an older offline edit.
        if (current.deleted) {
            return DraftSyncResult.Conflict(current.version, "", content, deleted = true)
        }
        if (current.version != baseVersion) {
            return DraftSyncResult.Conflict(current.version, current.content, content, deleted = false)
        }

        val nextVersion = current.version + 1
        jdbc.sql(
            """
            UPDATE learning.drafts
            SET content = :content, version = :nextVersion, updated_at = :now
            WHERE domain_id = :domainId AND uid = :uid AND problem_id = :problemId
              AND language = :language AND revision_id = :revisionId
            """.trimIndent(),
        )
            .param("content", content)
            .param("nextVersion", nextVersion)
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("uid", uid)
            .param("problemId", problemId)
            .param("language", language)
            .param("revisionId", revisionId)
            .update()
        return DraftSyncResult.Saved(nextVersion, content)
    }

    @Transactional
    open fun deleteDraft(
        domainId: String,
        uid: Long,
        problemId: Int,
        language: String,
        revisionId: UUID,
        baseVersion: Long,
        now: Instant,
    ): Boolean {
        val updated = jdbc.sql(
            """
            UPDATE learning.drafts
            SET content = '',
                version = version + 1,
                deleted_at = :now,
                deleted_version = version + 1,
                updated_at = :now
            WHERE domain_id = :domainId AND uid = :uid AND problem_id = :problemId
              AND language = :language AND revision_id = :revisionId
              AND deleted_at IS NULL
              AND version = :baseVersion
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("uid", uid)
            .param("problemId", problemId)
            .param("language", language)
            .param("revisionId", revisionId)
            .param("baseVersion", baseVersion)
            .update()
        return updated == 1
    }

    @Transactional
    open fun savePreferences(
        domainId: String,
        uid: Long,
        settingsJson: String,
        baseVersion: Long,
        now: Instant,
    ): Long? {
        val currentVersion = jdbc.sql(
            "SELECT version FROM learning.preferences WHERE domain_id = :domainId AND uid = :uid FOR UPDATE",
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query(Long::class.java)
            .optional()
            .orElse(null)

        if (currentVersion == null) {
            if (baseVersion != 0L) return null
            jdbc.sql(
                """
                INSERT INTO learning.preferences (domain_id, uid, settings, version, updated_at)
                VALUES (:domainId, :uid, :settings::jsonb, 1, :now)
                """.trimIndent(),
            )
                .param("domainId", domainId)
                .param("uid", uid)
                .param("settings", settingsJson)
                .param("now", Timestamp.from(now))
                .update()
            return 1L
        }
        if (currentVersion != baseVersion) return null
        val next = currentVersion + 1
        jdbc.sql(
            """
            UPDATE learning.preferences
            SET settings = :settings::jsonb, version = :next, updated_at = :now
            WHERE domain_id = :domainId AND uid = :uid
            """.trimIndent(),
        )
            .param("settings", settingsJson)
            .param("next", next)
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("uid", uid)
            .update()
        return next
    }

    open fun getPreferences(domainId: String, uid: Long): Pair<Long, String>? {
        return jdbc.sql(
            "SELECT version, settings::text AS settings FROM learning.preferences WHERE domain_id = :domainId AND uid = :uid",
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query { rs, _ -> rs.getLong("version") to rs.getString("settings") }
            .optional()
            .orElse(null)
    }

    @Transactional
    open fun createTicket(
        domainId: String,
        uid: Long,
        idempotencyKey: String,
        category: String,
        problemId: Int?,
        recordId: UUID?,
        summary: String,
        now: Instant,
    ): SupportTicketView {
        val id = UuidV7.generate(now)
        val inserted = jdbc.sql(
            """
            INSERT INTO support.tickets (
                id, domain_id, uid, idempotency_key, category, status, problem_id, record_id, summary, created_at, updated_at
            ) VALUES (
                :id, :domainId, :uid, :key, :category, 'open', :problemId, :recordId, :summary, :now, :now
            )
            ON CONFLICT (domain_id, uid, idempotency_key) DO NOTHING
            """.trimIndent(),
        )
            .param("id", id)
            .param("domainId", domainId)
            .param("uid", uid)
            .param("key", idempotencyKey)
            .param("category", category)
            .param("problemId", problemId)
            .param("recordId", recordId)
            .param("summary", summary.take(500))
            .param("now", Timestamp.from(now))
            .update()

        if (inserted == 1) {
            return SupportTicketView(id, domainId, uid, category, "open", problemId, summary.take(500), now)
        }
        return jdbc.sql(
            """
            SELECT id, domain_id, uid, category, status, problem_id, summary, created_at
            FROM support.tickets
            WHERE domain_id = :domainId AND uid = :uid AND idempotency_key = :key
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .param("key", idempotencyKey)
            .query { rs, _ ->
                SupportTicketView(
                    rs.getObject("id", UUID::class.java),
                    rs.getString("domain_id"),
                    rs.getLong("uid"),
                    rs.getString("category"),
                    rs.getString("status"),
                    rs.getObject("problem_id")?.let { (it as Number).toInt() },
                    rs.getString("summary"),
                    rs.getTimestamp("created_at").toInstant(),
                )
            }
            .single()
    }

    open fun getTicket(domainId: String, ticketId: UUID, viewerUid: Long, isStaff: Boolean): SupportTicketView {
        val row = jdbc.sql(
            """
            SELECT id, domain_id, uid, category, status, problem_id, summary, created_at
            FROM support.tickets
            WHERE domain_id = :domainId AND id = :id
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("id", ticketId)
            .query { rs, _ ->
                SupportTicketView(
                    rs.getObject("id", UUID::class.java),
                    rs.getString("domain_id"),
                    rs.getLong("uid"),
                    rs.getString("category"),
                    rs.getString("status"),
                    rs.getObject("problem_id")?.let { (it as Number).toInt() },
                    rs.getString("summary"),
                    rs.getTimestamp("created_at").toInstant(),
                )
            }
            .optional()
            .orElse(null) ?: throw NotFoundError("TICKET_NOT_FOUND")
        if (!isStaff && row.uid != viewerUid) throw NotFoundError("TICKET_NOT_FOUND")
        return row
    }
}
