package vn.codenavi.app.config

import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.simple.JdbcClient
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.platform.domain.Principal
import vn.codenavi.tutor.api.TutorApi
import vn.codenavi.tutor.api.TutorErasureTombstonePort
import vn.codenavi.tutor.api.TutorLiveContext
import vn.codenavi.tutor.api.TutorPolicyContextProvider
import java.sql.Timestamp
import java.time.Instant

/**
 * Wires live server-side context resolution and platform erasure tombstones into `:modules:tutor`
 * without introducing cross-module compile dependencies in `modules/tutor/build.gradle.kts`.
 */
@Configuration
class TutorPolicyConfiguration {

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
