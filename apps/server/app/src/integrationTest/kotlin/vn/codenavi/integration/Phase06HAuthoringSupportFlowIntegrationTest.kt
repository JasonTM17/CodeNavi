package vn.codenavi.integration

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.Cookie
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.ApplicationEvent
import org.springframework.context.ApplicationListener
import org.springframework.context.PayloadApplicationEvent
import org.springframework.context.support.AbstractApplicationContext
import org.springframework.http.MediaType
import org.springframework.jdbc.core.simple.JdbcClient
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import vn.codenavi.app.CodeNaviServerApplication
import vn.codenavi.app.config.ApplicationOutboxEventConsumer
import vn.codenavi.app.config.SubmissionAcceptedOutboxEvent
import vn.codenavi.app.worker.OutboxDispatcher
import vn.codenavi.app.worker.OutboxEventConsumer
import vn.codenavi.audit.domain.AuditHashChain
import vn.codenavi.identity.api.CreatedUser
import vn.codenavi.identity.api.IdentityApi
import vn.codenavi.identity.service.AuthService
import vn.codenavi.platform.domain.UuidV7
import java.sql.Timestamp
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Phase 06H end-to-end PostgreSQL 17 + MockMvc integration test covering:
 * - Authoring draft -> validate -> separate reviewer inspect/approve -> admin publish
 * - Revision pinning on learner submissions + durable Outbox consumer delivery & dedupe
 * - SupportController REST CRUD, RBAC isolation, status transitions & CSRF cookie protection
 * - Revision v2 publish + ticket resolution + DB & audit hash-chain invariants
 */
@SpringBootTest(classes = [CodeNaviServerApplication::class])
@AutoConfigureMockMvc
class Phase06HAuthoringSupportFlowIntegrationTest : Postgres17IntegrationSupport() {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var authService: AuthService
    @Autowired private lateinit var jdbc: JdbcClient

    @Autowired private lateinit var identityApi: IdentityApi

    @Autowired private lateinit var objectMapper: ObjectMapper

    @Autowired private lateinit var outboxDispatcher: OutboxDispatcher

    @Autowired private lateinit var outboxConsumers: List<OutboxEventConsumer>

    @Autowired private lateinit var applicationContext: AbstractApplicationContext


    private val mapType = object : TypeReference<Map<String, Any?>>() {}

    private fun bearer(sid: String): String = "Bearer codenavi-api.$sid"

    private fun createSession(
        domain: String,
        label: String,
        roles: Set<String>,
        now: Instant,
    ): Pair<CreatedUser, String> {
        val suffix = UuidV7.generate(now).toString().takeLast(12)
        val user = identityApi.createUser(domain, "p06h-$label-$suffix", label, roles, now)
        val sid = "sid-06h-$label-${UuidV7.generate(now)}"
        identityApi.createSession(domain, user.userId, user.uid, sid, "oidc", 3600, now)
        return user to sid
    }

    private fun json(result: org.springframework.test.web.servlet.MvcResult): JsonNode =
        objectMapper.readTree(result.response.contentAsString)

    private fun manifest(title: String, secretTag: String): String = """
        {
          "title":"$title",
          "mode":"stdin_stdout",
          "difficulty":"easy",
          "runtimes":["cpp"],
          "tags":["math"],
          "statement":{"vi":"Tinh tong hai so.","en":"Sum two integers."},
          "constraints":"1 <= a, b <= 10^9",
          "samples":[{"input":"1 2\n","expected":"3\n"}],
          "starterCode":{"cpp":"int main(){return 0;}"},
          "referenceSolutions":{"cpp":"SECRET_REF_$secretTag"},
          "mutantSolutions":{"cpp":["SECRET_MUT_$secretTag"]},
          "testcases":[
            {"id":"t1","hidden":true,"input":"3 4\n","expected":"7\n"},
            {"id":"t2","hidden":false,"input":"1 1\n","expected":"2\n"}
          ],
          "provenance":{"author":"CodeNavi","license":"CC-BY-4.0","origin":"phase06h"},
          "limits":{"compileMs":2000,"wallMs":1000},
          "hiddenNote":"SECRET_HIDDEN_$secretTag"
        }
    """.trimIndent()

    @Test
    fun `end-to-end authoring review publish submission pinning outbox consumer and support ticket lifecycle`() {
        val now = Instant.now()
        // Default domain ensures unauthenticated guest catalog reads hit the exact same tenant as the draft problem.
        val domain = "default"
        val (author, authorSid) = createSession(domain, "author", setOf("author"), now)
        val (reviewer, reviewerSid) = createSession(domain, "reviewer", setOf("reviewer"), now)
        val (admin, adminSid) = createSession(domain, "admin", setOf("admin"), now)
        val (learner, learnerSid) = createSession(domain, "learner", setOf("learner"), now)
        val (_, otherLearnerSid) = createSession(domain, "other", setOf("learner"), now)

        assertThat(outboxConsumers.map { it.consumerName })
            .contains(ApplicationOutboxEventConsumer.CONSUMER_NAME)

        // 1. Author creates problem draft (201); guest/learner cannot read draft (404 on catalog, 401/403 on authoring).
        val created = mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems")
                .header("Authorization", bearer(authorSid))
                .header("X-Request-Id", "p06h-create-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":${manifest("Phase 06H Sum v1", "V1")}}"""),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.status").value("draft"))
            .andReturn()
        val pid = json(created).path("problemId").asInt()
        val rid1 = json(created).path("revisionId").asText()
        val rid1Uuid = UUID.fromString(rid1)

        mockMvc.perform(get("/codenavi/api/v1/catalog/problems/$pid")).andExpect(status().isNotFound)
        mockMvc.perform(get("/codenavi/api/v1/catalog/problems/$pid").header("Authorization", bearer(learnerSid)))
            .andExpect(status().isNotFound)
        mockMvc.perform(get("/codenavi/api/v1/catalog/problems/$pid/revisions/$rid1"))
            .andExpect(status().isNotFound)
        mockMvc.perform(
            get("/codenavi/api/v1/catalog/problems/$pid/revisions/$rid1")
                .header("Authorization", bearer(learnerSid)),
        ).andExpect(status().isNotFound)
        mockMvc.perform(get("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/reviewer"))
            .andExpect(status().isUnauthorized)
        mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/reviewer")
                .header("Authorization", bearer(learnerSid)),
        ).andExpect(status().isForbidden)

        // 2. Author validates rev1; separate reviewer inspects & approves; learner/author rejected; admin publishes rev1.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/validate")
                .header("Authorization", bearer(authorSid))
                .header("X-Request-Id", "p06h-val1-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"reason":"syntax ok"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("validated"))

        val reviewerView = mockMvc.perform(
            get("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/reviewer")
                .header("Authorization", bearer(reviewerSid))
                .header("X-Request-Id", "p06h-rev1-read")
                .param("reason", "inspect rev1"),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.revisionId").value(rid1))
            .andExpect(jsonPath("$.status").value("validated"))
            .andExpect(jsonPath("$.manifest").doesNotExist())
            .andExpect(jsonPath("$.preview.title").value("Phase 06H Sum v1"))
            .andReturn()
        assertThat(reviewerView.response.contentAsString)
            .doesNotContain("SECRET_REF_V1", "SECRET_MUT_V1", "SECRET_HIDDEN_V1")

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/review")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"decision":"approve"}"""),
        ).andExpect(status().isUnauthorized)
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/review")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"decision":"approve"}"""),
        ).andExpect(status().isForbidden)
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/review")
                .header("Authorization", bearer(authorSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"decision":"approve"}"""),
        ).andExpect(status().isForbidden)

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/review")
                .header("Authorization", bearer(reviewerSid))
                .header("X-Request-Id", "p06h-appr1-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"decision":"approve","reason":"verified samples and hidden tests"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("approved"))
            .andExpect(jsonPath("$.publicationVersion").value(0))

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid1/publish")
                .header("Authorization", bearer(adminSid))
                .header("X-Request-Id", "p06h-pub1-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":0,"reason":"launch v1"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("published"))
            .andExpect(jsonPath("$.publicationVersion").value(1))

        // 3. Learner submits solution pinned to rev1; Outbox consumer receives event once & deduplicates replay.
        val submitRes = mockMvc.perform(
            post("/codenavi/api/v1/submissions")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"problemId":$pid,"revisionId":"$rid1","runtimeId":"cpp","source":"int main(){return 0;}","idempotencyKey":"p06h-sub-1"}""",
                ),
        )
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.revisionId").value(rid1))
            .andReturn()
        val recordId = UUID.fromString(json(submitRes).path("recordId").asText())

        val outboxEventId = jdbc.sql("SELECT event_id FROM submission.outbox_events WHERE aggregate_id = :id")
            .param("id", recordId)
            .query(UUID::class.java)
            .single()

        val receivedEvents = CopyOnWriteArrayList<SubmissionAcceptedOutboxEvent>()
        val listener = ApplicationListener<ApplicationEvent> { ev ->
            val payload = (ev as? PayloadApplicationEvent<*>)?.payload
            if (payload is SubmissionAcceptedOutboxEvent && payload.eventId == outboxEventId) {
                receivedEvents += payload
            }
        }
        applicationContext.addApplicationListener(listener)
        try {
            // Isolate target outbox event in case earlier tests left unpublished rows in the shared Testcontainer.
            jdbc.sql("UPDATE submission.outbox_events SET published_at = :now WHERE event_id <> :eventId AND published_at IS NULL")
                .param("now", Timestamp.from(now))
                .param("eventId", outboxEventId)
                .update()

            val firstSweep = outboxDispatcher.dispatchBatch()
            assertThat(firstSweep.dispatched).isEqualTo(1)
            assertThat(receivedEvents).hasSize(1)
            assertThat(receivedEvents[0].recordId).isEqualTo(recordId)
            assertThat(receivedEvents[0].problemId).isEqualTo(pid)
            assertThat(receivedEvents[0].purpose).isEqualTo("submit")
            assertThat(receivedEvents[0].runtimeId).isEqualTo("cpp")

            // Reset published_at on our event only -> platform.processed_events blocks duplicate delivery.
            jdbc.sql("UPDATE submission.outbox_events SET published_at = NULL WHERE event_id = :eventId")
                .param("eventId", outboxEventId)
                .update()
            val replaySweep = outboxDispatcher.dispatchBatch()
            assertThat(replaySweep.duplicatesSkipped).isEqualTo(1)
            assertThat(replaySweep.dispatched).isZero()
            assertThat(receivedEvents).hasSize(1)
        } finally {
            applicationContext.applicationListeners.remove(listener)
        }

        // Learner files bug report ticket via SupportController (201, idempotent retry returns same id).
        mockMvc.perform(
            post("/codenavi/api/v1/support/tickets")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"idempotencyKey":"bug-1","category":"bug_report","problemId":$pid,"summary":"No auth"}"""),
        ).andExpect(status().isUnauthorized)

        val ticketRes = mockMvc.perform(
            post("/codenavi/api/v1/support/tickets")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"idempotencyKey":"bug-rev1-1","category":"bug_report","problemId":$pid,"revisionId":"$rid1","recordId":"$recordId","summary":"Sample constraint wording ambiguous"}""",
                ),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.status").value("open"))
            .andExpect(jsonPath("$.revisionId").value(rid1))
            .andExpect(jsonPath("$.recordId").value(recordId.toString()))
            .andReturn()
        val ticketId = json(ticketRes).path("id").asText()

        mockMvc.perform(
            post("/codenavi/api/v1/support/tickets")
                .header("Authorization", bearer(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    """{"idempotencyKey":"bug-rev1-1","category":"bug_report","problemId":$pid,"revisionId":"$rid1","recordId":"$recordId","summary":"Duplicate retry"}""",
                ),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.id").value(ticketId))

        // Another learner is denied reading or mutating the ticket; list returns only own tickets.
        mockMvc.perform(
            get("/codenavi/api/v1/support/tickets/$ticketId")
                .header("Authorization", bearer(otherLearnerSid)),
        )
            .andExpect(status().isNotFound)
            .andExpect(jsonPath("$.error.code").value("TICKET_NOT_FOUND"))
        mockMvc.perform(
            get("/codenavi/api/v1/support/tickets")
                .header("Authorization", bearer(otherLearnerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(0))
        mockMvc.perform(
            post("/codenavi/api/v1/support/tickets/$ticketId/status")
                .header("Authorization", bearer(otherLearnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"status":"resolved"}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("PERMISSION_DENIED"))

        // Owner learner and admin can view the ticket.
        mockMvc.perform(
            get("/codenavi/api/v1/support/tickets/$ticketId")
                .header("Authorization", bearer(learnerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.id").value(ticketId))
        mockMvc.perform(
            get("/codenavi/api/v1/support/tickets")
                .header("Authorization", bearer(learnerSid)),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.items.length()").value(1))
            .andExpect(jsonPath("$.items[0].id").value(ticketId))
        val adminTickets = mockMvc.perform(
            get("/codenavi/api/v1/support/tickets")
                .header("Authorization", bearer(adminSid)),
        )
            .andExpect(status().isOk)
            .andReturn()
        assertThat(json(adminTickets).path("items").map { it.path("id").asText() })
            .contains(ticketId)

        // 4. Author creates rev2 draft, validates, separate reviewer approves, admin publishes rev2; staff resolves ticket.
        val rev2Res = mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions")
                .header("Authorization", bearer(authorSid))
                .header("X-Request-Id", "p06h-create-0002")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":${manifest("Phase 06H Sum v2", "V2")}}"""),
        )
            .andExpect(status().isCreated)
            .andExpect(jsonPath("$.status").value("draft"))
            .andReturn()
        val rid2 = json(rev2Res).path("revisionId").asText()
        val rid2Uuid = UUID.fromString(rid2)

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid2/validate")
                .header("Authorization", bearer(authorSid))
                .header("X-Request-Id", "p06h-val2-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isOk)

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid2/review")
                .header("Authorization", bearer(reviewerSid))
                .header("X-Request-Id", "p06h-appr2-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"decision":"approve","reason":"clarification confirmed"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("approved"))

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid2/publish")
                .header("Authorization", bearer(adminSid))
                .header("X-Request-Id", "p06h-pub2-0001")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"expectedVersion":1,"reason":"fix constraint wording"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("published"))
            .andExpect(jsonPath("$.publicationVersion").value(2))

        mockMvc.perform(
            post("/codenavi/api/v1/support/tickets/$ticketId/status")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"status":"triaging","resolutionNote":"reviewing wording"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("triaging"))

        mockMvc.perform(
            post("/codenavi/api/v1/support/tickets/$ticketId/status")
                .header("Authorization", bearer(adminSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"status":"resolved","resolutionNote":"Fixed in revision 2","revisionId":"$rid2"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("resolved"))
            .andExpect(jsonPath("$.revisionId").value(rid2))
            .andExpect(jsonPath("$.resolutionNote").value("Fixed in revision 2"))

        // 5. Reconcile database invariants and audit hash-chain integrity.
        val catalogActiveRev = jdbc.sql(
            "SELECT active_revision_id FROM catalog.problems WHERE domain_id = :d AND doc_id = :p",
        ).param("d", domain).param("p", pid).query(UUID::class.java).single()
        assertThat(catalogActiveRev).isEqualTo(rid2Uuid)

        val pubActiveRev = jdbc.sql(
            "SELECT active_revision_id FROM authoring.publications WHERE domain_id = :d AND problem_id = :p",
        ).param("d", domain).param("p", pid).query(UUID::class.java).single()
        assertThat(pubActiveRev).isEqualTo(rid2Uuid)

        val pinnedSubRev = jdbc.sql(
            "SELECT revision_id FROM submission.records WHERE domain_id = :d AND id = :r",
        ).param("d", domain).param("r", recordId).query(UUID::class.java).single()
        assertThat(pinnedSubRev).isEqualTo(rid1Uuid)

        val ticketRow = jdbc.sql(
            "SELECT status, revision_id, resolution_note FROM support.tickets WHERE domain_id = :d AND id = :id",
        ).param("d", domain).param("id", UUID.fromString(ticketId))
            .query { rs, _ -> Triple(rs.getString("status"), rs.getObject("revision_id", UUID::class.java), rs.getString("resolution_note")) }
            .single()
        assertThat(ticketRow.first).isEqualTo("resolved")
        assertThat(ticketRow.second).isEqualTo(rid2Uuid)
        assertThat(ticketRow.third).isEqualTo("Fixed in revision 2")

        val processedCount = jdbc.sql(
            "SELECT COUNT(*) FROM platform.processed_events WHERE consumer_name = :c AND event_id = :e",
        ).param("c", ApplicationOutboxEventConsumer.CONSUMER_NAME).param("e", outboxEventId)
            .query(Long::class.java).single()
        assertThat(processedCount).isEqualTo(1L)

        // Verify full audit hash-chain from GENESIS for this domain.
        val auditRows = jdbc.sql(
            """
            SELECT actor_uid, actor_role, action, target_type, target_id,
                   metadata::text AS meta_json, prev_hash, entry_hash, created_at
            FROM audit.events
            WHERE domain_id = :d
            ORDER BY created_at ASC, id ASC
            """.trimIndent(),
        ).param("d", domain).query { rs, _ ->
            AuditRow(
                actorUid = rs.getObject("actor_uid")?.let { (it as Number).toLong() },
                actorRole = rs.getString("actor_role"),
                action = rs.getString("action"),
                targetType = rs.getString("target_type"),
                targetId = rs.getString("target_id"),
                metadata = objectMapper.readValue(rs.getString("meta_json"), mapType),
                prevHash = rs.getString("prev_hash")?.trim(),
                entryHash = rs.getString("entry_hash").trim(),
                createdAt = rs.getTimestamp("created_at").toInstant(),
            )
        }.list()

        val problemAudit = auditRows.filter {
            it.targetId == rid1 || it.targetId == rid2 ||
                (it.targetType == "problem" && it.targetId == pid.toString())
        }
        assertThat(problemAudit.map { it.action }).containsExactly(
            "revision.create",
            "revision.validate",
            "revision.private-read",
            "revision.approve",
            "problem.publish",
            "revision.create",
            "revision.validate",
            "revision.approve",
            "problem.publish",
        )
        assertThat(problemAudit.filter { it.action == "revision.approve" }.map { it.actorUid })
            .containsOnly(reviewer.uid)
        assertThat(problemAudit.filter { it.action == "problem.publish" }.map { it.actorUid })
            .containsOnly(admin.uid)
        assertThat(problemAudit.filter { it.action == "revision.create" }.map { it.actorUid })
            .containsOnly(author.uid)

        // Note: earlier shared-DB tests seed `default` at fixed 2027-01-04T03:00:00Z, so `ORDER BY created_at DESC`
        // anchors later wall-clock (2026-12-29) rows to that head. Verify exact recomputed hash, parent link, and single GENESIS.
        val hashesByEntry = auditRows.associateBy { it.entryHash }
        assertThat(auditRows.count { it.prevHash == null }).isEqualTo(1)
        for (row in auditRows) {
            if (row.prevHash != null) {
                assertThat(hashesByEntry).containsKey(row.prevHash)
            }
            val recomputed = AuditHashChain.computeHash(
                prevHash = row.prevHash,
                domainId = domain,
                actorUid = row.actorUid,
                actorRole = row.actorRole,
                action = row.action,
                targetType = row.targetType,
                targetId = row.targetId,
                createdAt = row.createdAt,
                metadata = row.metadata,
            )
            assertThat(row.entryHash).isEqualTo(recomputed)
        }
    }

    @Test
    fun `enforces self-review separation of duties review rejection invalid ticket transition and csrf`() {
        val now = Instant.now()
        val domain = "p06h-edge-${UuidV7.generate(now)}"
        val (_, dualRoleSid) = createSession(domain, "dual", setOf("author", "reviewer"), now)
        val (_, reviewerSid) = createSession(domain, "rev", setOf("reviewer"), now)
        val (_, learnerSid) = createSession(domain, "learn", setOf("learner"), now)
        val (_, staffSid) = createSession(domain, "staff", setOf("staff"), now)

        val created = mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems")
                .header("Authorization", bearer(dualRoleSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"manifest":${manifest("Self Review Guard", "SR")}}"""),
        ).andExpect(status().isCreated).andReturn()
        val pid = json(created).path("problemId").asInt()
        val rid = json(created).path("revisionId").asText()

        // Draft cannot be approved before validate.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid/review")
                .header("Authorization", bearer(reviewerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"decision":"approve"}"""),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("VALIDATED_REVISION_REQUIRED"))

        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid/validate")
                .header("Authorization", bearer(dualRoleSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
        ).andExpect(status().isOk)

        // Author holding reviewer role cannot self-approve their own revision.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid/review")
                .header("Authorization", bearer(dualRoleSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"decision":"approve"}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("SELF_REVIEW_FORBIDDEN"))

        // Independent reviewer rejects back to draft and records audit event.
        mockMvc.perform(
            post("/codenavi/api/v1/authoring/problems/$pid/revisions/$rid/review")
                .header("Authorization", bearer(reviewerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"decision":"reject","reason":"needs stronger edge cases"}"""),
        )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.status").value("draft"))

        val rejectCount = jdbc.sql(
            "SELECT COUNT(*) FROM audit.events WHERE domain_id = :d AND action = 'revision.review_reject'",
        ).param("d", domain).query(Long::class.java).single()
        assertThat(rejectCount).isEqualTo(1L)

        // Isolated tenant has monotonic wall-clock timestamps: verify strict linear GENESIS -> ... hash-chain.
        val edgeAudit = jdbc.sql(
            """
            SELECT actor_uid, actor_role, action, target_type, target_id,
                   metadata::text AS meta_json, prev_hash, entry_hash, created_at
            FROM audit.events
            WHERE domain_id = :d
            ORDER BY created_at ASC, id ASC
            """.trimIndent(),
        ).param("d", domain).query { rs, _ ->
            AuditRow(
                actorUid = rs.getObject("actor_uid")?.let { (it as Number).toLong() },
                actorRole = rs.getString("actor_role"),
                action = rs.getString("action"),
                targetType = rs.getString("target_type"),
                targetId = rs.getString("target_id"),
                metadata = objectMapper.readValue(rs.getString("meta_json"), mapType),
                prevHash = rs.getString("prev_hash")?.trim(),
                entryHash = rs.getString("entry_hash").trim(),
                createdAt = rs.getTimestamp("created_at").toInstant(),
            )
        }.list()
        var expectedPrev: String? = null
        for (row in edgeAudit) {
            assertThat(row.prevHash).isEqualTo(expectedPrev)
            val recomputed = AuditHashChain.computeHash(
                prevHash = row.prevHash,
                domainId = domain,
                actorUid = row.actorUid,
                actorRole = row.actorRole,
                action = row.action,
                targetType = row.targetType,
                targetId = row.targetId,
                createdAt = row.createdAt,
                metadata = row.metadata,
            )
            assertThat(row.entryHash).isEqualTo(recomputed)
            expectedPrev = row.entryHash
        }

        // Cookie-authenticated POST to support tickets requires matching X-CodeNavi-CSRF.
        mockMvc.perform(
            post("/codenavi/api/v1/support/tickets")
                .cookie(Cookie("codenavi_sid", learnerSid), Cookie("codenavi_csrf", "csrf-tok-1"))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"idempotencyKey":"csrf-1","category":"bug_report","summary":"Missing csrf"}"""),
        )
            .andExpect(status().isForbidden)
            .andExpect(jsonPath("$.error.code").value("CSRF_INVALID"))

        val ticketRes = mockMvc.perform(
            post("/codenavi/api/v1/support/tickets")
                .cookie(
                    Cookie("codenavi_sid", learnerSid),
                    Cookie("codenavi_csrf", authService.csrfTokenFor(learnerSid)),
                )
                .header("X-CodeNavi-CSRF", authService.csrfTokenFor(learnerSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"idempotencyKey":"csrf-1","category":"bug_report","summary":"Valid csrf"}"""),
        )
            .andExpect(status().isCreated)
            .andReturn()
        val ticketId = json(ticketRes).path("id").asText()

        // Invalid transition closed -> triaging returns 409 INVALID_TICKET_TRANSITION.
        mockMvc.perform(
            post("/codenavi/api/v1/support/tickets/$ticketId/status")
                .header("Authorization", bearer(staffSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"status":"closed","resolutionNote":"not reproducible"}"""),
        ).andExpect(status().isOk)

        mockMvc.perform(
            post("/codenavi/api/v1/support/tickets/$ticketId/status")
                .header("Authorization", bearer(staffSid))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"status":"triaging"}"""),
        )
            .andExpect(status().isConflict)
            .andExpect(jsonPath("$.error.code").value("INVALID_TICKET_TRANSITION"))
    }

    private data class AuditRow(
        val actorUid: Long?,
        val actorRole: String,
        val action: String,
        val targetType: String,
        val targetId: String?,
        val metadata: Map<String, Any?>,
        val prevHash: String?,
        val entryHash: String,
        val createdAt: Instant,
    )
}
