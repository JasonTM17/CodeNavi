package vn.codenavi.learning.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.learning.api.DraftSyncResult
import vn.codenavi.learning.api.LearningApi
import vn.codenavi.learning.api.PreferenceSnapshot
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

/**
 * Single-schema PostgreSQL 17 adapter for `learning.drafts` and `learning.preferences`.
 * First-insert races use `INSERT ... ON CONFLICT DO NOTHING` followed by `SELECT ... FOR UPDATE`
 * so concurrent initial writes resolve cleanly as conflicts instead of `DuplicateKeyException`.
 */
open class PostgresLearningRepository(
    private val jdbc: JdbcClient,
) : LearningApi {

    @Transactional
    override fun syncDraft(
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

        if (baseVersion == 0L) {
            val inserted = jdbc.sql(
                """
                INSERT INTO learning.drafts (domain_id, uid, problem_id, language, revision_id, content, version, updated_at)
                VALUES (:domainId, :uid, :problemId, :language, :revisionId, :content, 1, :now)
                ON CONFLICT (domain_id, uid, problem_id, language, revision_id) DO NOTHING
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
            if (inserted == 1) {
                return DraftSyncResult.Saved(1L, content)
            }
        }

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
            return DraftSyncResult.Conflict(0L, "", content, deleted = false)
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
    override fun deleteDraft(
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
    override fun savePreferences(
        domainId: String,
        uid: Long,
        settingsJson: String,
        baseVersion: Long,
        now: Instant,
    ): Long? {
        if (baseVersion == 0L) {
            val inserted = jdbc.sql(
                """
                INSERT INTO learning.preferences (domain_id, uid, settings, version, updated_at)
                VALUES (:domainId, :uid, :settings::jsonb, 1, :now)
                ON CONFLICT (domain_id, uid) DO NOTHING
                """.trimIndent(),
            )
                .param("domainId", domainId)
                .param("uid", uid)
                .param("settings", settingsJson)
                .param("now", Timestamp.from(now))
                .update()
            if (inserted == 1) {
                return 1L
            }
        }

        val currentVersion = jdbc.sql(
            "SELECT version FROM learning.preferences WHERE domain_id = :domainId AND uid = :uid FOR UPDATE",
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query(Long::class.java)
            .optional()
            .orElse(null)

        if (currentVersion == null || currentVersion != baseVersion) return null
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

    override fun getPreferences(domainId: String, uid: Long): PreferenceSnapshot? {
        return jdbc.sql(
            "SELECT version, settings::text AS settings FROM learning.preferences WHERE domain_id = :domainId AND uid = :uid",
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query { rs, _ -> PreferenceSnapshot(rs.getLong("version"), rs.getString("settings")) }
            .optional()
            .orElse(null)
    }
}
