package vn.codenavi.app.config

/**
 * ARCH-03: fleet-shared fixed-window counter behind [WriteRateLimitFilter]'s local guard.
 *
 * The in-process map stays the fast path; this sink is the cross-instance budget used when no
 * Redis limiter is configured. Implementations must never throw for an unavailable backend:
 * they return `null`, which the filter treats as "fail open" (exactly the pre-ARCH-03 behaviour
 * of a single-JVM bucket).
 */
fun interface SharedRateLimitBucket {
    /**
     * Counts one hit in the shared window and returns the new shared total.
     *
     * @return the inclusive hit count after this request, or `null` when the shared backend is
     *   unavailable.
     */
    fun hit(bucketKey: String, windowStartEpochSec: Long, expiresAtEpochSec: Long): Int?
}
