package vn.codenavi.tutor.infrastructure.postgres

import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.jdbc.core.simple.JdbcClient
import java.lang.reflect.Proxy
import java.math.BigDecimal
import java.time.Instant
import java.time.LocalDate

class PostgresTutorRepositoryTest {
    private val unusedJdbc: JdbcClient = Proxy.newProxyInstance(
        JdbcClient::class.java.classLoader,
        arrayOf(JdbcClient::class.java),
    ) { _, method, _ -> error("JdbcClient.${method.name} must not be called for invalid budget") } as JdbcClient

    @Test
    fun `reserveBudget rejects zero or negative estimatedMaxUsd before touching database`() {
        val repo = PostgresTutorRepository(unusedJdbc)
        val day = LocalDate.of(2027, 1, 4)
        val now = Instant.parse("2027-01-04T00:00:00Z")

        assertThatThrownBy {
            repo.reserveBudget("scope", day, "req-0", "default", 1L, BigDecimal.ZERO, now)
        }.isInstanceOf(IllegalArgumentException::class.java)

        assertThatThrownBy {
            repo.reserveBudget("scope", day, "req-neg", "default", 1L, BigDecimal("-0.50"), now)
        }.isInstanceOf(IllegalArgumentException::class.java)
    }
}
