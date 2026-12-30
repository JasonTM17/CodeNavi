package vn.codenavi.identity.service

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.audit.api.AuditEntryCommand
import vn.codenavi.audit.api.AuditEventView
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.identity.api.AdminUserApi
import vn.codenavi.identity.api.AdminUserSummary
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.api.SessionRecord
import vn.codenavi.identity.api.UserCredentialRecord
import vn.codenavi.identity.controller.AccountLifecycleController
import vn.codenavi.identity.controller.AdminUserController
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.ForbiddenError
import vn.codenavi.platform.domain.NotFoundError
import vn.codenavi.platform.domain.PayloadTooLargeError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

class AdminUserAndOidcTest {
    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)
    private val mapper = ObjectMapper()
    private val admin = Principal("default", UUID.randomUUID(), 1L, "root", setOf("admin"), "cookie")
    private val staff = Principal("default", UUID.randomUUID(), 2L, "judge", setOf("staff"), "cookie")
    private val learner = Principal("default", UUID.randomUUID(), 3L, "alice", setOf("learner"), "cookie")

    private class FakeAdminUserApi(seed: List<AdminUserSummary>) : AdminUserApi {
        val users = seed.associateBy { it.uid }.toMutableMap()
        var revokeCount = 0

        override fun listUsers(domainId: String, limit: Int): List<AdminUserSummary> =
            users.values.sortedBy { it.uid }.take(limit)

        override fun findUserByUid(domainId: String, uid: Long): AdminUserSummary? = users[uid]

        override fun updateUserStatusAndRevokeIfSuspended(
            domainId: String,
            uid: Long,
            expectedStatus: String,
            newStatus: String,
            now: Instant,
        ): Boolean {
            val current = users[uid] ?: return false
            if (current.status != expectedStatus) return false
            users[uid] = current.copy(status = newStatus)
            if (newStatus == "suspended") revokeCount++
            return true
        }
    }

    private class RecordingAuditPort : AuditPort {
        val entries = mutableListOf<AuditEntryCommand>()

        override fun append(command: AuditEntryCommand, now: Instant): AuditEventView {
            entries += command
            return AuditEventView(
                id = UUID.randomUUID(),
                domainId = command.domainId,
                actorUid = command.actorUid,
                actorRole = command.actorRole,
                action = command.action,
                targetType = command.targetType,
                targetId = command.targetId,
                requestId = command.requestId,
                reason = command.reason,
                prevHash = null,
                entryHash = "a".repeat(64),
                createdAt = now,
            )
        }

        override fun listRecent(domainId: String, limit: Int): List<AuditEventView> = emptyList()
    }

    private fun reqWith(principal: Principal?): MockHttpServletRequest =
        MockHttpServletRequest().apply {
            if (principal != null) setAttribute("codenavi.principal", principal)
        }

    @Test
    fun `admin user list enforces ADMIN RBAC clamps limit and never leaks secrets`() {
        val api = FakeAdminUserApi(
            listOf(
                AdminUserSummary(admin.userId, 1L, "root", "Root", setOf("admin"), "active", now),
                AdminUserSummary(staff.userId, 2L, "judge", "Judge", setOf("staff"), "active", now),
                AdminUserSummary(learner.userId, 3L, "alice", "Alice", setOf("learner"), "active", now),
            ),
        )
        val controller = AdminUserController(AdminUserService(api, RecordingAuditPort(), clock), mapper)

        assertThatThrownBy { controller.listUsers(reqWith(null), MockHttpServletResponse(), null) }
            .isInstanceOf(UnauthorizedError::class.java)
        assertThatThrownBy { controller.listUsers(reqWith(learner), MockHttpServletResponse(), null) }
            .isInstanceOf(ForbiddenError::class.java)
        assertThatThrownBy { controller.listUsers(reqWith(staff), MockHttpServletResponse(), null) }
            .isInstanceOf(ForbiddenError::class.java)
        assertThatThrownBy { controller.listUsers(reqWith(admin), MockHttpServletResponse(), "0") }
            .isInstanceOf(ValidationError::class.java)
        assertThatThrownBy { controller.listUsers(reqWith(admin), MockHttpServletResponse(), "abc") }
            .isInstanceOf(ValidationError::class.java)

        val res = MockHttpServletResponse()
        val list = controller.listUsers(reqWith(admin), res, "500")
        assertThat(res.getHeader("Cache-Control")).isEqualTo("no-store")
        assertThat(list.limit).isEqualTo(100)
        assertThat(list.items).hasSize(3)
        assertThat(list.items[2].email).isNull()
        assertThat(list.items[2].suspended).isFalse()
    }

    @Test
    fun `admin user status enforces RBAC validation immutability session revocation and audit trail`() {
        val otherAdminId = UUID.randomUUID()
        val api = FakeAdminUserApi(
            listOf(
                AdminUserSummary(admin.userId, 1L, "root", "Root", setOf("admin"), "active", now),
                AdminUserSummary(learner.userId, 3L, "alice", "Alice", setOf("learner"), "active", now),
                AdminUserSummary(otherAdminId, 4L, "root2", "Root2", setOf("admin"), "active", now),
            ),
        )
        val audit = RecordingAuditPort()
        val controller = AdminUserController(AdminUserService(api, audit, clock), mapper)

        // Non-admin rejected.
        assertThatThrownBy {
            controller.setUserStatus(reqWith(learner), MockHttpServletResponse(), 3L, """{"status":"suspended"}""".toByteArray())
        }.isInstanceOf(ForbiddenError::class.java)

        // Oversized body (> 4KB) rejected 413.
        assertThatThrownBy {
            controller.setUserStatus(reqWith(admin), MockHttpServletResponse(), 3L, ByteArray(4097) { 'a'.code.toByte() })
        }.isInstanceOf(PayloadTooLargeError::class.java)

        // Self-suspend rejected 409 + audited denial.
        assertThatThrownBy {
            controller.setUserStatus(reqWith(admin), MockHttpServletResponse(), 1L, """{"status":"suspended"}""".toByteArray())
        }.isInstanceOf(ConflictError::class.java).extracting("code").isEqualTo("CANNOT_SUSPEND_SELF")
        assertThat(audit.entries.last().action).isEqualTo("admin.user.status.denied")

        // Suspending another admin rejected 409 + audited denial.
        assertThatThrownBy {
            controller.setUserStatus(reqWith(admin), MockHttpServletResponse(), 4L, """{"status":"suspended"}""".toByteArray())
        }.isInstanceOf(ConflictError::class.java).extracting("code").isEqualTo("ADMIN_STATUS_IMMUTABLE")

        // Missing user rejected 404.
        assertThatThrownBy {
            controller.setUserStatus(reqWith(admin), MockHttpServletResponse(), 999L, """{"status":"suspended"}""".toByteArray())
        }.isInstanceOf(NotFoundError::class.java)

        // Extra field & control chars in reason rejected 400.
        assertThatThrownBy {
            controller.setUserStatus(reqWith(admin), MockHttpServletResponse(), 3L, """{"status":"suspended","extra":1}""".toByteArray())
        }.isInstanceOf(ValidationError::class.java)
        assertThatThrownBy {
            controller.setUserStatus(reqWith(admin), MockHttpServletResponse(), 3L, """{"status":"suspended","reason":"bad\nline"}""".toByteArray())
        }.isInstanceOf(ValidationError::class.java)

        // Suspend learner succeeds, revokes sessions, writes audit.
        val suspended = controller.setUserStatus(
            reqWith(admin),
            MockHttpServletResponse(),
            3L,
            """{"status":"suspended","reason":"policy violation"}""".toByteArray(),
        )
        assertThat(suspended.changed).isTrue()
        assertThat(suspended.status).isEqualTo("suspended")
        assertThat(api.revokeCount).isEqualTo(1)
        assertThat(audit.entries.last().action).isEqualTo("admin.user.status")
        assertThat(audit.entries.last().reason).isEqualTo("policy violation")

        // Replay is idempotent changed=false.
        val replay = controller.setUserStatus(
            reqWith(admin),
            MockHttpServletResponse(),
            3L,
            """{"status":"suspended"}""".toByteArray(),
        )
        assertThat(replay.changed).isFalse()

        // Reactivate succeeds.
        val reactivated = controller.setUserStatus(
            reqWith(admin),
            MockHttpServletResponse(),
            3L,
            """{"status":"active"}""".toByteArray(),
        )
        assertThat(reactivated.changed).isTrue()
        assertThat(reactivated.status).isEqualTo("active")
    }

    @Test
    fun `oidc providers endpoint returns empty list with no-store when unconfigured`() {
        val stubIdentity = object : IdentityApi {
            override fun createUser(domainId: String, username: String, displayName: String, roles: Set<String>, now: Instant): CreatedUser = error("unused")
            override fun createSession(domainId: String, userId: UUID, uid: Long, rawSessionId: String, authMethod: String, ttlSeconds: Long, now: Instant): String = error("unused")
            override fun findValidSessionPrincipal(rawSessionId: String, now: Instant): Principal? = null
            override fun revokeSession(rawSessionId: String) = Unit
            override fun storeOidcState(domainId: String, rawState: String, nonceHash: String, redirectPath: String, ttlSeconds: Long, now: Instant) = Unit
            override fun consumeOidcState(domainId: String, rawState: String, now: Instant): Boolean = false
            override fun sweepExpiredOidcStates(now: Instant, batchSize: Int): Int = 0
            override fun createUserWithPassword(domainId: String, username: String, displayName: String, passwordHash: String, roles: Set<String>, now: Instant): CreatedUser = error("unused")
            override fun findUserByUsername(domainId: String, username: String): UserCredentialRecord? = null
            override fun findUserNameById(domainId: String, userId: UUID): String? = null
            override fun findUserRoles(domainId: String, userId: UUID): Set<String>? = null
            override fun findSessionByRawId(rawSessionId: String, now: Instant): SessionRecord? = null
        }
        val controller = AccountLifecycleController(stubIdentity)
        val res = MockHttpServletResponse()
        val body = controller.oidcProviders(res)
        assertThat(body.providers).isEmpty()
        assertThat(res.getHeader("Cache-Control")).isEqualTo("no-store")
    }
}
