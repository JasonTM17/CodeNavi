package vn.codenavi.platform.domain

import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import java.time.Instant
import java.time.LocalDate

/**
 * PROF-01: the canonical digest factory must serialise Kotlin data classes and `java.time`
 * values deterministically. Audit hash chains, contest ETag digests and submission idempotency
 * fingerprints all call [CanonicalJson.canonicalizeObject]; a bare `ObjectMapper()` cannot
 * represent an `Instant` and fails with "Java 8 date/time type not supported by default",
 * which would turn an audit append or scoreboard read into a 500 the moment a caller adds
 * a timestamp to the metadata/payload map.
 */
class CanonicalJsonTemporalValueTest {

    @Test
    fun `canonicalizeObject serialises java time values as deterministic ISO-8601`() {
        val at = Instant.parse("2026-12-31T10:15:30Z")
        val canonical = CanonicalJson.canonicalizeObject(linkedMapOf("b" to at, "a" to 1))
        assertThat(canonical).isEqualTo("""{"a":1,"b":"2026-12-31T10:15:30Z"}""")
        // Insertion order of the source map must never leak into the digest.
        val reordered = CanonicalJson.canonicalizeObject(linkedMapOf("a" to 1, "b" to at))
        assertThat(reordered).isEqualTo(canonical)
    }

    @Test
    fun `canonicalizeObject serialises kotlin data classes with date fields`() {
        val payload = AuditLikeMetadata(action = "publish", occurredOn = LocalDate.parse("2026-12-31"))
        assertThat(CanonicalJson.canonicalizeObject(mapOf("meta" to payload)))
            .isEqualTo("""{"meta":{"action":"publish","occurredOn":"2026-12-31"}}""")
    }

    @Test
    fun `bare ObjectMapper still proves why the shared canonical factory is required`() {
        assertThatThrownBy { ObjectMapper().writeValueAsString(mapOf("at" to Instant.parse("2026-12-31T10:15:30Z"))) }
            .hasMessageContaining("Java 8 date/time type")
    }

    private data class AuditLikeMetadata(val action: String, val occurredOn: LocalDate)
}
