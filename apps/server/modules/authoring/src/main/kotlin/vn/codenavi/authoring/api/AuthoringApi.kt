package vn.codenavi.authoring.api

import java.time.Instant
import java.util.UUID

data class PublicationResult(
    val domainId: String,
    val problemId: Int,
    val activeRevisionId: UUID,
    val controlEpoch: Long,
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
}
