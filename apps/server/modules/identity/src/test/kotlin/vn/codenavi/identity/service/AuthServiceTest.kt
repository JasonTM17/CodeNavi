package vn.codenavi.identity.service

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.api.SessionRecord
import vn.codenavi.identity.api.UserCredentialRecord
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import java.time.Instant
import java.util.UUID

class AuthServiceTest {
    private class StubIdentityApi : IdentityApi {
        var lookupCalled = false
        override fun createUser(domainId: String, username: String, displayName: String, roles: Set<String>, now: Instant): CreatedUser = error("unused")
        override fun createSession(domainId: String, userId: UUID, uid: Long, rawSessionId: String, authMethod: String, ttlSeconds: Long, now: Instant): String = error("unused")
        override fun findValidSessionPrincipal(rawSessionId: String, now: Instant): Principal? = null
        override fun revokeSession(rawSessionId: String) = Unit
        override fun storeOidcState(domainId: String, rawState: String, nonceHash: String, redirectPath: String, ttlSeconds: Long, now: Instant) = Unit
        override fun consumeOidcState(domainId: String, rawState: String, now: Instant) = false
        override fun sweepExpiredOidcStates(now: Instant, batchSize: Int) = 0
        override fun createUserWithPassword(domainId: String, username: String, displayName: String, passwordHash: String, roles: Set<String>, now: Instant): CreatedUser = error("unused")
        override fun findUserByUsername(domainId: String, username: String): UserCredentialRecord? {
            lookupCalled = true
            return null
        }
        override fun findUserNameById(domainId: String, userId: UUID): String? = null
        override fun findUserRoles(domainId: String, userId: UUID): Set<String>? = null
        override fun findSessionByRawId(rawSessionId: String, now: Instant): SessionRecord? = null
    }

    @Test
    fun `rejects oversized passwords exceeding char or byte limits before user lookup and KDF`() {
        val repo = StubIdentityApi()
        val auth = AuthService(repo, sessionSecret = "test-secret")

        assertThatThrownBy {
            auth.authenticatePassword("default", "alice", "a".repeat(257))
        }.isInstanceOf(UnauthorizedError::class.java)
        assertThat(repo.lookupCalled).isFalse()

        // 180 3-byte UTF-8 characters = 180 chars <= 256, but 540 bytes > 512.
        assertThatThrownBy {
            auth.authenticatePassword("default", "alice", "ế".repeat(180))
        }.isInstanceOf(UnauthorizedError::class.java)
        assertThat(repo.lookupCalled).isFalse()
    }
}
