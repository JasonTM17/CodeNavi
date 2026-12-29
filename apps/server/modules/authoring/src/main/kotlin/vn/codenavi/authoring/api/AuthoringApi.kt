package vn.codenavi.authoring.api

import java.time.Instant
import java.util.UUID

data class PublicationResult(
    val domainId: String,
    val problemId: Int,
    val activeRevisionId: UUID,
    val controlEpoch: Long,
)

data class RevisionRecord(
    val id: UUID,
    val domainId: String,
    val problemId: Int,
    val status: String,
    val schemaVersion: Int,
    val contentDigest: String,
    val authorUid: Long,
    val manifest: Map<String, Any?>,
    val createdAt: Instant,
    val validatedAt: Instant?,
)

data class CreatedRevision(
    val problemId: Int,
    val revisionId: UUID,
    val digest: String,
    val status: String,
)

data class PublicationState(
    val activeRevisionId: UUID?,
    val controlEpoch: Long,
    val publishedByUid: Long,
    val publishedAt: Instant,
    val updatedAt: Instant,
)

/**
 * Pure post-commit domain event published on publish, archive, or restore.
 * Listeners run strictly after commit via @TransactionalEventListener(AFTER_COMMIT).
 */
data class PublicationChangedEvent(
    val domainId: String,
    val problemId: Int,
    val revisionId: UUID,
    val publicationVersion: Long,
    val status: String,
    val requestId: String?,
    val occurredAt: Instant,
)

data class RevisionActionResult(
    val revisionId: UUID,
    val status: String,
    val publicationVersion: Long,
)

interface AuthoringApi {
    fun createRevision(
        domainId: String,
        problemId: Int,
        authorUid: Long,
        contentDigest: String,
        manifest: Map<String, Any?>,
        status: String = "validated",
        now: Instant,
    ): UUID

    fun publishRevision(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        expectedEpoch: Long?,
        actorUid: Long,
        actorRole: String,
        requestId: String?,
        reason: String,
        now: Instant,
    ): PublicationResult

    fun createProblemDraft(
        domainId: String,
        authorUid: Long,
        actorRole: String,
        contentDigest: String,
        manifest: Map<String, Any?>,
        requestId: String?,
        now: Instant,
    ): CreatedRevision = throw UnsupportedOperationException("createProblemDraft not implemented")

    fun createDraftRevision(
        domainId: String,
        problemId: Int,
        authorUid: Long,
        actorRole: String,
        contentDigest: String,
        manifest: Map<String, Any?>,
        requestId: String?,
        now: Instant,
    ): CreatedRevision = throw UnsupportedOperationException("createDraftRevision not implemented")

    fun findRevision(domainId: String, problemId: Int, revisionId: UUID): RevisionRecord? = null

    fun findRevisionIdByDigest(domainId: String, problemId: Int, contentDigest: String): UUID? = null

    fun listRevisions(
        domainId: String,
        problemId: Int,
        limit: Int,
        beforeCreatedAt: Instant?,
        beforeId: UUID?,
    ): List<RevisionRecord> = emptyList()

    fun findPublication(domainId: String, problemId: Int): PublicationState? = null

    fun problemOwnerUid(domainId: String, problemId: Int): Long? = null

    fun validateRevision(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        actorUid: Long,
        actorRole: String,
        requestId: String?,
        reason: String?,
        now: Instant,
    ): RevisionActionResult = throw UnsupportedOperationException("validateRevision not implemented")

    fun reviewRevision(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        decision: String,
        actorUid: Long,
        actorRole: String,
        requestId: String?,
        reason: String?,
        now: Instant,
    ): RevisionActionResult = throw UnsupportedOperationException("reviewRevision not implemented")

    fun archiveRevision(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        expectedEpoch: Long?,
        actorUid: Long,
        actorRole: String,
        requestId: String?,
        reason: String?,
        now: Instant,
    ): RevisionActionResult = throw UnsupportedOperationException("archiveRevision not implemented")

    fun restoreRevision(
        domainId: String,
        problemId: Int,
        revisionId: UUID,
        expectedEpoch: Long?,
        actorUid: Long,
        actorRole: String,
        requestId: String?,
        reason: String?,
        now: Instant,
    ): RevisionActionResult = throw UnsupportedOperationException("restoreRevision not implemented")
}
