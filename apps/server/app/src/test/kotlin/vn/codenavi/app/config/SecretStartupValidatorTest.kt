package vn.codenavi.app.config

import org.assertj.core.api.Assertions.assertThatCode
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.mock.env.MockEnvironment

/**
 * A30 regression: the startup secret gate now honours `codenavi.role`. A pure worker does not need
 * an HTTP session secret, a pure API does not need a worker token, and an unknown role fails closed
 * instead of silently validating nothing. The worker token may no longer be empty in production.
 */
class SecretStartupValidatorTest {

    private val strongSession = "s".repeat(48)
    private val strongWorker = "w".repeat(32)

    private fun validator(
        profile: String = "prod",
        session: String = strongSession,
        worker: String = strongWorker,
        role: String = "all",
    ) = SecretStartupValidator(
        env = MockEnvironment().apply { setActiveProfiles(profile) },
        sessionSecret = session,
        workerToken = worker,
        role = role,
    )

    @Test
    fun `all-role requires both secrets in production`() {
        assertThatCode { validator().validate() }.doesNotThrowAnyException()
        assertThatThrownBy { validator(session = "").validate() }
            .isInstanceOf(IllegalStateException::class.java)
            .hasMessageContaining("CODENAVI_SESSION_SECRET")
        assertThatThrownBy { validator(worker = "").validate() }
            .isInstanceOf(IllegalStateException::class.java)
            .hasMessageContaining("CODENAVI_WORKER_TOKEN")
    }

    @Test
    fun `api role does not need a worker token and worker role does not need a session secret`() {
        assertThatCode { validator(worker = "", role = "api").validate() }.doesNotThrowAnyException()
        assertThatCode { validator(session = "", role = "worker").validate() }.doesNotThrowAnyException()
    }

    @Test
    fun `default worker token value is rejected for a worker role`() {
        assertThatThrownBy { validator(worker = "dev-worker-token-change-me", role = "judge").validate() }
            .isInstanceOf(IllegalStateException::class.java)
            .hasMessageContaining("CODENAVI_WORKER_TOKEN")
    }

    @Test
    fun `unknown role fails closed`() {
        assertThatThrownBy { validator(role = "api-worker").validate() }
            .isInstanceOf(IllegalStateException::class.java)
            .hasMessageContaining("CODENAVI_ROLE")
    }

    @Test
    fun `dev and test profiles keep synthetic values working`() {
        assertThatCode { validator(profile = "dev", session = "dev", worker = "", role = "all").validate() }
            .doesNotThrowAnyException()
        assertThatCode { validator(profile = "test", session = "", worker = "", role = "all").validate() }
            .doesNotThrowAnyException()
    }
}
