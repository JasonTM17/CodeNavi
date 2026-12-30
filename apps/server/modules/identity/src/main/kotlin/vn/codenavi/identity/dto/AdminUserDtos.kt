package vn.codenavi.identity.dto

import com.fasterxml.jackson.databind.JsonNode
import vn.codenavi.platform.domain.ValidationError

data class AdminUserItemDto(
    val id: Long,
    val username: String,
    val name: String,
    val email: String? = null,
    val role: String,
    val roles: Set<String>,
    val status: String,
    val suspended: Boolean,
    val createdAt: String,
)

data class AdminUserListResponse(
    val items: List<AdminUserItemDto>,
    val limit: Int,
)

data class AdminUserStatusResponse(
    val uid: Long,
    val status: String,
    val changed: Boolean,
)

data class ParsedAdminUserStatusRequest(
    val status: String,
    val reason: String?,
    val sanitizedStatus: String,
) {
    companion object {
        private val ALLOWED_KEYS = setOf("status", "reason")

        fun fromBody(body: JsonNode?): ParsedAdminUserStatusRequest {
            if (body == null || !body.isObject) {
                throw ValidationError("INVALID_BODY")
            }
            val keys = body.fieldNames().asSequence().toSet()
            if (keys.any { it !in ALLOWED_KEYS }) {
                throw ValidationError("UNEXPECTED_FIELD")
            }
            val reasonNode = body.get("reason")
            val reason = if (reasonNode != null) {
                if (!reasonNode.isTextual) throw ValidationError("INVALID_BODY")
                val text = reasonNode.textValue()
                if (text.isEmpty() || text.length > 200 || text.any { it.code < 32 || it.code == 127 }) {
                    throw ValidationError("INVALID_BODY")
                }
                text
            } else {
                null
            }
            val statusNode = body.get("status")
            val rawStatus = if (statusNode != null && statusNode.isTextual) statusNode.textValue() else ""
            val sanitized = rawStatus.filter { it.code in 32..126 }.take(50)
            return ParsedAdminUserStatusRequest(
                status = rawStatus,
                reason = reason,
                sanitizedStatus = sanitized,
            )
        }
    }
}
