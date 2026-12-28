package vn.codenavi.platform.domain

import java.security.SecureRandom
import java.time.Instant
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

/**
 * RFC 9562 monotonic UUIDv7 generator (48-bit Unix epoch ms + 12-bit sequence + 62-bit randomness).
 * Pure domain utility: zero Spring/SQL imports, safe for PostgreSQL primary keys & keyset ordering.
 */
object UuidV7 {
    private val rng = SecureRandom()
    // Packs (timestampMs << 12) | seq12 into a single AtomicLong for lock-free monotonicity.
    private val state = AtomicLong(0L)

    fun generate(now: Instant = Instant.now()): UUID {
        val currentMs = now.toEpochMilli() and 0xFFFF_FFFF_FFFFL
        var packed: Long
        while (true) {
            val prev = state.get()
            val prevMs = prev ushr 12
            val prevSeq = prev and 0xFFFL
            val next = if (currentMs > prevMs) {
                (currentMs shl 12) or (rng.nextInt(16).toLong())
            } else {
                val bumpedSeq = (prevSeq + 1L) and 0xFFFL
                if (bumpedSeq == 0L) {
                    (prevMs + 1L) shl 12
                } else {
                    (prevMs shl 12) or bumpedSeq
                }
            }
            if (state.compareAndSet(prev, next)) {
                packed = next
                break
            }
        }
        val ts = packed ushr 12
        val seq = packed and 0xFFFL
        val msb = (ts shl 16) or (0x7L shl 12) or seq
        val rand = rng.nextLong()
        val lsb = (rand and 0x3FFF_FFFF_FFFF_FFFFL) or (0x2L shl 62) // RFC 4122/9562 variant 10
        return UUID(msb, lsb)
    }

    fun extractEpochMillis(uuid: UUID): Long {
        require(uuid.version() == 7) { "Expected UUIDv7, got version ${uuid.version()}" }
        return uuid.mostSignificantBits ushr 16
    }
}
