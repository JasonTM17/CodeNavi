package vn.codenavi.support.domain

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test

class TicketSummaryPolicyTest {
    @Test
    fun `truncates by unicode code points without splitting surrogate pairs`() {
        val prefix = "a".repeat(499)
        val emoji = "\uD83D\uDE80" // U+1F680 (rocket, 2 UTF-16 code units, 1 code point)
        val input = prefix + emoji + "tail"

        val truncated = TicketSummaryPolicy.truncateSummary(input)
        assertThat(truncated).isEqualTo(prefix + emoji)
        assertThat(truncated.codePointCount(0, truncated.length)).isEqualTo(500)
        assertThat(Character.isHighSurrogate(truncated.last())).isFalse()
    }

    @Test
    fun `leaves short text intact and handles boundary values`() {
        assertThat(TicketSummaryPolicy.truncateSummary("ok")).isEqualTo("ok")
        assertThat(TicketSummaryPolicy.truncateSummary("")).isEqualTo("")
        assertThat(TicketSummaryPolicy.truncateSummary("abc", 0)).isEqualTo("")
    }
}
