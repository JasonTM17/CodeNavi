package vn.codenavi.app.system

import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.core.Ordered
import org.springframework.core.annotation.Order
import org.springframework.stereotype.Component
import org.springframework.web.filter.OncePerRequestFilter

/**
 * C22: records the fixed-allowlist `codenavi_http_o1_request_duration_seconds` histogram.
 * Raw paths/query strings/headers are never used as tags; unknown paths collapse to "other".
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 20)
class CodenaviHttpMetricsFilter(
    private val metrics: CodenaviMetrics,
) : OncePerRequestFilter() {
    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        val started = System.nanoTime()
        try {
            filterChain.doFilter(request, response)
        } finally {
            val elapsedSeconds = (System.nanoTime() - started) / 1_000_000_000.0
            metrics.recordHttpRequestDuration(routeBucket(request), elapsedSeconds)
        }
    }

    private fun routeBucket(request: HttpServletRequest): String {
        val method = request.method.uppercase()
        val path = request.requestURI.orEmpty().trimEnd('/')
        val route = when (path) {
            "/codenavi/api/v1/problems" -> "/codenavi/api/v1/problems"
            "/codenavi/api/v1/submissions" -> "/codenavi/api/v1/submissions"
            "/codenavi/api/v1/leaderboard" -> "/codenavi/api/v1/leaderboard"
            "/codenavi/api/v1/leaderboard/practice" -> "/codenavi/api/v1/leaderboard/practice"
            "/codenavi/api/v1/game/weekly" -> "/codenavi/api/v1/game/weekly"
            "/codenavi/api/v1/game/profile" -> "/codenavi/api/v1/game/profile"
            else -> "other"
        }
        if (route == "other") return route
        if (route == "/codenavi/api/v1/submissions" && method != "GET" && method != "POST") return "other"
        return route
    }
}
