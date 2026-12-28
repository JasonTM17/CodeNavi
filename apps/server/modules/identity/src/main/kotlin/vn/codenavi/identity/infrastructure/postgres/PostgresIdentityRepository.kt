package vn.codenavi.identity.infrastructure.postgres

import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UuidV7
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

open class PostgresIdentityRepository(
    private val jdbc: JdbcClient,
    private val sessionSecret: String,
) : IdentityApi {

    @Transactional
    override fun createUser(
        domainId: String,
        username: String,
        displayName: String,
        roles: Set<String>,
        now: Instant,
    ): CreatedUser {
        val uid = jdbc.sql(
            """
            INSERT INTO identity.uid_counters (domain_id, last_uid, updated_at)
            VALUES (:domainId, 1, :now)
            ON CONFLICT (domain_id) DO UPDATE
            SET last_uid = identity.uid_counters.last_uid + 1, updated_at = :now
            RETURNING last_uid
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("now", Timestamp.from(now))
            .query(Long::class.java)
            .single()

        val id = UuidV7.generate(now)
        val roleArray = roles.toTypedArray()
        jdbc.sql(
            """
            INSERT INTO identity.users (
                id, domain_id, uid, username, display_name, roles, status, auth_version, created_at, updated_at
            ) VALUES (
                :id, :domainId, :uid, :username, :displayName, :roles, 'active', 1, :now, :now
            )
            """.trimIndent(),
        )
            .param("id", id)
            .param("domainId", domainId)
            .param("uid", uid)
            .param("username", username)
            .param("displayName", displayName)
            .param("roles", roleArray)
            .param("now", Timestamp.from(now))
            .update()

        return CreatedUser(userId = id, domainId = domainId, uid = uid, username = username, roles = roles)
    }

    override fun createSession(
        domainId: String,
        userId: UUID,
        uid: Long,
        rawSessionId: String,
        authMethod: String,
        ttlSeconds: Long,
        now: Instant,
    ): String {
        val idHash = CryptoDigest.hmacSha256Hex(sessionSecret, rawSessionId)
        val expiresAt = now.plusSeconds(ttlSeconds)
        jdbc.sql(
            """
            INSERT INTO identity.sessions (id, domain_id, user_id, uid, auth_method, created_at, last_seen_at, expires_at)
            VALUES (:id, :domainId, :userId, :uid, :authMethod, :now, :now, :expiresAt)
            """.trimIndent(),
        )
            .param("id", idHash)
            .param("domainId", domainId)
            .param("userId", userId)
            .param("uid", uid)
            .param("authMethod", authMethod)
            .param("now", Timestamp.from(now))
            .param("expiresAt", Timestamp.from(expiresAt))
            .update()
        return idHash
    }

    override fun findValidSessionPrincipal(rawSessionId: String, now: Instant): Principal? {
        val idHash = CryptoDigest.hmacSha256Hex(sessionSecret, rawSessionId)
        return jdbc.sql(
            """
            SELECT s.domain_id, s.user_id, s.uid, u.username, u.roles, s.auth_method
            FROM identity.sessions s
            JOIN identity.users u ON u.id = s.user_id
            WHERE s.id = :idHash
              AND s.expires_at > :now
              AND u.status = 'active'
            """.trimIndent(),
        )
            .param("idHash", idHash)
            .param("now", Timestamp.from(now))
            .query { rs, _ ->
                val sqlRoles = rs.getArray("roles").array as Array<*>
                Principal(
                    domainId = rs.getString("domain_id"),
                    userId = rs.getObject("user_id", UUID::class.java),
                    uid = rs.getLong("uid"),
                    username = rs.getString("username"),
                    roles = sqlRoles.map { it.toString() }.toSet(),
                    authMethod = rs.getString("auth_method"),
                )
            }
            .optional()
            .orElse(null)
    }

    @Transactional
    override fun rotateSession(oldRawSessionId: String, newRawSessionId: String, ttlSeconds: Long, now: Instant): Principal? {
        val existing = findValidSessionPrincipal(oldRawSessionId, now) ?: return null
        revokeSession(oldRawSessionId)
        createSession(existing.domainId, existing.userId, existing.uid, newRawSessionId, existing.authMethod, ttlSeconds, now)
        return existing
    }

    override fun revokeSession(rawSessionId: String) {
        val idHash = CryptoDigest.hmacSha256Hex(sessionSecret, rawSessionId)
        jdbc.sql("DELETE FROM identity.sessions WHERE id = :idHash")
            .param("idHash", idHash)
            .update()
    }

    override fun revokeAllUserSessions(domainId: String, userId: UUID): Int {
        return jdbc.sql("DELETE FROM identity.sessions WHERE domain_id = :domainId AND user_id = :userId")
            .param("domainId", domainId)
            .param("userId", userId)
            .update()
    }

    override fun storeOidcState(
        domainId: String,
        rawState: String,
        nonceHash: String,
        redirectPath: String,
        ttlSeconds: Long,
        now: Instant,
    ) {
        val idHash = CryptoDigest.hmacSha256Hex(sessionSecret, rawState)
        jdbc.sql(
            """
            INSERT INTO identity.oidc_states (id, domain_id, nonce_hash, redirect_path, created_at, expires_at)
            VALUES (:id, :domainId, :nonceHash, :redirectPath, :now, :expiresAt)
            """.trimIndent(),
        )
            .param("id", idHash)
            .param("domainId", domainId)
            .param("nonceHash", nonceHash)
            .param("redirectPath", redirectPath)
            .param("now", Timestamp.from(now))
            .param("expiresAt", Timestamp.from(now.plusSeconds(ttlSeconds)))
            .update()
    }

    override fun consumeOidcState(domainId: String, rawState: String, now: Instant): Boolean {
        val idHash = CryptoDigest.hmacSha256Hex(sessionSecret, rawState)
        val deleted = jdbc.sql(
            """
            DELETE FROM identity.oidc_states
            WHERE id = :idHash
              AND domain_id = :domainId
              AND expires_at > :now
            """.trimIndent(),
        )
            .param("idHash", idHash)
            .param("domainId", domainId)
            .param("now", Timestamp.from(now))
            .update()
        return deleted == 1
    }

    override fun sweepExpiredOidcStates(now: Instant, batchSize: Int): Int {
        val safeBatch = batchSize.coerceIn(1, 5000)
        return jdbc.sql(
            """
            DELETE FROM identity.oidc_states
            WHERE id IN (
                SELECT id FROM identity.oidc_states
                WHERE expires_at <= :now
                ORDER BY expires_at ASC
                LIMIT :batch
                FOR UPDATE SKIP LOCKED
            )
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("batch", safeBatch)
            .update()
    }
}
