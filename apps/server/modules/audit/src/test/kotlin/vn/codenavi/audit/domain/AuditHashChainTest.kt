package vn.codenavi.audit.domain

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.time.Instant

class AuditHashChainTest {
    @Test
    fun `hash chain is deterministic and detects any metadata mutation`() {
        val ts = Instant.parse("2027-01-04T03:00:00Z")
        val h1 = AuditHashChain.computeHash(null, "default", 1L, "admin", "problem.publish", "problem", "10", ts, mapOf("a" to 1, "b" to 2))
        val h2 = AuditHashChain.computeHash(null, "default", 1L, "admin", "problem.publish", "problem", "10", ts, mapOf("b" to 2, "a" to 1))
        val hTampered = AuditHashChain.computeHash(null, "default", 1L, "admin", "problem.publish", "problem", "10", ts, mapOf("a" to 9, "b" to 2))
        assertThat(h1).isEqualTo(h2).hasSize(64)
        assertThat(hTampered).isNotEqualTo(h1)
    }
}
