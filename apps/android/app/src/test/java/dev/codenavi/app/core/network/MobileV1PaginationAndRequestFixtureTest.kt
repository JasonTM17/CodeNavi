package dev.codenavi.app.core.network

import dev.codenavi.app.testing.MobileV1Corpus
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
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

class MobileV1PaginationAndRequestFixtureTest {
    @Test
    fun all17ParseRevisionPageCasesMatchFrozenExpected() {
        val root = MobileV1Corpus.load("pagination-cases.json")
        val cases = root["parseRevisionPageCases"] as JsonArray
        assertEquals(17, cases.size)

        for (el in cases) {
            val c = el as JsonObject
            val id = MobileV1Corpus.str(c, "id")
            val domainId = MobileV1Corpus.str(c, "domainId")
            val problemId = MobileV1Corpus.int(c, "problemId")
            val options = c["options"] as JsonObject
            val expected = c["expected"] as JsonObject

            try {
                val q = WireCodec.parseRevisionPage(domainId, problemId, options)
                assertEquals("$id should be ok", true, (expected["ok"] as JsonPrimitive).content.toBoolean())
                assertEquals(200, MobileV1Corpus.int(expected, "status"))
                assertEquals(id, MobileV1Corpus.int(expected, "pageSize"), q.pageSize)
                val beforeExpected = expected["before"]
                if (beforeExpected == null || beforeExpected is JsonNull) {
                    assertNull("$id before must be null", q.before)
                } else {
                    val b = beforeExpected as JsonObject
                    assertNotNull(q.before)
                    assertEquals(MobileV1Corpus.str(b, "createdAtIso"), q.before!!.createdAtIso)
                    assertEquals(MobileV1Corpus.str(b, "revisionId"), q.before!!.revisionId)
                }
            } catch (e: ContractViolationException) {
                assertEquals("$id should reject", false, (expected["ok"] as JsonPrimitive).content.toBoolean())
                assertEquals(id, MobileV1Corpus.str(expected, "code"), e.errorCode)
            }
        }
    }

    @Test
    fun cursorTieBreakThreePageWalkMatchesExactCursorsAndOrder() {
        val scenario = MobileV1Corpus.load("pagination-cases.json")["cursorTieBreakScenario"] as JsonObject
        val domainId = MobileV1Corpus.str(scenario, "domainId")
        val problemId = MobileV1Corpus.int(scenario, "problemId")
        val pageSize = MobileV1Corpus.int(scenario, "pageSize")

        data class Rev(val revisionId: String, val createdAt: String)
        val rawRevisions = (scenario["inputRevisionsSorted"] as JsonArray).map {
            val o = it as JsonObject
            Rev(MobileV1Corpus.str(o, "revisionId"), MobileV1Corpus.str(o, "createdAt"))
        }
        // Explicit sort by (createdAt DESC, revisionId DESC), collation simple (codepoint/lexicographic).
        val sorted = rawRevisions.sortedWith(
            compareByDescending<Rev> { it.createdAt }.thenByDescending { it.revisionId },
        )
        assertEquals("Input fixture already sorted in tie order", rawRevisions, sorted)

        val expectedPages = scenario["expectedPages"] as JsonArray
        var cursor: String? = null
        var pageIndex = 0
        val concatenated = mutableListOf<String>()

        do {
            val opts = buildJsonObject {
                put("pageSize", pageSize)
                if (cursor != null) put("cursor", cursor!!)
            }
            val query = WireCodec.parseRevisionPage(domainId, problemId, opts)
            val before = query.before
            val remaining = sorted.filter { rev ->
                before == null || rev.createdAt < before.createdAtIso ||
                    (rev.createdAt == before.createdAtIso && rev.revisionId < before.revisionId)
            }
            val pageItems = remaining.take(query.pageSize)
            val hasMore = remaining.size > pageItems.size
            val nextCursor = if (hasMore) {
                val last = pageItems.last()
                WireCodec.revisionPageCursor(domainId, problemId, last.createdAt, last.revisionId)
            } else {
                null
            }

            assertTrue("Page index must stay within expected pages", pageIndex < expectedPages.size)
            val exp = expectedPages[pageIndex] as JsonObject
            val expectedIds = (exp["items"] as JsonArray).map { (it as JsonPrimitive).content }
            assertEquals("page $pageIndex items", expectedIds, pageItems.map { it.revisionId })
            assertEquals("page $pageIndex pageSize", MobileV1Corpus.int(exp, "pageSize"), query.pageSize)
            assertEquals("page $pageIndex hasMore", (exp["hasMore"] as JsonPrimitive).content.toBoolean(), hasMore)
            assertEquals("page $pageIndex exact nextCursor bytes", MobileV1Corpus.strOrNull(exp, "nextCursor"), nextCursor)

            // Decode synthesized CursorPage envelope through WireCodec to verify null/absent invariant.
            val pageEnvelope = buildJsonObject {
                put("items", JsonArray(pageItems.map { buildJsonObject { put("revisionId", it.revisionId) } }))
                put("pageSize", query.pageSize)
                put("hasMore", hasMore)
                put("nextCursor", nextCursor?.let { JsonPrimitive(it) } ?: JsonNull)
            }
            val decoded = WireCodec.decodeCursorPage(pageEnvelope.toString()) { (it as JsonObject)["revisionId"] as JsonPrimitive }
            assertEquals(hasMore, decoded.hasMore)
            assertEquals(nextCursor, decoded.nextCursor)

            concatenated.addAll(pageItems.map { it.revisionId })
            cursor = nextCursor
            pageIndex++
        } while (cursor != null)

        assertEquals(3, pageIndex)
        assertEquals(expectedPages.size, pageIndex)
        val expectedConcat = (scenario["expectedConcatenatedOrder"] as JsonArray).map { (it as JsonPrimitive).content }
        assertEquals(expectedConcat, concatenated)
        val tieIds = (scenario["expectedTieOrderIds"] as JsonArray).map { (it as JsonPrimitive).content }
        assertEquals(tieIds, concatenated.take(tieIds.size))
        assertEquals("Zero duplicate revisions across pages", concatenated.size, concatenated.toSet().size)
    }

    @Test
    fun cursorPageEnvelopeEnforcesRequiredNextCursorAndNullInvariant() {
        // Missing nextCursor key -> MISSING_REQUIRED_FIELD even when hasMore = false.
        try {
            WireCodec.decodeCursorPage("""{"items":[],"pageSize":20,"hasMore":false}""") { it }
            throw AssertionError("Missing nextCursor must reject")
        } catch (e: ContractViolationException) {
            assertEquals("MISSING_REQUIRED_FIELD", e.errorCode)
            assertEquals("nextCursor", e.field)
        }

        // hasMore=false with non-null nextCursor -> invariant violation.
        try {
            WireCodec.decodeCursorPage("""{"items":[],"pageSize":20,"hasMore":false,"nextCursor":"abc"}""") { it }
            throw AssertionError("hasMore=false with non-null cursor must reject")
        } catch (e: ContractViolationException) {
            assertEquals("INVALID_CURSOR_PAGE_INVARIANT", e.errorCode)
        }

        val valid = WireCodec.decodeCursorPage("""{"items":[],"pageSize":20,"hasMore":false,"nextCursor":null}""") { it }
        assertFalse(valid.hasMore)
        assertNull(valid.nextCursor)
    }

    @Test
    fun all15SubmissionRequestValidationCasesMatchFrozenExpected() {
        val root = MobileV1Corpus.load("request-validation-cases.json")
        val cases = root["cases"] as JsonArray
        assertEquals(15, cases.size)

        for (el in cases) {
            val c = el as JsonObject
            val id = MobileV1Corpus.str(c, "id")
            val input = c["input"] as JsonObject
            val expected = c["expected"] as JsonObject
            val expectedAccepted = (expected["accepted"] as JsonPrimitive).content.toBoolean()

            try {
                val dto = WireCodec.parseSubmissionRequest(input)
                assertTrue("$id unexpectedly accepted", expectedAccepted)
                assertEquals(202, MobileV1Corpus.int(expected, "httpStatusOnPost"))
                val body = WireCodec.submissionRequestToBody(dto)
                assertEquals(MobileV1Corpus.int(input, "problemId"), dto.problemId)
                val pidPrim = body["problemId"] as JsonPrimitive
                assertFalse("$id problemId must encode as bare JSON integer, never string", pidPrim.isString)
                assertTrue(body["runtimeId"]!!.let { (it as JsonPrimitive).content in WireCodec.knownRuntimeIds })
                assertEquals("$id parsed payload mismatch", expected["parsed"] as JsonObject, WireCodec.submissionRequestToParsed(dto))
            } catch (e: ContractViolationException) {
                assertFalse("$id unexpectedly rejected: ${e.errorCode} at ${e.field}", expectedAccepted)
                assertEquals(400, MobileV1Corpus.int(expected, "httpStatusOnPost"))
                assertEquals("$id code", MobileV1Corpus.str(expected, "code"), e.errorCode)
                assertEquals("$id field", MobileV1Corpus.strOrNull(expected, "field"), e.field)
            }
        }
    }

    @Test
    fun c17AndRustRequestBodiesRejectedAsUnknownRuntime() {
        for (rt in listOf("c", "rust")) {
            val body = buildJsonObject {
                put("problemId", 1)
                put("revisionId", "rev-1")
                put("runtimeId", rt)
                put("source", "print(1)")
                put("idempotencyKey", "idem-key-0001")
            }
            try {
                WireCodec.parseSubmissionRequest(body)
                throw AssertionError("runtime $rt must be rejected")
            } catch (e: ContractViolationException) {
                assertEquals("UNKNOWN_RUNTIME", e.errorCode)
                assertEquals("runtimeId", e.field)
            }
        }
    }
}
