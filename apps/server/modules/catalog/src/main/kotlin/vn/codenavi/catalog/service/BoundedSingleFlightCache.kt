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

    private val ttlNanos: Long = ttl.toNanos()
    private val lock = ReentrantLock()
    private val entries = object : LinkedHashMap<K, CacheEntry<V>>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, CacheEntry<V>>): Boolean =
            size > maxSize
    }
    private val inFlight = HashMap<K, CompletableFuture<V>>()

    fun get(key: K, loader: () -> V): V {
        var leaderFuture: CompletableFuture<V>? = null
        var followerFuture: CompletableFuture<V>? = null

        lock.withLock {
            val now = ticker()
            val cached = entries[key]
            if (cached != null) {
                if (now < cached.expiresAtNanos) {
                    return cached.value
                }
                entries.remove(key)
            }
            val existing = inFlight[key]
            if (existing != null) {
                followerFuture = existing
            } else {
                leaderFuture = CompletableFuture<V>().also { inFlight[key] = it }
            }
        }

        if (followerFuture != null) {
            return try {
                followerFuture!!.join()
            } catch (ex: CompletionException) {
                throw ex.cause ?: ex
            }
        }

        val future = leaderFuture!!
        return try {
            val loaded = loader()
            lock.withLock {
                entries[key] = CacheEntry(loaded, ticker() + ttlNanos)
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
            entries.keys.removeIf(predicate)
        }
    }

    fun invalidateAll() {
        lock.withLock {
            entries.clear()
        }
    }

    fun size(): Int = lock.withLock { entries.size }
}
