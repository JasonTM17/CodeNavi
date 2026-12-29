package vn.codenavi.support.domain

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test

class TicketStatusPolicyTest {
    @Test
    fun `validates allowed statuses and transitions`() {
        assertThat(TicketStatusPolicy.VALID_STATUSES)
            .containsExactlyInAnyOrder("open", "triaging", "resolved", "closed")
        assertThat(TicketStatusPolicy.isValidStatus("triaging")).isTrue()
        assertThat(TicketStatusPolicy.isValidStatus("triaged")).isFalse()

        assertThat(TicketStatusPolicy.isAllowedTransition("open", "triaging")).isTrue()
        assertThat(TicketStatusPolicy.isAllowedTransition("open", "resolved")).isTrue()
        assertThat(TicketStatusPolicy.isAllowedTransition("triaging", "resolved")).isTrue()
        assertThat(TicketStatusPolicy.isAllowedTransition("triaging", "closed")).isTrue()
        assertThat(TicketStatusPolicy.isAllowedTransition("triaging", "open")).isFalse()
        assertThat(TicketStatusPolicy.isAllowedTransition("closed", "triaging")).isFalse()
        assertThat(TicketStatusPolicy.isAllowedTransition("closed", "resolved")).isFalse()
        assertThat(TicketStatusPolicy.isAllowedTransition("closed", "open")).isTrue()
        assertThat(TicketStatusPolicy.isAllowedTransition("resolved", "open")).isTrue()
    }

    @Test
    fun `validates category slugs`() {
        assertThat(TicketStatusPolicy.isValidCategory("bug_report")).isTrue()
        assertThat(TicketStatusPolicy.isValidCategory("judge-error")).isTrue()
        assertThat(TicketStatusPolicy.isValidCategory("")).isFalse()
        assertThat(TicketStatusPolicy.isValidCategory("Bad Category")).isFalse()
        assertThat(TicketStatusPolicy.isValidCategory("../escape")).isFalse()
    }
}
