package vn.codenavi.identity.api

import java.time.Instant
import java.util.UUID

/**
 * Operational user projection for admin listing. Never exposes credential hashes,
 * encrypted email payloads, or reset tokens.
 */
data class AdminUserSummary(
    val userId: UUID,
    val uid: Long,
    val username: String,
    val displayName: String,
    val roles: Set<String>,
    val status: String,
    val createdAt: Instant,
)

/**
 * Focused persistence port for admin user listing and status transitions within `identity`.
 */
interface AdminUserApi {
    fun listUsers(domainId: String, limit: Int): List<AdminUserSummary>
    fun findUserByUid(domainId: String, uid: Long): AdminUserSummary?
    fun updateUserStatusAndRevokeIfSuspended(
        domainId: String,
        uid: Long,
        expectedStatus: String,
        newStatus: String,
        now: Instant,
    ): Boolean
}
