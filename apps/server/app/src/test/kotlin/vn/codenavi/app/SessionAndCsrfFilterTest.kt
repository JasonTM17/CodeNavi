package vn.codenavi.app

import jakarta.servlet.FilterChain
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.mockito.Mockito
import org.mockito.Mockito.mock
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.app.config.SessionAndCsrfFilter
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.Principal
import java.time.Clock
import java.util.UUID

/**
 * A19 regression: a cookie-authenticated unsafe request is accepted only when the header,
 * the cookie and `HMAC(sessionSecret, "codenavi-csrf:" + sid)` are the same value, so a CSRF
 * cookie planted by a sibling subdomain (cookie tossing) can never pass the double submit.
 */
class SessionAndCsrfFilterTest {

    private val principal = Principal("default", UUID.randomUUID(), 7L, "alice", setOf("learner"), "cookie")

    private class Chain : FilterChain {
        var invoked = false
        override fun doFilter(request: jakarta.servlet.ServletRequest?, response: jakarta.servlet.ServletResponse?) {
            invoked = true
        }
    }

    private fun filter(tokenFor: (String) -> String): SessionAndCsrfFilter {
        val identityApi = java.lang.reflect.Proxy.newProxyInstance(
            IdentityApi::class.java.classLoader,
            arrayOf(IdentityApi::class.java),
        ) { _, method, _ ->
            when (method.name) {
                "findValidSessionPrincipal" -> principal
                "toString" -> "identity-stub"
                "hashCode" -> 0
                "equals" -> false
                else -> null
            }
        } as IdentityApi
        return SessionAndCsrfFilter(
            identityApi,
            Clock.systemUTC(),
            com.fasterxml.jackson.databind.ObjectMapper(),
            csrfTokenFor = tokenFor,
        )
    }

    private fun request(sid: String, cookieToken: String, headerToken: String): MockHttpServletRequest =
        MockHttpServletRequest("POST", "/codenavi/api/v1/submissions").apply {
            addHeader("X-CodeNavi-CSRF", headerToken)
            setCookies(
                jakarta.servlet.http.Cookie("codenavi_sid", sid),
                jakarta.servlet.http.Cookie("codenavi_csrf", cookieToken),
            )
        }

    @Test
    fun `matching header cookie and session-bound token is accepted`() {
        val chain = Chain()
        filter { sid -> if (sid == "sid-1") "token-1" else "token-x" }
            .doFilter(request("sid-1", "token-1", "token-1"), MockHttpServletResponse(), chain)
        assertThat(chain.invoked).isTrue()
    }

    @Test
    fun `self-consistent header and cookie that do not match the session binding are refused`() {
        val chain = Chain()
        val response = MockHttpServletResponse()
        filter { "token-1" }
            .doFilter(request("sid-1", "planted", "planted"), response, chain)
        assertThat(chain.invoked).isFalse()
        assertThat(response.status).isEqualTo(403)
        assertThat(response.contentAsString).contains("CSRF_INVALID")
    }

    @Test
    fun `token bound to another session is refused`() {
        val chain = Chain()
        val response = MockHttpServletResponse()
        filter { sid -> if (sid == "sid-2") "token-2" else "token-1" }
            .doFilter(request("sid-2", "token-1", "token-1"), response, chain)
        assertThat(chain.invoked).isFalse()
        assertThat(response.status).isEqualTo(403)
    }
}
