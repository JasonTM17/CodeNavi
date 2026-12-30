package vn.codenavi.app.config

import io.micrometer.core.instrument.MeterRegistry
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.stereotype.Component
import org.springframework.web.servlet.HandlerInterceptor
import org.springframework.web.servlet.config.annotation.InterceptorRegistry
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer

/**
 * RFC 8594 (`Deprecation`) + RFC 8288 (`Link ... rel="successor-version"`) instrumentation for the
 * exactly `10` API v1 legacy route aliases that survive until Phase 6 (`OVL2-05`, `RT-DEEP-04`).
 *
 * Only those `10` alias paths are matched; `/healthz`, `/readyz`, `/system/health`, `/system/ready`,
 * `/metrics`, `/system/metrics`, `/codenavi/api/v1/system/metrics` and every `WebStaticController`
 * SPA route remain permanent, non-deprecated contracts. Canonical routes are never matched either,
 * because matching is on the full legacy path template (not on a shared prefix).
 */
@Component
class LegacyAliasDeprecationInterceptor(
    private val meterRegistry: MeterRegistry,
) : HandlerInterceptor, WebMvcConfigurer {

    override fun addInterceptors(registry: InterceptorRegistry) {
        registry.addInterceptor(this)
    }

    override fun preHandle(request: HttpServletRequest, response: HttpServletResponse, handler: Any): Boolean {
        val alias = findAlias(request.method, request.requestURI) ?: return true
        response.setHeader(DEPRECATION_HEADER, "true")
        response.setHeader(LINK_HEADER, "<${alias.canonical}>; rel=\"successor-version\"")
        meterRegistry.counter(
            METRIC_NAME,
            "alias", alias.legacy,
            "canonical", alias.canonical,
            "method", alias.method,
        ).increment()
        return true
    }

    companion object {
        const val DEPRECATION_HEADER: String = "Deprecation"
        const val LINK_HEADER: String = "Link"
        const val METRIC_NAME: String = "codenavi.http.legacy_alias.requests"

        private val API_V1_ALIASES: List<Alias> = listOf(
            Alias("GET", "/codenavi/api/v1/admin/audit", "/codenavi/api/v1/admin/audit/logs"),
            Alias("GET", "/codenavi/api/v1/problems", "/codenavi/api/v1/catalog/problems"),
            Alias("GET", "/codenavi/api/v1/problems/{problemId}", "/codenavi/api/v1/catalog/problems/{problemId}"),
            Alias(
                "GET",
                "/codenavi/api/v1/problems/{problemId}/revisions/{revisionId}",
                "/codenavi/api/v1/catalog/problems/{problemId}/revisions/{revisionId}",
            ),
            Alias("POST", "/codenavi/api/v1/problems/{problemId}/bookmark", "/codenavi/api/v1/catalog/problems/{problemId}/bookmark"),
            Alias("GET", "/codenavi/api/v1/session", "/codenavi/api/v1/auth/session"),
            Alias("GET", "/codenavi/api/v1/capabilities", "/codenavi/api/v1/judging/capabilities"),
            Alias("GET", "/codenavi/api/v1/admin/operations", "/codenavi/api/v1/admin/judging/operations"),
            Alias("GET", "/codenavi/api/v1/leaderboard/practice", "/codenavi/api/v1/leaderboard"),
            Alias("POST", "/codenavi/api/v1/runs", "/codenavi/api/v1/submissions/runs"),
        )

        /** The exact `10` instrumented legacy aliases (method + template + canonical successor). */
        fun legacyAliases(): List<Alias> = API_V1_ALIASES

        /** Paths that must never be treated as deprecated; asserted by the contract test. */
        fun permanentPaths(): List<String> = listOf(
            "/healthz",
            "/readyz",
            "/system/health",
            "/system/ready",
            "/metrics",
            "/system/metrics",
            "/codenavi/api/v1/system/metrics",
            "/codenavi/api/v1/auth/session",
            "/codenavi/api/v1/catalog/problems",
            "/codenavi/api/v1/judging/capabilities",
            "/codenavi/api/v1/admin/judging/operations",
            "/codenavi/api/v1/leaderboard",
            "/codenavi/api/v1/submissions/runs",
            "/codenavi/api/v1/admin/audit/logs",
            "/",
            "/codenavi/login",
            "/codenavi/game",
        )

        private fun findAlias(method: String, requestUri: String): Alias? {
            val path = requestUri.substringBefore('?')
            val segments = segmentise(path)
            if (segments.isEmpty()) return null
            val upperMethod = method.uppercase()
            return API_V1_ALIASES.firstOrNull { alias ->
                alias.method == upperMethod && matches(alias.segments, segments)
            }
        }

        private fun segmentise(path: String): List<String> =
            path.split('/').filter { it.isNotEmpty() }

        private fun matches(template: List<String>, actual: List<String>): Boolean {
            if (template.size != actual.size) return false
            for (index in template.indices) {
                val expected = template[index]
                if (expected.startsWith("{") && expected.endsWith("}")) {
                    if (actual[index].isEmpty()) return false
                } else if (expected != actual[index]) {
                    return false
                }
            }
            return true
        }
    }

    /** One instrumented legacy alias: HTTP verb, legacy path template and canonical successor. */
    data class Alias(val method: String, val legacy: String, val canonical: String) {
        val segments: List<String> = legacy.split('/').filter { it.isNotEmpty() }
    }
}
