package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import org.springframework.beans.factory.annotation.Value
import org.springframework.context.ApplicationEventPublisher
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.audit.infrastructure.postgres.PostgresAuditRepository
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.authoring.infrastructure.postgres.PostgresAuthoringRepository
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.PublicRevisionReadPort
import vn.codenavi.catalog.infrastructure.postgres.PostgresCatalogRepository
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.contest.infrastructure.postgres.PostgresContestRepository
import vn.codenavi.game.api.GameApi
import vn.codenavi.game.infrastructure.postgres.PostgresGameRepository
import vn.codenavi.identity.api.IdentityApi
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
import java.time.Clock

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
    fun catalogService(
        problemReadPort: ProblemReadPort,
        publicRevisionReadPort: PublicRevisionReadPort,
    ): CatalogService =
        CatalogService(problemReadPort, publicRevisionReadPort)

    @Bean
    fun catalogCacheInvalidationBus(
        jdbc: JdbcClient,
        catalogService: CatalogService,
        mapper: ObjectMapper,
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
        pgUrl = pgUrl,
        pgUser = pgUser,
        pgPassword = pgPassword,
        channel = channel,
        enabled = enabled,
        reconnectDelayMs = reconnectDelayMs,
    )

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
    fun gameApi(jdbc: JdbcClient, submissionApi: SubmissionApi): GameApi =
        PostgresGameRepository(jdbc, submissionApi)

    @Bean
    fun contestApi(jdbc: JdbcClient): ContestApi = PostgresContestRepository(jdbc)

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
