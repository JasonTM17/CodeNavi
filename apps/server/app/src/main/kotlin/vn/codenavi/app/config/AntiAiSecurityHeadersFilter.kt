package vn.codenavi.app.config

import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.core.io.ClassPathResource
import org.springframework.http.HttpHeaders
import org.springframework.web.filter.OncePerRequestFilter
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.util.regex.Pattern

/**
 * Origin defense-in-depth filter implementing prevent-ai-web-check:
 * - Sets baseline security & AI-opt-out headers on all responses.
 * - Rejects declared AI crawlers, coding agents, and scraping frameworks
 *   (from classpath denied-agent-products.txt, 1:1 parity with robots.txt)
 *   on /codenavi/api/ routes with 403 + Cache-Control: no-store.
 * - Never blocks browsers, HeadlessChrome, OkHttp, Go-http-client, health probes,
 *   or internal worker routes. Auth and rate limits remain the real security boundary.
 */
class AntiAiSecurityHeadersFilter(
    private val cspReportOnly: Boolean = false,
) : OncePerRequestFilter() {

    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        response.setHeader("X-Content-Type-Options", "nosniff")
        response.setHeader("X-Frame-Options", "DENY")
        response.setHeader("Referrer-Policy", "no-referrer")
        response.setHeader("Content-Signal", "search=yes, ai-train=no, ai-input=no")
        // C23/C27: origin baseline CSP mirrors the edge policy verbatim. The rollback
        // switch (CODENAVI_CSP_REPORT_ONLY=true) downgrades to Report-Only, never weaker.
        if (cspReportOnly) {
            response.setHeader("Content-Security-Policy-Report-Only", CSP_POLICY)
        } else {
            response.setHeader("Content-Security-Policy", CSP_POLICY)
        }

        val rawUri = request.requestURI.orEmpty()
        val uri = if (rawUri.contains("//")) SLASH_RUN.matcher(rawUri).replaceAll("/") else rawUri
        val isApiOrInternal = uri.startsWith("/codenavi/api/") || uri.startsWith("/internal/")
        response.setHeader(
            "X-Robots-Tag",
            if (isApiOrInternal) "noindex, nofollow, noai, noimageai" else "noai, noimageai",
        )

        val userAgent = request.getHeader(HttpHeaders.USER_AGENT)
        if (uri.startsWith("/codenavi/api/") && !userAgent.isNullOrBlank() && DENIED_AGENT.matcher(userAgent).find()) {
            response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store")
            response.status = HttpServletResponse.SC_FORBIDDEN
            return
        }

        filterChain.doFilter(request, response)
    }

    companion object {
        const val CSP_POLICY: String =
            "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; " +
                "img-src 'self' data:; connect-src 'self'; form-action 'self'; " +
                "frame-ancestors 'none'; object-src 'none'; base-uri 'self'"
        private val SLASH_RUN: Pattern = Pattern.compile("/+")
        private val DENIED_AGENT: Pattern = loadDeniedAgentProducts()

        private fun loadDeniedAgentProducts(): Pattern {
            val resource = ClassPathResource("denied-agent-products.txt")
            val content = try {
                resource.getContentAsString(StandardCharsets.UTF_8)
            } catch (ex: IOException) {
                throw IllegalStateException("Missing denied-agent-products.txt classpath resource", ex)
            }
            val products = content.lineSequence()
                .map { it.trim() }
                .filter { it.isNotEmpty() && !it.startsWith("#") }
                .joinToString("|") { Pattern.quote(it) }
            require(products.isNotEmpty()) { "denied-agent-products.txt must not be empty" }
            return Pattern.compile("(?<![a-z0-9_-])(?:$products)(?![a-z0-9_-])", Pattern.CASE_INSENSITIVE)
        }
    }
}
