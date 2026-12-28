package vn.codenavi.platform.postgres

import org.springframework.jdbc.core.simple.JdbcClient

/**
 * Transaction-scoped advisory locks safe for PgBouncer pool_mode=transaction.
 * Never use session-level pg_advisory_lock().
 */
object AdvisoryLocks {
    fun lockInTransaction(jdbc: JdbcClient, lockKey: String) {
        jdbc.sql("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))")
            .param("key", lockKey)
            .query(Any::class.java)
            .optional()
    }
}
