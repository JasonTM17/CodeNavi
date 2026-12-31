package vn.codenavi.platform.http

import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.slf4j.MDC
import org.springframework.web.filter.OncePerRequestFilter
import vn.codenavi.platform.domain.UuidV7
import java.security.SecureRandom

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
        val incomingTraceparent = request.getHeader(TRACEPARENT_HEADER)?.trim()
        val traceparent = if (!incomingTraceparent.isNullOrEmpty() && isValidTraceparent(incomingTraceparent)) {
            incomingTraceparent
        } else {
            newTraceparent()
        }
        request.setAttribute(ATTR, requestId)
        response.setHeader(HEADER, requestId)
        MDC.put("requestId", requestId)
        MDC.put("traceparent", traceparent)
        try {
            filterChain.doFilter(request, response)
        } finally {
            MDC.remove("requestId")
            MDC.remove("traceparent")
        }
    }

    private fun newTraceparent(): String {
        val random = ByteArray(24)
        RANDOM.nextBytes(random)
        val traceId = random.copyOfRange(0, 16).joinToString("") { "%02x".format(it) }
        val spanId = random.copyOfRange(16, 24).joinToString("") { "%02x".format(it) }
        return "00-$traceId-$spanId-01"
    }

    companion object {
        const val HEADER = "X-Request-Id"
        const val TRACEPARENT_HEADER = "traceparent"
        const val ATTR = "codenavi.requestId"
        private val SAFE_ID = Regex("^[A-Za-z0-9._-]{8,64}$")
        private val SAFE_TRACEPARENT = Regex("^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$")
        private val RANDOM = SecureRandom()

        private fun isValidTraceparent(value: String): Boolean {
            if (!SAFE_TRACEPARENT.matches(value)) return false
            val traceId = value.substring(3, 35)
            val spanId = value.substring(36, 52)
            return traceId.any { it != '0' } && spanId.any { it != '0' }
        }
    }
}
