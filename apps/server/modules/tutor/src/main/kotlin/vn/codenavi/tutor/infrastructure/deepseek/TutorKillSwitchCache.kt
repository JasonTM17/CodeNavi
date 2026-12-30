package vn.codenavi.tutor.infrastructure.deepseek

import vn.codenavi.tutor.api.TutorApi
import java.time.Clock
import java.util.concurrent.atomic.AtomicReference

/**
 * Bounded-TTL cache for `tutor.runtime_flags` (`tutor_llm_enabled`).
 * TTL is capped at 15,000 ms so DB kill-switch flips take effect well inside the 60 s SLA.
 * Fails closed (`false`) on any exception.
 */
class TutorKillSwitchCache(
    private val tutorApi: TutorApi,
    private val ttlMs: Long = 15_000L,
    private val clock: Clock = Clock.systemUTC(),
    private val flagKey: String = FLAG_KEY,
) {
    private data class Snapshot(val enabled: Boolean, val expiresAtMs: Long)

    private val boundedTtlMs = ttlMs.coerceIn(0L, MAX_TTL_MS)
    private val cached = AtomicReference<Snapshot?>(null)

    fun isEnabled(): Boolean {
        val nowMs = clock.millis()
        val current = cached.get()
        if (current != null && nowMs < current.expiresAtMs) {
            return current.enabled
        }
        val fresh = try {
            tutorApi.readRuntimeFlag(flagKey)
        } catch (_: RuntimeException) {
            false // fail-closed on DB errors
        }
        cached.set(Snapshot(enabled = fresh, expiresAtMs = nowMs + boundedTtlMs))
        return fresh
    }

    fun invalidate() {
        cached.set(null)
    }

    companion object {
        const val FLAG_KEY = "tutor_llm_enabled"
        const val MAX_TTL_MS = 15_000L
    }
}
