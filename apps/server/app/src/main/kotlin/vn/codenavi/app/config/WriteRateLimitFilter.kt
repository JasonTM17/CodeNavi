package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.web.filter.OncePerRequestFilter
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.http.ErrorBody
import vn.codenavi.platform.http.ErrorEnvelope
import vn.codenavi.platform.http.RequestIdFilter
import java.time.Clock
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Bounded in-process fixed-window rate limiter protecting write-heavy judging endpoints
 * (POST /submissions, POST /runs, POST /game/runs) without touching read-heavy catalog traffic.
 */
class WriteRateLimitFilter(
    private val enabled: Boolean,
    private val maxRequests: Int,
    private val windowSeconds: Long,
    private val clock: Clock,
    private val mapper: ObjectMapper,
    private val maxBuckets: Int = 10_000,
) : OncePerRequestFilter() {

    private data class Bucket(
        val windowStartEpochSec: Long,
        val count: AtomicInteger = AtomicInteger(0),
    )

    private val buckets = ConcurrentHashMap<String, Bucket>()
    private val pruneCounter = AtomicInteger(0)

    override fun shouldNotFilter(request: HttpServletRequest): Boolean {
        if (!enabled || maxRequests <= 0 || windowSeconds <= 0) return true
        if (!request.method.equals("POST", ignoreCase = true)) return true
        val uri = request.requestURI
        return uri !in PROTECTED_PATHS
    }

    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        val nowSec = clock.instant().epochSecond
        val windowStart = (nowSec / windowSeconds) * windowSeconds
        if (buckets.size > maxBuckets || pruneCounter.incrementAndGet() % 256 == 0) {
            pruneExpired(windowStart)
        }
        val principal = request.getAttribute("codenavi.principal") as? Principal
        val key = if (principal != null) {
            "u:${principal.domainId}:${principal.uid}"
        } else {
            "ip:${request.remoteAddr.orEmpty()}"
        }
        val bucket = buckets.compute(key) { _, existing ->
            if (existing == null || existing.windowStartEpochSec != windowStart) {
                Bucket(windowStart)
            } else {
                existing
            }
        }!!
        if (bucket.count.incrementAndGet() > maxRequests) {
            val retryAfter = ((windowStart + windowSeconds) - nowSec).coerceAtLeast(1L)
            val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
            response.status = 429
            response.contentType = "application/json; charset=utf-8"
            response.setHeader("Cache-Control", "no-store")
            response.setHeader("Retry-After", retryAfter.toString())
            response.writer.write(mapper.writeValueAsString(ErrorEnvelope(ErrorBody("RATE_LIMITED", reqId))))
            return
        }
        filterChain.doFilter(request, response)
    }

    private fun pruneExpired(currentWindowStart: Long) {
        buckets.entries.removeIf { it.value.windowStartEpochSec < currentWindowStart }
        if (buckets.size > maxBuckets) {
            val iter = buckets.entries.iterator()
            var removed = 0
            val target = buckets.size - (maxBuckets / 2)
            while (iter.hasNext() && removed < target) {
                iter.next()
                iter.remove()
                removed++
            }
        }
    }

    companion object {
        private val PROTECTED_PATHS = setOf(
            "/codenavi/api/v1/submissions",
            "/codenavi/api/v1/runs",
            "/codenavi/api/v1/game/runs",
        )
    }
}
