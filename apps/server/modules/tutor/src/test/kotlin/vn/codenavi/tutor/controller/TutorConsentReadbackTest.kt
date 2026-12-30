package vn.codenavi.tutor.controller

import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UnauthorizedError
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.tutor.api.TutorApi
import vn.codenavi.tutor.api.TutorChunkHit
import vn.codenavi.tutor.api.TutorConsentRecord
import vn.codenavi.tutor.api.TutorErasureTombstonePort
import vn.codenavi.tutor.domain.TutorContextPolicy
import vn.codenavi.tutor.dto.TutorConsentUpsertRequest
import vn.codenavi.tutor.dto.TutorPrivacyEraseRequest
import vn.codenavi.tutor.service.TutorService
import java.math.BigDecimal
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class TutorConsentReadbackTest {
    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)
    private val learner = Principal("default", UUID.randomUUID(), 77L, "bob", setOf("learner"), "cookie")

    private class InMemoryConsentTutorApi : TutorApi {
        val records = mutableMapOf<String, TutorConsentRecord>()

        /** Blocking seam so a concurrent erasure can be observed mid-flight. */
        var eraseEntered: java.util.concurrent.CountDownLatch? = null
        var eraseRelease: java.util.concurrent.CountDownLatch? = null

        override fun createActiveSnapshot(snapshotId: String, version: Long, checksumSha256: String, now: Instant) {}
        override fun indexChunk(snapshotId: String, chunkId: String, sourceId: String, revisionId: String, domainId: String, pillar: String, aclScope: String, content: String, exactTokens: List<String>) {}
        override fun revokeSource(domainId: String, sourceId: String, revisionId: String, epoch: Long, reason: String, now: Instant) {}
        override fun searchLexical(domainId: String, pillar: String, allowedAclScopes: List<String>, query: String, exactToken: String?, limit: Int): List<TutorChunkHit> = emptyList()
        override fun ensureDailyBudget(scopeKey: String, dayKey: LocalDate, capUsd: BigDecimal, now: Instant) {}
        override fun reserveBudget(scopeKey: String, dayKey: LocalDate, requestId: String, domainId: String, uid: Long, estimatedMaxUsd: BigDecimal, now: Instant): Boolean = false

        override fun upsertLearnerContext(
            domainId: String,
            uid: Long,
            problemId: Int,
            consentState: String,
            draftQuestion: String?,
            codeSelectionOptIn: String?,
            expiresAt: Instant?,
            now: Instant,
        ): TutorConsentRecord {
            val rec = TutorConsentRecord(
                domainId = domainId,
                uid = uid,
                problemId = problemId,
                consentState = consentState,
                hasDraftQuestion = draftQuestion != null,
                hasCodeSelectionOptIn = codeSelectionOptIn != null,
                expiresAt = expiresAt,
                updatedAt = now,
            )
            records["$domainId:$uid:$problemId"] = rec
            return rec
        }

        override fun findLearnerContext(domainId: String, uid: Long, problemId: Int): TutorConsentRecord? =
            records["$domainId:$uid:$problemId"]

        override fun findLatestLearnerContext(domainId: String, uid: Long): TutorConsentRecord? =
            records.values.filter { it.domainId == domainId && it.uid == uid }.maxByOrNull { it.updatedAt }

        override fun eraseLearnerContextFields(domainId: String, uid: Long, now: Instant): Int {
            eraseEntered?.countDown()
            eraseRelease?.await(5, java.util.concurrent.TimeUnit.SECONDS)
            var count = 0
            records.entries.toList().forEach { (k, v) ->
                if (v.domainId == domainId && v.uid == uid) {
                    records[k] = v.copy(
                        consentState = "revoked",
                        hasDraftQuestion = false,
                        hasCodeSelectionOptIn = false,
                        updatedAt = now,
                    )
                    count++
                }
            }
            return count
        }
    }

    private fun authedReq(): MockHttpServletRequest =
        MockHttpServletRequest().apply { setAttribute("codenavi.principal", learner) }

    @Test
    fun `GET privacy consent requires auth and rejects invalid problemId`() {
        val controller = TutorController(TutorService(InMemoryConsentTutorApi(), clock = clock))
        assertThatThrownBy {
            controller.getConsent(MockHttpServletRequest(), MockHttpServletResponse(), null)
        }.isInstanceOf(UnauthorizedError::class.java)

        assertThatThrownBy {
            controller.getConsent(authedReq(), MockHttpServletResponse(), 0)
        }.isInstanceOf(ValidationError::class.java)
    }

    @Test
    fun `GET privacy consent mirrors POST consent and POST erase lifecycle`() {
        val api = InMemoryConsentTutorApi()
        val service = TutorService(
            tutorApi = api,
            erasureTombstonePort = TutorErasureTombstonePort { _, _, _, _ -> 101L },
            clock = clock,
        )
        val controller = TutorController(service)

        // Default before any record exists: denied, granted=false, no-store.
        val res0 = MockHttpServletResponse()
        val initial = controller.getConsent(authedReq(), res0, null)
        assertThat(res0.getHeader("Cache-Control")).isEqualTo("no-store")
        assertThat(initial.consentState).isEqualTo("denied")
        assertThat(initial.granted).isFalse()
        assertThat(initial.policyVersion).isEqualTo(TutorContextPolicy.POLICY_VERSION)
        assertThat(initial.updatedAt).isNull()
        assertThat(initial.erasureInProgress).isFalse()

        // Grant consent via POST.
        controller.upsertConsent(
            authedReq(),
            TutorConsentUpsertRequest(
                problemId = 12,
                consentState = "granted",
                draftQuestion = "Why does DP work?",
                codeSelectionOptIn = "dp[i] = dp[i-1] + 1",
            ),
        )

        // Read back by problemId and by latest.
        val byProblem = controller.getConsent(authedReq(), MockHttpServletResponse(), 12)
        assertThat(byProblem.granted).isTrue()
        assertThat(byProblem.consentState).isEqualTo("granted")
        assertThat(byProblem.hasDraftQuestion).isTrue()
        assertThat(byProblem.hasCodeSelectionOptIn).isTrue()
        assertThat(byProblem.updatedAt).isEqualTo(now.toString())
        assertThat(byProblem.policyVersion).isEqualTo(TutorContextPolicy.POLICY_VERSION)
        assertThat(byProblem.erasureInProgress).isFalse()

        val latest = controller.getConsent(authedReq(), MockHttpServletResponse(), null)
        assertThat(latest.problemId).isEqualTo(12)
        assertThat(latest.granted).isTrue()

        // Unset problemId stays fail-closed denied.
        val other = controller.getConsent(authedReq(), MockHttpServletResponse(), 99)
        assertThat(other.granted).isFalse()
        assertThat(other.consentState).isEqualTo("denied")

        // Erase via POST -> readback reflects revoked & cleared fields.
        controller.erasePrivacyData(authedReq(), TutorPrivacyEraseRequest(reason = "user-request"))
        val afterErase = controller.getConsent(authedReq(), MockHttpServletResponse(), 12)
        assertThat(afterErase.granted).isFalse()
        assertThat(afterErase.consentState).isEqualTo("revoked")
        assertThat(afterErase.hasDraftQuestion).isFalse()
        assertThat(afterErase.hasCodeSelectionOptIn).isFalse()
    }

    @Test
    fun `concurrent erase reports erasureInProgress and rejects racing consent writes with 409`() {
        val api = InMemoryConsentTutorApi()
        val service = TutorService(
            tutorApi = api,
            erasureTombstonePort = TutorErasureTombstonePort { _, _, _, _ -> 202L },
            clock = clock,
        )
        val controller = TutorController(service)
        controller.upsertConsent(
            authedReq(),
            TutorConsentUpsertRequest(problemId = 12, consentState = "granted", draftQuestion = "why?"),
        )

        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        api.eraseEntered = entered
        api.eraseRelease = release
        val erased = AtomicReference<Throwable?>()
        val worker = Thread {
            try {
                controller.erasePrivacyData(authedReq(), TutorPrivacyEraseRequest(reason = "race-test"))
            } catch (t: Throwable) {
                erased.set(t)
            }
        }
        worker.start()
        assertThat(entered.await(5, TimeUnit.SECONDS)).isTrue()

        // Mid-flight: readback advertises the live erasure flag.
        val midFlight = controller.getConsent(authedReq(), MockHttpServletResponse(), 12)
        assertThat(midFlight.erasureInProgress).isTrue()

        // Mid-flight: a racing consent write is rejected with the stable 409 code.
        assertThatThrownBy {
            controller.upsertConsent(
                authedReq(),
                TutorConsentUpsertRequest(problemId = 12, consentState = "granted", draftQuestion = "racing"),
            )
        }.isInstanceOf(ConflictError::class.java)
            .hasMessage("ERASURE_IN_PROGRESS")
        val conflict = try {
            controller.upsertConsent(
                authedReq(),
                TutorConsentUpsertRequest(problemId = 12, consentState = "granted"),
            )
            null
        } catch (e: ConflictError) {
            e
        }
        assertThat(conflict?.httpStatus).isEqualTo(409)

        release.countDown()
        worker.join(5_000)
        assertThat(erased.get()).isNull()

        // After `finally`: the flag is cleared (erasure already revoked the stored rows).
        val after = controller.getConsent(authedReq(), MockHttpServletResponse(), 12)
        assertThat(after.erasureInProgress).isFalse()
        assertThat(after.consentState).isEqualTo("revoked")
        val regranted = controller.upsertConsent(
            authedReq(),
            TutorConsentUpsertRequest(problemId = 12, consentState = "granted"),
        )
        assertThat(regranted.consentState).isEqualTo("granted")
    }
}
