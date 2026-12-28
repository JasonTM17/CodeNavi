package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.core.annotation.Order
import org.springframework.security.config.annotation.web.builders.HttpSecurity
import org.springframework.security.config.http.SessionCreationPolicy
import org.springframework.security.web.SecurityFilterChain
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter
import org.springframework.web.filter.OncePerRequestFilter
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
    ): SecurityFilterChain {
        return http
            .csrf { it.disable() } // Custom constant-time X-CodeNavi-CSRF filter matches Node contract.
            .sessionManagement { it.sessionCreationPolicy(SessionCreationPolicy.STATELESS) }
            .headers { headers ->
                headers.frameOptions { it.deny() }
                headers.contentTypeOptions { }
            }
            .addFilterBefore(RequestIdFilter(), UsernamePasswordAuthenticationFilter::class.java)
            .addFilterAfter(SessionAndCsrfFilter(identityApi, clock, mapper), RequestIdFilter::class.java)
            .authorizeHttpRequests { it.anyRequest().permitAll() }
            .build()
    }
}

class SessionAndCsrfFilter(
    private val identityApi: IdentityApi,
    private val clock: Clock,
    private val mapper: ObjectMapper,
) : OncePerRequestFilter() {

    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        val authHeader = request.getHeader("Authorization")
        val hasBearer = !authHeader.isNullOrBlank() && authHeader.startsWith("Bearer ", ignoreCase = true)
        if (hasBearer) {
            val token = authHeader.substring(7).trim()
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

        val method = request.method.uppercase()
        val isUnsafe = method !in SAFE_METHODS && request.requestURI.startsWith("/codenavi/api/v1/")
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
                val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
                response.status = HttpServletResponse.SC_FORBIDDEN
                response.contentType = "application/json; charset=utf-8"
                response.setHeader("Cache-Control", "no-store")
                response.writer.write(mapper.writeValueAsString(ErrorEnvelope(ErrorBody("CSRF_INVALID", reqId))))
                return
            }
        }

        filterChain.doFilter(request, response)
    }

    companion object {
        const val EXPECTED_AUDIENCE = "codenavi-api"
        private val SAFE_METHODS = setOf("GET", "HEAD", "OPTIONS")
    }
}
