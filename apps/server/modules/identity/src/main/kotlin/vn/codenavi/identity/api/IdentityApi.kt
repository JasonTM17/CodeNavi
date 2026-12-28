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

    private fun parseBearerAndResolve(rawToken: String, expectedAudience: String, now: Instant): Principal? {
        val parts = rawToken.split('.')
        if (parts.size != 2 || parts[0] != expectedAudience || parts[1].isBlank()) return null
        return findValidSessionPrincipal(parts[1], now)?.copy(authMethod = "bearer")
    }
}
