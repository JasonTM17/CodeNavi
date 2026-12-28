package vn.codenavi.audit.dto

import com.fasterxml.jackson.annotation.JsonInclude
import java.time.Instant

/**
 * Safe public projection of a tamper-evident audit event.
 * Deliberately omits raw metadata bags so private problem data can never leak through audit reads.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
data class AuditEventDto(
    val id: String,
    val uid: Long?,
    val actorRole: String,
    val action: String,
    val subject: String?,
    val reason: String? = null,
    val requestId: String? = null,
    val createdAt: Instant,
)

@JsonInclude(JsonInclude.Include.NON_NULL)
data class AuditListResponse(
    val items: List<AuditEventDto>,
    val limit: Int,
)
