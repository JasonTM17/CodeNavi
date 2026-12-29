package vn.codenavi.app.config

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockFilterChain
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse

class AntiAiSecurityHeadersFilterTest {
    private val filter = AntiAiSecurityHeadersFilter()

    private fun run(path: String, userAgent: String? = null): MockHttpServletResponse {
        val req = MockHttpServletRequest("GET", path)
        if (userAgent != null) req.addHeader("User-Agent", userAgent)
        val res = MockHttpServletResponse()
        filter.doFilter(req, res, MockFilterChain())
        return res
    }

    @Test
    fun `blocks declared AI agents and coding assistants on API routes including double-slash paths`() {
        for (ua in listOf("GPTBot/1.0", "ClaudeBot/1.0", "Cursor/0.45", "Codex/1.0", "Devin/1.0", "FirecrawlAgent/2.0")) {
            val res = run("/codenavi/api/v1/catalog/problems", ua)
            assertThat(res.status).describedAs("UA=$ua").isEqualTo(403)
            assertThat(res.getHeader("Cache-Control")).isEqualTo("no-store")
            assertThat(res.getHeader("X-Robots-Tag")).isEqualTo("noindex, nofollow, noai, noimageai")
            assertThat(res.getHeader("Content-Signal")).isEqualTo("search=yes, ai-train=no, ai-input=no")
        }
        val doubleSlash = run("//codenavi/api//v1/catalog/problems", "Claude-Code/1.0")
        assertThat(doubleSlash.status).isEqualTo(403)
    }

    @Test
    fun `allows normal browsers, QA automation, mobile clients, health probes, and Go workers`() {
        for (ua in listOf(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0",
            "HeadlessChrome/159.0.0.0",
            "okhttp/4.12.0",
            "Go-http-client/1.1",
            "curl/8.7.1",
        )) {
            val res = run("/codenavi/api/v1/catalog/problems", ua)
            assertThat(res.status).describedAs("UA=$ua").isEqualTo(200)
            assertThat(res.getHeader("X-Content-Type-Options")).isEqualTo("nosniff")
            assertThat(res.getHeader("X-Frame-Options")).isEqualTo("DENY")
            assertThat(res.getHeader("Referrer-Policy")).isEqualTo("no-referrer")
        }
        val health = run("/healthz", "GPTBot/1.0")
        assertThat(health.status).isEqualTo(200)
        assertThat(health.getHeader("X-Robots-Tag")).isEqualTo("noai, noimageai")
    }
}
