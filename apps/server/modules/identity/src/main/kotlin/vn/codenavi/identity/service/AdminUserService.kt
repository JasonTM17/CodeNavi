package vn.codenavi.identity.service

import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.identity.api.AdminUserApi
import vn.codenavi.identity.dto.AdminUserItemDto
import vn.codenavi.identity.dto.AdminUserListResponse
import vn.codenavi.identity.dto.AdminUserStatusResponse
import vn.codenavi.identity.dto.ParsedAdminUserStatusRequest
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.DomainError
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import java.time.Clock

/**
 * Admin user management use cases: requires `admin` RBAC, enforces self-suspend and
 * admin-immutability invariants, revokes active sessions on suspension, and writes
 * tamper-evident audit log entries for both applied changes and denied attempts.
 */
class AdminUserService(
    private val adminUserApi: AdminUserApi,
    private val auditPort: AuditPort,
    private val clock: Clock = Clock.systemUTC(),
) {
    fun listUsers(principal: Principal?, rawLimit: String?): AdminUserListResponse {
        val actor = requireAdmin(principal)
        val parsedLimit = if (rawLimit == null) {
            DEFAULT_LIMIT
        } else {
            val n = rawLimit.trim().toIntOrNull()
            if (n == null || n < 1 || !POSITIVE_INT_PATTERN.matches(rawLimit.trim())) {
                throw ValidationError("INVALID_LIMIT")
            }
            n
        }
        val bounded = parsedLimit.coerceIn(1, MAX_LIMIT)
        val items = adminUserApi.listUsers(actor.domainId, bounded).map { row ->
            val primaryRole = resolvePrimaryRole(row.roles)
            AdminUserItemDto(
                id = row.uid,
                username = row.username,
                name = row.displayName.ifBlank { row.username },
                email = null,
                role = primaryRole,
                roles = row.roles,
                status = row.status,
                suspended = row.status == "suspended",
                createdAt = row.createdAt.toString(),
            )
        }
        return AdminUserListResponse(items = items, limit = bounded)
    }

    fun setUserStatus(
        principal: Principal?,
        targetUid: Long,
        request: ParsedAdminUserStatusRequest,
        requestId: String?,
    ): AdminUserStatusResponse {
        val actor = requireAdmin(principal)
        val now = clock.instant()
        try {
            if (request.status != "active" && request.status != "suspended") {
                throw ValidationError("INVALID_USER_STATUS")
            }
            if (targetUid < 1L) {
                throw ValidationError("INVALID_USER_ID")
            }
            if (targetUid == actor.uid) {
                throw ConflictError("CANNOT_SUSPEND_SELF")
            }
            val target = adminUserApi.findUserByUid(actor.domainId, targetUid)
                ?: throw NotFoundError("USER_NOT_FOUND")
            if ("admin" in target.roles) {
                throw ConflictError("ADMIN_STATUS_IMMUTABLE")
            }
            if (target.status == request.status) {
                appendAudit(
                    actor = actor,
                    action = "admin.user.status",
                    targetUid = targetUid,
                    requestId = requestId,
                    reason = request.reason,
                    metadata = mapOf("status" to request.status, "changed" to false),
                    now = now,
                )
                return AdminUserStatusResponse(uid = targetUid, status = request.status, changed = false)
            }
            val updated = adminUserApi.updateUserStatusAndRevokeIfSuspended(
                domainId = actor.domainId,
                uid = targetUid,
                expectedStatus = target.status,
                newStatus = request.status,
                now = now,
            )
            if (!updated) {
                throw ConflictError("USER_STATUS_CONFLICT")
            }
            appendAudit(
                actor = actor,
                action = "admin.user.status",
                targetUid = targetUid,
                requestId = requestId,
                reason = request.reason,
                metadata = mapOf("status" to request.status, "changed" to true),
                now = now,
            )
            return AdminUserStatusResponse(uid = targetUid, status = request.status, changed = true)
        } catch (ex: DomainError) {
            appendAudit(
                actor = actor,
                action = "admin.user.status.denied",
                targetUid = targetUid,
                requestId = requestId,
                reason = request.reason,
                metadata = mapOf("requestedStatus" to request.sanitizedStatus, "code" to ex.code),
                now = now,
            )
            throw ex
        }
    }

    private fun requireAdmin(principal: Principal?): Principal {
        if (principal == null) throw UnauthorizedError("AUTHENTICATION_REQUIRED")
        if (!principal.hasRole("admin")) throw ForbiddenError("PERMISSION_DENIED")
        return principal
    }

    private fun resolvePrimaryRole(roles: Set<String>): String = when {
        "admin" in roles -> "admin"
        "reviewer" in roles -> "reviewer"
        "author" in roles -> "author"
        "staff" in roles -> "staff"
        else -> "learner"
    }

    private fun appendAudit(
        actor: Principal,
        action: String,
        targetUid: Long,
        requestId: String?,
        reason: String?,
        metadata: Map<String, Any?>,
        now: java.time.Instant,
    ) {
        auditPort.append(
            AuditEntryCommand(
                domainId = actor.domainId,
                actorUid = actor.uid,
                actorRole = "admin",
                action = action,
                targetType = "user",
                targetId = targetUid.toString(),
                requestId = requestId,
                reason = reason,
                metadata = metadata,
            ),
            now,
        )
    }

    companion object {
        const val DEFAULT_LIMIT = 50
        const val MAX_LIMIT = 100
        const val MAX_STATUS_BODY_BYTES = 4 * 1024
        private val POSITIVE_INT_PATTERN = Regex("^[1-9][0-9]*$")
    }
}
