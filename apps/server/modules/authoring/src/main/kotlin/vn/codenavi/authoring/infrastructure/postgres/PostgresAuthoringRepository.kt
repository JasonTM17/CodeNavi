package vn.codenavi.authoring.infrastructure.postgres

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.dao.CannotAcquireLockException
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.authoring.api.PublicationResult
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.postgres.PgErrors
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

open class PostgresAuthoringRepository(
    private val jdbc: JdbcClient,
    private val auditPort: AuditPort,
    private val objectMapper: ObjectMapper,
) : AuthoringApi {

    override fun createRevision(
        domainId: String,
        problemId: Int,
        authorUid: Long,
        contentDigest: String,
        manifest: Map<String, Any?>,
        status: String,
        now: Instant,
    ): UUID {
        val id = UuidV7.generate(now)
        val manifestJson = objectMapper.writeValueAsString(manifest)
        jdbc.sql(
            """
            INSERT INTO authoring.revisions (
                id, domain_id, problem_id, status, schema_version, content_digest, author_uid, manifest, created_at
            ) VALUES (
                :id, :domainId, :problemId, :status, 1, :digest, :authorUid, :manifest::jsonb, :now
            )
            """.trimIndent(),
        )
            .param("id", id)
            .param("domainId", domainId)
            .param("problemId", problemId)
            .param("status", status)
            .param("digest", contentDigest)
            .param("authorUid", authorUid)
            .param("manifest", manifestJson)
            .param("now", Timestamp.from(now))
            .update()
        return id
    }

    @Transactional
    override fun publishRevision(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        expectedEpoch: Long?,
        actorUid: Long,
        actorRole: String,
        requestId: String?,
        reason: String,
        now: Instant,
    ): PublicationResult {
        val existingEpoch = try {
            jdbc.sql(
                """
                SELECT control_epoch FROM authoring.publications
                WHERE domain_id = :domainId AND problem_id = :problemId
                FOR UPDATE NOWAIT
                """.trimIndent(),
            )
                .param("domainId", domainId)
                .param("problemId", problemId)
                .query(Long::class.java)
                .optional()
                .orElse(null)
        } catch (ex: CannotAcquireLockException) {
            throw ConflictError("PUBLICATION_BUSY")
        } catch (ex: Exception) {
            if (PgErrors.isLockNotAvailable(ex)) throw ConflictError("PUBLICATION_BUSY")
            throw ex
        }

        val newEpoch = if (existingEpoch == null) {
            jdbc.sql(
                """
                INSERT INTO authoring.publications (
                    domain_id, problem_id, active_revision_id, control_epoch, published_by_uid, published_at, updated_at
                ) VALUES (
                    :domainId, :problemId, :revId, 1, :actorUid, :now, :now
                )
                """.trimIndent(),
            )
                .param("domainId", domainId)
                .param("problemId", problemId)
                .param("revId", revisionId)
                .param("actorUid", actorUid)
                .param("now", Timestamp.from(now))
                .update()
            1L
        } else {
            if (expectedEpoch != null && expectedEpoch != existingEpoch) {
                throw ConflictError("PUBLICATION_EPOCH_CONFLICT")
            }
            val next = existingEpoch + 1L
            jdbc.sql(
                """
                UPDATE authoring.publications
                SET active_revision_id = :revId,
                    control_epoch = :nextEpoch,
                    published_by_uid = :actorUid,
                    published_at = :now,
                    updated_at = :now
                WHERE domain_id = :domainId AND problem_id = :problemId
                """.trimIndent(),
            )
                .param("revId", revisionId)
                .param("nextEpoch", next)
                .param("actorUid", actorUid)
                .param("now", Timestamp.from(now))
                .param("domainId", domainId)
                .param("problemId", problemId)
                .update()
            next
        }

        jdbc.sql("UPDATE authoring.revisions SET status = 'published', validated_at = COALESCE(validated_at, :now) WHERE id = :revId")
            .param("revId", revisionId)
            .param("now", Timestamp.from(now))
            .update()

        auditPort.append(
            AuditEntryCommand(
                domainId = domainId,
                actorUid = actorUid,
                actorRole = actorRole,
                action = "problem.publish",
                targetType = "problem",
                targetId = problemId.toString(),
                requestId = requestId,
                reason = reason,
                metadata = mapOf("revisionId" to revisionId.toString(), "epoch" to newEpoch),
            ),
            now,
        )
        return PublicationResult(domainId, problemId, revisionId, newEpoch)
    }
}
