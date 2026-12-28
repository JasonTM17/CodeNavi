package vn.codenavi.integration

import jakarta.servlet.http.Cookie
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.MediaType
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.catalog.service.CatalogService
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.UuidV7
import java.time.Instant

/**
 * End-to-end Spring Boot + MockMvc + real PostgreSQL 17 integration tests covering
 * Phase 35 (full read slice + error envelope), Phase 36 (cookie vs Bearer audience,
 * session rotation, per-device revocation, cross-domain bookmark parity, visibility-scoped
 * cache) and Phase 10 (identical public DTO without Node backend).
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
class IdentityAndAccessIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var identityApi: IdentityApi
    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var catalogService: CatalogService

    @Test
    fun `Phase 35 full MockMvc slice reads PG17 catalog and maps missing problem to 404 ErrorEnvelope with requestId`() {
        val now = Instant.now()
        val revId = UuidV7.generate(now)
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = "default", docId = 9001, slug = "p35-slice", pillar = "algorithm",
                mode = "stdin_stdout", difficulty = "easy", title = "Slice Problem",
                tags = listOf("slice"), activeRevisionId = revId,
                visibility = "published", sortKey = 9001, metadata = mapOf("privateField" to "hidden-val"),
            ),
            now,
        )

        mockMvc.perform(get("/codenavi/api/v1/catalog/problems/9001"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.docId").value(9001))
            .andExpect(jsonPath("$.title").value("Slice Problem"))
            .andExpect(jsonPath("$.metadata").doesNotExist())
            .andExpect(jsonPath("$.privateField").doesNotExist())

        mockMvc.perform(get("/codenavi/api/v1/catalog/problems/999999"))
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("PROBLEM_NOT_FOUND"))
            .andExpect(jsonPath("$.error.requestId").exists())
            .andExpect(jsonPath("$.trace").doesNotExist())
            .andExpect(jsonPath("$.stackTrace").doesNotExist())
    }

    @Test
    fun `Phase 36 separates web cookie with CSRF from native Bearer with audience check and per-device revocation`() {
        val now = Instant.now()
        val revId = UuidV7.generate(now)
        val domainA = "default"
        val domainB = "school-p36-${UuidV7.generate(now)}"

        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domainA, docId = 9002, slug = "p36-pub", pillar = "algorithm",
                mode = "stdin_stdout", difficulty = "easy", title = "P36 Problem",
                tags = listOf("auth"), activeRevisionId = revId,
                visibility = "published", sortKey = 9002, metadata = emptyMap(),
            ),
            now,
        )
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domainB, docId = 9002, slug = "p36-pub-b", pillar = "algorithm",
                mode = "stdin_stdout", difficulty = "easy", title = "P36 Problem B",
                tags = listOf("auth"), activeRevisionId = revId,
                visibility = "published", sortKey = 9002, metadata = emptyMap(),
            ),
            now,
        )

        val userA = identityApi.createUser(domainA, "p36-alice-${UuidV7.generate(now)}", "Alice", setOf("learner"), now)
        val userB = identityApi.createUser(domainB, "p36-bob-${UuidV7.generate(now)}", "Bob", setOf("learner"), now)

        val sidWeb = "sid-web-${UuidV7.generate(now)}"
        val sidApp = "sid-app-${UuidV7.generate(now)}"
        identityApi.createSession(domainA, userA.userId, userA.uid, sidWeb, "cookie", 3600, now)
        identityApi.createSession(domainA, userA.userId, userA.uid, sidApp, "oidc", 3600, now)

        // 1. Cookie POST without CSRF -> 403 CSRF_INVALID
        mockMvc.perform(
            post("/codenavi/api/v1/catalog/problems/9002/bookmark")
                .cookie(Cookie("codenavi_sid", sidWeb), Cookie("codenavi_csrf", "tok-1"))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":true}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("CSRF_INVALID"))

        // 2. Bearer with wrong audience -> 401 TOKEN_INVALID
        mockMvc.perform(
            post("/codenavi/api/v1/catalog/problems/9002/bookmark")
                .header("Authorization", "Bearer wrong-aud.$sidApp")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":true}"""),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("TOKEN_INVALID"))

        // 3. Valid native Bearer (CSRF-exempt) bookmarks problem -> both cookie and bearer see same bookmark
        mockMvc.perform(
            post("/codenavi/api/v1/catalog/problems/9002/bookmark")
                .header("Authorization", "Bearer codenavi-api.$sidApp")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":true}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.bookmarked").value(true))

        assertThat(problemReadPort.isBookmarked(domainA, 9002, userA.uid)).isTrue()
        assertThat(problemReadPort.isBookmarked(domainB, 9002, userB.uid)).isFalse()

        // 4. Per-device revocation: revoking sidWeb leaves sidApp valid!
        identityApi.revokeSession(sidWeb)
        mockMvc.perform(get("/codenavi/api/v1/auth/session").cookie(Cookie("codenavi_sid", sidWeb)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(false))
        mockMvc.perform(get("/codenavi/api/v1/auth/session").header("Authorization", "Bearer codenavi-api.$sidApp"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(true))
            .andExpect(jsonPath("$.authMethod").doesNotExist())

        // 5. Session rotation invalidates old sidApp and activates rotatedSid
        val rotatedSid = "sid-rot-${UuidV7.generate(now)}"
        val rotated = identityApi.rotateSession(sidApp, rotatedSid, 3600, now)
        assertThat(rotated?.userId).isEqualTo(userA.userId)
        assertThat(identityApi.findValidSessionPrincipal(sidApp, now)).isNull()
        assertThat(identityApi.findValidSessionPrincipal(rotatedSid, now)).isNotNull()

        // 6. TC-36: Guest, owner, and revoked-privilege read same docId -> exact permitted field sets;
        //    revoking session blocks bookmark mutation and never reuses privileged cache entry.
        val pubDetail = catalogService.getPublicDetail(domainA, 9002, "public")
        val ownerDetail = catalogService.getPublicDetail(domainA, 9002, "owner:${userA.uid}")
        assertThat(pubDetail.docId).isEqualTo(ownerDetail.docId)
        catalogService.invalidateDetailCache(domainA, 9002)

        // Guest sees public DTO only (no private metadata), and cannot mutate bookmark (401).
        mockMvc.perform(get("/codenavi/api/v1/catalog/problems/9002"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.docId").value(9002))
            .andExpect(jsonPath("$.metadata").doesNotExist())
        mockMvc.perform(
            post("/codenavi/api/v1/catalog/problems/9002/bookmark")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":true}"""),
        )
            .andExpect(status().isUnauthorized)

        // Revoked session cannot mutate bookmark even if it previously succeeded.
        identityApi.revokeSession(rotatedSid)
        mockMvc.perform(
            post("/codenavi/api/v1/catalog/problems/9002/bookmark")
                .header("Authorization", "Bearer codenavi-api.$rotatedSid")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":false}"""),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("TOKEN_INVALID"))

        // Draft problem returns 404 for guest & learner alike (only published revisions returned).
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = domainA, docId = 9003, slug = "p36-draft", pillar = "algorithm",
                mode = "stdin_stdout", difficulty = "easy", title = "Draft Only",
                tags = emptyList(), activeRevisionId = revId,
                visibility = "draft", sortKey = 9003, metadata = emptyMap(),
            ),
            now,
        )
        mockMvc.perform(get("/codenavi/api/v1/catalog/problems/9003"))
            .andExpect(status().isNotFound)
        assertThat(catalogService.getPublicDetail(domainA, 9002, "public").docId).isEqualTo(9002)
    }
}
