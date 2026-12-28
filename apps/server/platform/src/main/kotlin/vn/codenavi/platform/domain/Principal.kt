package vn.codenavi.platform.domain

import java.util.UUID

/**
 * Authenticated principal constructed exclusively by server security filters — never trusted from request body.
 */
data class Principal(
    val domainId: String,
    val userId: UUID,
    val uid: Long,
    val username: String,
    val roles: Set<String>,
    val authMethod: String,
) {
    fun hasRole(role: String): Boolean = roles.contains(role)
    fun isStaff(): Boolean = roles.contains("admin") || roles.contains("staff") || roles.contains("judge")
}
