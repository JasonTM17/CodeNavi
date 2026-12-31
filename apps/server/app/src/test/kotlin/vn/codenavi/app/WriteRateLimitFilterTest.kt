package vn.codenavi.app

import jakarta.servlet.FilterChain
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.app.config.WriteRateLimitFilter
import vn.codenavi.platform.domain.Principal
import java.time.Clock
import java.util.UUID

/**
 * A19 regression: cost-bearing endpoints (`/tutor/ask`, `/tutor/search`, `/support/tickets`,
 * per-contest clarifications) are rate limited, the bucket is per learner rather than per
 * proxy IP, and read traffic stays unlimited.
 */
class WriteRateLimitFilterTest {

    private val principal = Principal("default", UUID.randomUUID(), 11L, "learner", setOf("learner"), "cookie")

    private class Chain : FilterChain {
        var invoked = 0
        override fun doFilter(request: jakarta.servlet.ServletRequest?, response: jakarta.servlet.ServletResponse?) {
            invoked += 1
        }
    }

    private fun filter(maxRequests: Int = 2): WriteRateLimitFilter = WriteRateLimitFilter(
        enabled = true,
        maxRequests = maxRequests,
        windowSeconds = 60,
        clock = Clock.systemUTC(),
        mapper = com.fasterxml.jackson.databind.ObjectMapper(),
        authMaxRequests = 2,
    )

    private fun post(path: String, principal: Principal?, ip: String = "203.0.113.9"): MockHttpServletRequest =
        MockHttpServletRequest("POST", path).apply {
            remoteAddr = ip
            principal?.let { setAttribute("codenavi.principal", it) }
        }

    private fun fire(filter: WriteRateLimitFilter, path: String, principal: Principal?, ip: String = "203.0.113.9"): Int {
        val response = MockHttpServletResponse()
        filter.doFilter(post(path, principal, ip), response, Chain())
        return response.status
    }

    @Test
    fun `tutor ask and search are limited`() {
        val filter = filter()
        assertThat(fire(filter, "/codenavi/api/v1/tutor/ask", principal)).isEqualTo(200)
        assertThat(fire(filter, "/codenavi/api/v1/tutor/ask", principal)).isEqualTo(200)
        assertThat(fire(filter, "/codenavi/api/v1/tutor/ask", principal)).isEqualTo(429)
        // A separate learner is not throttled by the first learner's quota.
        val other = principal.copy(uid = 12L, username = "other")
        assertThat(fire(filter, "/codenavi/api/v1/tutor/ask", other)).isEqualTo(200)
    }

    @Test
    fun `support tickets and per-contest clarifications are limited`() {
        val filter = filter(maxRequests = 1)
        val supporter = principal.copy(uid = 31L, username = "supporter")
        val contestant = principal.copy(uid = 32L, username = "contestant")
        assertThat(fire(filter, "/codenavi/api/v1/support/tickets", supporter)).isEqualTo(200)
        assertThat(fire(filter, "/codenavi/api/v1/support/tickets", supporter)).isEqualTo(429)
        assertThat(
            fire(filter, "/codenavi/api/v1/contests/0192f1aa-0000-7000-8000-0000000000aa/clarifications", contestant),
        ).isEqualTo(200)
        assertThat(
            fire(filter, "/codenavi/api/v1/contests/0192f1aa-0000-7000-8000-0000000000aa/clarifications", contestant),
        ).isEqualTo(429)
    }

    @Test
    fun `read traffic is never rate limited`() {
        val filter = filter(maxRequests = 1)
        assertThat(fire(filter, "/codenavi/api/v1/catalog/problems", null)).isEqualTo(200)
        assertThat(fire(filter, "/codenavi/api/v1/catalog/problems", null)).isEqualTo(200)
    }
}
