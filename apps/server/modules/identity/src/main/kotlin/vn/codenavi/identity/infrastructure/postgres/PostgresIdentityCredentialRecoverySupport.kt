package vn.codenavi.identity.infrastructure.postgres

import org.springframework.dao.DataIntegrityViolationException
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.transaction.annotation.Transactional
import vn.codenavi.identity.api.EmailStatusRecord
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.UuidV7
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.sql.SQLException
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Credential-recovery SQL/crypto collaborator (`OVL2-07`). Stateless: constructed once by the owning
 * `PostgresIdentityRepository` singleton with the same Spring-managed `JdbcClient`, so every call runs
 * inside the already-active thread-bound transaction. All `@Transactional` boundaries stay on the
 * repository bean overrides.
 */
internal class PostgresIdentityCredentialRecoverySupport(
    private val jdbc: JdbcClient,
    private val sessionSecret: String,
) {
    private val emailAesKey: SecretKeySpec by lazy {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(("codenavi-email-cipher:" + sessionSecret).toByteArray(StandardCharsets.UTF_8))
        SecretKeySpec(digest, "AES")
    }

    companion object {
        private const val GCM_IV_BYTES = 12
        private const val GCM_TAG_BITS = 128
        private val EMAIL_RANDOM = java.security.SecureRandom()
    }

    fun setEmail(domainId: String, userId: UUID, email: String, now: Instant): Boolean {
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

    fun issueEmailVerificationToken(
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

    fun verifyEmailToken(domainId: String, rawToken: String, now: Instant): Boolean {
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

    fun issuePasswordResetToken(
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

    fun consumePasswordResetAndUpdatePassword(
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

    fun updatePasswordAndBumpAuthVersion(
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

    fun recordFailedLogin(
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

    fun clearFailedLogins(domainId: String, userId: UUID, now: Instant) {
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

    internal fun getEmailStatus(domainId: String, userId: UUID): EmailStatusRecord {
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

    internal fun hashEmail(domainId: String, normalizedEmail: String): String =
        CryptoDigest.hmacSha256Hex(sessionSecret, "email:$domainId:$normalizedEmail")

    internal fun encryptEmail(email: String): ByteArray {
        val iv = ByteArray(GCM_IV_BYTES).also(EMAIL_RANDOM::nextBytes)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, emailAesKey, GCMParameterSpec(GCM_TAG_BITS, iv))
        val cipherText = cipher.doFinal(email.toByteArray(StandardCharsets.UTF_8))
        return iv + cipherText
    }

    internal fun decryptEmail(payload: ByteArray): String? {
        if (payload.size <= GCM_IV_BYTES) return null
        return runCatching {
            val iv = payload.copyOfRange(0, GCM_IV_BYTES)
            val cipherText = payload.copyOfRange(GCM_IV_BYTES, payload.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, emailAesKey, GCMParameterSpec(GCM_TAG_BITS, iv))
            String(cipher.doFinal(cipherText), StandardCharsets.UTF_8)
        }.getOrNull()
    }

    internal fun isUniqueViolation(ex: DataIntegrityViolationException): Boolean {
        var cause: Throwable? = ex
        while (cause != null) {
            if (cause is SQLException && cause.sqlState == "23505") return true
            cause = cause.cause
        }
        return false
    }

}
