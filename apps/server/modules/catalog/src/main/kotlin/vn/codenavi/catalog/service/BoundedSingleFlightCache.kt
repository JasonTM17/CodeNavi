package vn.codenavi.catalog.service

import java.time.Duration
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Thread-safe bounded LRU + TTL cache with per-key single-flight coalescing.
 * Concurrent cold requests for the same key share one in-flight loader invocation,
 * and failures/exceptions are never cached.
 */
class BoundedSingleFlightCache<K : Any, V : Any>(
    private val maxSize: Int,
    ttl: Duration,
    private val ticker: () -> Long = System::nanoTime,
) {
    private data class CacheEntry<V>(
        val value: V,
        val expiresAtNanos: Long,
    )

    init {
        require(maxSize > 0) { "maxSize must be positive" }
        require(!ttl.isNegative && !ttl.isZero) { "ttl must be positive" }
    }

    private val ttlNanos: Long = ttl.toNanos()
    private val lock = ReentrantLock()
    private var invalidationEpoch: Long = 0L
    private val entries = object : LinkedHashMap<K, CacheEntry<V>>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, CacheEntry<V>>): Boolean =
            size > maxSize
    }
    private val inFlight = HashMap<K, CompletableFuture<V>>()

    fun get(key: K, loader: () -> V): V {
        var leaderFuture: CompletableFuture<V>? = null
        var followerFuture: CompletableFuture<V>? = null
        var startEpoch = 0L

        lock.withLock {
            val now = ticker()
            val cached = entries[key]
            if (cached != null) {
                // Wrap-safe comparison for System.nanoTime() monotonicity.
                if (now - cached.expiresAtNanos < 0L) {
                    return cached.value
                }
                entries.remove(key)
            }
            val existing = inFlight[key]
            if (existing != null) {
                followerFuture = existing
            } else {
                startEpoch = invalidationEpoch
                leaderFuture = CompletableFuture<V>().also { inFlight[key] = it }
            }
        }

        val follower = followerFuture
        if (follower != null) {
            return try {
                follower.join()
            } catch (ex: CompletionException) {
                throw ex.cause ?: ex
            }
        }

        // Leaving the lock always produces exactly one role: the follower handled above, or the leader.
        val future = checkNotNull(leaderFuture) {
            "single-flight cache must have either a follower or a leader future for the requested key"
        }
        return try {
            val loaded = loader()
            lock.withLock {
                // Never repopulate cache if an invalidation happened while this loader was in flight.
                if (invalidationEpoch == startEpoch) {
                    entries[key] = CacheEntry(loaded, ticker() + ttlNanos)
                }
                inFlight.remove(key, future)
            }
            future.complete(loaded)
            loaded
        } catch (t: Throwable) {
            lock.withLock {
                inFlight.remove(key, future)
            }
            future.completeExceptionally(t)
            throw t
        }
    }

    fun invalidate(predicate: (K) -> Boolean) {
        lock.withLock {
            invalidationEpoch += 1L
            entries.keys.removeIf(predicate)
        }
    }

    fun invalidateAll() {
        lock.withLock {
            invalidationEpoch += 1L
            entries.clear()
        }
    }

    fun size(): Int = lock.withLock { entries.size }

    companion object {
        /**
         * Escapes delimiter characters (`%`, `|`, `:`) so composite cache keys isolated by
         * `(domainId, viewerScope, viewerRole, revision)` remain strictly injective.
         */
        fun escapeKeySegment(raw: String): String = buildString(raw.length) {
            for (ch in raw) {
                when (ch) {
                    '%' -> append("%25")
                    '|' -> append("%7C")
                    ':' -> append("%3A")
                    '\r' -> append("%0D")
                    '\n' -> append("%0A")
                    else -> append(ch)
                }
            }
        }

        fun isolatedKey(
            domainId: String,
            viewerScope: String,
            viewerRole: String,
            revision: String,
            resourceId: String,
        ): String = buildString {
            append(escapeKeySegment(domainId))
            append('|')
            append(escapeKeySegment(viewerScope))
            append(':')
            append(escapeKeySegment(viewerRole))
            append(':')
            append(escapeKeySegment(revision))
            append('|')
            append(escapeKeySegment(resourceId))
        }
    }
}
