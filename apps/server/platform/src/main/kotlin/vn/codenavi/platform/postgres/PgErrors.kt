package vn.codenavi.platform.postgres

import java.sql.SQLException

/**
 * Inspects nested causes for exact PostgreSQL SQLSTATE codes.
 */
object PgErrors {
    const val LOCK_NOT_AVAILABLE = "55P03"
    const val UNIQUE_VIOLATION = "23505"
    const val CHECK_VIOLATION = "23514"
    const val INSUFFICIENT_PRIVILEGE = "42501"
    const val SERIALIZATION_FAILURE = "40001"

    fun sqlStateOf(error: Throwable): String? {
        var cur: Throwable? = error
        while (cur != null) {
            if (cur is SQLException && !cur.sqlState.isNullOrBlank()) {
                return cur.sqlState
            }
            cur = cur.cause
        }
        return null
    }

    fun isLockNotAvailable(error: Throwable): Boolean = sqlStateOf(error) == LOCK_NOT_AVAILABLE
    fun isUniqueViolation(error: Throwable): Boolean = sqlStateOf(error) == UNIQUE_VIOLATION
    fun isCheckViolation(error: Throwable): Boolean = sqlStateOf(error) == CHECK_VIOLATION
    fun isInsufficientPrivilege(error: Throwable): Boolean = sqlStateOf(error) == INSUFFICIENT_PRIVILEGE
}
