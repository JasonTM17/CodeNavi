package vn.codenavi.integration

import org.springframework.test.context.ActiveProfiles
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.testcontainers.containers.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName

/**
 * Shared singleton PostgreSQL 17 Testcontainer configured with OJ durability flags.
 * Never touches host port 5432 or any real .env file.
 */
@ActiveProfiles("test")
abstract class Postgres17IntegrationSupport {
    companion object {
        init {
            // V0025 date-literal partitions require a UTC session timezone (pgjdbc inherits JVM TZ).
            java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"))
        }

        @JvmStatic
        val postgres: PostgreSQLContainer<*> = PostgreSQLContainer(
            DockerImageName.parse("postgres:17-alpine"),
        )
            .withDatabaseName("codenavi_test")
            .withUsername("codenavi_migrator")
            .withPassword("test-only-ephemeral-secret")
            .withEnv("POSTGRES_INITDB_ARGS", "--data-checksums --encoding=UTF8 --locale=C")
            .withEnv("TZ", "UTC")
            .withCommand(
                "postgres",
                "-c", "timezone=UTC",
                "-c", "fsync=on",
                "-c", "full_page_writes=on",
                "-c", "wal_compression=zstd",
                "-c", "transaction_timeout=30s",
                "-c", "idle_in_transaction_session_timeout=10s",
                "-c", "statement_timeout=10s",
                "-c", "lock_timeout=2000ms",
                "-c", "shared_preload_libraries=pg_stat_statements",
            )
            .apply { start() }

        @JvmStatic
        @DynamicPropertySource
        fun registerProps(registry: DynamicPropertyRegistry) {
            registry.add("spring.datasource.url") { "${postgres.jdbcUrl}&prepareThreshold=0" }
            registry.add("spring.datasource.username") { postgres.username }
            registry.add("spring.datasource.password") { postgres.password }
            // C09: Flyway always runs direct on :5432 as the migrator role.
            registry.add("codenavi.datasource.direct.url") { "${postgres.jdbcUrl}&prepareThreshold=0" }
            registry.add("codenavi.datasource.direct.username") { postgres.username }
            registry.add("codenavi.datasource.direct.password") { postgres.password }
            registry.add("spring.flyway.enabled") { "true" }
            registry.add("codenavi.session-secret") { "integration-test-secret-0123456789abcdef" }
            // Tests that need worker-token auth set their own @TestPropertySource token; the API
            // role keeps SecretStartupValidator independent of that per-test value.
            registry.add("codenavi.role") { "api" }
            // A10: the test profile document disables the requeue sweeper by default;
            // JudgingRequeueSchedulerIntegrationTest overrides it via @TestPropertySource.
        }
    }
}
