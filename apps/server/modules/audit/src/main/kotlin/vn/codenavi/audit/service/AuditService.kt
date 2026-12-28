package vn.codenavi.audit.service

import org.springframework.stereotype.Service
import vn.codenavi.audit.api.AuditEventView
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.audit.dto.AuditEventDto
import vn.codenavi.audit.dto.AuditListResponse
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError

/**
 * Read-only audit use case. The admin gate is enforced here, not in the transport adapter,
 * so every caller of the service obeys the same domain-scoped authorization rule.
 */
@Service
class AuditService(
    private val auditPort: AuditPort,
) {
    fun listRecent(
        principal: Principal?,
        action: String?,
        uid: String?,
        limit: String?,
    ): AuditListResponse {
        val admin = principal ?: throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        if (!admin.hasRole("admin")) throw ForbiddenError("PERMISSION_DENIED")

        val parsedAction = parseAction(action)
        val parsedUid = parseUid(uid)
        val parsedLimit = parseLimit(limit)
        val fetchLimit = if (parsedAction != null || parsedUid != null) MAX_FETCH_LIMIT else parsedLimit

        val items = auditPort.listRecent(admin.domainId, fetchLimit)
            .asSequence()
            .filter { parsedAction == null || it.action == parsedAction }
            .filter { parsedUid == null || it.actorUid == parsedUid }
            .take(parsedLimit)
            .map { toDto(it) }
            .toList()

        return AuditListResponse(items = items, limit = parsedLimit)
    }

    private fun toDto(view: AuditEventView): AuditEventDto = AuditEventDto(
        id = view.id.toString(),
        uid = view.actorUid,
        actorRole = view.actorRole,
        action = view.action,
        subject = view.targetId ?: view.targetType,
        reason = sanitizeReason(view.reason),
        requestId = sanitizeRequestId(view.requestId),
        createdAt = view.createdAt,
    )

    private fun parseAction(raw: String?): String? {
        if (raw.isNullOrEmpty()) return null
        if (!ACTION_PATTERN.matches(raw)) throw ValidationError("INVALID_AUDIT_ACTION")
        return raw
    }

    private fun parseUid(raw: String?): Long? {
        if (raw == null) return null
        val value = raw.toLongOrNull() ?: throw ValidationError("INVALID_USER_ID")
        if (value < 1) throw ValidationError("INVALID_USER_ID")
        return value
    }

    private fun parseLimit(raw: String?): Int {
        if (raw == null) return DEFAULT_LIMIT
        val value = raw.toIntOrNull() ?: throw ValidationError("INVALID_LIMIT")
        if (value < 1) throw ValidationError("INVALID_LIMIT")
        return value.coerceAtMost(MAX_LIMIT)
    }

    private fun sanitizeReason(raw: String?): String? {
        if (raw == null) return null
        val cleaned = raw
            .replace(CONTROL_CHARS, " ")
            .replace(WHITESPACE, " ")
            .trim()
        if (cleaned.isEmpty()) return null
        return cleaned.take(MAX_REASON_LENGTH).trimEnd()
    }

    private fun sanitizeRequestId(raw: String?): String? {
        if (raw == null) return null
        val trimmed = raw.trim()
        return if (REQUEST_ID_PATTERN.matches(trimmed)) trimmed else null
    }

    companion object {
        private const val DEFAULT_LIMIT = 50
        private const val MAX_LIMIT = 100
        private const val MAX_FETCH_LIMIT = 200
        private const val MAX_REASON_LENGTH = 200
        private val ACTION_PATTERN = Regex("^[a-z][a-z0-9_.-]{1,80}$")
        private val REQUEST_ID_PATTERN = Regex("^[A-Za-z0-9._-]{8,64}$")
        private val CONTROL_CHARS = Regex("[\\u0000-\\u001f\\u007f]+")
        private val WHITESPACE = Regex("\\s+")
    }
}
