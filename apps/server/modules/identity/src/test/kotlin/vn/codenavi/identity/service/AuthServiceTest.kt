package vn.codenavi.identity.service

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.EmailStatusRecord
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.api.SessionRecord
import vn.codenavi.identity.api.UserCredentialRecord
import vn.codenavi.identity.dto.EmailVerifyRequest
import vn.codenavi.identity.dto.PasswordResetRequest
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.RateLimitedError
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

class AuthServiceTest {
    private class StubIdentityApi : IdentityApi {
        var lookupCalled = false
        var failedCount = 0
        var lockedUntil: Instant? = null
        var record: UserCredentialRecord? = null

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
            return record?.copy(failedLoginAttempts = failedCount, lockedUntil = lockedUntil)
        }
        override fun findUserNameById(domainId: String, userId: UUID): String? = null
        override fun findUserRoles(domainId: String, userId: UUID): Set<String>? = null
        override fun findSessionByRawId(rawSessionId: String, now: Instant): SessionRecord? = null
        override fun getEmailStatus(domainId: String, userId: UUID): EmailStatusRecord = EmailStatusRecord(null, false)
        override fun recordFailedLogin(domainId: String, userId: UUID, maxAttempts: Int, lockDurationSeconds: Long, now: Instant): Instant? {
            failedCount += 1
            if (failedCount >= maxAttempts) {
                lockedUntil = now.plusSeconds(lockDurationSeconds)
            }
            return lockedUntil
        }
        override fun clearFailedLogins(domainId: String, userId: UUID, now: Instant) {
            failedCount = 0
            lockedUntil = null
        }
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

    @Test
    fun `locks account after max failed attempts and unlocks after lockout duration`() {
        val now = Instant.parse("2026-12-29T10:00:00Z")
        var currentNow = now
        val clock = object : Clock() {
            override fun getZone() = ZoneOffset.UTC
            override fun withZone(zone: java.time.ZoneId?) = this
            override fun instant() = currentNow
        }
        val repo = StubIdentityApi()
        val uid = UUID.randomUUID()
        val correctHash = PasswordHasher.hash("correct-password-1234")
        repo.record = UserCredentialRecord(
            userId = uid,
            domainId = "default",
            uid = 1L,
            username = "alice",
            displayName = "Alice",
            roles = setOf("learner"),
            status = "active",
            passwordHash = correctHash,
        )
        val auth = AuthService(repo, clock = clock, sessionSecret = "test-secret")

        repeat(AuthService.MAX_FAILED_LOGIN_ATTEMPTS - 1) {
            assertThatThrownBy {
                auth.authenticatePassword("default", "alice", "wrong-password-1234")
            }.isInstanceOf(UnauthorizedError::class.java)
        }
        assertThatThrownBy {
            auth.authenticatePassword("default", "alice", "wrong-password-1234")
        }.isInstanceOf(RateLimitedError::class.java)
            .extracting("code").isEqualTo("ACCOUNT_LOCKED")

        // Even the right password is blocked while locked.
        assertThatThrownBy {
            auth.authenticatePassword("default", "alice", "correct-password-1234")
        }.isInstanceOf(RateLimitedError::class.java)

        // After lockout window expires, valid login succeeds and resets attempts.
        currentNow = now.plusSeconds(AuthService.LOCKOUT_DURATION_SECONDS + 1)
        val user = auth.authenticatePassword("default", "alice", "correct-password-1234")
        assertThat(user.username).isEqualTo("alice")
        assertThat(repo.failedCount).isZero()
    }

    @Test
    fun `rejects malformed reset and email verification tokens before DB lookup`() {
        val repo = StubIdentityApi()
        val auth = AuthService(repo, sessionSecret = "test-secret")

        assertThatThrownBy {
            auth.verifyEmail("default", EmailVerifyRequest(com.fasterxml.jackson.databind.node.TextNode("not-hex")))
        }.isInstanceOf(ValidationError::class.java)
            .extracting("code").isEqualTo("INVALID_VERIFICATION_TOKEN")

        assertThatThrownBy {
            auth.resetPassword(
                "default",
                PasswordResetRequest(
                    com.fasterxml.jackson.databind.node.TextNode("short"),
                    com.fasterxml.jackson.databind.node.TextNode("new-valid-password-1234"),
                ),
            )
        }.isInstanceOf(ValidationError::class.java)
            .extracting("code").isEqualTo("INVALID_RESET_TOKEN")

        assertThat(auth.listOidcProviders()).isEmpty()
    }
}
