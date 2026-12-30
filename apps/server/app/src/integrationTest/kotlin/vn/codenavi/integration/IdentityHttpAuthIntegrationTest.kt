package vn.codenavi.integration

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.Cookie
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.MediaType
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.MvcResult
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.catalog.api.SeedProblemCommand
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.platform.domain.UuidV7
import java.time.Instant

/**
 * Real Spring Boot + MockMvc + PostgreSQL 17 integration coverage for identity
 * HTTP auth: register/login/logout, PBKDF2 storage, cookie + CSRF protection,
 * native Bearer issuance/revocation and learner-only self-registration.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
class IdentityHttpAuthIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var jdbc: JdbcClient
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var problemReadPort: ProblemReadPort
    @Autowired private lateinit var identityApi: IdentityApi

    @Value("\${codenavi.secure-cookies:true}")
    private var secureCookies: Boolean = true

    @Test
    fun `register stores a salted PBKDF2 hash, issues cookie plus csrf and rejects role escalation`() {
        val suffix = uniqueSuffix()
        val username = "reg-$suffix"
        val password = "register-password-long-enough"
        val registered = mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","displayName":"  Auth Learner  ","password":"$password"}"""),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.ok").value(true))
            .andExpect(jsonPath("$.authenticated").value(true))
            .andExpect(jsonPath("$.user.name").value("Auth Learner"))
            .andExpect(jsonPath("$.user.id").isNumber)
            .andExpect(jsonPath("$.uid").isNumber)
            .andExpect(jsonPath("$.username").value(username))
            .andExpect(jsonPath("$.roles[0]").value("learner"))
            .andExpect(jsonPath("$.roles[1]").doesNotExist())
            .andExpect(jsonPath("$.csrfToken").isString)
            .andExpect(jsonPath("$.session.username").value(username))
            .andExpect(jsonPath("$.session.displayName").value("Auth Learner"))
            .andExpect(jsonPath("$.token").doesNotExist())
            .andReturn()

        val setCookies = registered.response.getHeaders("Set-Cookie")
        assertThat(setCookies).anyMatch { it.startsWith("codenavi_sid=") }
        assertThat(setCookies).anyMatch { it.startsWith("codenavi_csrf=") }
        val sidHeader = setCookies.first { it.startsWith("codenavi_sid=") }
        val csrfHeader = setCookies.first { it.startsWith("codenavi_csrf=") }
        for (header in listOf(sidHeader, csrfHeader)) {
            assertThat(header).contains("HttpOnly").contains("SameSite=Lax").contains("Path=/").contains("Max-Age=604800")
            if (secureCookies) assertThat(header).contains("Secure") else assertThat(header).doesNotContain("Secure")
        }
        val sidCookie = cookieFrom(registered, "codenavi_sid")
        val csrfCookie = cookieFrom(registered, "codenavi_csrf")
        assertThat(sidCookie.value).matches("[a-f0-9]{64}")
        assertThat(csrfCookie.value).matches("[a-f0-9]{64}")
        assertThat(registered.response.contentAsString).doesNotContain(password)
        val responseCsrf = mapper.readTree(registered.response.contentAsString).path("csrfToken").asText()
        assertThat(csrfCookie.value).isEqualTo(responseCsrf)

        val storedHash = jdbc.sql(
            "SELECT password_hash FROM identity.users WHERE domain_id = 'default' AND username = :u",
        ).param("u", username).query(String::class.java).single()
        assertThat(storedHash).startsWith("pbkdf2_sha256\$210000\$")
        assertThat(storedHash).doesNotContain(password)
        val parts = storedHash.split("\$")
        assertThat(parts).hasSize(4)
        assertThat(parts[0]).isEqualTo("pbkdf2_sha256")
        assertThat(parts[1]).isEqualTo("210000")
        assertThat(parts[2]).isNotBlank()
        assertThat(parts[3]).isNotBlank()

        val rolesText = jdbc.sql(
            "SELECT roles::text FROM identity.users WHERE domain_id = 'default' AND username = :u",
        ).param("u", username).query(String::class.java).single()
        assertThat(rolesText).isEqualTo("{learner}")
        val sessionCount = jdbc.sql(
            """
            SELECT COUNT(*)
            FROM identity.sessions s
            JOIN identity.users u ON u.id = s.user_id
            WHERE u.domain_id = 'default' AND u.username = :u AND s.auth_method = 'cookie'
            """.trimIndent(),
        ).param("u", username).query(Int::class.java).single()
        assertThat(sessionCount).isEqualTo(1)

        // Same plaintext password for another user must produce a different salted hash.
        val secondUsername = "reg2-$suffix"
        mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$secondUsername","password":"$password"}"""),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.user.name").value(secondUsername))
        val secondHash = jdbc.sql(
            "SELECT password_hash FROM identity.users WHERE domain_id = 'default' AND username = :u",
        ).param("u", secondUsername).query(String::class.java).single()
        assertThat(secondHash).isNotEqualTo(storedHash)

        // Duplicate, reserved name, and invalid payloads use the contract error codes.
        mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"${username.uppercase()}","password":"$password"}"""),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("USERNAME_UNAVAILABLE"))

        mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"admin","password":"$password"}"""),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("USERNAME_UNAVAILABLE"))

        mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"x","password":"$password"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_USERNAME"))

        mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"short-$suffix","password":"short"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_PASSWORD_POLICY"))

        mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"missing-$suffix"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_BODY"))

        // Client-supplied roles/extra fields are refused and never create an elevated account.
        val escalationUsername = "esc-$suffix"
        mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$escalationUsername","password":"$password","roles":["admin"]}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_BODY"))
        val escalationCount = jdbc.sql(
            "SELECT COUNT(*) FROM identity.users WHERE domain_id = 'default' AND username = :u",
        ).param("u", escalationUsername).query(Int::class.java).single()
        assertThat(escalationCount).isZero()

        // Already-authenticated registration is refused once the CSRF guard passes.
        mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .cookie(sidCookie, csrfCookie)
                .header("X-CodeNavi-CSRF", responseCsrf)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"other-$suffix","password":"$password"}"""),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("ALREADY_AUTHENTICATED"))
    }

    @Test
    fun `login rotates session, exposes csrf in session inspection and rejects bad credentials`() {
        val suffix = uniqueSuffix()
        val username = "login-$suffix"
        val password = "login-password-long-enough"
        val registered = registerUser(username, "Login Learner", password)
        val originalSid = cookieFrom(registered, "codenavi_sid")

        val login = mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"$password"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.ok").value(true))
            .andExpect(jsonPath("$.authenticated").value(true))
            .andExpect(jsonPath("$.user.name").value("Login Learner"))
            .andExpect(jsonPath("$.username").value(username))
            .andExpect(jsonPath("$.roles[0]").value("learner"))
            .andExpect(jsonPath("$.csrfToken").isString)
            .andExpect(jsonPath("$.token").doesNotExist())
            .andReturn()
        val sid1 = cookieFrom(login, "codenavi_sid")
        val csrf1 = cookieFrom(login, "codenavi_csrf")
        val loginCsrf = mapper.readTree(login.response.contentAsString).path("csrfToken").asText()
        assertThat(sid1.value).matches("[a-f0-9]{64}")
        assertThat(sid1.value).isNotEqualTo(originalSid.value)
        assertThat(csrf1.value).isEqualTo(loginCsrf)
        assertThat(csrf1.value).isNotEqualTo(cookieFrom(registered, "codenavi_csrf").value)

        mockMvc.perform(get("/codenavi/api/v1/auth/session").cookie(sid1))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(true))
            .andExpect(jsonPath("$.domainId").value("default"))
            .andExpect(jsonPath("$.username").value(username))
            .andExpect(jsonPath("$.roles[0]").value("learner"))
            .andExpect(jsonPath("$.roles[1]").doesNotExist())
            .andExpect(jsonPath("$.user.name").value("Login Learner"))
            .andExpect(jsonPath("$.csrfToken").value(loginCsrf))
            .andExpect(jsonPath("$.permissions.author").value(false))
            .andExpect(jsonPath("$.permissions.rejudge").value(false))
            .andExpect(jsonPath("$.authMethod").doesNotExist())
        mockMvc.perform(get("/codenavi/api/v1/auth/session").cookie(sid1))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(true))
            .andExpect(jsonPath("$.username").value(username))

        val credential = identityApi.findUserByUsername("default", username)
        assertThat(credential).isNotNull()
        assertThat(credential!!.status).isEqualTo("active")
        assertThat(credential.roles).containsExactly("learner")
        assertThat(credential.passwordHash).startsWith("pbkdf2_sha256\$210000\$")
        assertThat(identityApi.findUserNameById("default", credential.userId)).isEqualTo("Login Learner")
        assertThat(identityApi.findUserRoles("default", credential.userId)).containsExactly("learner")
        val loginSession = identityApi.findSessionByRawId(sid1.value, Instant.now())
        assertThat(loginSession).isNotNull()
        assertThat(loginSession!!.domainId).isEqualTo("default")
        assertThat(loginSession.userId).isEqualTo(credential.userId)
        assertThat(loginSession.username).isEqualTo(username)
        assertThat(loginSession.displayName).isEqualTo("Login Learner")
        assertThat(loginSession.roles).containsExactly("learner")
        assertThat(loginSession.authMethod).isEqualTo("cookie")
        assertThat(loginSession.expiresAt).isAfter(loginSession.createdAt)

        mockMvc.perform(get("/codenavi/api/v1/auth/session"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(false))
            .andExpect(jsonPath("$.user").doesNotExist())
            .andExpect(jsonPath("$.roles.length()").value(0))

        mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"wrong-password-long-enough"}"""),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("INVALID_CREDENTIALS"))
        mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"x","password":"$password"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_USERNAME"))
        mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":null}"""),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("INVALID_CREDENTIALS"))
        mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"$password","extra":true}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_BODY"))

        // An established cookie session still requires CSRF on unsafe login (account switching).
        mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .cookie(sid1, csrf1)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"$password"}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("CSRF_INVALID"))

        val rotated = mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .cookie(sid1, csrf1)
                .header("X-CodeNavi-CSRF", loginCsrf)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"$password"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(true))
            .andReturn()
        val sid2 = cookieFrom(rotated, "codenavi_sid")
        val csrf2 = cookieFrom(rotated, "codenavi_csrf")
        assertThat(sid2.value).isNotEqualTo(sid1.value)
        assertThat(csrf2.value).isNotEqualTo(loginCsrf)
        assertThat(identityApi.findSessionByRawId(sid1.value, Instant.now())).isNull()
        assertThat(identityApi.findSessionByRawId(sid2.value, Instant.now())).isNotNull()
        mockMvc.perform(get("/codenavi/api/v1/auth/session").cookie(sid1))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(false))
        mockMvc.perform(get("/codenavi/api/v1/auth/session").cookie(sid2))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(true))
            .andExpect(jsonPath("$.username").value(username))
    }

    @Test
    fun `csrf protected bookmark succeeds with token and logout revokes the cookie session`() {
        val suffix = uniqueSuffix()
        val username = "csrf-$suffix"
        val password = "csrf-password-long-enough"
        val registered = registerUser(username, "CSRF Learner", password)
        val sid = cookieFrom(registered, "codenavi_sid")
        val csrf = cookieFrom(registered, "codenavi_csrf")
        val csrfToken = mapper.readTree(registered.response.contentAsString).path("csrfToken").asText()

        val docId = 9811
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = "default",
                docId = docId,
                slug = "auth-http-$suffix",
                pillar = "algorithm",
                mode = "stdin_stdout",
                difficulty = "easy",
                title = "Auth Bookmark Problem",
                tags = listOf("auth"),
                activeRevisionId = UuidV7.generate(),
                visibility = "published",
                sortKey = docId,
                metadata = emptyMap(),
            ),
            Instant.now(),
        )
        val bookmarkUrl = "/codenavi/api/v1/catalog/problems/$docId/bookmark"

        mockMvc.perform(
            post(bookmarkUrl)
                .cookie(sid, csrf)
                .header("X-CodeNavi-CSRF", csrfToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":true}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.bookmarked").value(true))

        mockMvc.perform(
            post(bookmarkUrl)
                .cookie(sid, csrf)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":true}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("CSRF_INVALID"))

        mockMvc.perform(post("/codenavi/api/v1/auth/logout").cookie(sid, csrf))
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("CSRF_INVALID"))
        mockMvc.perform(get("/codenavi/api/v1/auth/session").cookie(sid))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(true))

        val logout = mockMvc.perform(
            post("/codenavi/api/v1/auth/logout")
                .cookie(sid, csrf)
                .header("X-CodeNavi-CSRF", csrfToken),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.ok").value(true))
            .andReturn()
        val clearing = logout.response.getHeaders("Set-Cookie")
        val clearedSid = clearing.first { it.startsWith("codenavi_sid=") }
        val clearedCsrf = clearing.first { it.startsWith("codenavi_csrf=") }
        for (header in listOf(clearedSid, clearedCsrf)) {
            assertThat(header).contains("HttpOnly").contains("SameSite=Lax").contains("Path=/").contains("Max-Age=0")
            if (secureCookies) assertThat(header).contains("Secure") else assertThat(header).doesNotContain("Secure")
        }
        assertThat(clearedSid).startsWith("codenavi_sid=;")
        assertThat(clearedCsrf).startsWith("codenavi_csrf=;")

        assertThat(identityApi.findSessionByRawId(sid.value, Instant.now())).isNull()
        mockMvc.perform(get("/codenavi/api/v1/auth/session").cookie(sid))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(false))
            .andExpect(jsonPath("$.user").doesNotExist())
        mockMvc.perform(
            post(bookmarkUrl)
                .cookie(sid, csrf)
                .header("X-CodeNavi-CSRF", csrfToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":false}"""),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("AUTH_REQUIRED"))
        val remaining = sessionCount(username)
        assertThat(remaining).isZero()
    }

    @Test
    fun `native bearer token authenticates without csrf and bearer logout revokes only that session`() {
        val suffix = uniqueSuffix()
        val username = "native-$suffix"
        val password = "native-password-long-enough"
        val registered = registerUser(username, "Native Learner", password)
        val originalSid = cookieFrom(registered, "codenavi_sid")

        val nativeLogin = mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .header("X-CodeNavi-Client", "native")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"$password"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.token").isString)
            .andReturn()
        val token = mapper.readTree(nativeLogin.response.contentAsString).path("token").asText()
        val nativeSid = cookieFrom(nativeLogin, "codenavi_sid").value
        assertThat(token).isEqualTo("codenavi-api.$nativeSid")
        assertThat(sessionCount(username)).isEqualTo(2)

        mockMvc.perform(get("/codenavi/api/v1/auth/session").header("Authorization", "Bearer $token"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(true))
            .andExpect(jsonPath("$.domainId").value("default"))
            .andExpect(jsonPath("$.username").value(username))
            .andExpect(jsonPath("$.roles[0]").value("learner"))
            .andExpect(jsonPath("$.user.name").value("Native Learner"))
            .andExpect(jsonPath("$.csrfToken").doesNotExist())
            .andExpect(jsonPath("$.authMethod").doesNotExist())

        val docId = 9812
        problemReadPort.upsertFromSeed(
            SeedProblemCommand(
                domainId = "default",
                docId = docId,
                slug = "auth-native-$suffix",
                pillar = "algorithm",
                mode = "stdin_stdout",
                difficulty = "easy",
                title = "Native Bookmark Problem",
                tags = listOf("auth"),
                activeRevisionId = UuidV7.generate(),
                visibility = "published",
                sortKey = docId,
                metadata = emptyMap(),
            ),
            Instant.now(),
        )
        val bookmarkUrl = "/codenavi/api/v1/catalog/problems/$docId/bookmark"
        mockMvc.perform(
            post(bookmarkUrl)
                .header("Authorization", "Bearer $token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":true}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.bookmarked").value(true))

        // Bearer-only logout needs no CSRF and revokes the native session.
        mockMvc.perform(post("/codenavi/api/v1/auth/logout").header("Authorization", "Bearer $token"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.ok").value(true))

        mockMvc.perform(get("/codenavi/api/v1/auth/session").header("Authorization", "Bearer $token"))
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("TOKEN_INVALID"))
        mockMvc.perform(
            post(bookmarkUrl)
                .header("Authorization", "Bearer $token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"bookmarked":false}"""),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("TOKEN_INVALID"))
        assertThat(sessionCount(username)).isEqualTo(1)
        mockMvc.perform(get("/codenavi/api/v1/auth/session").cookie(originalSid))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(true))
            .andExpect(jsonPath("$.username").value(username))

        // Body-level audience hint also opts into a native token.
        val hintedLogin = mockMvc.perform(
            post("/codenavi/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","password":"$password","audience":"codenavi-api"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.token").isString)
            .andReturn()
        val hintedToken = mapper.readTree(hintedLogin.response.contentAsString).path("token").asText()
        assertThat(hintedToken).startsWith("codenavi-api.")
        assertThat(hintedToken).isNotEqualTo(token)
        mockMvc.perform(get("/codenavi/api/v1/auth/session").header("Authorization", "Bearer $hintedToken"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.authenticated").value(true))
            .andExpect(jsonPath("$.username").value(username))
        mockMvc.perform(post("/codenavi/api/v1/auth/logout").header("Authorization", "Bearer $hintedToken"))
            .andExpect(status().isOk)
        assertThat(sessionCount(username)).isEqualTo(1)
    }

    private fun registerUser(username: String, displayName: String, password: String): MvcResult {
        return mockMvc.perform(
            post("/codenavi/api/v1/auth/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"username":"$username","displayName":"$displayName","password":"$password"}"""),
        )
            .andExpect(status().isCreated)
            .andReturn()
    }

    private fun cookieFrom(result: MvcResult, name: String): Cookie {
        val header = result.response.getHeaders("Set-Cookie")
            .firstOrNull { it.startsWith("$name=") }
            ?: throw AssertionError("missing Set-Cookie for $name")
        return Cookie(name, header.substringAfter("$name=").substringBefore(";"))
    }

    private fun sessionCount(username: String): Int {
        return jdbc.sql(
            """
            SELECT COUNT(*)
            FROM identity.sessions s
            JOIN identity.users u ON u.id = s.user_id
            WHERE u.domain_id = 'default' AND u.username = :u
            """.trimIndent(),
        ).param("u", username).query(Int::class.java).single()
    }

    private fun uniqueSuffix(): String = UuidV7.generate().toString().replace("-", "").take(10)
}
