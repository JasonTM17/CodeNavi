package vn.codenavi.app.worker

import org.assertj.core.api.Assertions.assertThatNoException
import org.junit.jupiter.api.Test
import org.mockito.Mockito.any
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.verify
import org.mockito.Mockito.verifyNoInteractions
import org.mockito.Mockito.`when`
import org.springframework.jdbc.core.simple.JdbcClient

/**
 * A30 regression: the audit partition maintenance runs against the shared SQL function, clamps the
 * rolling window, and never lets a maintenance failure escape into the scheduler thread.
 */
class AuditPartitionSchedulerTest {

    @Test
    fun `disabled scheduler performs no database work`() {
        val jdbc = mock(JdbcClient::class.java)
        AuditPartitionScheduler(jdbc, enabled = false, monthsAhead = 3).ensurePartitions()
        verifyNoInteractions(jdbc)
    }

    @Test
    fun `maintenance calls the shared function with the clamped window`() {
        val jdbc = mock(JdbcClient::class.java)
        val statement = mock(JdbcClient.StatementSpec::class.java)
        @Suppress("UNCHECKED_CAST")
        val query = mock(JdbcClient.MappedQuerySpec::class.java) as JdbcClient.MappedQuerySpec<Int>
        `when`(jdbc.sql("SELECT platform.ensure_audit_partitions(:monthsAhead)")).thenReturn(statement)
        `when`(statement.param(any(String::class.java), any())).thenReturn(statement)
        `when`(statement.query(Int::class.java)).thenReturn(query)
        `when`(query.single()).thenReturn(1)

        AuditPartitionScheduler(jdbc, enabled = true, monthsAhead = 500).ensurePartitions()

        // The requested 500 months is clamped to the SQL function's documented 0..60 range.
        verify(statement).param("monthsAhead", 60)
        verify(statement, never()).param("monthsAhead", 500)
        verify(statement).query(Int::class.java)
        verify(query).single()
    }

    @Test
    fun `a failing maintenance call is swallowed`() {
        val jdbc = mock(JdbcClient::class.java)
        `when`(jdbc.sql(any(String::class.java))).thenThrow(IllegalStateException("db down"))
        assertThatNoException().isThrownBy {
            AuditPartitionScheduler(jdbc, enabled = true, monthsAhead = 3).ensurePartitions()
        }
    }
}
