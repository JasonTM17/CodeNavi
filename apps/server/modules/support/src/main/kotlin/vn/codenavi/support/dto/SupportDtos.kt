package vn.codenavi.support.dto

import com.fasterxml.jackson.annotation.JsonInclude
import java.time.Instant
import java.util.UUID

data class CreateTicketRequest(
    val idempotencyKey: String,
    val category: String,
    val problemId: Int? = null,
    val revisionId: UUID? = null,
    val recordId: UUID? = null,
    val summary: String,
)

data class UpdateTicketStatusRequest(
    val status: String,
    val resolutionNote: String? = null,
    val internalNote: String? = null,
    val revisionId: UUID? = null,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class SupportTicketResponse(
    val id: UUID,
    val domainId: String,
    val uid: Long,
    val category: String,
    val status: String,
    val problemId: Int?,
    val revisionId: UUID? = null,
    val recordId: UUID? = null,
    val summary: String,
    val resolutionNote: String? = null,
    val internalNote: String? = null,
    val createdAt: Instant,
    val updatedAt: Instant,
)

data class SupportTicketListResponse(
    val items: List<SupportTicketResponse>,
    val limit: Int,
)
