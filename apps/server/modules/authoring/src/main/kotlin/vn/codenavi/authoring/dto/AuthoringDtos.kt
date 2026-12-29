package vn.codenavi.authoring.dto

import com.fasterxml.jackson.annotation.JsonInclude
import java.time.Instant
import java.util.UUID

@JsonInclude(JsonInclude.Include.NON_NULL)
data class CreatedProblemResponse(
    val problemId: Int,
    val revisionId: UUID,
    val digest: String,
    val status: String,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class CreateRevisionResponse(
    val revisionId: UUID,
    val digest: String,
    val status: String,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class RevisionSummaryDto(
    val revisionId: UUID,
    val status: String,
    val digest: String,
    val createdAt: Instant,
    val createdBy: Long,
    val validatedAt: Instant? = null,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class RevisionListResponse(
    val items: List<RevisionSummaryDto>,
    val pageSize: Int,
    val hasMore: Boolean,
    val nextCursor: String? = null,
    val publicationVersion: Long,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class RevisionDetailResponse(
    val revisionId: UUID,
    val status: String,
    val digest: String,
    val manifest: Map<String, Any?>,
    val publicationVersion: Long,
)

/**
 * Reviewer projection: lifecycle metadata plus sanitized public preview, never carrying
 * the raw manifest or any hidden/judge-only fields.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
data class ReviewerRevisionResponse(
    val revisionId: UUID,
    val status: String,
    val digest: String,
    val publicationVersion: Long,
    val createdAt: Instant,
    val updatedAt: Instant,
    val publishedAt: Instant? = null,
    val preview: PublicRevisionDto,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class ValidateRevisionResponse(
    val revisionId: UUID,
    val status: String,
    val runtimes: List<String>,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class RevisionActionResponse(
    val revisionId: UUID,
    val status: String,
    val publicationVersion: Long,
)

/**
 * Public projection of a revision (preview/export). Never carries hidden testcases,
 * reference solutions, mutant solutions, or any key starting with "hidden".
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
data class PublicRevisionDto(
    val problemId: Int,
    val revisionId: UUID,
    val title: String?,
    val statement: Map<String, String>,
    val editorial: Map<String, String>? = null,
    val mode: String?,
    val runtimes: List<String>,
    val tags: List<String>,
    val difficulty: String?,
    val constraints: String = "",
    val samples: List<Map<String, Any?>>,
    val starterCode: Map<String, Any?>,
    val limits: Any? = null,
    val provenance: Map<String, Any?>? = null,
    val algorithm: Any? = null,
    val sqlSchema: String? = null,
    val world: String? = null,
    val patternFamily: String? = null,
    val systemDesign: Any? = null,
    val designPattern: Any? = null,
    val bookmarked: Boolean = false,
    val progress: String = "unattempted",
)

data class RevisionExportPayload(
    val body: Any,
    val filename: String,
)
