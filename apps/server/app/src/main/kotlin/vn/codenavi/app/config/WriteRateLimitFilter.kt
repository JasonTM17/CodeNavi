package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.web.filter.OncePerRequestFilter
import org.springframework.web.util.UrlPathHelper
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.http.ErrorBody
import vn.codenavi.platform.http.ErrorEnvelope
import vn.codenavi.platform.http.RequestIdFilter
import java.time.Clock
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Bounded in-process fixed-window rate limiter protecting write-heavy judging endpoints
 * (POST /submissions, POST /submissions/runs, POST /game/runs) without touching read-heavy catalog traffic.
 *
 * ARCH-03: the in-memory bucket is the fast local guard. When a [SharedRateLimitBucket] is wired
 * (PostgreSQL `platform.rate_limits` when no Redis limiter is configured), every allowed request
 * also counts toward the fleet-shared window, so N instances share one budget instead of N.
 * If the shared backend is unavailable the filter fails open to the local guard only, and a
 * bounded circuit breaker stops paying the datastore timeout for every write during an outage.
 */
class WriteRateLimitFilter(
    private val enabled: Boolean,
    private val maxRequests: Int,
    private val windowSeconds: Long,
    private val clock: Clock,
    private val mapper: ObjectMapper,
    private val maxBuckets: Int = 10_000,
    private val authMaxRequests: Int = 60,
    private val sharedBucket: SharedRateLimitBucket? = null,
    private val sharedFailureThreshold: Int = 3,
    private val sharedCooldownMillis: Long = 5_000L,
) : OncePerRequestFilter() {

    private data class Bucket(
        val windowStartEpochSec: Long,
        val count: AtomicInteger = AtomicInteger(0),
    )

    private val urlPathHelper = UrlPathHelper()
    private val buckets = ConcurrentHashMap<String, Bucket>()
    private val pruneCounter = AtomicInteger(0)
    private val sharedFailures = AtomicInteger(0)
    private val sharedCircuitOpenUntilMillis = AtomicLong(0)

    private fun normalizedPath(request: HttpServletRequest): String {
        val raw = urlPathHelper.getPathWithinApplication(request).ifBlank { request.requestURI.orEmpty() }
        val noMatrix = raw.substringBefore(';')
        val collapsed = noMatrix.replace(Regex("/+"), "/")
        return if (collapsed.length > 1 && collapsed.endsWith("/")) collapsed.dropLast(1) else collapsed
    }

    override fun shouldNotFilter(request: HttpServletRequest): Boolean {
        if (!enabled || windowSeconds <= 0) return true
        if (!request.method.equals("POST", ignoreCase = true)) return true
        val limit = limitFor(normalizedPath(request)) ?: return true
        return limit <= 0
    }

    /** A19: exact buckets plus the per-contest clarification collection. */
    private fun limitFor(path: String): Int? = when {
        path in AUTH_PROTECTED_PATHS -> authMaxRequests
        path in PROTECTED_PATHS -> maxRequests
        CLARIFICATION_COLLECTION.matches(path) -> maxRequests
        CONTEST_SUBMISSION.matches(path) -> maxRequests
        else -> null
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
        val path = normalizedPath(request)
        val isAuthPath = path in AUTH_PROTECTED_PATHS
        val limit = limitFor(path) ?: return filterChain.doFilter(request, response)
        val principal = request.getAttribute("codenavi.principal") as? Principal
        // A19: authenticated cost-bearing endpoints are bucketed per learner, so clients
        // sharing one reverse-proxy IP never share a quota; anonymous writes stay per IP.
        val key = if (isAuthPath || principal == null) {
            val scope = if (isAuthPath) "auth" else "write"
            "$scope:ip:${request.remoteAddr.orEmpty()}"
        } else {
            "write:u:${principal.domainId}:${principal.uid}"
        }
        // `ConcurrentHashMap.compute` returns null only when the remapping function returns null;
        // this one always yields a bucket, so the invariant is asserted instead of dereferenced.
        val bucket = requireNotNull(
            buckets.compute(key) { _, existing ->
                if (existing == null || existing.windowStartEpochSec != windowStart) {
                    Bucket(windowStart)
                } else {
                    existing
                }
            },
        ) { "rate-limit bucket for a protected write path must exist after compute" }
        if (bucket.count.incrementAndGet() > limit) {
            writeRateLimited(request, response, windowStart, nowSec)
            return
        }
        // ARCH-03: the local bucket allowed the request; the shared bucket decides whether the
        // fleet-wide budget is already spent. An unavailable shared backend falls back to the
        // local guard (fail open), and a small circuit breaker keeps an outage from costing the
        // datastore timeout on every write.
        if (!sharedBudgetAllows(request, response, key, limit, windowStart, nowSec)) return
        filterChain.doFilter(request, response)
    }

    private fun sharedBudgetAllows(
        request: HttpServletRequest,
        response: HttpServletResponse,
        key: String,
        limit: Int,
        windowStart: Long,
        nowSec: Long,
    ): Boolean {
        val shared = sharedBucket ?: return true
        val nowMillis = clock.millis()
        if (nowMillis < sharedCircuitOpenUntilMillis.get()) return true
        val sharedHits = try {
            shared.hit(key, windowStart, windowStart + windowSeconds)
        } catch (_: RuntimeException) {
            null
        }
        if (sharedHits == null) {
            if (sharedFailures.incrementAndGet() >= sharedFailureThreshold) {
                sharedCircuitOpenUntilMillis.set(nowMillis + sharedCooldownMillis)
                sharedFailures.set(0)
            }
            return true
        }
        sharedFailures.set(0)
        if (sharedHits > limit) {
            writeRateLimited(request, response, windowStart, nowSec)
            return false
        }
        return true
    }

    private fun writeRateLimited(
        request: HttpServletRequest,
        response: HttpServletResponse,
        windowStart: Long,
        nowSec: Long,
    ) {
        val retryAfter = ((windowStart + windowSeconds) - nowSec).coerceAtLeast(1L)
        val reqId = request.getAttribute(RequestIdFilter.ATTR) as? String
        response.status = 429
        response.contentType = "application/json; charset=utf-8"
        response.setHeader("Cache-Control", "no-store")
        response.setHeader("Retry-After", retryAfter.toString())
        response.writer.write(mapper.writeValueAsString(ErrorEnvelope(ErrorBody("RATE_LIMITED", reqId))))
    }

    private fun pruneExpired(currentWindowStart: Long) {
        buckets.entries.removeIf { it.value.windowStartEpochSec < currentWindowStart }
        if (buckets.size > maxBuckets) {
            // Prefer evicting non-auth/unprivileged buckets before active auth limiters so IP spray cannot wipe login limits.
            val iter = buckets.entries.iterator()
            var removed = 0
            val target = buckets.size - (maxBuckets / 2)
            while (iter.hasNext() && removed < target) {
                val entry = iter.next()
                if (!entry.key.startsWith("auth:")) {
                    iter.remove()
                    removed++
                }
            }
            if (buckets.size > maxBuckets) {
                val fallback = buckets.entries.iterator()
                while (fallback.hasNext() && buckets.size > maxBuckets) {
                    fallback.next()
                    fallback.remove()
                }
            }
        }
    }

    companion object {
        private val PROTECTED_PATHS = setOf(
            "/codenavi/api/v1/submissions",
            "/codenavi/api/v1/submissions/runs",
            "/codenavi/api/v1/game/runs",
            // A19: cost-bearing / abuse-prone endpoints previously unprotected.
            "/codenavi/api/v1/tutor/ask",
            "/codenavi/api/v1/tutor/search",
            "/codenavi/api/v1/support/tickets",
        )
        private val CLARIFICATION_COLLECTION = Regex("^/codenavi/api/v1/contests/[^/]+/clarifications$")
        private val CONTEST_SUBMISSION = Regex("^/codenavi/api/v1/contests/[^/]+/submissions$")
        private val AUTH_PROTECTED_PATHS = setOf(
            "/codenavi/api/v1/auth/login",
            "/codenavi/api/v1/auth/register",
            "/codenavi/api/v1/auth/password/change",
            "/codenavi/api/v1/auth/password/forgot",
            "/codenavi/api/v1/auth/password/reset",
            "/codenavi/api/v1/auth/email/update",
            "/codenavi/api/v1/auth/email/verify/request",
            "/codenavi/api/v1/auth/email/verify",
        )
    }
}
