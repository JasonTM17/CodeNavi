package vn.codenavi.platform.postgres

/** C09: least-privilege PostgreSQL group roles (V0013 + V0026) selected per transaction flow. */
enum class DatabaseRole(val roleName: String) {
    API_PUBLIC("role_api_public"),
    SUBMISSION_RW("role_submission_rw"),
    JUDGING_RW("role_judging_rw"),
    STAFF_RO("role_staff_ro"),
    AUDIT_RW("role_audit_rw"),
    ;
}

/**
 * Thread-bound flow role. `SET LOCAL ROLE` is issued at the start of each connection's
 * transaction, so PgBouncer `pool_mode = transaction` automatically resets it on commit/rollback.
 */
object DatabaseRoleContext {
    private val holder = ThreadLocal<DatabaseRole?>()

    fun current(): DatabaseRole = holder.get() ?: DatabaseRole.API_PUBLIC

    fun set(role: DatabaseRole) {
        holder.set(role)
    }

    fun clear() {
        holder.remove()
    }

    fun <T> withRole(role: DatabaseRole, block: () -> T): T {
        val previous = holder.get()
        holder.set(role)
        try {
            return block()
        } finally {
            if (previous == null) holder.remove() else holder.set(previous)
        }
    }
}
