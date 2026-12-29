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
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.sql.ResultSet
import java.sql.SQLException
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

open class PostgresIdentityRepository(
    private val jdbc: JdbcClient,
    private val sessionSecret: String,
) : IdentityApi {

    private val emailAesKey: SecretKeySpec by lazy {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(("codenavi-email-cipher:" + sessionSecret).toByteArray(StandardCharsets.UTF_8))
        SecretKeySpec(digest, "AES")
    }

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
        val emailHash = normalizedEmail?.let { hashEmail(domainId, it) }
        val emailEncrypted = normalizedEmail?.let { encryptEmail(it) }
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
            if (isUniqueViolation(ex)) {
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

    override fun getEmailStatus(domainId: String, userId: UUID): EmailStatusRecord {
        return jdbc.sql(
            """
            SELECT email_encrypted, email_verified_at
            FROM identity.users
            WHERE domain_id = :domainId AND id = :userId
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("userId", userId)
            .query { rs, _ ->
                val enc = rs.getBytes("email_encrypted")
                val email = enc?.let(::decryptEmail)
                val verifiedAt = rs.getTimestamp("email_verified_at")
                EmailStatusRecord(email = email, verified = email != null && verifiedAt != null)
            }
            .optional()
            .orElse(EmailStatusRecord(null, false))
    }

    @Transactional
    override fun setEmail(domainId: String, userId: UUID, email: String, now: Instant): Boolean {
        val normalized = email.trim().lowercase()
        val hash = hashEmail(domainId, normalized)
        val encrypted = encryptEmail(normalized)
        val updated = try {
            jdbc.sql(
                """
                UPDATE identity.users
                SET email_hash = :hash,
                    email_encrypted = :encrypted,
                    email_verified_at = NULL,
                    updated_at = :now
                WHERE domain_id = :domainId AND id = :userId AND status = 'active'
                """.trimIndent(),
            )
                .param("hash", hash)
                .param("encrypted", encrypted)
                .param("now", Timestamp.from(now))
                .param("domainId", domainId)
                .param("userId", userId)
                .update()
        } catch (ex: DataIntegrityViolationException) {
            if (isUniqueViolation(ex)) throw ConflictError("EMAIL_UNAVAILABLE")
            throw ex
        }
        if (updated == 0) return false
        jdbc.sql(
            """
            DELETE FROM identity.email_tokens
            WHERE domain_id = :domainId AND user_id = :userId AND consumed_at IS NULL
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("userId", userId)
            .update()
        return true
    }

    @Transactional
    override fun issueEmailVerificationToken(
        domainId: String,
        userId: UUID,
        uid: Long,
        rawToken: String,
        ttlSeconds: Long,
        now: Instant,
    ): Boolean {
        val tokenHash = CryptoDigest.hmacSha256Hex(sessionSecret, rawToken)
        jdbc.sql(
            """
            DELETE FROM identity.email_tokens
            WHERE domain_id = :domainId AND user_id = :userId AND purpose = 'verify' AND consumed_at IS NULL
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("userId", userId)
            .update()
        val id = UuidV7.generate(now)
        val inserted = jdbc.sql(
            """
            INSERT INTO identity.email_tokens (
                id, domain_id, user_id, uid, token_hash, purpose, created_at, expires_at
            )
            SELECT :id, :domainId, :userId, :uid, :tokenHash, 'verify', :now, :expiresAt
            FROM identity.users u
            WHERE u.id = :userId AND u.domain_id = :domainId AND u.status = 'active' AND u.email_hash IS NOT NULL
            """.trimIndent(),
        )
            .param("id", id)
            .param("domainId", domainId)
            .param("userId", userId)
            .param("uid", uid)
            .param("tokenHash", tokenHash)
            .param("now", Timestamp.from(now))
            .param("expiresAt", Timestamp.from(now.plusSeconds(ttlSeconds)))
            .update()
        return inserted == 1
    }

    @Transactional
    override fun verifyEmailToken(domainId: String, rawToken: String, now: Instant): Boolean {
        val tokenHash = CryptoDigest.hmacSha256Hex(sessionSecret, rawToken)
        val userId = jdbc.sql(
            """
            UPDATE identity.email_tokens
            SET consumed_at = :now
            WHERE token_hash = :tokenHash
              AND domain_id = :domainId
              AND purpose = 'verify'
              AND consumed_at IS NULL
              AND expires_at > :now
            RETURNING user_id
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("tokenHash", tokenHash)
            .param("domainId", domainId)
            .query(UUID::class.java)
            .optional()
            .orElse(null) ?: return false

        val marked = jdbc.sql(
            """
            UPDATE identity.users
            SET email_verified_at = :now,
                updated_at = :now
            WHERE domain_id = :domainId
              AND id = :userId
              AND status = 'active'
              AND email_hash IS NOT NULL
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("userId", userId)
            .update()
        return marked == 1
    }

    @Transactional
    override fun issuePasswordResetToken(
        domainId: String,
        userId: UUID,
        uid: Long,
        rawToken: String,
        ttlSeconds: Long,
        now: Instant,
    ): Boolean {
        val tokenHash = CryptoDigest.hmacSha256Hex(sessionSecret, rawToken)
        jdbc.sql(
            """
            DELETE FROM identity.password_resets
            WHERE domain_id = :domainId AND user_id = :userId AND consumed_at IS NULL
            """.trimIndent(),
        )
            .param("domainId", domainId)
            .param("userId", userId)
            .update()
        val inserted = jdbc.sql(
            """
            INSERT INTO identity.password_resets (
                id, domain_id, user_id, uid, token_hash, created_at, expires_at
            )
            SELECT :id, :domainId, :userId, :uid, :tokenHash, :now, :expiresAt
            FROM identity.users u
            WHERE u.id = :userId AND u.domain_id = :domainId AND u.status = 'active'
            """.trimIndent(),
        )
            .param("id", UuidV7.generate(now))
            .param("domainId", domainId)
            .param("userId", userId)
            .param("uid", uid)
            .param("tokenHash", tokenHash)
            .param("now", Timestamp.from(now))
            .param("expiresAt", Timestamp.from(now.plusSeconds(ttlSeconds)))
            .update()
        return inserted == 1
    }

    @Transactional
    override fun consumePasswordResetAndUpdatePassword(
        domainId: String,
        rawToken: String,
        newPasswordHash: String,
        now: Instant,
    ): UUID? {
        val tokenHash = CryptoDigest.hmacSha256Hex(sessionSecret, rawToken)
        val userId = jdbc.sql(
            """
            UPDATE identity.password_resets
            SET consumed_at = :now
            WHERE token_hash = :tokenHash
              AND domain_id = :domainId
              AND consumed_at IS NULL
              AND expires_at > :now
            RETURNING user_id
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("tokenHash", tokenHash)
            .param("domainId", domainId)
            .query(UUID::class.java)
            .optional()
            .orElse(null) ?: return null

        val updated = updatePasswordAndBumpAuthVersion(domainId, userId, newPasswordHash, now)
        return if (updated) userId else null
    }

    @Transactional
    override fun updatePasswordAndBumpAuthVersion(
        domainId: String,
        userId: UUID,
        newPasswordHash: String,
        now: Instant,
    ): Boolean {
        val updated = jdbc.sql(
            """
            UPDATE identity.users
            SET password_hash = :passwordHash,
                password_updated_at = :now,
                failed_login_attempts = 0,
                locked_until = NULL,
                auth_version = auth_version + 1,
                updated_at = :now
            WHERE domain_id = :domainId AND id = :userId AND status = 'active'
            """.trimIndent(),
        )
            .param("passwordHash", newPasswordHash)
            .param("now", Timestamp.from(now))
            .param("domainId", domainId)
            .param("userId", userId)
            .update()
        if (updated != 1) return false
        jdbc.sql("DELETE FROM identity.sessions WHERE domain_id = :domainId AND user_id = :userId")
            .param("domainId", domainId)
            .param("userId", userId)
            .update()
        return true
    }

    @Transactional
    override fun recordFailedLogin(
        domainId: String,
        userId: UUID,
        maxAttempts: Int,
        lockDurationSeconds: Long,
        now: Instant,
    ): Instant? {
        val lockUntil = now.plusSeconds(lockDurationSeconds)
        return jdbc.sql(
            """
            UPDATE identity.users
            SET failed_login_attempts = CASE
                    WHEN locked_until IS NOT NULL AND locked_until <= :now THEN 1
                    ELSE failed_login_attempts + 1
                END,
                locked_until = CASE
                    WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until <= :now THEN 1 ELSE failed_login_attempts + 1 END) >= :maxAttempts
                    THEN CAST(:lockUntil AS timestamptz)
                    ELSE CAST(NULL AS timestamptz)
                END,
                last_failed_login_at = :now,
                updated_at = :now
            WHERE domain_id = :domainId AND id = :userId
            RETURNING locked_until
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
            .param("maxAttempts", maxAttempts)
            .param("lockUntil", Timestamp.from(lockUntil))
            .param("domainId", domainId)
            .param("userId", userId)
            .query { rs, _ -> rs.getTimestamp("locked_until")?.toInstant() }
            .optional()
            .orElse(null)
    }

    @Transactional
    override fun clearFailedLogins(domainId: String, userId: UUID, now: Instant) {
        jdbc.sql(
            """
            UPDATE identity.users
            SET failed_login_attempts = 0,
                locked_until = NULL,
                updated_at = :now
            WHERE domain_id = :domainId
              AND id = :userId
              AND (failed_login_attempts > 0 OR locked_until IS NOT NULL)
            """.trimIndent(),
        )
            .param("now", Timestamp.from(now))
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

    private fun hashEmail(domainId: String, normalizedEmail: String): String =
        CryptoDigest.hmacSha256Hex(sessionSecret, "email:$domainId:$normalizedEmail")

    private fun encryptEmail(email: String): ByteArray {
        val iv = ByteArray(GCM_IV_BYTES).also(EMAIL_RANDOM::nextBytes)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, emailAesKey, GCMParameterSpec(GCM_TAG_BITS, iv))
        val cipherText = cipher.doFinal(email.toByteArray(StandardCharsets.UTF_8))
        return iv + cipherText
    }

    private fun decryptEmail(payload: ByteArray): String? {
        if (payload.size <= GCM_IV_BYTES) return null
        return runCatching {
            val iv = payload.copyOfRange(0, GCM_IV_BYTES)
            val cipherText = payload.copyOfRange(GCM_IV_BYTES, payload.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, emailAesKey, GCMParameterSpec(GCM_TAG_BITS, iv))
            String(cipher.doFinal(cipherText), StandardCharsets.UTF_8)
        }.getOrNull()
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

    private fun isUniqueViolation(ex: DataIntegrityViolationException): Boolean {
        var cause: Throwable? = ex
        while (cause != null) {
            if (cause is SQLException && cause.sqlState == "23505") return true
            cause = cause.cause
        }
        return false
    }

    companion object {
        private const val GCM_IV_BYTES = 12
        private const val GCM_TAG_BITS = 128
        private val EMAIL_RANDOM = SecureRandom()
    }
}
