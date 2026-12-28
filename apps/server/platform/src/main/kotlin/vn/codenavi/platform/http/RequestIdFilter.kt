package vn.codenavi.platform.http

import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.slf4j.MDC
import org.springframework.web.filter.OncePerRequestFilter
import vn.codenavi.platform.domain.UuidV7

class RequestIdFilter : OncePerRequestFilter() {
    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        val incoming = request.getHeader(HEADER)?.trim()
        val requestId = if (!incoming.isNullOrEmpty() && SAFE_ID.matches(incoming)) {
            incoming
        } else {
            UuidV7.generate().toString()
        }
        request.setAttribute(ATTR, requestId)
        response.setHeader(HEADER, requestId)
        MDC.put("requestId", requestId)
        try {
            filterChain.doFilter(request, response)
        } finally {
            MDC.remove("requestId")
        }
    }

    companion object {
        const val HEADER = "X-Request-Id"
        const val ATTR = "codenavi.requestId"
        private val SAFE_ID = Regex("^[A-Za-z0-9._-]{8,64}$")
    }
}
