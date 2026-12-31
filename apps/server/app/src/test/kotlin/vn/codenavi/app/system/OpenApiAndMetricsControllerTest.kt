package vn.codenavi.app.system

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import io.micrometer.core.instrument.simple.SimpleMeterRegistry
import io.micrometer.prometheusmetrics.PrometheusConfig
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry
import jakarta.servlet.FilterChain
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.`when`
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import vn.codenavi.app.config.SessionAndCsrfFilter
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UuidV7
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset

class OpenApiAndMetricsControllerTest {
    private val now = Instant.parse("2027-01-04T03:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)
    private val mapper = ObjectMapper()
        .registerKotlinModule()
        .registerModule(JavaTimeModule())

    @Test
    fun `openapi endpoint serves OpenAPI 3_1_0 JSON with no-store`() {
        val jdbc = mock(JdbcClient::class.java)
        val controller = OpenApiAndMetricsController(jdbc, StartupReadinessGate(true), SimpleMeterRegistry(), clock)

        val response = controller.openApiDocument()
        assertThat(response.statusCode).isEqualTo(HttpStatus.OK)
        assertThat(response.headers.getFirst("Cache-Control")).isEqualTo("no-store")
        assertThat(response.headers.contentType?.toString()).isEqualTo("application/json;charset=utf-8")

        val json = mapper.readTree(response.body)
        assertThat(json.get("openapi").asText()).isEqualTo("3.1.0")
        assertThat(json.get("paths").has("/codenavi/api/v1/admin/users")).isTrue()
        assertThat(json.get("paths").has("/codenavi/api/v1/admin/users/{uid}/status")).isTrue()
        assertThat(json.get("paths").has("/codenavi/api/v1/openapi.json")).isTrue()
        assertThat(json.get("paths").has("/system/metrics")).isTrue()

        // Phase 1 follow-up: the three paths that were still missing from the 68-path baseline
        // (the two `/admin/users*` entries above were already documented at baseline).
        assertThat(json.get("paths").has("/codenavi/api/v1/learning/drafts/{track}/{problemId}")).isTrue()
        assertThat(json.get("paths").has("/codenavi/api/v1/learning/preferences")).isTrue()
        assertThat(json.get("paths").has("/codenavi/api/v1/tutor/privacy/consent")).isTrue()
        assertThat(json.get("paths").has("/codenavi/api/v1/support/tickets")).isTrue()
        assertThat(json.get("paths").has("/codenavi/api/v1/tutor/capabilities")).isTrue()
        assertThat(json.get("paths").has("/codenavi/api/v1/catalog/problems/{problemId}/revisions/{revisionId}")).isTrue()
        assertThat(json.get("paths").has("/codenavi/api/v1/contests/{cid}/scoreboard/rebuild")).isTrue()
        assertThat(json.get("paths").has("/codenavi/api/v1/auth/oidc/{provider}/start")).isFalse()
        assertThat(json.get("paths").has("/codenavi/api/v1/auth/oidc/{provider}/callback")).isFalse()
        assertThat(json.toString()).doesNotContain("GenericObject")

        // C21: Spring RequestMappingHandlerMapping is the 1:1 SSOT for every live controller route.
        val phase1Paths = listOf(
            "/codenavi/api/v1/learning/drafts/{track}/{problemId}",
            "/codenavi/api/v1/learning/preferences",
            "/codenavi/api/v1/tutor/privacy/consent",
            "/codenavi/api/v1/admin/users",
            "/codenavi/api/v1/admin/users/{uid}/status",
        )
        val allPaths = json.get("paths").fieldNames().asSequence().toList()
        assertThat(allPaths.size).isGreaterThanOrEqualTo(100)
        assertThat(allPaths).containsAll(phase1Paths)

        // Sunset oracle: none of the retired legacy alias paths survives in the served document, while
        // every canonical successor is still documented with the same method.
        val retiredAliasPaths = listOf(
            "/codenavi/api/v1/admin/audit",
            "/codenavi/api/v1/admin/operations",
            "/codenavi/api/v1/capabilities",
            "/codenavi/api/v1/leaderboard/practice",
            "/codenavi/api/v1/problems",
            "/codenavi/api/v1/problems/{pid}",
            "/codenavi/api/v1/problems/{pid}/bookmark",
            "/codenavi/api/v1/runs",
            "/codenavi/api/v1/session",
        )
        for (retired in retiredAliasPaths) {
            assertThat(json.get("paths").has(retired)).describedAs("retired path %s", retired).isFalse()
        }
        assertThat(json.get("paths").get("/codenavi/api/v1/admin/audit/logs").has("get")).isTrue()
        assertThat(json.get("paths").get("/codenavi/api/v1/admin/judging/operations").has("get")).isTrue()
        assertThat(json.get("paths").get("/codenavi/api/v1/judging/capabilities").has("get")).isTrue()
        assertThat(json.get("paths").get("/codenavi/api/v1/leaderboard").has("get")).isTrue()
        assertThat(json.get("paths").get("/codenavi/api/v1/catalog/problems").has("get")).isTrue()
        assertThat(json.get("paths").get("/codenavi/api/v1/catalog/problems/{problemId}").has("get")).isTrue()
        assertThat(json.get("paths").get("/codenavi/api/v1/catalog/problems/{problemId}/bookmark").has("post")).isTrue()
        assertThat(json.get("paths").get("/codenavi/api/v1/submissions/runs").has("post")).isTrue()
        assertThat(json.get("paths").get("/codenavi/api/v1/auth/session").has("get")).isTrue()
    }

    @Test
    fun `metrics endpoint scrapes PrometheusMeterRegistry without SQL and sets no-store`() {
        val jdbc = mock(JdbcClient::class.java)
        val registry = PrometheusMeterRegistry(PrometheusConfig.DEFAULT)
        val gate = StartupReadinessGate(true)

        val controller = OpenApiAndMetricsController(jdbc, gate, registry, clock)
        val response = controller.metrics()
        assertThat(response.statusCode).isEqualTo(HttpStatus.OK)
        assertThat(response.headers.getFirst("Cache-Control")).isEqualTo("no-store")
        assertThat(response.headers.contentType?.toString()).contains("text/plain")
        assertThat(response.body)
            .contains("# TYPE codenavi_ready_state gauge")
            .contains("# HELP codenavi_ready_state")
            .contains("codenavi_ready_state 1.0")
            .contains("codenavi_uptime_seconds 0.0")
        org.mockito.Mockito.verifyNoInteractions(jdbc)
    }

    @Test
    fun `SimpleMeterRegistry fallback still exposes ready and uptime sections without SQL`() {
        val jdbc = mock(JdbcClient::class.java)
        val registry = SimpleMeterRegistry()
        val gate = StartupReadinessGate(false)
        val controller = OpenApiAndMetricsController(jdbc, gate, registry, clock)
        val response = controller.metrics()
        assertThat(response.body)
            .contains("# TYPE codenavi_ready_state gauge")
            .contains("codenavi_ready_state 0.0")
            .contains("codenavi_uptime_seconds 0.0")
        org.mockito.Mockito.verifyNoInteractions(jdbc)
    }

    @Test
    fun `SessionAndCsrfFilter enforces metricsToken or staff RBAC on all metrics paths`() {
        val identityApi = mock(IdentityApi::class.java)
        val learner = Principal("default", UuidV7.generate(now), 1L, "alice", setOf("learner"), "cookie")
        val staff = Principal("default", UuidV7.generate(now), 2L, "ops", setOf("staff"), "cookie")
        `when`(identityApi.findValidBearerPrincipal("codenavi-api.learner", "codenavi-api", now)).thenReturn(learner)
        `when`(identityApi.findValidBearerPrincipal("codenavi-api.staff", "codenavi-api", now)).thenReturn(staff)

        val metricsToken = "prom-scrape-secret-token-12345"
        val filter = SessionAndCsrfFilter(
            identityApi = identityApi,
            clock = clock,
            mapper = mapper,
            allowPublicPrometheus = false,
            metricsToken = metricsToken,
        )

        for (path in listOf("/codenavi/api/v1/system/metrics", "/system/metrics", "/metrics", "/actuator/prometheus")) {
            val anonRes = MockHttpServletResponse()
            filter.doFilter(MockHttpServletRequest("GET", path).apply { servletPath = path }, anonRes, FilterChain { _, _ -> error("blocked") })
            assertThat(anonRes.status).isEqualTo(401)

            val badTokRes = MockHttpServletResponse()
            val badTokReq = MockHttpServletRequest("GET", path).apply {
                servletPath = path
                addHeader("Authorization", "Bearer wrong-token")
            }
            filter.doFilter(badTokReq, badTokRes, FilterChain { _, _ -> error("blocked") })
            assertThat(badTokRes.status).isEqualTo(401)

            var passedWithToken = false
            val okTokRes = MockHttpServletResponse()
            val okTokReq = MockHttpServletRequest("GET", path).apply {
                servletPath = path
                addHeader("Authorization", "Bearer $metricsToken")
            }
            filter.doFilter(okTokReq, okTokRes, FilterChain { _, _ -> passedWithToken = true })
            assertThat(passedWithToken).isTrue()

            val learnerRes = MockHttpServletResponse()
            val learnerReq = MockHttpServletRequest("GET", path).apply {
                servletPath = path
                addHeader("Authorization", "Bearer codenavi-api.learner")
            }
            filter.doFilter(learnerReq, learnerRes, FilterChain { _, _ -> error("blocked") })
            assertThat(learnerRes.status).isEqualTo(403)

            var passedStaff = false
            val staffRes = MockHttpServletResponse()
            val staffReq = MockHttpServletRequest("GET", path).apply {
                servletPath = path
                addHeader("Authorization", "Bearer codenavi-api.staff")
            }
            filter.doFilter(staffReq, staffRes, FilterChain { _, _ -> passedStaff = true })
            assertThat(passedStaff).isTrue()
        }
    }

    @Test
    fun `GlobalExceptionHandler sets Retry-After on lock busy 409 conflict`() {
        val handler = GlobalExceptionHandler()
        val res = handler.handleLockBusy(MockHttpServletRequest())
        assertThat(res.statusCode).isEqualTo(HttpStatus.CONFLICT)
        assertThat(res.headers.getFirst("Retry-After")).isEqualTo("1")
        assertThat(res.headers.getFirst("Cache-Control")).isEqualTo("no-store")
        assertThat(res.body?.error?.code).isEqualTo("PUBLICATION_BUSY")
    }
}
