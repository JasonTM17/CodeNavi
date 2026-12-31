package vn.codenavi.app.config

import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.beans.factory.annotation.Value
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.game.service.GameService
import vn.codenavi.platform.domain.Principal
import vn.codenavi.tutor.api.TutorApi
import vn.codenavi.tutor.api.TutorErasureLockPort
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
    fun tutorLlmClient(properties: DeepSeekProperties, mapper: ObjectMapper): TutorLlmClient =
        DeepSeekClient(properties, mapper)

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
        gameService: GameService,
    ): TutorPolicyContextProvider = TutorPolicyContextProvider { principal: Principal, problemId: Int, _: String, now: Instant ->
        // C08: lock every learner registered in a running contest regardless of the requested
        // problemId, and also lock any request targeting a problem covered by a running contest.
        val activeContest = (problemId > 0 && contestApi.hasActiveContestCoveringProblem(principal.domainId, problemId, now)) ||
            contestApi.hasActiveContestRegistration(principal.domainId, principal.uid, now)
        val publishState = if (problemId > 0) {
            val published = problemReadPort.findPublishedByDocId(principal.domainId, problemId)
            if (published != null) "published" else "unpublished"
        } else {
            "published"
        }
        // A12: privacy default is fail-closed. `findConsentState` already filters expired and
        // erased records, so an absent row, an expired TTL and an erased context all resolve
        // to `denied` (TutorService used the same default on its own path).
        val consentState = if (problemId > 0) {
            tutorApi.findConsentState(principal.domainId, principal.uid, problemId) ?: "denied"
        } else {
            "denied"
        }
        // A12: level unlock and hint cap come from the learner's real Game progression.
        val progression = gameService.tutorProgressionContext(principal.domainId, principal.uid, problemId)
        TutorLiveContext(
            contestActive = activeContest,
            publishState = publishState,
            levelUnlocked = progression.levelUnlocked,
            hintCapTier = progression.hintCapTier,
            consentState = consentState,
        )
    }

    @Bean
    fun tutorErasureLockPort(jdbc: JdbcClient): TutorErasureLockPort =
        TutorErasureLockPort { domainId, uid ->
            // A21: transaction-scoped advisory lock (auto-released on commit/rollback), so a
            // second app instance waits for the in-flight erasure instead of racing it.
            jdbc.sql("SELECT pg_advisory_xact_lock(hashtext(:lockKey))")
                .param("lockKey", "tutor-erasure:$domainId:$uid")
                .query { _, _ -> Unit }
                .single()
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
