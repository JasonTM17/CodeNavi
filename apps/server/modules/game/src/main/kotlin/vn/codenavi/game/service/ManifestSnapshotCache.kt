package vn.codenavi.game.service

import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

/**
 * A23: bounded, TTL-scoped memo for the catalog-derived campaign manifest.
 *
 * `GameService.deriveManifestFromCatalog` walks up to 20 catalog pages sequentially and used to run
 * on every profile/map/weekly/level request. The derived campaign only changes when published
 * problems change, so a short snapshot is enough: one full walk per domain per TTL instead of one
 * per request. The entry cap keeps an abused domain set from growing the map without bound.
 */
internal class ManifestSnapshotCache<T>(
    private val ttlSeconds: Long = 60,
    private val maxEntries: Int = 256,
    private val clock: () -> Instant = { Instant.now() },
) {
    private val entries = ConcurrentHashMap<String, Entry<T>>()

    fun get(key: String, loader: () -> T): T {
        val now = clock()
        entries[key]?.takeIf { now.isBefore(it.expiresAt) }?.let { return it.value }
        val loaded = loader()
        if (entries.size >= maxEntries) entries.clear()
        entries[key] = Entry(loaded, now.plusSeconds(ttlSeconds))
        return loaded
    }

    internal fun size(): Int = entries.size

    private data class Entry<T>(val value: T, val expiresAt: Instant)
}
