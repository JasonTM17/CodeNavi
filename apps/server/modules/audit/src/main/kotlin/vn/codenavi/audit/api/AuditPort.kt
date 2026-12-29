package vn.codenavi.audit.api

import java.time.Instant
import java.util.UUID

data class AuditEntryCommand(
    val domainId: String,
    val actorUid: Long?,
    val actorRole: String,
    val action: String,
    val targetType: String,
    val targetId: String? = null,
    val requestId: String? = null,
    val reason: String? = null,
    val metadata: Map<String, Any?> = emptyMap(),
)

data class AuditEventView(
    val id: UUID,
    val domainId: String,
    val actorUid: Long?,
    val actorRole: String,
    val action: String,
    val targetType: String,
    val targetId: String?,
    val requestId: String?,
    val reason: String?,
    val prevHash: String?,
    val entryHash: String,
    val createdAt: Instant,
)

interface AuditPort {
    fun append(command: AuditEntryCommand, now: Instant): AuditEventView
    fun listRecent(domainId: String, limit: Int): List<AuditEventView>
    fun listRecent(
        domainId: String,
        action: String?,
        actorUid: Long?,
        limit: Int,
    ): List<AuditEventView> = listRecent(domainId, limit)
        .asSequence()
        .filter { action == null || it.action == action }
        .filter { actorUid == null || it.actorUid == actorUid }
        .take(limit)
        .toList()
}
