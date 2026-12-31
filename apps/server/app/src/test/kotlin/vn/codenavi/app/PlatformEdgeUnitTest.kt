package vn.codenavi.app

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import jakarta.servlet.FilterChain
import jakarta.servlet.http.Cookie
import org.assertj.core.api.Assertions.assertThat
import org.assertj.core.api.Assertions.assertThatCode
import org.assertj.core.api.Assertions.assertThatThrownBy
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import org.springframework.beans.factory.ObjectProvider
import org.springframework.core.MethodParameter
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.mock.env.MockEnvironment
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import org.springframework.web.HttpMediaTypeNotSupportedException
import org.springframework.web.HttpRequestMethodNotSupportedException
import org.springframework.web.bind.MissingServletRequestParameterException
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException
import org.springframework.web.servlet.NoHandlerFoundException
import org.springframework.web.servlet.resource.NoResourceFoundException
import vn.codenavi.app.config.CatalogCacheInvalidationBus
import vn.codenavi.app.config.SecretStartupValidator
import vn.codenavi.app.config.SessionAndCsrfFilter
import vn.codenavi.platform.http.ErrorBody
import vn.codenavi.app.system.GlobalExceptionHandler
import vn.codenavi.app.worker.AttestationRequest
import vn.codenavi.app.worker.CertificationRecordRequest
import vn.codenavi.app.worker.InternalCertificationController
import vn.codenavi.app.worker.InternalJudgingWorkerController
import vn.codenavi.app.worker.JobV1WireCodec
import vn.codenavi.app.worker.LocalJudgeWorkflow
import vn.codenavi.app.worker.ResultRequest
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.judging.api.CertificationApi
import vn.codenavi.judging.api.JobV1EnvelopeAdapter
import vn.codenavi.judging.api.JobV1ValidationResult
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.api.TaskStatusView
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UuidV7
import java.math.BigDecimal
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID

class PlatformEdgeUnitTest {
    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)
    private val mapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())

    @Test
    fun `SecretStartupValidator fails closed outside dev test local profiles`() {
        val prodEnv = MockEnvironment()
        assertThatThrownBy {
            SecretStartupValidator(prodEnv, "", "").validate()
        }.isInstanceOf(IllegalStateException::class.java)

        assertThatThrownBy {
            SecretStartupValidator(
                prodEnv,
                "dev-only-change-in-production-not-a-real-secret-0123456789",
                "",
            ).validate()
        }.isInstanceOf(IllegalStateException::class.java)

        assertThatThrownBy {
            SecretStartupValidator(
                prodEnv,
                "p".repeat(40),
                "dev-worker-token-change-me",
            ).validate()
        }.isInstanceOf(IllegalStateException::class.java)

        assertThatCode {
            SecretStartupValidator(prodEnv, "s".repeat(40), "w".repeat(32)).validate()
        }.doesNotThrowAnyException()

        // A30: a blank worker token is now refused in production for worker-capable roles instead of
        // silently leaving /internal/* unauthenticated-but-registered.
        assertThatThrownBy {
            SecretStartupValidator(prodEnv, "s".repeat(40), "", role = "all").validate()
        }.isInstanceOf(IllegalStateException::class.java)
            .hasMessageContaining("CODENAVI_WORKER_TOKEN")
        assertThatCode {
            SecretStartupValidator(prodEnv, "s".repeat(40), "", role = "http").validate()
        }.doesNotThrowAnyException()
        assertThatThrownBy {
            SecretStartupValidator(prodEnv, "s".repeat(40), "short-token", role = "all").validate()
        }.isInstanceOf(IllegalStateException::class.java)
        assertThatThrownBy {
            SecretStartupValidator(prodEnv, "s".repeat(40), "dev-worker-token-change-me", role = "all").validate()
        }.isInstanceOf(IllegalStateException::class.java)

        val testEnv = MockEnvironment().apply { setActiveProfiles("test") }
        assertThatCode {
            SecretStartupValidator(testEnv, "", "").validate()
        }.doesNotThrowAnyException()
    }

    @Test
    fun `ErrorBody rejects legacy CSRF code and CatalogCacheInvalidationBus avoids PgBouncer port 6432`() {
        assertThatThrownBy {
            ErrorBody("CSRF", "req-1")
        }.isInstanceOf(IllegalArgumentException::class.java)
        assertThat(ErrorBody(ErrorBody.CANONICAL_CSRF_CODE, "req-1").code).isEqualTo("CSRF_INVALID")

        assertThat(
            CatalogCacheInvalidationBus.resolveDirectPgUrl("", "jdbc:postgresql://pgbouncer:6432/codenavi?prepareThreshold=0"),
        ).isEqualTo("jdbc:postgresql://pgbouncer:5432/codenavi?prepareThreshold=0")
        assertThat(
            CatalogCacheInvalidationBus.resolveDirectPgUrl("jdbc:postgresql://postgres-primary:5432/codenavi", "jdbc:postgresql://pgbouncer:6432/codenavi"),
        ).isEqualTo("jdbc:postgresql://postgres-primary:5432/codenavi")

        val jdbc = mock(org.springframework.jdbc.core.simple.JdbcClient::class.java)
        val catalogSvc = mock(vn.codenavi.catalog.service.CatalogService::class.java)
        assertThatThrownBy {
            CatalogCacheInvalidationBus(
                jdbc = jdbc,
                catalogService = catalogSvc,
                objectMapper = mapper,
                pgUrl = "jdbc:postgresql://localhost:6432/codenavi",
                pgUser = "u",
                pgPassword = "p",
                enabled = true,
            )
        }.isInstanceOf(IllegalArgumentException::class.java)
    }

    @Test
    fun `SecurityConfig normalizes servlet path for CSRF and gates prometheus outside dev test local`() {
        val identityApi = mock(IdentityApi::class.java)
        val learner = Principal("default", UuidV7.generate(now), 1L, "alice", setOf("learner"), "cookie")
        val staff = Principal("default", UuidV7.generate(now), 2L, "ops", setOf("staff"), "cookie")
        `when`(identityApi.findValidSessionPrincipal("sid-learner", now)).thenReturn(learner)
        `when`(identityApi.findValidSessionPrincipal("sid-staff", now)).thenReturn(staff)

        val filter = SessionAndCsrfFilter(identityApi, clock, mapper, allowPublicPrometheus = false)

        // Double slash must still match /codenavi/api/v1/ CSRF protection.
        val csrfReq = MockHttpServletRequest("POST", "//codenavi/api/v1/catalog/problems/1/bookmark").apply {
            servletPath = "//codenavi/api/v1/catalog/problems/1/bookmark"
            setCookies(Cookie("codenavi_sid", "sid-learner"), Cookie("codenavi_csrf", "tok"))
        }
        val csrfRes = MockHttpServletResponse()
        filter.doFilter(csrfReq, csrfRes, FilterChain { _, _ -> throw AssertionError("Should be blocked") })
        assertThat(csrfRes.status).isEqualTo(403)
        assertThat(csrfRes.contentAsString).contains("CSRF_INVALID")

        // Unauthenticated prometheus rejected outside dev/test/local.
        val promAnonReq = MockHttpServletRequest("GET", "/actuator/prometheus").apply {
            servletPath = "/actuator/prometheus"
        }
        val promAnonRes = MockHttpServletResponse()
        filter.doFilter(promAnonReq, promAnonRes, FilterChain { _, _ -> throw AssertionError("Should be blocked") })
        assertThat(promAnonRes.status).isEqualTo(401)

        // Non-staff prometheus rejected with 403.
        val promLearnerReq = MockHttpServletRequest("GET", "/actuator/prometheus").apply {
            servletPath = "/actuator/prometheus"
            setCookies(Cookie("codenavi_sid", "sid-learner"))
        }
        val promLearnerRes = MockHttpServletResponse()
        filter.doFilter(promLearnerReq, promLearnerRes, FilterChain { _, _ -> throw AssertionError("Should be blocked") })
        assertThat(promLearnerRes.status).isEqualTo(403)

        // Staff prometheus allowed.
        var passed = false
        val promStaffReq = MockHttpServletRequest("GET", "/actuator/prometheus").apply {
            servletPath = "/actuator/prometheus"
            setCookies(Cookie("codenavi_sid", "sid-staff"))
        }
        val promStaffRes = MockHttpServletResponse()
        filter.doFilter(promStaffReq, promStaffRes, FilterChain { _, _ -> passed = true })
        assertThat(passed).isTrue()
    }

    @Test
    fun `GlobalExceptionHandler maps client errors to 400 404 405 415 with ErrorEnvelope`() {
        val handler = GlobalExceptionHandler()
        val req = MockHttpServletRequest()

        val mismatch = MethodArgumentTypeMismatchException(
            "not-a-uuid",
            UUID::class.java,
            "recordId",
            mock(MethodParameter::class.java),
            IllegalArgumentException("bad uuid"),
        )
        assertThat(handler.handleValidation(req).statusCode).isEqualTo(HttpStatus.BAD_REQUEST)
        assertThat(handler.handleValidation(req).body?.error?.code).isEqualTo("INVALID_INPUT")
        assertThat(mismatch.name).isEqualTo("recordId")

        val missing = MissingServletRequestParameterException("limit", "String")
        assertThat(missing.parameterName).isEqualTo("limit")
        assertThat(handler.handleValidation(req).statusCode).isEqualTo(HttpStatus.BAD_REQUEST)

        val notFound = NoHandlerFoundException("GET", "/missing", org.springframework.http.HttpHeaders.EMPTY)
        val noResource = NoResourceFoundException(org.springframework.http.HttpMethod.GET, "/missing")
        assertThat(notFound.requestURL).isEqualTo("/missing")
        assertThat(noResource.resourcePath).isEqualTo("/missing")
        assertThat(handler.handleNotFound(req).statusCode).isEqualTo(HttpStatus.NOT_FOUND)
        assertThat(handler.handleNotFound(req).body?.error?.code).isEqualTo("NOT_FOUND")

        val methodErr = HttpRequestMethodNotSupportedException("DELETE")
        assertThat(methodErr.method).isEqualTo("DELETE")
        assertThat(handler.handleMethodNotAllowed(req).statusCode).isEqualTo(HttpStatus.METHOD_NOT_ALLOWED)

        val mediaErr = HttpMediaTypeNotSupportedException(MediaType.TEXT_PLAIN, listOf(MediaType.APPLICATION_JSON))
        assertThat(mediaErr.contentType).isEqualTo(MediaType.TEXT_PLAIN)
        assertThat(handler.handleUnsupportedMediaType(req).statusCode).isEqualTo(HttpStatus.UNSUPPORTED_MEDIA_TYPE)
    }

    @Test
    fun `InternalJudgingWorkerController rejects whitespace Idempotency-Key on v1, bad stars, and non-finite numbers`() {
        val judgingApi = mock(JudgingApi::class.java)
        @Suppress("UNCHECKED_CAST")
        val localJudge = mock(ObjectProvider::class.java) as ObjectProvider<LocalJudgeWorkflow>
        val workerToken = "worker-token-unit-test-0123456789"
        val controller = InternalJudgingWorkerController(judgingApi, clock, localJudge, mapper, workerToken)

        val taskId = UUID.fromString("01950000-0000-7000-8000-000000000301")
        val recordId = UUID.fromString("01950000-0000-7000-8000-000000000302")
        val revId = UUID.fromString("01950000-0000-7000-8000-000000000303")
        val leaseToken = "a".repeat(64)

        `when`(judgingApi.findTaskStatus(taskId)).thenReturn(
            TaskStatusView(
                taskId = taskId,
                domainId = "default",
                recordId = recordId,
                generation = 1,
                attempt = 1,
                priority = 5,
                status = "leased",
                maxAttempts = 3,
                leaseUntil = now.plusSeconds(30),
                jobPayload = mapOf("revisionId" to revId.toString()),
            ),
        )

        val v1Body = """{"schemaVersion":"job-v1","jobId":"$taskId","recordId":"$recordId","attemptId":"$taskId-a1","generation":1,"leaseToken":"$leaseToken","sequence":2,"verdict":"AC","reasonCode":"ACCEPTED","infraErrorCode":null,"phaseTimingsMs":{"total":10}}"""
        val v1Req = MockHttpServletRequest("POST", "/internal/judging/v1/result").apply {
            addHeader(InternalJudgingWorkerController.TOKEN_HEADER, workerToken)
            addHeader("Idempotency-Key", "   ")
        }
        val v1Res = controller.resultV1(v1Req, v1Body)
        assertThat(v1Res.statusCode).isEqualTo(HttpStatus.BAD_REQUEST)

        val badStarsReq = MockHttpServletRequest("POST", "/internal/judging/result").apply {
            addHeader(InternalJudgingWorkerController.TOKEN_HEADER, workerToken)
        }
        val badStars = controller.result(
            badStarsReq,
            ResultRequest(taskId, 1, leaseToken, revId, "AC", score = BigDecimal("100"), stars = 4),
        )
        assertThat(badStars.statusCode).isEqualTo(HttpStatus.BAD_REQUEST)

        val nonFinite = controller.result(
            badStarsReq,
            ResultRequest(
                taskId,
                1,
                leaseToken,
                revId,
                "AC",
                score = BigDecimal("100"),
                stars = 3,
                publicResult = mapOf("ratio" to Double.NaN),
            ),
        )
        assertThat(nonFinite.statusCode).isEqualTo(HttpStatus.BAD_REQUEST)
    }

    @Test
    fun `InternalCertificationController trims fields before checking lengths`() {
        val certApi = mock(CertificationApi::class.java)
        val workerToken = "worker-token-cert-unit-test-012345"
        val attestToken = "attest-token-cert-unit-test-012345"
        val controller = InternalCertificationController(certApi, clock, workerToken, attestToken)

        val attestReq = MockHttpServletRequest("POST", "/internal/judging/certifications/attestations").apply {
            addHeader(InternalCertificationController.ATTESTATION_HEADER, attestToken)
        }
        val badAttest = controller.upsertAttestation(
            attestReq,
            AttestationRequest("   abc   ", "cap", "v1", "sha256:rt", "ci"),
        )
        assertThat(badAttest.statusCode).isEqualTo(HttpStatus.BAD_REQUEST)

        val recReq = MockHttpServletRequest("POST", "/internal/judging/certifications/records").apply {
            addHeader(InternalJudgingWorkerController.TOKEN_HEADER, workerToken)
        }
        val badRecord = controller.recordCertification(
            recReq,
            CertificationRecordRequest(
                certKey = "   short      ",
                pillar = "algorithm",
                problemId = 1,
                contractVersion = 1,
                runtimeId = "cpp",
                manifestDigest = "   m1   ",
                profileDigest = "   p1   ",
                positiveOk = true,
                negativeOk = true,
                leakGuardOk = true,
                perfOk = true,
                evidenceSha256 = "a".repeat(64),
            ),
        )
        assertThat(badRecord.statusCode).isEqualTo(HttpStatus.BAD_REQUEST)
    }

    @Test
    fun `JobV1WireCodec rejects Long MIN_VALUE and values below negative MAX_SAFE_INT`() {
        val taskId = "01950000-0000-7000-8000-000000000201"
        val belowSafe = -JobV1EnvelopeAdapter.MAX_SAFE_INT - 1L
        val raw = """{"schemaVersion":"job-v1","jobId":"$taskId","recordId":"01950000-0000-7000-8000-000000000202","domainId":"default","attemptId":"$taskId-a1","generation":1,"leaseToken":"${"a".repeat(64)}","sequence":1,"mode":"stdin_stdout","purpose":"submit","runtimeId":"cpp","revisionId":"01950000-0000-7000-8000-000000000203","priority":${Long.MIN_VALUE}}"""
        val res1 = JobV1WireCodec.decodeAndValidateJob(mapper, raw)
        assertThat(res1).isInstanceOf(JobV1ValidationResult.Err::class.java)

        val raw2 = raw.replace(Long.MIN_VALUE.toString(), belowSafe.toString())
        val res2 = JobV1WireCodec.decodeAndValidateJob(mapper, raw2)
        assertThat(res2).isInstanceOf(JobV1ValidationResult.Err::class.java)
    }
}
