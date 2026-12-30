package vn.codenavi.authoring.infrastructure.postgres

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.context.ApplicationEventPublisher
import org.springframework.dao.CannotAcquireLockException
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.authoring.api.CreatedRevision
import vn.codenavi.authoring.api.PublicationChangedEvent
import vn.codenavi.authoring.api.PublicationResult
import vn.codenavi.authoring.api.PublicationState
import vn.codenavi.authoring.api.RevisionActionResult
import vn.codenavi.authoring.api.RevisionRecord
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.platform.domain.CanonicalJson
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.UuidV7
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.platform.postgres.AdvisoryLocks
import vn.codenavi.platform.postgres.PgErrors
import java.sql.ResultSet
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

open class PostgresAuthoringRepository(
    private val jdbc: JdbcClient,
    private val auditPort: AuditPort,
    private val objectMapper: ObjectMapper,
    private val problemReadPort: ProblemReadPort? = null,
    private val eventPublisher: ApplicationEventPublisher? = null,
) : AuthoringApi {

    private val lifecycle =
        PostgresAuthoringLifecycleSupport(jdbc, auditPort, objectMapper, problemReadPort, eventPublisher, this)

    override fun createRevision(
        domainId: String,
        problemId: Int,
        authorUid: Long,
        contentDigest: String,
        manifest: Map<String, Any?>,
        status: String,
        now: Instant,
    ): UUID = insertRevision(domainId, problemId, authorUid, contentDigest, manifest, status, now)

    @Transactional
    override fun createProblemDraft(
        domainId: String,
        authorUid: Long,
        actorRole: String,
        contentDigest: String,
        manifest: Map<String, Any?>,
        requestId: String?,
        now: Instant,
    ): CreatedRevision {
        // Serialize problem-id allocation per domain; transaction-scoped advisory lock is PgBouncer-safe.
        AdvisoryLocks.lockInTransaction(jdbc, "authoring:problem-id:$domainId")
        val problemId = jdbc.sql(
            "SELECT COALESCE(MAX(problem_id), 0) + 1 FROM authoring.revisions WHERE domain_id = :domainId",
        )
            .param("domainId", domainId)
            .query(Int::class.java)
            .single()
        val revisionId = insertRevision(domainId, problemId, authorUid, contentDigest, manifest, DRAFT_STATUS, now)
        lifecycle.appendAudit(
            domainId = domainId,
            actorUid = authorUid,
            actorRole = actorRole,
            action = "revision.create",
            targetType = "revision",
            targetId = revisionId.toString(),
            requestId = requestId,
            reason = null,
            metadata = mapOf("problemId" to problemId),
            now = now,
        )
        return CreatedRevision(problemId = problemId, revisionId = revisionId, digest = contentDigest, status = DRAFT_STATUS)
    }

    @Transactional
    override fun createDraftRevision(
        domainId: String,
        problemId: Int,
        authorUid: Long,
        actorRole: String,
        contentDigest: String,
        manifest: Map<String, Any?>,
        requestId: String?,
        now: Instant,
    ): CreatedRevision {
        if (problemOwnerUid(domainId, problemId) == null) throw NotFoundError("PROBLEM_NOT_FOUND")
        val revisionId = insertRevision(domainId, problemId, authorUid, contentDigest, manifest, DRAFT_STATUS, now)
        lifecycle.appendAudit(
            domainId = domainId,
            actorUid = authorUid,
            actorRole = actorRole,
            action = "revision.create",
            targetType = "revision",
            targetId = revisionId.toString(),
            requestId = requestId,
            reason = null,
            metadata = mapOf("problemId" to problemId),
            now = now,
        )
        return CreatedRevision(problemId = problemId, revisionId = revisionId, digest = contentDigest, status = DRAFT_STATUS)
    }

    private fun insertRevision(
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

    override fun findRevision(domainId: String, problemId: Int, revisionId: UUID): RevisionRecord? {
        return jdbc.sql(
            """
            SELECT id, domain_id, problem_id, status, schema_version, content_digest, author_uid,
                   manifest, created_at, validated_at
            FROM authoring.revisions
            WHERE domain_id = :domainId AND problem_id = :problemId AND id = :revisionId
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("problemId", problemId)
            .param("revisionId", revisionId)
            .query { rs, _ -> lifecycle.mapRevision(rs) }
            .optional()
            .orElse(null)
    }

    override fun findRevisionIdByDigest(domainId: String, problemId: Int, contentDigest: String): UUID? {
        return jdbc.sql(
            """
            SELECT id FROM authoring.revisions
            WHERE domain_id = :domainId AND problem_id = :problemId AND content_digest = :digest
            LIMIT 1
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("problemId", problemId)
            .param("digest", contentDigest)
            .query(UUID::class.java)
            .optional()
            .orElse(null)
    }

    override fun listRevisions(
        domainId: String,
        problemId: Int,
        limit: Int,
        beforeCreatedAt: Instant?,
        beforeId: UUID?,
    ): List<RevisionRecord> {
        val safeLimit = limit.coerceIn(1, 101)
        val sql = buildString {
            append(
                """
                SELECT id, domain_id, problem_id, status, schema_version, content_digest, author_uid,
                       manifest, created_at, validated_at
                FROM authoring.revisions
                WHERE domain_id = :domainId AND problem_id = :problemId
                """.trimIndent(),
            )
            if (beforeCreatedAt != null && beforeId != null) {
                append(" AND (created_at, id) < (:beforeCreatedAt, :beforeId)")
            }
            append(" ORDER BY created_at DESC, id DESC LIMIT :limit")
        }
        var spec = jdbc.sql(sql)
            .param("domainId", domainId)
            .param("problemId", problemId)
            .param("limit", safeLimit)
        if (beforeCreatedAt != null && beforeId != null) {
            spec = spec
                .param("beforeCreatedAt", Timestamp.from(beforeCreatedAt))
                .param("beforeId", beforeId)
        }
        return spec.query { rs, _ -> lifecycle.mapRevision(rs) }.list()
    }

    override fun findPublication(domainId: String, problemId: Int): PublicationState? {
        return jdbc.sql(
            """
            SELECT active_revision_id, control_epoch, published_by_uid, published_at, updated_at
            FROM authoring.publications
            WHERE domain_id = :domainId AND problem_id = :problemId
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("problemId", problemId)
            .query { rs, _ -> lifecycle.mapPublication(rs) }
            .optional()
            .orElse(null)
    }

    override fun problemOwnerUid(domainId: String, problemId: Int): Long? {
        return jdbc.sql(
            """
            SELECT author_uid FROM authoring.revisions
            WHERE domain_id = :domainId AND problem_id = :problemId
            ORDER BY created_at ASC, id ASC
            LIMIT 1
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("problemId", problemId)
            .query(Long::class.java)
            .optional()
            .orElse(null)
    }

    @Transactional
    override fun validateRevision(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        actorUid: Long,
        actorRole: String,
        requestId: String?,
        reason: String?,
        now: Instant,
    ): RevisionActionResult = lifecycle.validateRevision(domainId, problemId, revisionId, actorUid, actorRole, requestId, reason, now)

    @Transactional
    override fun reviewRevision(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        decision: String,
        actorUid: Long,
        actorRole: String,
        requestId: String?,
        reason: String?,
        now: Instant,
    ): RevisionActionResult = lifecycle.reviewRevision(domainId, problemId, revisionId, decision, actorUid, actorRole, requestId, reason, now)

    @Transactional
    override fun archiveRevision(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        expectedEpoch: Long?,
        actorUid: Long,
        actorRole: String,
        requestId: String?,
        reason: String?,
        now: Instant,
    ): RevisionActionResult = lifecycle.archiveRevision(domainId, problemId, revisionId, expectedEpoch, actorUid, actorRole, requestId, reason, now)

    @Transactional
    override fun restoreRevision(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        expectedEpoch: Long?,
        actorUid: Long,
        actorRole: String,
        requestId: String?,
        reason: String?,
        now: Instant,
    ): RevisionActionResult = lifecycle.restoreRevision(domainId, problemId, revisionId, expectedEpoch, actorUid, actorRole, requestId, reason, now)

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
    ): PublicationResult = lifecycle.publishRevision(domainId, problemId, revisionId, expectedEpoch, actorUid, actorRole, requestId, reason, now)


    companion object {
        internal const val DRAFT_STATUS = "draft"
        internal const val VALIDATED_STATUS = "validated"
        internal const val APPROVED_STATUS = "approved"
        internal const val ARCHIVED_STATUS = "archived"
        internal const val REVIEW_APPROVE = "approve"
        internal const val REVIEW_REJECT = "reject"
        internal val PUBLISHABLE_STATUSES = setOf("validated", "approved", "published")
    }
}
