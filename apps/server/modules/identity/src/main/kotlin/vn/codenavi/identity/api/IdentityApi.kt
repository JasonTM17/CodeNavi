package vn.codenavi.identity.api

import vn.codenavi.platform.domain.Principal
import java.time.Instant
import java.util.UUID

data class CreatedUser(
    val userId: UUID,
    val domainId: String,
    val uid: Long,
    val username: String,
    val roles: Set<String>,
)

/**
 * Persistence projection for local credential authentication. Never logged or
 * returned from an HTTP boundary because it carries the encoded password hash.
 */
data class UserCredentialRecord(
    val userId: UUID,
    val domainId: String,
    val uid: Long,
    val username: String,
    val displayName: String,
    val roles: Set<String>,
    val status: String,
    val passwordHash: String?,
    val authVersion: Int = 1,
    val failedLoginAttempts: Int = 0,
    val lockedUntil: Instant? = null,
    val emailVerifiedAt: Instant? = null,
)

/**
 * Inspectable server-side session projection (no raw session id is stored in DB).
 */
data class SessionRecord(
    val domainId: String,
    val userId: UUID,
    val uid: Long,
    val username: String,
    val displayName: String,
    val roles: Set<String>,
    val authMethod: String,
    val createdAt: Instant,
    val expiresAt: Instant,
)

data class EmailStatusRecord(
    val email: String?,
    val verified: Boolean,
)

interface IdentityApi {
    fun createUser(domainId: String, username: String, displayName: String, roles: Set<String>, now: Instant): CreatedUser
    fun createSession(domainId: String, userId: UUID, uid: Long, rawSessionId: String, authMethod: String, ttlSeconds: Long, now: Instant): String
    fun findValidSessionPrincipal(rawSessionId: String, now: Instant): Principal?
    fun findValidBearerPrincipal(rawToken: String, expectedAudience: String, now: Instant): Principal? =
        parseBearerAndResolve(rawToken, expectedAudience, now)
    fun rotateSession(oldRawSessionId: String, newRawSessionId: String, ttlSeconds: Long, now: Instant): Principal? = null
    fun revokeSession(rawSessionId: String)
    fun revokeAllUserSessions(domainId: String, userId: UUID): Int = 0
    fun storeOidcState(domainId: String, rawState: String, nonceHash: String, redirectPath: String, ttlSeconds: Long, now: Instant)
    fun consumeOidcState(domainId: String, rawState: String, now: Instant): Boolean
    fun sweepExpiredOidcStates(now: Instant, batchSize: Int = 1000): Int

    /**
     * Creates a local account with an already-hashed password. The caller owns
     * password policy and hashing; this port only persists the encoded hash.
     */
    fun createUserWithPassword(
        domainId: String,
        username: String,
        displayName: String,
        passwordHash: String,
        roles: Set<String>,
        now: Instant,
    ): CreatedUser

    fun createUserWithPassword(
        domainId: String,
        username: String,
        displayName: String,
        passwordHash: String,
        roles: Set<String>,
        email: String?,
        now: Instant,
    ): CreatedUser = createUserWithPassword(domainId, username, displayName, passwordHash, roles, now)

    fun findUserByUsername(domainId: String, username: String): UserCredentialRecord?
    fun findUserById(domainId: String, userId: UUID): UserCredentialRecord? = null
    fun findUserNameById(domainId: String, userId: UUID): String?
    fun findDisplayNamesByUids(domainId: String, uids: List<Long>): Map<Long, String> = emptyMap()
    fun findUserRoles(domainId: String, userId: UUID): Set<String>?
    fun findSessionByRawId(rawSessionId: String, now: Instant): SessionRecord?

    fun getEmailStatus(domainId: String, userId: UUID): EmailStatusRecord = EmailStatusRecord(null, false)
    fun setEmail(domainId: String, userId: UUID, email: String, now: Instant): Boolean = false
    fun issueEmailVerificationToken(
        domainId: String,
        userId: UUID,
        uid: Long,
        rawToken: String,
        ttlSeconds: Long,
        now: Instant,
    ): Boolean = false

    fun verifyEmailToken(domainId: String, rawToken: String, now: Instant): Boolean = false

    fun issuePasswordResetToken(
        domainId: String,
        userId: UUID,
        uid: Long,
        rawToken: String,
        ttlSeconds: Long,
        now: Instant,
    ): Boolean = false

    fun consumePasswordResetAndUpdatePassword(
        domainId: String,
        rawToken: String,
        newPasswordHash: String,
        now: Instant,
    ): UUID? = null

    fun updatePasswordAndBumpAuthVersion(
        domainId: String,
        userId: UUID,
        newPasswordHash: String,
        now: Instant,
    ): Boolean = false

    fun bumpAuthVersion(domainId: String, userId: UUID, now: Instant): Int = 0

    fun recordFailedLogin(
        domainId: String,
        userId: UUID,
        maxAttempts: Int,
        lockDurationSeconds: Long,
        now: Instant,
    ): Instant? = null

    fun clearFailedLogins(domainId: String, userId: UUID, now: Instant) {}

    private fun parseBearerAndResolve(rawToken: String, expectedAudience: String, now: Instant): Principal? {
        val parts = rawToken.split('.')
        if (parts.size != 2 || parts[0] != expectedAudience || parts[1].isBlank()) return null
        return findValidSessionPrincipal(parts[1], now)?.copy(authMethod = "bearer")
    }
}
