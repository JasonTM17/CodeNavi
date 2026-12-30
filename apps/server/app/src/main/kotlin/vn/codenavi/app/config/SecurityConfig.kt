package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.beans.factory.annotation.Value
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.core.annotation.Order
import org.springframework.core.env.Environment
import org.springframework.security.config.annotation.web.builders.HttpSecurity
import org.springframework.security.config.http.SessionCreationPolicy
import org.springframework.security.web.SecurityFilterChain
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter
import org.springframework.web.filter.OncePerRequestFilter
import org.springframework.web.util.UrlPathHelper
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.http.ErrorBody
import vn.codenavi.platform.http.ErrorEnvelope
import vn.codenavi.platform.http.RequestIdFilter
import java.time.Clock

@Configuration
class SecurityConfig {

    @Bean
    @Order(1)
    fun apiFilterChain(
        http: HttpSecurity,
        identityApi: IdentityApi,
        clock: Clock,
        mapper: ObjectMapper,
        environment: Environment,
        @Value("\${codenavi.rate-limit.enabled:true}") rateLimitEnabled: Boolean,
        @Value("\${codenavi.rate-limit.max-requests:120}") rateLimitMaxRequests: Int,
        @Value("\${codenavi.rate-limit.auth-max-requests:60}") rateLimitAuthMaxRequests: Int,
        @Value("\${codenavi.rate-limit.window-seconds:60}") rateLimitWindowSeconds: Long,
        @Value("\${codenavi.metrics-token:}") metricsToken: String = "",
    ): SecurityFilterChain {
        val active = environment.activeProfiles.map { it.lowercase() }.toSet()
        val hasProdLike = active.any { it in PROD_LIKE_PROFILES }
        val allowPublicPrometheus = !hasProdLike && active.any { it in DEV_OR_TEST_PROFILES }
        return http
            .csrf { it.disable() } // Custom constant-time X-CodeNavi-CSRF filter matches Node contract.
            .sessionManagement { it.sessionCreationPolicy(SessionCreationPolicy.STATELESS) }
            .headers { headers ->
                headers.frameOptions { it.deny() }
                headers.contentTypeOptions { }
            }
            .addFilterBefore(RequestIdFilter(), UsernamePasswordAuthenticationFilter::class.java)
            .addFilterAfter(AntiAiSecurityHeadersFilter(), RequestIdFilter::class.java)
            .addFilterAfter(
                SessionAndCsrfFilter(identityApi, clock, mapper, allowPublicPrometheus, metricsToken),
                AntiAiSecurityHeadersFilter::class.java,
            )
            .addFilterAfter(
                WriteRateLimitFilter(
                    enabled = rateLimitEnabled,
                    maxRequests = rateLimitMaxRequests,
                    windowSeconds = rateLimitWindowSeconds,
                    clock = clock,
                    mapper = mapper,
                    authMaxRequests = rateLimitAuthMaxRequests,
                ),
                SessionAndCsrfFilter::class.java,
            )
            .authorizeHttpRequests { it.anyRequest().permitAll() }
            .build()
    }

    companion object {
        private val DEV_OR_TEST_PROFILES = setOf("dev", "test", "local")
        private val PROD_LIKE_PROFILES = setOf("prod", "production", "staging")
    }
}

class SessionAndCsrfFilter(
    private val identityApi: IdentityApi,
    private val clock: Clock,
    private val mapper: ObjectMapper,
    private val allowPublicPrometheus: Boolean = false,
    private val metricsToken: String = "",
) : OncePerRequestFilter() {

    private val urlPathHelper = UrlPathHelper()

    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        val appPath = normalizedPath(request)
        val authHeader = request.getHeader("Authorization")
        val hasBearer = !authHeader.isNullOrBlank() && authHeader.startsWith("Bearer ", ignoreCase = true)
        if (hasBearer) {
            val token = authHeader.substring(7).trim()
            if (isMetricsPath(appPath) && metricsToken.isNotBlank() &&
                CryptoDigest.constantTimeEquals(token, metricsToken)
            ) {
                filterChain.doFilter(request, response)
                return
            }
            val principal = identityApi.findValidBearerPrincipal(token, EXPECTED_AUDIENCE, clock.instant())
            if (principal == null) {
                val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
                response.status = HttpServletResponse.SC_UNAUTHORIZED
                response.contentType = "application/json; charset=utf-8"
                response.setHeader("Cache-Control", "no-store")
                response.writer.write(mapper.writeValueAsString(ErrorEnvelope(ErrorBody("TOKEN_INVALID", reqId))))
                return
            }
            request.setAttribute("codenavi.principal", principal)
            if (!allowPublicPrometheus && isMetricsPath(appPath) && !principal.isStaff()) {
                writeJsonError(request, response, HttpServletResponse.SC_FORBIDDEN, "PERMISSION_DENIED")
                return
            }
            filterChain.doFilter(request, response)
            return
        }

        val sid = request.cookies?.firstOrNull { it.name == "codenavi_sid" }?.value
        val cookiePrincipal = if (!sid.isNullOrBlank()) {
            identityApi.findValidSessionPrincipal(sid, clock.instant())
        } else {
            null
        }
        if (cookiePrincipal != null) {
            request.setAttribute("codenavi.principal", cookiePrincipal)
        }

        if (!allowPublicPrometheus && isMetricsPath(appPath) && (cookiePrincipal == null || !cookiePrincipal.isStaff())) {
            val status = if (cookiePrincipal == null) HttpServletResponse.SC_UNAUTHORIZED else HttpServletResponse.SC_FORBIDDEN
            val code = if (cookiePrincipal == null) "AUTHENTICATION_REQUIRED" else "PERMISSION_DENIED"
            writeJsonError(request, response, status, code)
            return
        }

        val method = request.method.uppercase()
        val isUnsafe = method !in SAFE_METHODS && appPath.startsWith("/codenavi/api/v1/")
        // CSRF applies to established cookie sessions only: a fresh login/register
        // (or a stale/revoked sid cookie) cannot mutate an authenticated session,
        // while any cookie-authenticated unsafe request (including logout and
        // account switching) must present the matching double-submit token.
        if (isUnsafe && cookiePrincipal != null) {
            val csrfHeader = request.getHeader("X-CodeNavi-CSRF")
            val csrfCookie = request.cookies?.firstOrNull { it.name == "codenavi_csrf" }?.value
            if (csrfHeader.isNullOrBlank() || csrfCookie.isNullOrBlank() ||
                !CryptoDigest.constantTimeEquals(csrfHeader, csrfCookie)
            ) {
                writeJsonError(request, response, HttpServletResponse.SC_FORBIDDEN, "CSRF_INVALID")
                return
            }
        }

        filterChain.doFilter(request, response)
    }

    private fun normalizedPath(request: HttpServletRequest): String {
        val raw = urlPathHelper.getPathWithinApplication(request)
        if (raw.isBlank()) return "/"
        return raw.replace(Regex("/+"), "/")
    }

    private fun isMetricsPath(path: String): Boolean =
        path == "/actuator/prometheus" || path.startsWith("/actuator/prometheus/") ||
            path == "/codenavi/api/v1/system/metrics" || path == "/system/metrics" || path == "/metrics"

    private fun writeJsonError(
        request: HttpServletRequest,
        response: HttpServletResponse,
        status: Int,
        code: String,
    ) {
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        response.status = status
        response.contentType = "application/json; charset=utf-8"
        response.setHeader("Cache-Control", "no-store")
        response.writer.write(mapper.writeValueAsString(ErrorEnvelope(ErrorBody(code, reqId))))
    }

    companion object {
        const val EXPECTED_AUDIENCE = "codenavi-api"
        private val SAFE_METHODS = setOf("GET", "HEAD", "OPTIONS")
    }
}
