package vn.codenavi.contracts

import jakarta.servlet.http.Cookie
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.mock
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest
import org.springframework.context.annotation.Import
import org.springframework.http.MediaType
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.context.ContextConfiguration
import org.springframework.test.context.bean.override.mockito.MockitoBean
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.config.SecurityConfig
import vn.codenavi.app.system.GlobalExceptionHandler
import vn.codenavi.app.system.SystemController
import vn.codenavi.catalog.api.CatalogPage
import vn.codenavi.catalog.api.ProblemCard
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.controller.CatalogController
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.controller.AuthController
import vn.codenavi.identity.service.AuthService
import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.UuidV7
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset

@WebMvcTest(controllers = [SystemController::class, CatalogController::class, AuthController::class])
@ContextConfiguration(classes = [SystemController::class, CatalogController::class, AuthController::class, CatalogService::class, SecurityConfig::class, GlobalExceptionHandler::class, ContractTestClockConfig::class, ContractTestAuthConfig::class])
class HttpContractTest {

    @Autowired
    private lateinit var mockMvc: MockMvc

    @MockitoBean
    private lateinit var jdbc: JdbcClient

    @MockitoBean
    private lateinit var identityApi: IdentityApi

    @MockitoBean
    private lateinit var problemReadPort: ProblemReadPort

    @Autowired
    private lateinit var authService: AuthService

    /**
     * A19: the only valid CSRF token is bound to the raw session id
     * (`HMAC-SHA256(sessionSecret, "codenavi-csrf:" + sid)`), so a double-submit pair that
     * merely matches itself must be refused.
     */
    private fun csrfFor(rawSid: String): String = authService.csrfTokenFor(rawSid)

    @Test
    fun `healthz and system health return 200 process-only`() {
        mockMvc.perform(get("/healthz"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("ok"))
        mockMvc.perform(get("/system/health"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.backend").value("spring-kotlin-pg17"))
    }

    @Test
    fun `readyz returns 503 STORE_NOT_READY when database throws`() {
        whenever(jdbc.sql(any())).thenThrow(RuntimeException("connection refused"))
        mockMvc.perform(get("/readyz"))
            .andExpect(status().isServiceUnavailable)
            .andExpect(jsonPath("$.code").value("STORE_NOT_READY"))
    }

    @Test
    fun `unsafe POST with session cookie and missing CSRF returns 403 CSRF_INVALID envelope`() {
        val principal = Principal("default", UuidV7.generate(), 1L, "alice", setOf("learner"), "cookie")
        whenever(identityApi.findValidSessionPrincipal(any(), any())).thenReturn(principal)

        mockMvc.perform(
            post("/codenavi/api/v1/catalog/problems/1/bookmark")
                .cookie(Cookie("codenavi_sid", "sid-123"), Cookie("codenavi_csrf", "tok-abc"))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":true}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("CSRF_INVALID"))
            .andExpect(jsonPath("$.error.requestId").exists())
    }

    @Test
    fun `unsafe POST with valid CSRF succeeds and malformed JSON returns 400 INVALID_JSON`() {
        val principal = Principal("default", UuidV7.generate(), 1L, "alice", setOf("learner"), "cookie")
        whenever(identityApi.findValidSessionPrincipal(any(), any())).thenReturn(principal)
        whenever(problemReadPort.isAccessible("default", 1, false)).thenReturn(true)
        val csrf = csrfFor("sid-123")

        mockMvc.perform(
            post("/codenavi/api/v1/catalog/problems/1/bookmark")
                .cookie(Cookie("codenavi_sid", "sid-123"), Cookie("codenavi_csrf", csrf))
                .header("X-CodeNavi-CSRF", csrf)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":true}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.bookmarked").value(true))

        mockMvc.perform(
            post("/codenavi/api/v1/catalog/problems/1/bookmark")
                .cookie(Cookie("codenavi_sid", "sid-123"), Cookie("codenavi_csrf", csrf))
                .header("X-CodeNavi-CSRF", csrf)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{bad-json"),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_JSON"))
            .andExpect(jsonPath("$.error.requestId").exists())
    }

    @Test
    fun `catalog pagination returns public DTOs only with zero private fields`() {
        val page1 = CatalogPage(
            items = listOf(ProblemCard(1, "alg-01", "algorithm", "stdin_stdout", "easy", "One", listOf("array"), 10)),
            nextSortKey = 10,
            nextDocId = 1,
        )
        whenever(problemReadPort.listPublishedPage("default", null, null, 1, null, 0)).thenReturn(page1)

        mockMvc.perform(get("/codenavi/api/v1/catalog/problems?limit=1"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items[0].docId").value(1))
            .andExpect(jsonPath("$.items[0].problemId").value(1))
            .andExpect(jsonPath("$.items[0].privateResult").doesNotExist())
            .andExpect(jsonPath("$.total").value(1))
            .andExpect(jsonPath("$.pageSize").value(1))
            .andExpect(jsonPath("$.nextDocId").value(1))
    }
}

@org.springframework.boot.test.context.TestConfiguration
open class ContractTestClockConfig {
    @org.springframework.context.annotation.Bean
    open fun clock(): Clock = Clock.fixed(Instant.parse("2027-01-04T03:00:00Z"), ZoneOffset.UTC)
}

/**
 * A19: the CSRF filter now verifies the header against `AuthService.csrfTokenFor(sid)`, so the
 * slice needs the real service bean rather than a hand-written token.
 */
@org.springframework.boot.test.context.TestConfiguration
open class ContractTestAuthConfig {
    @org.springframework.context.annotation.Bean
    open fun authService(
        identityApi: IdentityApi,
        clock: Clock,
    ): AuthService = AuthService(
        identityApi = identityApi,
        clock = clock,
        sessionSecret = "contract-test-session-secret-0123456789",
        secureCookies = false,
    )
}
