package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import io.micrometer.core.instrument.MeterRegistry
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.actuate.health.HealthIndicator
import org.springframework.context.ApplicationEventPublisher
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.audit.infrastructure.postgres.PostgresAuditRepository
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.authoring.infrastructure.postgres.PostgresAuthoringRepository
import vn.codenavi.catalog.api.CatalogSharedCachePort
import vn.codenavi.catalog.api.NoopCatalogSharedCache
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicRevisionReadPort
import vn.codenavi.catalog.infrastructure.postgres.PostgresCatalogRepository
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.infrastructure.postgres.PostgresContestRepository
import vn.codenavi.game.api.GameApi
import vn.codenavi.game.infrastructure.postgres.PostgresGameRepository
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.controller.AllowedHostsAuthDomainResolver
import vn.codenavi.identity.controller.AuthDomainResolver
import vn.codenavi.identity.infrastructure.postgres.PostgresIdentityRepository
import vn.codenavi.identity.service.AuthService
import vn.codenavi.judging.api.CertificationApi
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.infrastructure.postgres.PostgresCertificationRepository
import vn.codenavi.judging.infrastructure.postgres.PostgresJudgingRepository
import vn.codenavi.leaderboard.infrastructure.postgres.PostgresLeaderboardRepository
import vn.codenavi.submission.api.ContestRecordReadPort
import vn.codenavi.submission.api.LeaderboardRecordReadPort
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.infrastructure.postgres.PostgresSubmissionRepository
import vn.codenavi.tutor.api.TutorApi
import vn.codenavi.tutor.infrastructure.postgres.PostgresTutorRepository
import org.springframework.transaction.support.TransactionTemplate
import java.time.Clock
import java.time.Duration

@Configuration
class AppConfiguration {
    @Bean
    fun systemClock(): Clock = Clock.systemUTC()

    @Bean
    fun objectMapper(): ObjectMapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())
        .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)

    @Bean
    fun auditPort(jdbc: JdbcClient, mapper: ObjectMapper): AuditPort =
        PostgresAuditRepository(jdbc, mapper)

    @Bean
    fun identityApi(
        jdbc: JdbcClient,
        @Value("\${codenavi.session-secret}") sessionSecret: String,
    ): IdentityApi = PostgresIdentityRepository(jdbc, sessionSecret)

    @Bean
    fun authDomainResolver(
        mapper: ObjectMapper,
        @Value("\${codenavi.auth.allowed-hosts:localhost=default,127.0.0.1=default,::1=default}") rawAllowedHosts: String,
    ): AuthDomainResolver =
        AllowedHostsAuthDomainResolver(AllowedHostsAuthDomainResolver.parse(rawAllowedHosts, mapper))

    @Bean
    fun authService(
        identityApi: IdentityApi,
        clock: Clock,
        @Value("\${codenavi.session-secret}") sessionSecret: String,
        @Value("\${codenavi.secure-cookies:true}") secureCookies: Boolean,
    ): AuthService = AuthService(identityApi, clock, sessionSecret, secureCookies)

    @Bean
    fun problemReadPort(jdbc: JdbcClient, mapper: ObjectMapper): ProblemReadPort =
        PostgresCatalogRepository(jdbc, mapper)

    @Bean
    fun publicRevisionReadPort(authoringApi: AuthoringApi): PublicRevisionReadPort =
        PublicRevisionReadAdapter(authoringApi)

    @Bean
    fun catalogSharedCachePort(
        mapper: ObjectMapper,
        @Value("\${codenavi.redis.url:}") redisUrl: String,
        @Value("\${codenavi.redis.connect-timeout-ms:500}") connectTimeoutMs: Int,
        @Value("\${codenavi.redis.read-timeout-ms:500}") readTimeoutMs: Int,
        @Value("\${codenavi.redis.detail-ttl-seconds:300}") detailTtlSeconds: Long,
        @Value("\${codenavi.redis.revision-ttl-seconds:21600}") revisionTtlSeconds: Long,
    ): CatalogSharedCachePort {
        val trimmed = redisUrl.trim()
        if (trimmed.isEmpty()) return NoopCatalogSharedCache
        return RedisCatalogSharedCache(
            endpoint = RedisEndpoint.parse(trimmed),
            objectMapper = mapper,
            detailTtl = Duration.ofSeconds(detailTtlSeconds.coerceAtLeast(1L)),
            revisionTtl = Duration.ofSeconds(revisionTtlSeconds.coerceAtLeast(1L)),
            connectTimeoutMs = connectTimeoutMs.coerceAtLeast(50),
            readTimeoutMs = readTimeoutMs.coerceAtLeast(50),
        )
    }

    @Bean
    fun catalogService(
        problemReadPort: ProblemReadPort,
        publicRevisionReadPort: PublicRevisionReadPort,
        sharedCache: CatalogSharedCachePort,
    ): CatalogService =
        CatalogService(problemReadPort, publicRevisionReadPort, sharedCache)

    @Bean
    fun catalogCacheInvalidationBus(
        jdbc: JdbcClient,
        catalogService: CatalogService,
        mapper: ObjectMapper,
        meterRegistry: MeterRegistry,
        @Value("\${codenavi.datasource.direct.url:}") directPgUrl: String,
        @Value("\${codenavi.datasource.direct.username:}") directPgUser: String,
        @Value("\${codenavi.datasource.direct.password:}") directPgPassword: String,
        @Value("\${spring.datasource.url}") pgUrl: String,
        @Value("\${spring.datasource.username}") pgUser: String,
        @Value("\${spring.datasource.password:}") pgPassword: String,
        @Value("\${codenavi.cache.notify.channel:codenavi_cache_invalidate}") channel: String,
        @Value("\${codenavi.cache.notify.enabled:false}") enabled: Boolean,
        @Value("\${codenavi.cache.notify.reconnect-delay-ms:1000}") reconnectDelayMs: Long,
    ): CatalogCacheInvalidationBus = CatalogCacheInvalidationBus(
        jdbc = jdbc,
        catalogService = catalogService,
        objectMapper = mapper,
        pgUrl = CatalogCacheInvalidationBus.resolveDirectPgUrl(directPgUrl, pgUrl),
        pgUser = directPgUser.ifBlank { pgUser },
        pgPassword = directPgPassword.ifBlank { pgPassword },
        channel = channel,
        enabled = enabled,
        reconnectDelayMs = reconnectDelayMs,
        meterRegistry = meterRegistry,
    )

    /** PROF-02: `/actuator/health` reports the cross-instance invalidation listener state. */
    @Bean
    fun cacheInvalidationListenerHealth(bus: CatalogCacheInvalidationBus): HealthIndicator =
        HealthIndicator { bus.health() }

    @Bean
    fun authoringApi(
        jdbc: JdbcClient,
        auditPort: AuditPort,
        problemReadPort: ProblemReadPort,
        mapper: ObjectMapper,
        eventPublisher: ApplicationEventPublisher,
    ): AuthoringApi = PostgresAuthoringRepository(jdbc, auditPort, mapper, problemReadPort, eventPublisher)

    @Bean
    fun submissionRepository(
        jdbc: JdbcClient,
        mapper: ObjectMapper,
        eventPublisher: ApplicationEventPublisher,
    ): PostgresSubmissionRepository = PostgresSubmissionRepository(jdbc, mapper, eventPublisher)

    @Bean
    fun judgingApi(jdbc: JdbcClient, submissionApi: SubmissionApi, mapper: ObjectMapper): JudgingApi =
        PostgresJudgingRepository(jdbc, submissionApi, mapper)

    @Bean
    fun certificationApi(jdbc: JdbcClient): CertificationApi =
        PostgresCertificationRepository(jdbc)

    @Bean
    fun gameApi(
        jdbc: JdbcClient,
        submissionApi: SubmissionApi,
        transactionTemplate: TransactionTemplate,
    ): GameApi = PostgresGameRepository(jdbc, submissionApi, transactionTemplate)

    @Bean
    fun contestApi(jdbc: JdbcClient, mapper: ObjectMapper): ContestApi = PostgresContestRepository(jdbc, mapper)

    @Bean
    fun leaderboardRepository(
        jdbc: JdbcClient,
        mapper: ObjectMapper,
        contestRecordReadPort: ContestRecordReadPort,
        leaderboardRecordReadPort: LeaderboardRecordReadPort,
        problemReadPort: ProblemReadPort,
        identityApi: IdentityApi,
    ): PostgresLeaderboardRepository = PostgresLeaderboardRepository(
        jdbc = jdbc,
        objectMapper = mapper,
        contestRecordReadPort = contestRecordReadPort,
        leaderboardRecordReadPort = leaderboardRecordReadPort,
        problemReadPort = problemReadPort,
        identityApi = identityApi,
    )

    @Bean
    fun tutorApi(jdbc: JdbcClient): TutorApi = PostgresTutorRepository(jdbc)
}
