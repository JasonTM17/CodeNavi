package vn.codenavi.identity.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.identity.api.AdminUserApi
import vn.codenavi.identity.api.AdminUserSummary
import java.sql.ResultSet
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

/**
 * Single-schema PostgreSQL 17 adapter for admin user queries and status updates (`identity` schema).
 */
open class PostgresAdminUserRepository(
    private val jdbc: JdbcClient,
) : AdminUserApi {

    override fun listUsers(domainId: String, limit: Int): List<AdminUserSummary> {
        val bounded = limit.coerceIn(1, 100)
        return jdbc.sql(
            """
            SELECT id, uid, username, display_name, roles, status, created_at
            FROM identity.users
            WHERE domain_id = :domainId
            ORDER BY uid ASC
            LIMIT :limit
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("limit", bounded)
            .query { rs, _ -> rs.toSummary() }
            .list()
    }

    override fun findUserByUid(domainId: String, uid: Long): AdminUserSummary? {
        return jdbc.sql(
            """
            SELECT id, uid, username, display_name, roles, status, created_at
            FROM identity.users
            WHERE domain_id = :domainId AND uid = :uid
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uid", uid)
            .query { rs, _ -> rs.toSummary() }
            .optional()
            .orElse(null)
    }

    @Transactional
    override fun updateUserStatusAndRevokeIfSuspended(
        domainId: String,
        uid: Long,
        expectedStatus: String,
        newStatus: String,
        now: Instant,
    ): Boolean {
        val bumpAuth = newStatus == "suspended"
        val updated = jdbc.sql(
            """
            UPDATE identity.users
            SET status = :newStatus,
                auth_version = CASE WHEN :bumpAuth THEN auth_version + 1 ELSE auth_version END,
                updated_at = :now
            WHERE domain_id = :domainId AND uid = :uid AND status = :expectedStatus
            """.trimIndent(),
        )
            .param("newStatus", newStatus)
            .param("bumpAuth", bumpAuth)
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("uid", uid)
            .param("expectedStatus", expectedStatus)
            .update()
        if (updated != 1) return false
        if (bumpAuth) {
            jdbc.sql("DELETE FROM identity.sessions WHERE domain_id = :domainId AND uid = :uid")
                .param("domainId", domainId)
                .param("uid", uid)
                .update()
        }
        return true
    }

    private fun ResultSet.toSummary(): AdminUserSummary {
        val sqlRoles = getArray("roles").array as Array<*>
        val roles = sqlRoles.map { it.toString() }.toSet()
        return AdminUserSummary(
            userId = getObject("id", UUID::class.java),
            uid = getLong("uid"),
            username = getString("username"),
            displayName = getString("display_name"),
            roles = roles,
            status = getString("status"),
            createdAt = getTimestamp("created_at").toInstant(),
        )
    }
}
