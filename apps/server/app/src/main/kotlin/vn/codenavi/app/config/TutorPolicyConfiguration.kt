package vn.codenavi.app.config

import org.springframework.beans.factory.annotation.Value
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.platform.domain.Principal
import vn.codenavi.tutor.api.TutorApi
import vn.codenavi.tutor.api.TutorErasureTombstonePort
import vn.codenavi.tutor.api.TutorKillSwitchPort
import vn.codenavi.tutor.api.TutorLiveContext
import vn.codenavi.tutor.api.TutorLlmClient
import vn.codenavi.tutor.api.TutorPolicyContextProvider
import vn.codenavi.tutor.infrastructure.deepseek.DeepSeekClient
import vn.codenavi.tutor.infrastructure.deepseek.DeepSeekProperties
import vn.codenavi.tutor.infrastructure.deepseek.TutorKillSwitchCache
import java.sql.Timestamp
import java.time.Instant

/**
 * Wires live server-side context resolution, DeepSeek LLM gateway (default disabled),
 * kill-switch cache (TTL <= 15s), and platform erasure tombstones into `:modules:tutor`.
 */
@Configuration
class TutorPolicyConfiguration {

    @Bean
    fun deepSeekProperties(
        @Value("\${codenavi.tutor.deepseek.enabled:false}") enabled: Boolean,
        @Value("\${codenavi.tutor.deepseek.base-url:https://api.deepseek.com}") baseUrl: String,
        @Value("\${codenavi.tutor.deepseek.api-key:}") apiKey: String,
        @Value("\${codenavi.tutor.deepseek.model:deepseek-chat}") model: String,
        @Value("\${codenavi.tutor.deepseek.timeout-ms:12000}") timeoutMs: Long,
        @Value("\${codenavi.tutor.deepseek.max-tokens:512}") maxTokens: Int,
        @Value("\${codenavi.tutor.deepseek.kill-switch-cache-ttl-ms:15000}") killSwitchCacheTtlMs: Long,
    ): DeepSeekProperties = DeepSeekProperties(
        enabled = enabled,
        baseUrl = baseUrl,
        apiKey = apiKey,
        model = model,
        timeoutMs = timeoutMs,
        maxTokens = maxTokens,
        killSwitchCacheTtlMs = killSwitchCacheTtlMs,
    )

    @Bean
    fun tutorLlmClient(properties: DeepSeekProperties): TutorLlmClient = DeepSeekClient(properties)

    @Bean
    fun tutorKillSwitchPort(tutorApi: TutorApi, properties: DeepSeekProperties): TutorKillSwitchPort {
        val cache = TutorKillSwitchCache(tutorApi = tutorApi, ttlMs = properties.killSwitchCacheTtlMs)
        return TutorKillSwitchPort { cache.isEnabled() }
    }

    @Bean
    fun tutorPolicyContextProvider(
        contestApi: ContestApi,
        problemReadPort: ProblemReadPort,
        tutorApi: TutorApi,
    ): TutorPolicyContextProvider = TutorPolicyContextProvider { principal: Principal, problemId: Int, _: String, now: Instant ->
        val activeContest = contestApi.listContests(principal.domainId).any { contest ->
            contest.status != "archived" &&
                !now.isBefore(contest.startAt) &&
                now.isBefore(contest.endAt) &&
                (problemId <= 0 || problemId in contest.problemIds)
        }
        val publishState = if (problemId > 0) {
            val published = problemReadPort.findPublishedByDocId(principal.domainId, problemId)
            if (published != null) "published" else "unpublished"
        } else {
            "published"
        }
        val consentState = if (problemId > 0) {
            tutorApi.findConsentState(principal.domainId, principal.uid, problemId) ?: "granted"
        } else {
            "granted"
        }
        TutorLiveContext(
            contestActive = activeContest,
            publishState = publishState,
            levelUnlocked = true,
            hintCapTier = 4,
            consentState = consentState,
        )
    }

    @Bean
    fun tutorErasureTombstonePort(jdbc: JdbcClient): TutorErasureTombstonePort =
        TutorErasureTombstonePort { domainId, subjectHash, scope, erasedAt ->
            jdbc.sql(
                """
                INSERT INTO platform.erasure_tombstones (domain_id, subject_hash, scope, erased_at, applied_to_pg, verified_by)
                VALUES (:domainId, :subjectHash, :scope::TEXT[], :erasedAt, :erasedAt, 'spring-tutor-erasure-job')
                RETURNING id
                """.trimIndent(),
            )
                .param("domainId", domainId)
                .param("subjectHash", subjectHash)
                .param("scope", scope.toTypedArray())
                .param("erasedAt", Timestamp.from(erasedAt))
                .query(Long::class.java)
                .single()
        }
}
