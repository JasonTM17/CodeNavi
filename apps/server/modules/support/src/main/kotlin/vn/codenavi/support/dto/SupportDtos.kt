package vn.codenavi.support.dto

import java.time.Instant
import java.util.UUID

data class CreateTicketRequest(
    val idempotencyKey: String,
    val category: String,
    val problemId: Int? = null,
    val recordId: UUID? = null,
    val summary: String,
)

data class SupportTicketResponse(
    val id: UUID,
    val domainId: String,
    val uid: Long,
    val category: String,
    val status: String,
    val problemId: Int?,
    val summary: String,
    val createdAt: Instant,
)
