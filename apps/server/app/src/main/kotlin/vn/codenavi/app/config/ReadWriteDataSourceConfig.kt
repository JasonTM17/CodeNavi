package vn.codenavi.app.config

import com.zaxxer.hikari.HikariDataSource
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.autoconfigure.flyway.FlywayDataSource
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Primary
import org.springframework.jdbc.datasource.LazyConnectionDataSourceProxy
import org.springframework.jdbc.datasource.lookup.AbstractRoutingDataSource
import org.springframework.transaction.support.TransactionSynchronizationManager
import vn.codenavi.platform.postgres.RoleSwitchingDataSource
import javax.sql.DataSource

/**
 * Routes @Transactional(readOnly = true) work to the optional async PostgreSQL 17
 * read replica pool while pinning writes and Flyway migrations strictly to primary.
 * When CODENAVI_PG_REPLICA_URL is blank, all traffic stays on the single primary pool.
 */
open class ReadWriteRoutingDataSource : AbstractRoutingDataSource() {
    override fun determineCurrentLookupKey(): Any =
        if (TransactionSynchronizationManager.isCurrentTransactionReadOnly()) KEY_REPLICA else KEY_PRIMARY

    companion object {
        const val KEY_PRIMARY = "primary"
        const val KEY_REPLICA = "replica"
    }
}

data class DataSourceTopology(
    val readReplicaRoutingEnabled: Boolean,
    val primaryPoolName: String,
    val replicaPoolName: String?,
)

@Configuration
class ReadWriteDataSourceConfig {

    /**
     * A22: the API pool. No longer the Flyway source: the default URL is PgBouncer `:6432`
     * (transaction pooling), where a migration's session/system state is not guaranteed to stay on
     * one backend connection.
     */
    @Bean(name = ["primaryDataSource"])
    fun primaryDataSource(
        @Value("\${spring.datasource.url}") url: String,
        @Value("\${spring.datasource.username}") username: String,
        @Value("\${spring.datasource.password:}") password: String,
        @Value("\${spring.datasource.hikari.pool-name:codenavi-api-pool}") poolName: String,
        @Value("\${spring.datasource.hikari.maximum-pool-size:16}") maxPoolSize: Int,
        @Value("\${spring.datasource.hikari.minimum-idle:4}") minIdle: Int,
        @Value("\${spring.datasource.hikari.connection-timeout:4000}") connectionTimeout: Long,
        @Value("\${spring.datasource.hikari.idle-timeout:300000}") idleTimeout: Long,
        @Value("\${spring.datasource.hikari.max-lifetime:1800000}") maxLifetime: Long,
        @Value("\${spring.datasource.hikari.leak-detection-threshold:10000}") leakDetectionThreshold: Long,
        @Value("\${spring.datasource.hikari.connection-init-sql:}") connectionInitSql: String,
    ): HikariDataSource = HikariDataSource().apply {
        this.jdbcUrl = url
        this.username = username
        this.password = password
        this.poolName = poolName
        this.maximumPoolSize = maxPoolSize
        this.minimumIdle = minIdle
        this.connectionTimeout = connectionTimeout
        this.idleTimeout = idleTimeout
        this.maxLifetime = maxLifetime
        this.leakDetectionThreshold = leakDetectionThreshold
        // Session-level tuning only (production leaves this blank): the integration suite raises
        // `lock_timeout` globally to surface lock waits, while a blocking advisory lock must wait
        // like it does in production.
        this.connectionInitSql = connectionInitSql.ifBlank { null }
    }

    @Bean(name = ["flywayDataSource"], destroyMethod = "close")
    @FlywayDataSource
    fun flywayDataSource(
        @Value("\${codenavi.datasource.direct.url:}") directUrl: String,
        @Value("\${codenavi.datasource.direct.username:}") directUser: String,
        @Value("\${codenavi.datasource.direct.password:}") directPassword: String,
        @Value("\${spring.datasource.url}") springUrl: String,
        @Value("\${spring.datasource.username}") springUser: String,
        @Value("\${spring.datasource.password:}") springPassword: String,
        @Value("\${codenavi.cache.notify.enabled:false}") notifyEnabled: Boolean,
        @Value("\${codenavi.datasource.flyway.maximum-pool-size:2}") maxPoolSize: Int,
    ): HikariDataSource {
        val url = resolveFlywayUrl(directUrl, springUrl)
        if (notifyEnabled && directUrl.isBlank()) {
            throw IllegalStateException(
                "CODENAVI_PG_DIRECT_URL is required when codenavi.cache.notify.enabled=true " +
                    "(Flyway and LISTEN/NOTIFY must bypass the PgBouncer transaction pool)",
            )
        }
        if (directUrl.isBlank() && url.contains(":6432")) {
            LOG.warn(
                "Flyway is using the PgBouncer transaction pool ({}); set CODENAVI_PG_DIRECT_URL to run " +
                    "migrations on a direct PostgreSQL session",
                url,
            )
        }
        return HikariDataSource().apply {
            this.jdbcUrl = url
            val useDirect = directUrl.isNotBlank()
            this.username = if (useDirect) directUser.ifBlank { springUser } else springUser
            this.password = if (useDirect) directPassword.ifBlank { springPassword } else springPassword
            this.poolName = "codenavi-flyway-pool"
            this.maximumPoolSize = maxPoolSize.coerceAtLeast(1)
            this.minimumIdle = 1
            this.connectionTimeout = 10_000
        }
    }

    @Bean(destroyMethod = "close")
    fun replicaDataSource(
        @Qualifier("primaryDataSource") primary: HikariDataSource,
        @Value("\${codenavi.datasource.replica.url:}") replicaUrl: String,
        @Value("\${codenavi.datasource.replica.username:}") replicaUser: String,
        @Value("\${codenavi.datasource.replica.password:}") replicaPassword: String,
        @Value("\${codenavi.datasource.replica.maximum-pool-size:16}") replicaMaxPoolSize: Int,
    ): HikariDataSource? {
        if (replicaUrl.isBlank()) return null
        return HikariDataSource().apply {
            this.jdbcUrl = replicaUrl
            this.username = replicaUser.ifBlank { primary.username }
            this.password = replicaPassword.ifBlank { primary.password }
            this.poolName = "codenavi-replica-pool"
            this.maximumPoolSize = replicaMaxPoolSize.coerceAtLeast(1)
            this.minimumIdle = 2.coerceAtMost(replicaMaxPoolSize.coerceAtLeast(1))
            this.connectionTimeout = primary.connectionTimeout
            this.validationTimeout = primary.connectionTimeout.coerceAtLeast(1000L)
            this.idleTimeout = primary.idleTimeout
            this.maxLifetime = primary.maxLifetime
            this.leakDetectionThreshold = primary.leakDetectionThreshold
            this.isReadOnly = true
        }
    }

    @Bean
    @Primary
    fun dataSource(
        @Qualifier("primaryDataSource") primary: HikariDataSource,
        @Qualifier("replicaDataSource") replica: HikariDataSource?,
    ): DataSource {
        if (replica == null) return RoleSwitchingDataSource(primary)
        val routing = ReadWriteRoutingDataSource().apply {
            setTargetDataSources(
                mapOf<Any, Any>(
                    ReadWriteRoutingDataSource.KEY_PRIMARY to RoleSwitchingDataSource(primary),
                    ReadWriteRoutingDataSource.KEY_REPLICA to RoleSwitchingDataSource(replica),
                ),
            )
            setDefaultTargetDataSource(RoleSwitchingDataSource(primary))
            afterPropertiesSet()
        }
        return LazyConnectionDataSourceProxy(routing)
    }

    @Bean
    fun dataSourceTopology(
        @Qualifier("primaryDataSource") primary: HikariDataSource,
        @Value("\${codenavi.datasource.replica.url:}") replicaUrl: String,
    ): DataSourceTopology = DataSourceTopology(
        readReplicaRoutingEnabled = replicaUrl.isNotBlank(),
        primaryPoolName = primary.poolName,
        replicaPoolName = if (replicaUrl.isNotBlank()) "codenavi-replica-pool" else null,
    )

    companion object {
        private val LOG = org.slf4j.LoggerFactory.getLogger(ReadWriteDataSourceConfig::class.java)

        /** A22: Flyway runs on the explicit direct URL; only a blank direct URL falls back to the API URL. */
        fun resolveFlywayUrl(directUrl: String, springUrl: String): String {
            val direct = directUrl.trim()
            return if (direct.isNotEmpty()) direct else springUrl.trim()
        }
    }
}
