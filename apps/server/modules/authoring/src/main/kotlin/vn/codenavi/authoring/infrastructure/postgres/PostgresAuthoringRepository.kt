package vn.codenavi.authoring.infrastructure.postgres

import com.fasterxml.jackson.core.type.TypeReference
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

    private val manifestType = object : TypeReference<Map<String, Any?>>() {}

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
        appendAudit(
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
        appendAudit(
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
            .query { rs, _ -> mapRevision(rs) }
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
        return spec.query { rs, _ -> mapRevision(rs) }.list()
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
            .query { rs, _ -> mapPublication(rs) }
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
    ): RevisionActionResult {
        val revision = findRevision(domainId, problemId, revisionId)
            ?: throw NotFoundError("REVISION_NOT_FOUND")
        if (revision.status != DRAFT_STATUS) throw NotFoundError("DRAFT_NOT_FOUND")
        val computedDigest = CryptoDigest.sha256Hex(CanonicalJson.canonicalizeObject(revision.manifest))
        if (!computedDigest.equals(revision.contentDigest, ignoreCase = true)) {
            throw ConflictError("REVISION_DIGEST_MISMATCH")
        }
        val updated = jdbc.sql(
            """
            UPDATE authoring.revisions
            SET status = 'validated', validated_at = :now
            WHERE id = :revisionId AND domain_id = :domainId AND problem_id = :problemId AND status = 'draft'
            """.trimIndent(),
        )
            .param("revisionId", revisionId)
            .param("domainId", domainId)
            .param("problemId", problemId)
            .param("now", Timestamp.from(now))
            .update()
        if (updated == 0) throw ConflictError("REVISION_CONFLICT")
        appendAudit(
            domainId = domainId,
            actorUid = actorUid,
            actorRole = actorRole,
            action = "revision.validate",
            targetType = "revision",
            targetId = revisionId.toString(),
            requestId = requestId,
            reason = reason,
            metadata = mapOf("problemId" to problemId),
            now = now,
        )
        return RevisionActionResult(
            revisionId = revisionId,
            status = "validated",
            publicationVersion = findPublication(domainId, problemId)?.controlEpoch ?: 0L,
        )
    }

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
    ): RevisionActionResult {
        val revision = findRevision(domainId, problemId, revisionId)
            ?: throw NotFoundError("REVISION_NOT_FOUND")
        if (revision.authorUid == actorUid) throw ForbiddenError("SELF_REVIEW_FORBIDDEN")

        val newStatus: String
        val auditAction: String
        val updated: Int
        when (decision) {
            REVIEW_APPROVE -> {
                if (revision.status != VALIDATED_STATUS) throw ConflictError("VALIDATED_REVISION_REQUIRED")
                newStatus = APPROVED_STATUS
                auditAction = "revision.approve"
                updated = jdbc.sql(
                    """
                    UPDATE authoring.revisions
                    SET status = 'approved'
                    WHERE id = :revisionId AND domain_id = :domainId AND problem_id = :problemId AND status = 'validated'
                    """.trimIndent(),
                )
                    .param("revisionId", revisionId)
                    .param("domainId", domainId)
                    .param("problemId", problemId)
                    .update()
            }
            REVIEW_REJECT -> {
                if (revision.status != VALIDATED_STATUS && revision.status != APPROVED_STATUS) {
                    throw ConflictError("VALIDATED_REVISION_REQUIRED")
                }
                newStatus = DRAFT_STATUS
                auditAction = "revision.review_reject"
                updated = jdbc.sql(
                    """
                    UPDATE authoring.revisions
                    SET status = 'draft', validated_at = NULL
                    WHERE id = :revisionId AND domain_id = :domainId AND problem_id = :problemId
                      AND status IN ('validated', 'approved')
                    """.trimIndent(),
                )
                    .param("revisionId", revisionId)
                    .param("domainId", domainId)
                    .param("problemId", problemId)
                    .update()
            }
            else -> throw ValidationError("INVALID_REVIEW_DECISION")
        }
        if (updated == 0) throw ConflictError("REVISION_CONFLICT")
        appendAudit(
            domainId = domainId,
            actorUid = actorUid,
            actorRole = actorRole,
            action = auditAction,
            targetType = "revision",
            targetId = revisionId.toString(),
            requestId = requestId,
            reason = reason,
            metadata = mapOf(
                "problemId" to problemId,
                "decision" to decision,
                "authorUid" to revision.authorUid,
            ),
            now = now,
        )
        return RevisionActionResult(
            revisionId = revisionId,
            status = newStatus,
            publicationVersion = findPublication(domainId, problemId)?.controlEpoch ?: 0L,
        )
    }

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
    ): RevisionActionResult {
        val revision = findRevision(domainId, problemId, revisionId)
            ?: throw NotFoundError("REVISION_NOT_FOUND")
        val publication = lockPublication(domainId, problemId)
        assertExpectedEpoch(expectedEpoch, publication)
        if (revision.status == ARCHIVED_STATUS) {
            return RevisionActionResult(revisionId, ARCHIVED_STATUS, publication?.controlEpoch ?: 0L)
        }
        val updated = jdbc.sql(
            """
            UPDATE authoring.revisions
            SET status = 'archived'
            WHERE id = :revisionId AND domain_id = :domainId AND problem_id = :problemId
            """.trimIndent(),
        )
            .param("revisionId", revisionId)
            .param("domainId", domainId)
            .param("problemId", problemId)
            .update()
        if (updated == 0) throw ConflictError("REVISION_CONFLICT")
        val archivingActive = publication != null && publication.activeRevisionId == revisionId
        val nextVersion = bumpPublicationEpoch(domainId, problemId, publication, now, clearActiveRevision = archivingActive)
        if (archivingActive) {
            problemReadPort?.updatePublicationState(domainId, problemId, null, ARCHIVED_STATUS, now)
        }
        appendAudit(
            domainId = domainId,
            actorUid = actorUid,
            actorRole = actorRole,
            action = "revision.archive",
            targetType = "revision",
            targetId = revisionId.toString(),
            requestId = requestId,
            reason = reason,
            metadata = mapOf(
                "problemId" to problemId,
                "publicationVersion" to nextVersion,
                "clearedActiveRevision" to archivingActive,
            ),
            now = now,
        )
        publishChangedEvent(domainId, problemId, revisionId, nextVersion, ARCHIVED_STATUS, requestId, now)
        return RevisionActionResult(revisionId, ARCHIVED_STATUS, nextVersion)
    }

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
    ): RevisionActionResult {
        val revision = findRevision(domainId, problemId, revisionId)
            ?: throw NotFoundError("REVISION_NOT_FOUND")
        if (revision.status != ARCHIVED_STATUS) throw ConflictError("INVALID_REVISION_STATE")
        val publication = lockPublication(domainId, problemId)
        assertExpectedEpoch(expectedEpoch, publication)
        val updated = jdbc.sql(
            """
            UPDATE authoring.revisions
            SET status = 'validated', validated_at = COALESCE(validated_at, :now)
            WHERE id = :revisionId AND domain_id = :domainId AND problem_id = :problemId AND status = 'archived'
            """.trimIndent(),
        )
            .param("revisionId", revisionId)
            .param("domainId", domainId)
            .param("problemId", problemId)
            .param("now", Timestamp.from(now))
            .update()
        if (updated == 0) throw ConflictError("INVALID_REVISION_STATE")
        val nextVersion = bumpPublicationEpoch(domainId, problemId, publication, now)
        appendAudit(
            domainId = domainId,
            actorUid = actorUid,
            actorRole = actorRole,
            action = "revision.restore",
            targetType = "revision",
            targetId = revisionId.toString(),
            requestId = requestId,
            reason = reason,
            metadata = mapOf("problemId" to problemId, "publicationVersion" to nextVersion),
            now = now,
        )
        publishChangedEvent(domainId, problemId, revisionId, nextVersion, "validated", requestId, now)
        return RevisionActionResult(revisionId, "validated", nextVersion)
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

        val revisionRow = jdbc.sql(
            """
            SELECT status, manifest::text AS manifest_json FROM authoring.revisions
            WHERE id = :revisionId AND domain_id = :domainId AND problem_id = :problemId
            """.trimIndent(),
        )
            .param("revisionId", revisionId)
            .param("domainId", domainId)
            .param("problemId", problemId)
            .query { rs, _ ->
                rs.getString("status") to rs.getString("manifest_json")
            }
            .optional()
            .orElse(null) ?: throw NotFoundError("REVISION_NOT_FOUND")
        val revisionStatus = revisionRow.first
        if (revisionStatus !in PUBLISHABLE_STATUSES) throw ConflictError("VALIDATED_REVISION_REQUIRED")
        val revisionManifest: Map<String, Any?> = try {
            objectMapper.readValue(revisionRow.second, manifestType)
        } catch (_: Exception) {
            emptyMap()
        }

        if (existingEpoch != null && expectedEpoch != null && expectedEpoch != existingEpoch) {
            throw ConflictError("PUBLICATION_EPOCH_CONFLICT")
        }
        if (existingEpoch == null && expectedEpoch != null && expectedEpoch != 0L) {
            throw ConflictError("PUBLICATION_EPOCH_CONFLICT")
        }

        val newEpoch = if (existingEpoch == null) {
            val inserted = jdbc.sql(
                """
                INSERT INTO authoring.publications (
                    domain_id, problem_id, active_revision_id, control_epoch, published_by_uid, published_at, updated_at
                ) VALUES (
                    :domainId, :problemId, :revId, 1, :actorUid, :now, :now
                )
                ON CONFLICT (domain_id, problem_id) DO NOTHING
                """.trimIndent(),
            )
                .param("domainId", domainId)
                .param("problemId", problemId)
                .param("revId", revisionId)
                .param("actorUid", actorUid)
                .param("now", Timestamp.from(now))
                .update()
            if (inserted == 0) {
                // Concurrent first-publish won the INSERT; re-lock and verify epoch before returning 409 or advancing.
                val racedEpoch = try {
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
                } ?: throw ConflictError("PUBLICATION_EPOCH_CONFLICT")
                if (expectedEpoch != null && expectedEpoch != racedEpoch) {
                    throw ConflictError("PUBLICATION_EPOCH_CONFLICT")
                }
                throw ConflictError("PUBLICATION_EPOCH_CONFLICT")
            }
            1L
        } else {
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

        problemReadPort?.upsertPublishedFromAuthoring(domainId, problemId, revisionId, revisionManifest, now)

        appendAudit(
            domainId = domainId,
            actorUid = actorUid,
            actorRole = actorRole,
            action = "problem.publish",
            targetType = "problem",
            targetId = problemId.toString(),
            requestId = requestId,
            reason = reason.ifBlank { null },
            metadata = mapOf("revisionId" to revisionId.toString(), "epoch" to newEpoch),
            now = now,
        )
        publishChangedEvent(domainId, problemId, revisionId, newEpoch, "published", requestId, now)
        return PublicationResult(domainId, problemId, revisionId, newEpoch)
    }

    private fun lockPublication(domainId: String, problemId: Int): PublicationState? {
        return try {
            jdbc.sql(
                """
                SELECT active_revision_id, control_epoch, published_by_uid, published_at, updated_at
                FROM authoring.publications
                WHERE domain_id = :domainId AND problem_id = :problemId
                FOR UPDATE NOWAIT
                """.trimIndent(),
            )
                .param("domainId", domainId)
                .param("problemId", problemId)
                .query { rs, _ -> mapPublication(rs) }
                .optional()
                .orElse(null)
        } catch (ex: CannotAcquireLockException) {
            throw ConflictError("PUBLICATION_BUSY")
        } catch (ex: Exception) {
            if (PgErrors.isLockNotAvailable(ex)) throw ConflictError("PUBLICATION_BUSY")
            throw ex
        }
    }

    private fun assertExpectedEpoch(expectedEpoch: Long?, publication: PublicationState?) {
        if (expectedEpoch == null) return
        val current = publication?.controlEpoch ?: 0L
        if (expectedEpoch != current) throw ConflictError("PUBLICATION_EPOCH_CONFLICT")
    }

    private fun bumpPublicationEpoch(
        domainId: String,
        problemId: Int,
        publication: PublicationState?,
        now: Instant,
        clearActiveRevision: Boolean = false,
    ): Long {
        if (publication == null) return 0L
        val next = publication.controlEpoch + 1L
        val sql = if (clearActiveRevision) {
            """
            UPDATE authoring.publications
            SET active_revision_id = NULL, control_epoch = :nextEpoch, updated_at = :now
            WHERE domain_id = :domainId AND problem_id = :problemId
            """.trimIndent()
        } else {
            """
            UPDATE authoring.publications
            SET control_epoch = :nextEpoch, updated_at = :now
            WHERE domain_id = :domainId AND problem_id = :problemId
            """.trimIndent()
        }
        jdbc.sql(sql)
            .param("nextEpoch", next)
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("problemId", problemId)
            .update()
        return next
    }

    private fun publishChangedEvent(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        publicationVersion: Long,
        status: String,
        requestId: String?,
        now: Instant,
    ) {
        eventPublisher?.publishEvent(
            PublicationChangedEvent(
                domainId = domainId,
                problemId = problemId,
                revisionId = revisionId,
                publicationVersion = publicationVersion,
                status = status,
                requestId = requestId,
                occurredAt = now,
            ),
        )
    }

    private fun appendAudit(
        domainId: String,
        actorUid: Long,
        actorRole: String,
        action: String,
        targetType: String,
        targetId: String?,
        requestId: String?,
        reason: String?,
        metadata: Map<String, Any?>,
        now: Instant,
    ) {
        auditPort.append(
            AuditEntryCommand(
                domainId = domainId,
                actorUid = actorUid,
                actorRole = actorRole,
                action = action,
                targetType = targetType,
                targetId = targetId,
                requestId = requestId,
                reason = reason,
                metadata = metadata,
            ),
            now,
        )
    }

    private fun mapRevision(rs: ResultSet): RevisionRecord {
        val manifestJson = rs.getString("manifest")
        val manifest: Map<String, Any?> = try {
            objectMapper.readValue(manifestJson, manifestType)
        } catch (ex: Exception) {
            throw IllegalStateException("Stored authoring revision manifest is not valid JSON", ex)
        }
        return RevisionRecord(
            id = rs.getObject("id", UUID::class.java),
            domainId = rs.getString("domain_id"),
            problemId = rs.getInt("problem_id"),
            status = rs.getString("status"),
            schemaVersion = rs.getInt("schema_version"),
            contentDigest = rs.getString("content_digest").trim(),
            authorUid = rs.getLong("author_uid"),
            manifest = manifest,
            createdAt = rs.getTimestamp("created_at").toInstant(),
            validatedAt = rs.getTimestamp("validated_at")?.toInstant(),
        )
    }

    private fun mapPublication(rs: ResultSet): PublicationState = PublicationState(
        activeRevisionId = rs.getObject("active_revision_id", UUID::class.java),
        controlEpoch = rs.getLong("control_epoch"),
        publishedByUid = rs.getLong("published_by_uid"),
        publishedAt = rs.getTimestamp("published_at").toInstant(),
        updatedAt = rs.getTimestamp("updated_at").toInstant(),
    )

    companion object {
        private const val DRAFT_STATUS = "draft"
        private const val VALIDATED_STATUS = "validated"
        private const val APPROVED_STATUS = "approved"
        private const val ARCHIVED_STATUS = "archived"
        private const val REVIEW_APPROVE = "approve"
        private const val REVIEW_REJECT = "reject"
        private val PUBLISHABLE_STATUSES = setOf("validated", "approved", "published")
    }
}
