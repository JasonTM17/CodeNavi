package vn.codenavi.app.config

import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.platform.postgres.DatabaseRole
import vn.codenavi.platform.postgres.DatabaseRoleContext
import java.sql.Timestamp
import java.time.Instant

/**
 * ARCH-03: PostgreSQL-backed fleet bucket over the existing `platform.rate_limits` table
 * (V0012 `PRIMARY KEY (bucket_key, window_start)`). One statement per gated request:
 *
 * 1. prunes up to a bounded batch of expired rows through the existing
 *    `idx_rate_limits_expires` index (never an unbounded scan),
 * 2. upserts the current window and increments the shared hit count,
 * 3. returns the new shared total for the filter's decision.
 *
 * Role grants: `role_api_public` already holds SELECT/INSERT/UPDATE/DELETE on
 * `platform.rate_limits` (V0026), so no grant is widened here. Requests that run under
 * `role_submission_rw` (all `/submissions*` writes) deliberately have no DML outside the
 * `submission` schema, so the bucket statement selects the shared-kernel API role for itself
 * instead of widening that flow role. `SET LOCAL ROLE` is transaction-scoped and reset by
 * [RoleSwitchingDataSource] as usual.
 *
 * Unavailable datastore: return `null` (fail open). The caller keeps the local in-memory guard.
 */
class PostgresRateLimitBucket(
    private val jdbc: JdbcClient,
) : SharedRateLimitBucket {
    private val logger = LoggerFactory.getLogger(PostgresRateLimitBucket::class.java)

    override fun hit(bucketKey: String, windowStartEpochSec: Long, expiresAtEpochSec: Long): Int? =
        try {
            DatabaseRoleContext.withRole(DatabaseRole.API_PUBLIC) {
                jdbc.sql(UPSERT_SQL)
                    .param("bucketKey", bucketKey)
                    .param("windowStart", Timestamp.from(Instant.ofEpochSecond(windowStartEpochSec)))
                    .param("expiresAt", Timestamp.from(Instant.ofEpochSecond(expiresAtEpochSec)))
                    .query(Int::class.java)
                    .optional()
                    .orElse(null)
            }
        } catch (ex: RuntimeException) {
            logger.debug("shared rate-limit bucket unavailable; falling back to the in-memory guard", ex)
            null
        }

    private companion object {
        /**
         * `hits` increments are row-serialized by the (bucket_key, window_start) primary key, so a
         * fleet never exceeds the window budget. The prune deletes at most 200 already-expired
         * rows (`expires_at <= :windowStart`) per statement through `idx_rate_limits_expires`, so
         * neither an IP-spray key population nor history can grow the table without bound.
         */
        const val UPSERT_SQL = """
            WITH pruned AS (
                DELETE FROM platform.rate_limits
                WHERE ctid IN (
                    SELECT ctid FROM platform.rate_limits
                    WHERE expires_at <= :windowStart
                    ORDER BY expires_at ASC
                    LIMIT 200
                )
                RETURNING 1
            )
            INSERT INTO platform.rate_limits (bucket_key, window_start, hits, expires_at)
            VALUES (:bucketKey, :windowStart, 1, :expiresAt)
            ON CONFLICT (bucket_key, window_start) DO UPDATE
            SET hits = platform.rate_limits.hits + 1,
                expires_at = EXCLUDED.expires_at
            RETURNING hits
        """
    }
}

@Configuration
class RateLimitBucketConfiguration {
    /**
     * `codenavi.rate-limit.shared-bucket-enabled=false` keeps the limiter per-instance.
     *
     * `codenavi.redis.url` selects the shape of the shared budget:
     *
     * - set: [RedisRateLimitBucket] is the primary decision and this PostgreSQL bucket stays the
     *   durable cross-replica fallback ([CompositeRateLimitBucket]),
     * - empty (the default): the bean is exactly the PostgreSQL bucket it was before, so a
     *   deployment with no Redis (and every existing test that autowires this bean) is unchanged,
     *   and nothing about Redis is constructed until a URI exists.
     */
    @Bean
    @ConditionalOnProperty(
        prefix = "codenavi.rate-limit",
        name = ["shared-bucket-enabled"],
        havingValue = "true",
        matchIfMissing = true,
    )
    fun sharedRateLimitBucket(
        jdbc: JdbcClient,
        @Value("\${codenavi.redis.url:}") redisUrl: String,
        @Value("\${codenavi.redis.connect-timeout-ms:500}") connectTimeoutMs: Int,
        @Value("\${codenavi.redis.read-timeout-ms:500}") readTimeoutMs: Int,
    ): SharedRateLimitBucket {
        val postgres = PostgresRateLimitBucket(jdbc)
        val trimmed = redisUrl.trim()
        if (trimmed.isEmpty()) return postgres
        return CompositeRateLimitBucket(
            primary = RedisRateLimitBucket(
                endpoint = RedisEndpoint.parse(trimmed),
                connectTimeoutMs = connectTimeoutMs.coerceAtLeast(MIN_TIMEOUT_MS),
                readTimeoutMs = readTimeoutMs.coerceAtLeast(MIN_TIMEOUT_MS),
            ),
            fallback = postgres,
        )
    }

    private companion object {
        /** A sub-50ms budget cannot cover a loopback round trip and would fail open constantly. */
        const val MIN_TIMEOUT_MS = 50
    }
}
