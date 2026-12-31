package vn.codenavi.app.config

import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.audit.api.AuditPort
import vn.codenavi.learning.api.LearningApi
import vn.codenavi.learning.infrastructure.postgres.PostgresLearningRepository
import vn.codenavi.learning.service.LearningService
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.support.api.SupportApi
import vn.codenavi.support.infrastructure.postgres.PostgresSupportRepository
import vn.codenavi.support.service.SupportService
import java.time.Clock

/**
 * Wires the extracted `learning` and `support` modules in a standalone configuration class
 * so `AppConfiguration.kt` stays untouched during parallel domain-module refactoring.
 */
@Configuration
class LearningSupportConfiguration {
    @Bean
    fun learningApi(jdbc: JdbcClient): LearningApi = PostgresLearningRepository(jdbc)

    @Bean
    fun learningService(learningApi: LearningApi, clock: Clock): LearningService = LearningService(learningApi, clock)

    @Bean
    fun supportApi(jdbc: JdbcClient): SupportApi = PostgresSupportRepository(jdbc)

    @Bean
    fun supportService(
        supportApi: SupportApi,
        clock: Clock,
        submissionApi: SubmissionApi,
        auditPort: AuditPort,
    ): SupportService = SupportService(
        supportApi = supportApi,
        clock = clock,
        recordOwnershipChecker = { domainId, uid, recordId ->
            submissionApi.findPublicSummary(domainId, uid, recordId) != null
        },
        auditPort = auditPort,
    )
}
