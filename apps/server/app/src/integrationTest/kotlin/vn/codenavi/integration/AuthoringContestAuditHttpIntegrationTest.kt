package vn.codenavi.integration

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.http.MediaType
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.leaderboard.api.LeaderboardApi
import vn.codenavi.platform.domain.UuidV7
import java.math.BigDecimal
import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * End-to-end HTTP slice over real Spring Boot + MockMvc + PostgreSQL 17 covering the
 * authoring, contest and audit modules' controllers/services/DTOs and role gates.
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
class AuthoringContestAuditHttpIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var identityApi: IdentityApi
    @Autowired private lateinit var leaderboardApi: LeaderboardApi
    @Autowired private lateinit var objectMapper: ObjectMapper

    private fun bearer(sid: String): String = "Bearer codenavi-api.$sid"

    private fun createSession(
        domain: String,
        label: String,
        roles: Set<String>,
        now: Instant,
    ): Pair<CreatedUser, String> {
        val suffix = UuidV7.generate(now).toString().take(8)
        val user = identityApi.createUser(domain, "$label-$suffix", label, roles, now)
        val sid = "sid-$label-${UuidV7.generate(now)}"
        identityApi.createSession(domain, user.userId, user.uid, sid, "oidc", 3600, now)
        return user to sid
    }

    private fun json(result: org.springframework.test.web.servlet.MvcResult): JsonNode =
        objectMapper.readTree(result.response.contentAsString)

    private fun isoMillis(instant: Instant): String = ISO_MILLIS.format(instant)

    @Test
    fun `authoring create validate publish expectedVersion preview export and audit role gates`() {
        val now = Instant.now()
        val domain = "ba-authoring-${UuidV7.generate(now)}"
        val (author, authorSid) = createSession(domain, "author", setOf("author"), now)
        val (_, otherAuthorSid) = createSession(domain, "other", setOf("author"), now)
        val (_, learnerSid) = createSession(domain, "learner", setOf("learner"), now)
        val (_, adminSid) = createSession(domain, "admin", setOf("admin"), now)

        val manifestV1 = """
            {
              "title":"Sum Two Numbers",
              "mode":"stdin_stdout",
              "difficulty":"easy",
              "runtimes":["cpp"],
              "tags":["math"],
              "statement":{"vi":"Tính tổng hai số nguyên.","en":"Sum two integers."},
              "constraints":"1 <= a, b <= 10^9",
              "samples":[{"input":"1 2\n","expected":"3\n"}],
              "starterCode":{"cpp":"int main(){}"},
              "referenceSolutions":{"cpp":"SECRET_REFERENCE_SOLUTION"},
              "mutantSolutions":{"cpp":["SECRET_MUTANT_SOLUTION"]},
              "testcases":[
                {"id":"t1","hidden":true,"input":"3 4\n","expected":"7\n"},
                {"id":"t2","hidden":false,"input":"1 1\n","expected":"2\n"}
              ],
              "provenance":{"author":"CodeNavi","license":"CC-BY-4.0","origin":"test"},
              "limits":{"compileMs":2000,"wallMs":1000},
              "hiddenNote":"SECRET_HIDDEN_TC"
            }
        """.trimIndent()

        // 1. Unauthenticated and non-author rejections.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifestV1}"""),
        )
            .andExpect(status().isUnauthorized)
            .andExpect(jsonPath("$.error.code").value("AUTHENTICATION_REQUIRED"))

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifestV1}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        // 2. Author creates a hidden problem with initial draft revision.
        val created = mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems")
                .header("Authorization", bearer(authorSid))
                .header("X-Request-Id", "ba-req-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifestV1}"""),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.status").value("draft"))
            .andReturn()
        val createdJson = json(created)
        val problemId = createdJson.path("problemId").asInt()
        val revisionId = createdJson.path("revisionId").asText()
        assertThat(problemId).isGreaterThan(0)
        assertThat(createdJson.path("digest").asText()).hasSize(64)

        // Other author cannot create revisions on someone else's problem.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions")
                .header("Authorization", bearer(otherAuthorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifestV1}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        // Draft cannot be published before validation.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId/publish")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("VALIDATED_REVISION_REQUIRED"))

        // 3. Validate then publish with expectedVersion=0, acting reason + requestId.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId/validate")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("validated"))
            .andExpect(jsonPath("$.runtimes[0]").value("cpp"))

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId/publish")
                .header("Authorization", bearer(authorSid))
                .header("X-Request-Id", "ba-req-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":0,"reason":"  initial   release\u0007 "}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("published"))
            .andExpect(jsonPath("$.publicationVersion").value(1))

        // 4. Second revision: create, validate, publish with matching expectedVersion=1.
        val manifestV2 = manifestV1.replace("Sum Two Numbers", "Sum Two Numbers v2")
        val rev2Result = mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifestV2}"""),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.status").value("draft"))
            .andReturn()
        val revisionId2 = json(rev2Result).path("revisionId").asText()

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId2/validate")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isOk)

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId2/publish")
                .header("Authorization", bearer(authorSid))
                .header("X-Request-Id", "ba-req-0002")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":1,"reason":"v2"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.publicationVersion").value(2))

        // 5. Third revision validated but stale expectedVersion=1 must conflict.
        val rev3Result = mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":$manifestV2}"""),
        ).andExpect(status().isCreated).andReturn()
        val revisionId3 = json(rev3Result).path("revisionId").asText()
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId3/validate")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isOk)
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId3/publish")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":1,"reason":"stale"}"""),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("PUBLICATION_EPOCH_CONFLICT"))

        // 6. Revision listing with owner gate, cursor pagination and publication version.
        mockMvc.perform(get("/codenavi/api/v1/authoring/problems/$problemId/revisions").header("Authorization", bearer(otherAuthorSid)))
            .andExpect(status().isForbidden)

        val page1 = mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$problemId/revisions")
                .header("Authorization", bearer(authorSid))
                .param("pageSize", "2"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.pageSize").value(2))
            .andExpect(jsonPath("$.hasMore").value(true))
            .andExpect(jsonPath("$.items.length()").value(2))
            .andExpect(jsonPath("$.publicationVersion").value(2))
            .andReturn()
        val cursor = json(page1).path("nextCursor").asText()
        assertThat(cursor).isNotBlank()

        mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$problemId/revisions")
                .header("Authorization", bearer(authorSid))
                .param("pageSize", "2")
                .param("cursor", cursor),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(1))
            .andExpect(jsonPath("$.hasMore").value(false))
            .andExpect(jsonPath("$.nextCursor").doesNotExist())

        // 7. Public preview strips hidden testcases, reference/mutant solutions and hidden keys.
        val preview = mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId/preview")
                .header("Authorization", bearer(authorSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.title").value("Sum Two Numbers"))
            .andExpect(jsonPath("$.testcases").doesNotExist())
            .andExpect(jsonPath("$.referenceSolutions").doesNotExist())
            .andExpect(jsonPath("$.mutantSolutions").doesNotExist())
            .andExpect(jsonPath("$.hiddenNote").doesNotExist())
            .andReturn()
        val previewBody = preview.response.contentAsString
        assertThat(previewBody).doesNotContain("SECRET_REFERENCE_SOLUTION", "SECRET_MUTANT_SOLUTION", "SECRET_HIDDEN_TC")
        assertThat(json(preview).path("samples").size()).isEqualTo(1)

        // 8. Audited private read and full export.
        mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId")
                .header("Authorization", bearer(authorSid))
                .param("reason", "review draft"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.manifest.testcases[0].hidden").value(true))
            .andExpect(jsonPath("$.publicationVersion").value(2))

        mockMvc.perform(get("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId").header("Authorization", bearer(learnerSid)))
            .andExpect(status().isForbidden)

        val fullExport = mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId/export")
                .header("Authorization", bearer(authorSid))
                .param("full", "true")
                .param("reason", "judge export"),
        )
            .andExpect(status().isOk)
            .andExpect(header().string("Content-Disposition", "attachment; filename=\"codenavi-$problemId-judge.json\""))
            .andReturn()
        assertThat(json(fullExport).path("manifest").path("referenceSolutions").path("cpp").asText())
            .isEqualTo("SECRET_REFERENCE_SOLUTION")

        val publicExport = mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId/export")
                .header("Authorization", bearer(authorSid)),
        )
            .andExpect(status().isOk)
            .andExpect(header().string("Content-Disposition", "attachment; filename=\"codenavi-$problemId-public.json\""))
            .andReturn()
        assertThat(publicExport.response.contentAsString).doesNotContain("SECRET_REFERENCE_SOLUTION")

        // 9. Archive -> restore -> republish lifecycle.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId3/archive")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":2,"reason":"archive unused"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("archived"))
            .andExpect(jsonPath("$.publicationVersion").value(3))

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$problemId/revisions/$revisionId3/restore")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":3,"reason":"restore"}"""),
        )
            .andExpect(status().isOk)
            // A23: a restored revision re-enters as draft and must be validated again.
            .andExpect(jsonPath("$.status").value("draft"))
            .andExpect(jsonPath("$.publicationVersion").value(4))

        // 10. Audit endpoint role gates, filters and secret-free output.
        mockMvc.perform(get("/codenavi/api/v1/admin/audit/logs")).andExpect(status().isUnauthorized)
        mockMvc.perform(get("/codenavi/api/v1/admin/audit/logs").header("Authorization", bearer(learnerSid)))
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        val auditResult = mockMvc.perform(
            get("/codenavi/api/v1/admin/audit/logs")
                .header("Authorization", bearer(adminSid))
                .param("limit", "100"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.limit").value(100))
            .andReturn()
        val auditBody = auditResult.response.contentAsString
        assertThat(auditBody).doesNotContain("SECRET_REFERENCE_SOLUTION", "SECRET_HIDDEN_TC", "SECRET_MUTANT_SOLUTION")
        val items = json(auditResult).path("items")
        assertThat(items.size()).isGreaterThanOrEqualTo(8)
        val publishWithReason = items.firstOrNull {
            it.path("action").asText() == "problem.publish" && it.path("requestId").asText() == "ba-req-0001"
        }
        assertThat(publishWithReason).isNotNull
        assertThat(publishWithReason!!.path("reason").asText()).isEqualTo("initial release")
        assertThat(publishWithReason.path("uid").asLong()).isEqualTo(author.uid)
        assertThat(items.any { it.path("action").asText() == "revision.private-read" }).isTrue()
        assertThat(items.any { it.path("action").asText() == "revision.full-export" }).isTrue()
        assertThat(items.any { it.path("metadata").isMissingNode || it.path("metadata").isNull }).isTrue()

        mockMvc.perform(
            get("/codenavi/api/v1/admin/audit/logs")
                .header("Authorization", bearer(adminSid))
                .param("action", "problem.publish")
                .param("uid", author.uid.toString())
                .param("limit", "2"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.limit").value(2))
            .andExpect(jsonPath("$.items.length()").value(2))
            .andExpect(jsonPath("$.items[0].action").value("problem.publish"))
            .andExpect(jsonPath("$.items[0].uid").value(author.uid))

        mockMvc.perform(get("/codenavi/api/v1/admin/audit/logs").header("Authorization", bearer(adminSid)).param("action", "BAD ACTION"))
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_AUDIT_ACTION"))
        mockMvc.perform(get("/codenavi/api/v1/admin/audit/logs").header("Authorization", bearer(adminSid)).param("limit", "0"))
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_LIMIT"))
    }

    @Test
    fun `contest create list detail strict timestamps register scoreboard clarifications and archive`() {
        val now = Instant.now()
        // Default domain is the shared public domain so guest list/detail/scoreboard reads resolve.
        val domain = "default"
        val (_, adminSid) = createSession(domain, "admin", setOf("admin"), now)
        val (learner, learnerSid) = createSession(domain, "learner", setOf("learner"), now)
        val (_, outsiderSid) = createSession(domain, "outsider", setOf("learner"), now)

        // 1. Auth/role gates and timestamp validation.
        mockMvc.perform(
            post("/codenavi/api/v1/contests")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"title":"No Auth","problemIds":[1],"startAt":"2030-01-01T10:00:00Z","endAt":"2030-01-01T11:00:00Z"}"""),
        ).andExpect(status().isUnauthorized)

        mockMvc.perform(
            post("/codenavi/api/v1/contests")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"title":"Learner","problemIds":[1],"startAt":"2030-01-01T10:00:00Z","endAt":"2030-01-01T11:00:00Z"}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        mockMvc.perform(
            post("/codenavi/api/v1/contests")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"title":"Offset","problemIds":[1],"startAt":"2030-01-01T10:00:00+07:00","endAt":"2030-01-01T11:00:00Z"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_CONTEST_START_AT"))

        mockMvc.perform(
            post("/codenavi/api/v1/contests")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"title":"Bad Freeze","problemIds":[1],"startAt":"2030-01-01T10:00:00Z","endAt":"2030-01-01T11:00:00Z","freezeAt":"2030-01-01T11:00:00Z"}"""),
        )
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_CONTEST_FREEZE"))

        // 2. Valid upcoming contest normalizes timestamps and exposes serverNow.
        val upcomingResult = mockMvc.perform(
            post("/codenavi/api/v1/contests")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"title":"Monthly Round","description":"desc","problemIds":[1,2],"startAt":"2030-01-01T10:00:00Z","endAt":"2030-01-01T11:00:00.000Z","freezeAt":"2030-01-01T10:30:00Z","penaltyMinutes":20}""",
                ),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.state").value("upcoming"))
            .andExpect(jsonPath("$.phase").value("SCHEDULED"))
            .andExpect(jsonPath("$.startAt").value("2030-01-01T10:00:00.000Z"))
            .andExpect(jsonPath("$.endAt").value("2030-01-01T11:00:00.000Z"))
            .andExpect(jsonPath("$.freezeAt").value("2030-01-01T10:30:00.000Z"))
            .andExpect(jsonPath("$.problemIds[0]").value(1))
            .andExpect(jsonPath("$.canManage").value(true))
            .andReturn()
        val upcomingJson = json(upcomingResult)
        val upcomingId = upcomingJson.path("contestId").asText()
        assertServerNowClose(upcomingJson.path("serverNow").asText())

        val listResult = mockMvc.perform(get("/codenavi/api/v1/contests"))
            .andExpect(status().isOk)
            .andReturn()
        val listJson = json(listResult)
        assertThat(listJson.path("total").asInt()).isGreaterThanOrEqualTo(1)
        val listed = listJson.path("items").first { it.path("contestId").asText() == upcomingId }
        assertThat(listed.path("serverNow").asText()).endsWith("Z")
        assertServerNowClose(listed.path("serverNow").asText())

        mockMvc.perform(get("/codenavi/api/v1/contests/$upcomingId"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.title").value("Monthly Round"))
            .andExpect(jsonPath("$.registered").value(false))

        mockMvc.perform(get("/codenavi/api/v1/contests/not-a-uuid"))
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error.code").value("INVALID_CONTEST_ID"))

        // 3. Idempotent registration.
        mockMvc.perform(
            post("/codenavi/api/v1/contests/$upcomingId/register")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isUnauthorized)

        val register1 = mockMvc.perform(
            post("/codenavi/api/v1/contests/$upcomingId/register")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.registered").value(true))
            .andExpect(jsonPath("$.participantCount").value(1))
            .andReturn()
        val joinedAt = json(register1).path("joinedAt").asText()
        assertThat(Instant.parse(joinedAt)).isNotNull()

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$upcomingId/register")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.participantCount").value(1))
            .andExpect(jsonPath("$.joinedAt").value(joinedAt))

        // 4. Running + frozen contest around the real Clock for scoreboard and clarifications.
        val start = now.minusSeconds(1200)
        val freeze = now.minusSeconds(60)
        val end = now.plusSeconds(600)
        val runningResult = mockMvc.perform(
            post("/codenavi/api/v1/contests")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"title":"Running Round","problemIds":[1],"startAt":"${isoMillis(start)}","endAt":"${isoMillis(end)}","freezeAt":"${isoMillis(freeze)}"}""",
                ),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.state").value("running"))
            .andExpect(jsonPath("$.phase").value("FROZEN"))
            .andReturn()
        val runningId = json(runningResult).path("contestId").asText()

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/register")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isOk)

        val askResult = mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/clarifications")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"body":"Clarify sample 1"}"""),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.kind").value("question"))
            .andExpect(jsonPath("$.visibility").value("private"))
            .andExpect(jsonPath("$.body").value("Clarify sample 1"))
            .andReturn()
        val clarId = json(askResult).path("id").asText()

        // Unregistered learner cannot ask and cannot see another learner's private question.
        mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/clarifications")
                .header("Authorization", bearer(outsiderSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"body":"Outsider question"}"""),
        )
            .andExpect(status().isForbidden)
        mockMvc.perform(get("/codenavi/api/v1/contests/$runningId/clarifications").header("Authorization", bearer(outsiderSid)))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(0))

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/clarifications")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"body":"Learner notice","kind":"announcement"}"""),
        )
            .andExpect(status().isForbidden)

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/clarifications")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"body":"Round notice","kind":"announcement"}"""),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.kind").value("announcement"))
            .andExpect(jsonPath("$.visibility").value("public"))

        mockMvc.perform(get("/codenavi/api/v1/contests/$runningId/clarifications"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(1))
            .andExpect(jsonPath("$.items[0].body").value("Round notice"))
            .andExpect(jsonPath("$.canAsk").value(false))

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/clarifications/$clarId/answer")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"answer":"Not allowed"}"""),
        ).andExpect(status().isForbidden)

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/clarifications/$clarId/answer")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"answer":"Sample fixed"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.answer").value("Sample fixed"))
            .andExpect(jsonPath("$.answeredAt").exists())

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/clarifications/$clarId/answer")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"answer":"Sample fixed"}"""),
        ).andExpect(status().isOk)

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/clarifications/$clarId/answer")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"answer":"Different"}"""),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("CLARIFICATION_ALREADY_ANSWERED"))

        // 5. Scoreboard projections: public_frozen vs staff_live with full=true gate and pagination.
        val runningUuid = java.util.UUID.fromString(runningId)
        leaderboardApi.upsertStanding(domain, runningUuid, "public_frozen", 101L, 1, BigDecimal("100.00"), 600L, now, 1L, now)
        leaderboardApi.upsertStanding(domain, runningUuid, "public_frozen", 102L, 0, BigDecimal("50.00"), 120L, null, 1L, now)
        leaderboardApi.upsertStanding(domain, runningUuid, "staff_live", 202L, 2, BigDecimal("200.00"), 900L, now, 2L, now)

        val publicBoard = mockMvc.perform(get("/codenavi/api/v1/contests/$runningId/scoreboard"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.frozen").value(true))
            .andExpect(jsonPath("$.cutoffAt").value(isoMillis(freeze)))
            .andExpect(jsonPath("$.projection.mode").value("public_frozen"))
            // C19: the registered learner also has a zero-submission standing row.
            .andExpect(jsonPath("$.participantCount").value(3))
            .andExpect(jsonPath("$.rows[0].uid").value(101))
            .andExpect(jsonPath("$.rows[1].uid").value(learner.uid))
            .andExpect(jsonPath("$.rows[2].uid").value(102))
            .andReturn()
        assertServerNowClose(json(publicBoard).path("generatedAt").asText())
        assertThat(json(publicBoard).path("freezeVersion").asText()).startsWith("fv1:public_frozen:$runningId:")

        mockMvc.perform(get("/codenavi/api/v1/contests/$runningId/scoreboard").param("full", "true"))
            .andExpect(status().isUnauthorized)
        mockMvc.perform(
            get("/codenavi/api/v1/contests/$runningId/scoreboard")
                .header("Authorization", bearer(learnerSid))
                .param("full", "true"),
        )
            .andExpect(status().isForbidden)

        mockMvc.perform(
            get("/codenavi/api/v1/contests/$runningId/scoreboard")
                .header("Authorization", bearer(adminSid))
                .param("full", "true"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.frozen").value(false))
            .andExpect(jsonPath("$.cutoffAt").value(isoMillis(end)))
            .andExpect(jsonPath("$.projection.mode").value("staff_live"))
            .andExpect(jsonPath("$.rows[0].uid").value(202))
            // C19: registration seeds both public_frozen and staff_live zero-submission rows.
            .andExpect(jsonPath("$.total").value(2))

        mockMvc.perform(
            get("/codenavi/api/v1/contests/$runningId/scoreboard/export")
                .param("page", "1")
                .param("limit", "1"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.page").value(1))
            .andExpect(jsonPath("$.limit").value(1))
            .andExpect(jsonPath("$.total").value(3))
            .andExpect(jsonPath("$.hasMore").value(true))
            .andExpect(jsonPath("$.rows.length()").value(1))
            .andExpect(jsonPath("$.rows[0].uid").value(101))

        // 6. Archive gate and invisibility after archive.
        mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/archive")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isForbidden)

        mockMvc.perform(
            post("/codenavi/api/v1/contests/$runningId/archive")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("archived"))

        mockMvc.perform(get("/codenavi/api/v1/contests/$runningId"))
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("CONTEST_NOT_FOUND"))
    }

    private fun assertServerNowClose(raw: String) {
        val parsed = Instant.parse(raw)
        val drift = Duration.between(parsed, Instant.now()).abs()
        assertThat(drift).isLessThan(Duration.ofSeconds(60))
    }

    companion object {
        private val ISO_MILLIS: DateTimeFormatter =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
    }
}
