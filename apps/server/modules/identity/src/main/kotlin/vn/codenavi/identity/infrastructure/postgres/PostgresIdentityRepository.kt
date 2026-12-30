package vn.codenavi.identity.infrastructure.postgres

import org.springframework.dao.DataIntegrityViolationException
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.EmailStatusRecord
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.api.SessionRecord
import vn.codenavi.identity.api.UserCredentialRecord
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UuidV7
import java.sql.ResultSet
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID

open class PostgresIdentityRepository(
    private val jdbc: JdbcClient,
    private val sessionSecret: String,
) : IdentityApi {

    private val recovery = PostgresIdentityCredentialRecoverySupport(jdbc, sessionSecret)


    @Transactional
    override fun createUser(
        domainId: String,
        username: String,
        displayName: String,
        roles: Set<String>,
        now: Instant,
    ): CreatedUser {
        val uid = nextUid(domainId, now)
        val id = UuidV7.generate(now)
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
            .param("roles", roles.toTypedArray())
            .param("now", Timestamp.from(now))
            .update()

        return CreatedUser(userId = id, domainId = domainId, uid = uid, username = username, roles = roles)
    }

    @Transactional
    override fun createUserWithPassword(
        domainId: String,
        username: String,
        displayName: String,
        passwordHash: String,
        roles: Set<String>,
        now: Instant,
    ): CreatedUser = createUserWithPassword(domainId, username, displayName, passwordHash, roles, null, now)

    @Transactional
    override fun createUserWithPassword(
        domainId: String,
        username: String,
        displayName: String,
        passwordHash: String,
        roles: Set<String>,
        email: String?,
        now: Instant,
    ): CreatedUser {
        val uid = nextUid(domainId, now)
        val id = UuidV7.generate(now)
        val normalizedEmail = email?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        val emailHash = normalizedEmail?.let { recovery.hashEmail(domainId, it) }
        val emailEncrypted = normalizedEmail?.let { recovery.encryptEmail(it) }
        try {
            jdbc.sql(
                """
                INSERT INTO identity.users (
                    id, domain_id, uid, username, display_name, email_hash, email_encrypted,
                    password_hash, roles, status, auth_version, password_updated_at, created_at, updated_at
                ) VALUES (
                    :id, :domainId, :uid, :username, :displayName, :emailHash, :emailEncrypted,
                    :passwordHash, :roles, 'active', 1, :now, :now, :now
                )
                """.trimIndent(),
            )
                .param("id", id)
                .param("domainId", domainId)
                .param("uid", uid)
                .param("username", username)
                .param("displayName", displayName)
                .param("emailHash", emailHash)
                .param("emailEncrypted", emailEncrypted)
                .param("passwordHash", passwordHash)
                .param("roles", roles.toTypedArray())
                .param("now", Timestamp.from(now))
                .update()
        } catch (ex: DataIntegrityViolationException) {
            if (recovery.isUniqueViolation(ex)) {
                val msg = ex.message.orEmpty()
                if (msg.contains("idx_users_domain_email_hash")) throw ConflictError("EMAIL_UNAVAILABLE")
                throw ConflictError("USERNAME_UNAVAILABLE")
            }
            throw ex
        }
        return CreatedUser(userId = id, domainId = domainId, uid = uid, username = username, roles = roles)
    }

    override fun findUserByUsername(domainId: String, username: String): UserCredentialRecord? {
        return jdbc.sql(
            """
            SELECT id, domain_id, uid, username, display_name, roles, status, password_hash,
                   auth_version, failed_login_attempts, locked_until, email_verified_at
            FROM identity.users
            WHERE domain_id = :domainId AND username = :username
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("username", username)
            .query { rs, _ -> rs.toCredentialRecord() }
            .optional()
            .orElse(null)
    }

    override fun findUserById(domainId: String, userId: UUID): UserCredentialRecord? {
        return jdbc.sql(
            """
            SELECT id, domain_id, uid, username, display_name, roles, status, password_hash,
                   auth_version, failed_login_attempts, locked_until, email_verified_at
            FROM identity.users
            WHERE domain_id = :domainId AND id = :userId
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("userId", userId)
            .query { rs, _ -> rs.toCredentialRecord() }
            .optional()
            .orElse(null)
    }

    override fun findUserNameById(domainId: String, userId: UUID): String? {
        return jdbc.sql(
            """
            SELECT COALESCE(NULLIF(display_name, ''), username) AS user_name
            FROM identity.users
            WHERE domain_id = :domainId AND id = :userId
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("userId", userId)
            .query(String::class.java)
            .optional()
            .orElse(null)
    }

    override fun findDisplayNamesByUids(domainId: String, uids: List<Long>): Map<Long, String> {
        if (uids.isEmpty()) return emptyMap()
        val out = linkedMapOf<Long, String>()
        jdbc.sql(
            """
            SELECT uid, NULLIF(display_name, '') AS display_name
            FROM identity.users
            WHERE domain_id = :domainId
              AND uid = ANY(:uids::BIGINT[])
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("uids", uids.toTypedArray())
            .query { rs, _ -> rs.getLong("uid") to rs.getString("display_name") }
            .list()
            .forEach { (uid, name) -> if (!name.isNullOrBlank()) out[uid] = name }
        return out
    }

    override fun findUserRoles(domainId: String, userId: UUID): Set<String>? {
        return jdbc.sql(
            """
            SELECT roles
            FROM identity.users
            WHERE domain_id = :domainId AND id = :userId
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("userId", userId)
            .query { rs, _ -> rs.readRoles() }
            .optional()
            .orElse(null)
    }

    override fun findSessionByRawId(rawSessionId: String, now: Instant): SessionRecord? {
        val idHash = CryptoDigest.hmacSha256Hex(sessionSecret, rawSessionId)
        return jdbc.sql(
            """
            SELECT s.domain_id, s.user_id, s.uid, s.auth_method, s.created_at, s.expires_at,
                   u.username, u.display_name, u.roles
            FROM identity.sessions s
            JOIN identity.users u ON u.id = s.user_id
            WHERE s.id = :idHash
              AND s.expires_at > :now
              AND u.status = 'active'
              AND s.auth_version = u.auth_version
            """.trimIndent(),
        )
            .param("idHash", idHash)
            .param("now", Timestamp.from(now))
            .query { rs, _ ->
                SessionRecord(
                    domainId = rs.getString("domain_id"),
                    userId = rs.getObject("user_id", UUID::class.java),
                    uid = rs.getLong("uid"),
                    username = rs.getString("username"),
                    displayName = rs.getString("display_name"),
                    roles = rs.readRoles(),
                    authMethod = rs.getString("auth_method"),
                    createdAt = rs.getTimestamp("created_at").toInstant(),
                    expiresAt = rs.getTimestamp("expires_at").toInstant(),
                )
            }
            .optional()
            .orElse(null)
    }

    private fun nextUid(domainId: String, now: Instant): Long {
        return jdbc.sql(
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
            INSERT INTO identity.sessions (
                id, domain_id, user_id, uid, auth_method, auth_version, created_at, last_seen_at, expires_at
            )
            SELECT :id, :domainId, :userId, :uid, :authMethod, u.auth_version, :now, :now, :expiresAt
            FROM identity.users u
            WHERE u.id = :userId AND u.domain_id = :domainId AND u.status = 'active'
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
              AND s.auth_version = u.auth_version
            """.trimIndent(),
        )
            .param("idHash", idHash)
            .param("now", Timestamp.from(now))
            .query { rs, _ ->
                Principal(
                    domainId = rs.getString("domain_id"),
                    userId = rs.getObject("user_id", UUID::class.java),
                    uid = rs.getLong("uid"),
                    username = rs.getString("username"),
                    roles = rs.readRoles(),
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

    @Transactional
    override fun revokeAllUserSessions(domainId: String, userId: UUID): Int {
        jdbc.sql(
            """
            UPDATE identity.users
            SET auth_version = auth_version + 1,
                updated_at = NOW()
            WHERE domain_id = :domainId AND id = :userId
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("userId", userId)
            .update()
        return jdbc.sql("DELETE FROM identity.sessions WHERE domain_id = :domainId AND user_id = :userId")
            .param("domainId", domainId)
            .param("userId", userId)
            .update()
    }

    @Transactional
    override fun bumpAuthVersion(domainId: String, userId: UUID, now: Instant): Int {
        return jdbc.sql(
            """
            UPDATE identity.users
            SET auth_version = auth_version + 1,
                updated_at = :now
            WHERE domain_id = :domainId AND id = :userId
            RETURNING auth_version
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("userId", userId)
            .param("now", Timestamp.from(now))
            .query(Int::class.java)
            .optional()
            .orElse(0)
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


    private fun ResultSet.readRoles(): Set<String> {
        val sqlRoles = getArray("roles").array as Array<*>
        return sqlRoles.map { it.toString() }.toSet()
    }

    private fun ResultSet.toCredentialRecord(): UserCredentialRecord {
        return UserCredentialRecord(
            userId = getObject("id", UUID::class.java),
            domainId = getString("domain_id"),
            uid = getLong("uid"),
            username = getString("username"),
            displayName = getString("display_name"),
            roles = readRoles(),
            status = getString("status"),
            passwordHash = getString("password_hash"),
            authVersion = getInt("auth_version"),
            failedLoginAttempts = getInt("failed_login_attempts"),
            lockedUntil = getTimestamp("locked_until")?.toInstant(),
            emailVerifiedAt = getTimestamp("email_verified_at")?.toInstant(),
        )
    }


    override fun getEmailStatus(domainId: String, userId: UUID): EmailStatusRecord = recovery.getEmailStatus(domainId, userId)

    @Transactional
    override fun setEmail(domainId: String, userId: UUID, email: String, now: Instant): Boolean = recovery.setEmail(domainId, userId, email, now)

    @Transactional
    override fun issueEmailVerificationToken( domainId: String, userId: UUID, uid: Long, rawToken: String, ttlSeconds: Long, now: Instant, ): Boolean = recovery.issueEmailVerificationToken(domainId, userId, uid, rawToken, ttlSeconds, now)

    @Transactional
    override fun verifyEmailToken(domainId: String, rawToken: String, now: Instant): Boolean = recovery.verifyEmailToken(domainId, rawToken, now)

    @Transactional
    override fun issuePasswordResetToken( domainId: String, userId: UUID, uid: Long, rawToken: String, ttlSeconds: Long, now: Instant, ): Boolean = recovery.issuePasswordResetToken(domainId, userId, uid, rawToken, ttlSeconds, now)

    @Transactional
    override fun consumePasswordResetAndUpdatePassword( domainId: String, rawToken: String, newPasswordHash: String, now: Instant, ): UUID? = recovery.consumePasswordResetAndUpdatePassword(domainId, rawToken, newPasswordHash, now)

    @Transactional
    override fun updatePasswordAndBumpAuthVersion( domainId: String, userId: UUID, newPasswordHash: String, now: Instant, ): Boolean = recovery.updatePasswordAndBumpAuthVersion(domainId, userId, newPasswordHash, now)

    @Transactional
    override fun recordFailedLogin( domainId: String, userId: UUID, maxAttempts: Int, lockDurationSeconds: Long, now: Instant, ): Instant? = recovery.recordFailedLogin(domainId, userId, maxAttempts, lockDurationSeconds, now)

    @Transactional
    override fun clearFailedLogins(domainId: String, userId: UUID, now: Instant) = recovery.clearFailedLogins(domainId, userId, now)

}