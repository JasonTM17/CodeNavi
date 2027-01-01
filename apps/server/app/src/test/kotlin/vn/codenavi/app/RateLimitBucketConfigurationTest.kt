package vn.codenavi.app

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.boot.test.context.runner.ApplicationContextRunner
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.jdbc.datasource.DriverManagerDataSource
import vn.codenavi.app.config.CompositeRateLimitBucket
import vn.codenavi.app.config.PostgresRateLimitBucket
import vn.codenavi.app.config.RateLimitBucketConfiguration
import vn.codenavi.app.config.SharedRateLimitBucket

/**
 * ARCH-03: the Redis bucket is optional infrastructure. These assertions cover the wiring shape
 * only (property binding, condition, bean type); the Redis *protocol* and the Lua *semantics* are
 * covered by [RedisRateLimitBucketTest] and the real-Redis
 * [vn.codenavi.integration.RedisRateLimitBucketIntegrationTest], and a full application boot with
 * `CODENAVI_REDIS_URL` set is not asserted here.
 */
class RateLimitBucketConfigurationTest {

    private val unusedJdbc: JdbcClient = JdbcClient.create(
        DriverManagerDataSource("jdbc:postgresql://127.0.0.1:1/none?connectTimeout=1", "nobody", "nothing"),
    )

    private fun contextRunner() = ApplicationContextRunner()
        .withBean(JdbcClient::class.java, { unusedJdbc })
        .withUserConfiguration(RateLimitBucketConfiguration::class.java)

    @Test
    fun `without a redis uri the shared bucket stays exactly the postgresql bucket`() {
        contextRunner()
            .withPropertyValues("codenavi.redis.url=")
            .run { context ->
                assertThat(context).hasSingleBean(SharedRateLimitBucket::class.java)
                assertThat(context.getBean(SharedRateLimitBucket::class.java))
                    .`as`("no Redis is constructed until a URI exists")
                    .isInstanceOf(PostgresRateLimitBucket::class.java)
            }
    }

    @Test
    fun `a redis uri makes redis primary with the postgresql bucket as the durable fallback`() {
        contextRunner()
            .withPropertyValues("codenavi.redis.url=redis://:secret@redis-cache:6380/2")
            .run { context ->
                assertThat(context).hasSingleBean(SharedRateLimitBucket::class.java)
                assertThat(context.getBean(SharedRateLimitBucket::class.java))
                    .isInstanceOf(CompositeRateLimitBucket::class.java)
            }
    }

    @Test
    fun `the existing switch still disables the shared bucket entirely`() {
        contextRunner()
            .withPropertyValues(
                "codenavi.rate-limit.shared-bucket-enabled=false",
                "codenavi.redis.url=redis://127.0.0.1:6379",
            )
            .run { context -> assertThat(context).doesNotHaveBean(SharedRateLimitBucket::class.java) }
    }
}
