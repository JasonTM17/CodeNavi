package vn.codenavi.platform.domain

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.math.BigDecimal

class CanonicalJsonTest {
    @Test
    fun `strips trailing zeros on BigDecimal values and normalizes zero`() {
        val result = CanonicalJson.canonicalizeObject(
            mapOf(
                "exact" to BigDecimal("10.5000"),
                "whole" to BigDecimal("42.00"),
                "zero" to BigDecimal("0.000"),
                "negZeroDouble" to -0.0,
                "tiny" to BigDecimal("0.00000010"),
            ),
        )
        assertThat(result).isEqualTo("""{"exact":10.5,"negZeroDouble":0,"tiny":0.0000001,"whole":42,"zero":0}""")
    }

    @Test
    fun `preserves canonicalization parity for nested decimals from raw json`() {
        val raw = """{"b":1.000,"a":2.50,"c":0.0}"""
        // Jackson reads decimals as DoubleNode by default; ensure canonical string strips trailing zeros.
        assertThat(CanonicalJson.canonicalize(raw)).isEqualTo("""{"a":2.5,"b":1,"c":0}""")
    }
}
