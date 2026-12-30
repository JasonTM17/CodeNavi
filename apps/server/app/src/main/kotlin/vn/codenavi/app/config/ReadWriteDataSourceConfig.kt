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

    @Bean(name = ["primaryDataSource"])
    @FlywayDataSource
    fun primaryDataSource(
        @Value("\${spring.datasource.url}") url: String,
        @Value("\${spring.datasource.username}") username: String,
        @Value("\${spring.datasource.password:}") password: String,
        @Value("\${spring.datasource.hikari.pool-name:codenavi-api-pool}") poolName: String,
        @Value("\${spring.datasource.hikari.maximum-pool-size:16}") maxPoolSize: Int,
        @Value("\${spring.datasource.hikari.minimum-idle:4}") minIdle: Int,
        @Value("\${spring.datasource.hikari.connection-timeout:3000}") connectionTimeout: Long,
        @Value("\${spring.datasource.hikari.idle-timeout:300000}") idleTimeout: Long,
        @Value("\${spring.datasource.hikari.max-lifetime:1800000}") maxLifetime: Long,
        @Value("\${spring.datasource.hikari.leak-detection-threshold:10000}") leakDetectionThreshold: Long,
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
        if (replica == null) return primary
        val routing = ReadWriteRoutingDataSource().apply {
            setTargetDataSources(
                mapOf<Any, Any>(
                    ReadWriteRoutingDataSource.KEY_PRIMARY to primary,
                    ReadWriteRoutingDataSource.KEY_REPLICA to replica,
                ),
            )
            setDefaultTargetDataSource(primary)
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
}
