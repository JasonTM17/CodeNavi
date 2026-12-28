package vn.codenavi.platform.domain

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import java.time.Instant

class PlatformDomainTest {
    @Test
    fun `UuidV7 generates monotonic RFC 9562 version 7 UUIDs`() {
        val now = Instant.parse("2027-01-04T03:00:00Z")
        val ids = (1..200).map { UuidV7.generate(now) }
        ids.forEach { assertThat(it.version()).isEqualTo(7) }
        assertThat(ids.distinct()).hasSize(200)
        assertThat(ids.map { it.toString() }).isSorted
        assertThat(UuidV7.extractEpochMillis(ids.first())).isEqualTo(now.toEpochMilli())
    }

    @Test
    fun `CanonicalJson sorts keys and normalizes negative zero`() {
        val a = CanonicalJson.canonicalize("""{"b": -0.0, "a": [2, 1]}""")
        val b = CanonicalJson.canonicalize("""{ "a":[2,1], "b": 0 }""")
        assertThat(a).isEqualTo(b).isEqualTo("""{"a":[2,1],"b":0}""")
    }

    @Test
    fun `CanonicalJson rejects excessive nesting depth`() {
        val deep = "[".repeat(70) + "0" + "]".repeat(70)
        assertThatThrownBy { CanonicalJson.canonicalize(deep) }
            .isInstanceOf(ValidationError::class.java)
    }

    @Test
    fun `VietnamTime computes exact half-open ISO week window`() {
        // Sunday 2027-01-03 23:30 VN = 2027-01-03 16:30 UTC -> belongs to week starting Mon 2026-12-28 00:00 VN
        val sundayLateVn = Instant.parse("2027-01-03T16:30:00Z")
        val win = VietnamTime.isoWeekWindowOf(sundayLateVn)
        assertThat(win.startDay.toString()).isEqualTo("2026-12-28")
        assertThat(win.weekStartUtc).isEqualTo(Instant.parse("2026-12-27T17:00:00Z"))
        assertThat(win.weekEndUtc).isEqualTo(Instant.parse("2027-01-03T17:00:00Z"))
    }
}
