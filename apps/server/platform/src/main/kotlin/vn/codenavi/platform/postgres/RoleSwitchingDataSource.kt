package vn.codenavi.platform.postgres

import java.lang.reflect.InvocationHandler
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.lang.reflect.Proxy
import java.sql.CallableStatement
import java.sql.Connection
import java.sql.PreparedStatement
import java.sql.Statement
import java.util.concurrent.atomic.AtomicBoolean
import javax.sql.DataSource

/**
 * C09: wraps the application connection pool so every transaction issued by the
 * `codenavi_app` login runs under an explicit `SET LOCAL ROLE <flow role>` matching the
 * NOINHERIT group-role design. Connections belonging to any other user (for example the
 * migrator/superuser used by tests) are passed through unchanged.
 *
 * Non-transactional JDBC work (autocommit statements) is promoted into a short implicit
 * transaction so `SET LOCAL ROLE` is still transaction-scoped, never a session-scoped role that
 * could leak across PgBouncer pooled clients.
 */
class RoleSwitchingDataSource(
    private val delegate: DataSource,
    private val expectedLoginRole: String = "codenavi_app",
) : DataSource {

    override fun getConnection(): Connection = wrap(delegate.connection)

    override fun getConnection(username: String?, password: String?): Connection =
        wrap(delegate.getConnection(username, password))

    private fun wrap(connection: Connection): Connection {
        if (Proxy.isProxyClass(connection.javaClass)) {
            val handler = Proxy.getInvocationHandler(connection)
            if (handler is RoleConnectionHandler) return connection
        }
        return Proxy.newProxyInstance(
            Connection::class.java.classLoader,
            arrayOf(Connection::class.java),
            RoleConnectionHandler(connection, expectedLoginRole),
        ) as Connection
    }

    override fun getLogWriter() = delegate.logWriter
    override fun setLogWriter(out: java.io.PrintWriter?) = delegate.setLogWriter(out)
    override fun setLoginTimeout(seconds: Int) = delegate.setLoginTimeout(seconds)
    override fun getLoginTimeout(): Int = delegate.loginTimeout
    override fun getParentLogger() = delegate.parentLogger
    override fun <T : Any?> unwrap(iface: Class<T>?): T = delegate.unwrap(iface)
    override fun isWrapperFor(iface: Class<*>?): Boolean = delegate.isWrapperFor(iface)
}

private class RoleConnectionHandler(
    private val delegate: Connection,
    private val expectedLoginRole: String,
) : InvocationHandler {
    private val loginRoleChecked = AtomicBoolean(false)
    @Volatile private var switchingRequired: Boolean = false
    @Volatile private var roleApplied: Boolean = false
    @Volatile private var implicitTx: Boolean = false
    @Volatile private var failed: Boolean = false
    @Volatile private var closed: Boolean = false

    private fun switchingRequired(): Boolean {
        if (!loginRoleChecked.get()) {
            val userName = try {
                delegate.metaData.userName
            } catch (_: Exception) {
                null
            }
            switchingRequired = userName == expectedLoginRole
            loginRoleChecked.set(true)
        }
        return switchingRequired
    }

    private fun ensureRole(connectionProxy: Connection) {
        if (!switchingRequired() || roleApplied) return
        val role = DatabaseRoleContext.current().roleName
        if (delegate.autoCommit) {
            delegate.autoCommit = false
            implicitTx = true
            failed = false
        }
        delegate.createStatement().use { statement ->
            statement.execute("SET LOCAL ROLE $role")
        }
        roleApplied = true
    }

    private fun wrapStatement(created: Any?): Any? {
        if (created !is Statement) return created
        val iface = when (created) {
            is CallableStatement -> CallableStatement::class.java
            is PreparedStatement -> PreparedStatement::class.java
            else -> Statement::class.java
        }
        return Proxy.newProxyInstance(
            iface.classLoader,
            arrayOf(iface),
            StatementHandler(created, this),
        )
    }

    fun markFailed() {
        failed = true
    }

    override fun invoke(proxy: Any, method: Method, args: Array<out Any?>?): Any? {
        val name = method.name
        return try {
            when (name) {
                "createStatement", "prepareStatement", "prepareCall" -> {
                    ensureRole(proxy as Connection)
                    wrapStatement(method.invoke(delegate, *(args ?: emptyArray())))
                }
                "commit" -> {
                    val result = method.invoke(delegate, *(args ?: emptyArray()))
                    if (args == null || args.isEmpty()) {
                        roleApplied = false
                        implicitTx = false
                        failed = false
                    }
                    result
                }
                "rollback" -> {
                    val result = method.invoke(delegate, *(args ?: emptyArray()))
                    if (args == null || args.isEmpty()) {
                        roleApplied = false
                        implicitTx = false
                        failed = false
                    }
                    result
                }
                "setAutoCommit" -> {
                    val result = method.invoke(delegate, *(args ?: emptyArray()))
                    if (args != null && args.size == 1 && args[0] == true) {
                        roleApplied = false
                        implicitTx = false
                    }
                    result
                }
                "close" -> {
                    if (!closed) {
                        closed = true
                        try {
                            if (switchingRequired() && implicitTx && !delegate.autoCommit) {
                                if (failed) delegate.rollback() else delegate.commit()
                                delegate.autoCommit = true
                            }
                        } finally {
                            roleApplied = false
                            implicitTx = false
                            delegate.close()
                        }
                    }
                    null
                }
                "isClosed" -> delegate.isClosed
                "equals" -> proxy === args?.firstOrNull()
                "hashCode" -> System.identityHashCode(proxy)
                "toString" -> "RoleAwareConnection($delegate)"
                else -> method.invoke(delegate, *(args ?: emptyArray()))
            }
        } catch (ex: InvocationTargetException) {
            throw ex.targetException
        }
    }
}

private class StatementHandler(
    private val delegate: Statement,
    private val connectionHandler: RoleConnectionHandler,
) : InvocationHandler {
    override fun invoke(proxy: Any, method: Method, args: Array<out Any?>?): Any? {
        val name = method.name
        return try {
            when (name) {
                "equals" -> proxy === args?.firstOrNull()
                "hashCode" -> System.identityHashCode(proxy)
                "toString" -> "RoleAwareStatement($delegate)"
                else -> method.invoke(delegate, *(args ?: emptyArray()))
            }
        } catch (ex: InvocationTargetException) {
            if (name.startsWith("execute")) connectionHandler.markFailed()
            throw ex.targetException
        } catch (ex: Throwable) {
            if (name.startsWith("execute")) connectionHandler.markFailed()
            throw ex
        }
    }
}
