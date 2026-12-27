package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.GameHintRequestDto
import dev.codenavi.app.core.model.GameRunRequestDto
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.SubmissionLifecycle
import dev.codenavi.app.core.model.Verdict
import dev.codenavi.app.testing.MobileV1Corpus
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileV1RouteSamplesAlignmentTest {
    private val samples: Map<String, JsonObject> by lazy {
        val root = MobileV1Corpus.load("route-samples.json")
        val arr = root["samples"] as JsonArray
        arr.associate { val o = it as JsonObject; MobileV1Corpus.str(o, "id") to o }
    }

    private fun body(id: String): JsonObject = samples.getValue(id)["body"] as JsonObject

    @Test
    fun liveCatalogSamplesDecodeAndMatchClampedPageFacts() {
        val (p1Items, p1Meta) = WireCodec.decodeCatalogPage(body("catalog.problems.page1").toString())
        assertTrue(p1Items.isNotEmpty())
        assertEquals(1, p1Meta.second)
        assertEquals(2, p1Meta.third) // catalog.problems.page1 sample was queried with pageSize=2 (total=99).
        assertEquals(p1Items.size, (body("catalog.problems.page1")["items"] as JsonArray).size)

        val (_, page20Meta) = WireCodec.decodeCatalogPage(body("catalog.problems.page20").toString())
        assertEquals(20, page20Meta.third)

        val (_, clampMeta) = WireCodec.decodeCatalogPage(body("catalog.problems.clampedPage200").toString())
        assertEquals(1, clampMeta.second)
        assertEquals(100, clampMeta.third)

        // Cross-check pagination-cases.json clamp facts against real route samples and CatalogPage bounds.
        val clampFacts = MobileV1Corpus.load("pagination-cases.json")["catalogPageNumberClampFacts"] as JsonArray
        val clampBody = body("catalog.problems.clampedPage200")
        for (f in clampFacts) {
            val o = f as JsonObject
            val fields = o["expectedBodyFields"] as? JsonObject
            if (fields != null) {
                assertEquals(200, MobileV1Corpus.int(o, "expectedHttpStatus"))
                assertEquals(MobileV1Corpus.int(fields, "page"), clampBody["page"]!!.let { (it as JsonPrimitive).content.toInt() })
                assertEquals(MobileV1Corpus.int(fields, "pageSize"), clampMeta.third)
            } else {
                // Query-clamp facts (?page=abc or omitted) assert server-side page=1, pageSize=20 defaults (never 400).
                assertEquals(1, MobileV1Corpus.int(o, "expectedPage"))
                assertEquals(20, MobileV1Corpus.int(o, "expectedPageSize"))
            }
        }

        val detail = WireCodec.decodeProblemDetail(body("catalog.problem.detail").toString(), domainId = "default")
        assertTrue("Statement must be mapped from wire detail, not dropped", detail.statement.isNotEmpty())
        assertTrue(detail.summary.problemId >= 1)
    }

    @Test
    fun live202AdmissionAndHistorySamplesNeverTreat202AsVerdictAc() {
        for (id in listOf("submissions.runs.202", "submissions.submit.202", "submissions.runs.replay202", "alias.runs.202")) {
            val s = samples.getValue(id)
            assertEquals(202, MobileV1Corpus.int(s, "status"))
            val rec = WireCodec.decodeSubmissionAccepted(body(id).toString(), httpStatus = 202)
            assertEquals(SubmissionLifecycle.Queued, rec.lifecycle)
            assertNull("202 admission must have verdict null", rec.verdict)
            assertNotNull(WireCodec.parseSubmissionRequest(s["requestBody"] as JsonObject))

            // Mutating verdict to "AC" on 202 admission must reject fail-closed.
            val mutated = buildJsonObject {
                body(id).forEach { (k, v) -> if (k != "verdict") put(k, v) }
                put("verdict", "AC")
            }
            try {
                WireCodec.decodeSubmissionAccepted(mutated, httpStatus = 202)
                throw AssertionError("verdict AC on 202 admission must be rejected")
            } catch (e: ContractViolationException) {
                assertEquals("ADMISSION_VERDICT_AC_FORBIDDEN", e.errorCode)
                assertEquals("verdict", e.field)
            }
        }

        // Stored record lifecycle 'canceled' is a real domain value; 'failed' is NOT lifecycle (display-degraded).
        val detail = WireCodec.decodeSubmissionRecord(body("submissions.detail.200").toString())
        assertEquals("run", body("submissions.runs.202")["purpose"]?.let { (it as JsonPrimitive).content })
        val canceled = WireCodec.decodeSubmissionRecord(body("submissions.cancel.200").toString())
        assertEquals(SubmissionLifecycle.Canceled, canceled.lifecycle)

        val failedLifecycle = buildJsonObject {
            body("submissions.cancel.200").forEach { (k, v) -> if (k != "lifecycle") put(k, v) }
            put("lifecycle", "failed")
        }
        assertEquals(SubmissionLifecycle.Unknown, WireCodec.decodeSubmissionRecord(failedLifecycle).lifecycle)
        assertEquals("failed", WireCodec.decodeSubmissionRecord(failedLifecycle).lifecycleRaw)

        val history = WireCodec.decodeHistoryPage(body("submissions.history.200").toString())
        assertTrue(history.items.isNotEmpty())
        assertEquals(20, history.pageSize)
        assertEquals(1, history.page)
        for (item in history.items) {
            assertTrue(item.verdict == null || item.verdict.wire in Verdict.WIRE_VALUES)
            assertTrue(item.lifecycle != SubmissionLifecycle.Unknown)
        }
        assertTrue(detail.recordId.isNotEmpty())
    }

    @Test
    fun recordIdDualPatternAcceptsBothLegacy24HexAndUuidForPkCutover() {
        val base = body("submissions.detail.200")
        val uuidRecord = buildJsonObject {
            base.forEach { (k, v) -> if (k != "recordId") put(k, v) }
            put("recordId", "019b1000-0000-7000-8000-000000000001")
        }
        assertEquals("019b1000-0000-7000-8000-000000000001", WireCodec.decodeSubmissionRecord(uuidRecord).recordId)
        assertTrue(WireCodec.decodeSubmissionRecord(base.toString()).recordId.matches(Regex("^[a-f0-9]{24}$")))
    }

    @Test
    fun gameLevelIdStringOnMapAndHintResponseVsIntegerOnHintAndRunRequest() {
        val map = WireCodec.decodeGameMap(body("game.map.200").toString())
        assertTrue(map.levels.isNotEmpty())
        val firstLevel = map.levels.first()
        assertEquals("41", firstLevel.levelId)
        val requestLevelId: Int = firstLevel.toRequestLevelId()
        assertEquals(41, requestLevelId)

        // Hint request built from converted integer encodes bare JSON integer levelId.
        val hintBody = WireCodec.gameHintRequestBody(GameHintRequestDto(levelId = requestLevelId, tier = "nudge"))
        val levelPrim = hintBody["levelId"] as JsonPrimitive
        assertFalse("Hint request levelId must be JSON integer, not string", levelPrim.isString)
        assertEquals(41, levelPrim.content.toInt())
        assertEquals(requestLevelId, WireCodec.parseGameHintRequest(hintBody).levelId)

        // Sending map string "41" verbatim to hint request rejects INVALID_PROBLEM_ID — matching live 400 sample.
        val stringLevelFromMapSample = samples.getValue("game.hints.stringLevelFromMap")
        assertEquals(400, MobileV1Corpus.int(stringLevelFromMapSample, "status"))
        val serverError = WireCodec.decodeErrorEnvelope(body("game.hints.stringLevelFromMap").toString())
        assertEquals("INVALID_PROBLEM_ID", serverError.code)

        val verbatimStringBody = buildJsonObject {
            put("levelId", "41")
            put("tier", "nudge")
        }
        try {
            WireCodec.parseGameHintRequest(verbatimStringBody)
            throw AssertionError("Verbatim string levelId must be rejected")
        } catch (e: ContractViolationException) {
            assertEquals(serverError.code, e.errorCode)
            assertEquals("levelId", e.field)
        }

        // Hint response echoes levelId back as string "41" per lock.
        val hintResp = WireCodec.decodeGameHintResponse(body("game.hints.intLevel").toString())
        assertEquals("41", hintResp.levelId)

        // Game run request DTO also requires integer levelId; /game/runs 202 GameRunAccepted has verdict null + quota.
        val runBody = WireCodec.gameRunRequestBody(
            GameRunRequestDto(
                levelId = requestLevelId,
                revisionId = "rev-game-41",
                runtimeId = "sysdesign_sim",
                topology = """{"nodes":[]}""",
                idempotencyKey = "game-run-key-0001",
            ),
        )
        assertEquals(requestLevelId, WireCodec.parseGameRunRequest(runBody).levelId)
        val gameAccepted = WireCodec.decodeGameRunAccepted(body("game.runs.probe").toString())
        assertNull(gameAccepted.verdict)
        assertEquals(ProblemMode.SystemDesign, gameAccepted.mode)
        assertEquals("submit", gameAccepted.purpose)
        assertNotNull(gameAccepted.quota)
        assertEquals(1, gameAccepted.quota!!.runsUsed)
        assertEquals(100, gameAccepted.quota!!.limit)
    }

    @Test
    fun p3IdempotencyContractCasesEnvelopesDefaultsAndClientRetryPolicy() {
        val root = MobileV1Corpus.load("p3-idempotency-cases.json")
        assertEquals("pending", MobileV1Corpus.str(root, "ownerSignOff"))
        val activeDefault = root["activeDefaultUntilSigned"] as JsonObject
        assertEquals(0, MobileV1Corpus.int(activeDefault, "retentionDays"))
        assertEquals(false, MobileV1Corpus.str(activeDefault, "mongoTtlEnabled").toBoolean())

        val cases = root["cases"] as JsonArray
        assertEquals(8, cases.size)
        for (el in cases) {
            val c = el as JsonObject
            val id = MobileV1Corpus.str(c, "id")
            val stage = MobileV1Corpus.str(c, "contractStage")
            val expected = c["expected"] as JsonObject
            val httpStatus = MobileV1Corpus.int(expected, "httpStatus")

            // Every request carrying a body on current-live stage passes strict SubmissionRequest parsing.
            val req = c["request"] as? JsonObject
            val reqBody = req?.get("body") as? JsonObject
            if (reqBody != null && !reqBody.containsKey("receiptToken")) {
                val parsed = WireCodec.parseSubmissionRequest(reqBody)
                assertTrue(parsed.runtimeId in WireCodec.knownRuntimeIds)
            }

            if (httpStatus == 202 && expected.containsKey("bodyVerdict")) {
                assertTrue("$id 202 bodyVerdict must be null (never AC)", expected["bodyVerdict"].toString() == "null")
            }
            val code = MobileV1Corpus.strOrNull(expected, "code")
            val bodyObj = expected["body"] as? JsonObject
            if (bodyObj != null && code != null) {
                val env = WireCodec.decodeErrorEnvelope(bodyObj.toString())
                assertEquals(id, code, env.code)
                if (env.hasRetryable) assertEquals(false, env.retryable)
                if (expected.containsKey("retryable")) {
                    assertEquals(id, false, (expected["retryable"] as JsonPrimitive).content.toBoolean())
                }
                assertFalse("P3/expiry/conflict codes must not be client blind-retryable: $code",
                    dev.codenavi.app.core.model.ErrorMapper.isClientRetryable(env.code, "POST", "idem-key-0001"))
                if (expected.containsKey("recoveryAction")) {
                    assertEquals(MobileV1Corpus.str(expected, "recoveryAction"), env.recoveryAction)
                }
            }
            // Conditional P3 cases are explicitly not live on Node today — never simulate them as live-verified.
            if (stage == "conditional-P3-pending-owner-signoff") {
                assertEquals(id, false, (c["currentlyLiveOnNode"] as JsonPrimitive).content.toBoolean())
            }
        }

        // Policy §3.5 client retry table cross-check.
        val err = dev.codenavi.app.core.model.ErrorMapper
        assertTrue(err.isClientRetryable("RATE_LIMITED", "GET"))
        assertTrue(err.isClientRetryable("QUEUE_OVERLOADED", "POST", "idem-123456"))
        assertFalse(err.isClientRetryable("RATE_LIMITED", "POST", "short"))
        assertFalse(err.isClientRetryable("USER_QUEUE_QUOTA_EXCEEDED", "GET"))
        assertFalse(err.isClientRetryable("IDEMPOTENCY_KEY_EXPIRED", "POST", "idem-123456"))
    }

    @Test
    fun allErrorSamplesInRouteCorpusDecodeWithRequiredRequestId() {
        var errorCount = 0
        for ((id, sample) in samples) {
            val status = MobileV1Corpus.int(sample, "status")
            if (status >= 400) {
                val env = WireCodec.decodeErrorEnvelope(body(id).toString())
                assertTrue("$id requestId must be present and non-blank", env.requestId.isNotBlank())
                errorCount++
            }
        }
        assertTrue("Expected rich real error sample coverage", errorCount >= 15)
    }
}
