package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.testing.TestPaths
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class CatalogDtoCompatibilityTest {
    private val json = Json { ignoreUnknownKeys = true }

    private fun fixtureFile(name: String): File = File(
        File(TestPaths.repoRoot, "packages/contracts/fixtures/compat"),
        name,
    )

    private fun expectReject(field: String, expectedCode: String, block: () -> Unit) {
        try {
            block()
            fail("Expected $expectedCode at $field but succeeded")
        } catch (e: ContractViolationException) {
            assertEquals(expectedCode, e.errorCode)
            assertEquals(field, e.field)
        }
    }

    @Test
    fun tc22AllFourOfficialFixtureCasesMatchClientNextContract() {
        val root = json.parseToJsonElement(fixtureFile("tc22-cases.json").readText()) as JsonObject
        val cases = root["cases"] as JsonArray
        assertEquals(4, cases.size)

        for (caseEl in cases) {
            val c = caseEl as JsonObject
            val caseId = (c["caseId"] as JsonPrimitive).content
            val request = c["request"] as JsonObject
            val wireBody = c["wireBody"] as JsonObject
            val expectedNext = (c["expected"] as JsonObject)["client-next"] as JsonObject

            // Verify canonical path or alias resolution per request before decoding canonical schema.
            val expectedPath = if (request.containsKey("canonicalTemplate")) {
                val aliasTemplate = (request["aliasTemplate"] as JsonPrimitive).content
                val canonicalTemplate = (request["canonicalTemplate"] as JsonPrimitive).content
                assertEquals("/codenavi/api/v1/problems/{pid}", aliasTemplate)
                canonicalTemplate.replace("{problemId}", "1")
            } else {
                (request["path"] as JsonPrimitive).content
            }
            val expectedResolvedPathEl = expectedNext["resolvedCanonicalPath"]
            val expectedResolvedPath = if (expectedResolvedPathEl == null || expectedResolvedPathEl is kotlinx.serialization.json.JsonNull) {
                expectedPath
            } else {
                (expectedResolvedPathEl as JsonPrimitive).content
            }
            assertEquals(expectedResolvedPath, expectedPath)

            val expectedOutcome = (expectedNext["outcome"] as JsonPrimitive).content
            val errorCodeEl = expectedNext["errorCode"]
            val expectedErrorCode = if (errorCodeEl == null || errorCodeEl is kotlinx.serialization.json.JsonNull) {
                null
            } else {
                (errorCodeEl as JsonPrimitive).content
            }

            if (expectedOutcome == "accept") {
                assertNull(expectedErrorCode)
            }

            try {
                val summary = WireCodec.decodeProblemSummary(wireBody)
                assertEquals("$caseId expected reject", "accept", expectedOutcome)
                val expectedData = expectedNext["data"] as JsonObject
                assertEquals(expectedData["problemId"]?.let { (it as JsonPrimitive).int }, summary.problemId)
                assertEquals(expectedData["title"]?.let { (it as JsonPrimitive).content }, summary.title)
                assertEquals(expectedData["mode"]?.let { (it as JsonPrimitive).content }, summary.mode.wire)
                assertEquals(expectedData["difficulty"]?.let { (it as JsonPrimitive).content }, summary.difficulty)
                assertEquals(expectedData["revisionId"]?.let { (it as JsonPrimitive).content }, summary.revisionId)
                val expectedStars = expectedData["bestStars"]
                assertEquals(expectedStars !is kotlinx.serialization.json.JsonNull && expectedStars != null, summary.bestStars != null)
                assertEquals(expectedData["bookmarked"]?.let { (it as JsonPrimitive).boolean }, summary.bookmarked)
                expectedData["modeRaw"]?.let { assertEquals((it as JsonPrimitive).content, summary.modeRaw) }
                expectedData["enumDegraded"]?.let {
                    assertEquals((it as JsonPrimitive).boolean, summary.enumDegraded)
                }
                // Additive unknown field `estimatedMinutes` must not exist on the typed model.
                assertTrue(summary.javaClass.declaredFields.none { it.name == "estimatedMinutes" })
            } catch (e: ContractViolationException) {
                assertEquals("$caseId unexpected rejection", "reject", expectedOutcome)
                assertEquals(expectedErrorCode, e.errorCode)
                if (expectedNext["field"] != null) {
                    assertEquals((expectedNext["field"] as JsonPrimitive).content, e.field)
                }
            }
        }
    }

    @Test
    fun unknownDisplayModeDegradesToUnknownWithoutCrashingParser() {
        val summary = WireCodec.decodeProblemSummary(
            """
            {"problemId":7,"title":"Bài mới","mode":"distributed_batch","difficulty":"medium",
             "revisionId":"rev-7","bestStars":null,"bookmarked":true}
            """.trimIndent(),
        )
        assertEquals(ProblemMode.Unknown, summary.mode)
        assertEquals("unknown", summary.mode.wire)
        assertEquals("distributed_batch", summary.modeRaw)
        assertTrue(summary.enumDegraded)
        assertNull(summary.bestStars)

        // Wrong JSON type for mode is NEVER enum-degraded: rejected INVALID_FIELD_TYPE.
        expectReject("mode", "INVALID_FIELD_TYPE") {
            WireCodec.decodeProblemSummary(
                """{"problemId":7,"title":"t","mode":42,"difficulty":"easy","revisionId":"r","bestStars":null,"bookmarked":false}""",
            )
        }
    }

    @Test
    fun bestStarsRequiredNullableNullVersusAbsent() {
        val nullCase = WireCodec.decodeProblemSummary(
            """{"problemId":1,"title":"T","mode":"function","difficulty":"easy","revisionId":"r","bestStars":null,"bookmarked":false}""",
        )
        assertNull(nullCase.bestStars)

        expectReject("bestStars", "MISSING_REQUIRED_FIELD") {
            WireCodec.decodeProblemSummary(
                """{"problemId":1,"title":"T","mode":"function","difficulty":"easy","revisionId":"r","bookmarked":false}""",
            )
        }
    }

    @Test
    fun reviewNoteOptionalNonNullableAbsentVersusExplicitNull() {
        val absent = WireCodec.decodeProblemSummary(
            """{"problemId":1,"title":"T","mode":"function","difficulty":"easy","revisionId":"r","bestStars":1,"bookmarked":false}""",
        )
        assertFalse(absent.hasReviewNote)
        assertNull(absent.reviewNote)

        val present = WireCodec.decodeProblemSummary(
            """{"problemId":1,"title":"T","mode":"function","difficulty":"easy","revisionId":"r","bestStars":1,"bookmarked":false,"reviewNote":"Đã xem lại đề"}""",
        )
        assertTrue(present.hasReviewNote)
        assertEquals("Đã xem lại đề", present.reviewNote)

        expectReject("reviewNote", "INVALID_FIELD_TYPE") {
            WireCodec.decodeProblemSummary(
                """{"problemId":1,"title":"T","mode":"function","difficulty":"easy","revisionId":"r","bestStars":1,"bookmarked":false,"reviewNote":null}""",
            )
        }
    }

    @Test
    fun sessionUserRequiredNullableNullVersusAbsent() {
        // Locked SessionPayload requires domainId, csrfToken, user, permissions; user.id is JSON integer >= 1.
        val guest = WireCodec.decodeSession(
            """{"domainId":"default","csrfToken":"csrf-token-123","permissions":{"author":false,"publish":false,"rejudge":false},"user":null}""",
        )
        assertNull(guest.user)
        assertEquals("default", guest.domainId)

        val signedIn = WireCodec.decodeSession(
            """{"domainId":"school","csrfToken":"csrf-token-456","permissions":{"author":true,"publish":false,"rejudge":false},"user":{"id":7,"name":"An"},"role":"student","extra":"ok"}""",
        )
        assertEquals(7, signedIn.user?.id)
        assertEquals("An", signedIn.user?.name)
        assertEquals("school", signedIn.domainId)
        assertEquals("student", signedIn.role)

        expectReject("user", "MISSING_REQUIRED_FIELD") {
            WireCodec.decodeSession(
                """{"domainId":"default","csrfToken":"csrf-token-123","permissions":{"author":false,"publish":false,"rejudge":false}}""",
            )
        }
        expectReject("csrfToken", "MISSING_REQUIRED_FIELD") {
            WireCodec.decodeSession(
                """{"domainId":"default","user":null,"permissions":{"author":false,"publish":false,"rejudge":false}}""",
            )
        }
        expectReject("id", "INVALID_FIELD_TYPE") {
            WireCodec.decodeSession(
                """{"domainId":"default","csrfToken":"csrf-token-123","permissions":{"author":false,"publish":false,"rejudge":false},"user":{"id":"u-1","name":"An"}}""",
            )
        }
    }

    @Test
    fun malformedRequiredFieldTypeAndRenameMutationsRejected() {
        expectReject("problemId", "INVALID_FIELD_TYPE") {
            WireCodec.decodeProblemSummary(
                """{"problemId":"1","title":"t","mode":"stdin_stdout","difficulty":"easy","revisionId":"r","bestStars":null,"bookmarked":false}""",
            )
        }
        expectReject("problemId", "MISSING_REQUIRED_FIELD") {
            WireCodec.decodeProblemSummary(
                """{"id":1,"title":"t","mode":"stdin_stdout","difficulty":"easy","revisionId":"r","bestStars":null,"bookmarked":false}""",
            )
        }
        expectReject("title", "MISSING_REQUIRED_FIELD") {
            WireCodec.decodeProblemSummary(
                """{"problemId":1,"mode":"stdin_stdout","difficulty":"easy","revisionId":"r","bestStars":null,"bookmarked":false}""",
            )
        }
    }

    @Test
    fun securityEnumFailClosedAndErrorEnvelopeSamplesFromFixture() {
        expectReject("runtimeId", "UNKNOWN_ENUM_VALUE") {
            WireCodec.decodeRuntimeIdFailClosed("rust-unapproved")
        }
        expectReject("runtimeId", "UNKNOWN_ENUM_VALUE") {
            WireCodec.decodeRuntimeIdFailClosed("c")
        }
        expectReject("runtimeId", "UNKNOWN_ENUM_VALUE") {
            WireCodec.decodeRuntimeIdFailClosed("rust")
        }
        assertEquals("cpp", WireCodec.decodeRuntimeIdFailClosed("cpp"))

        val root = json.parseToJsonElement(fixtureFile("wire-codecs.json").readText()) as JsonObject
        val samples = (root["errorEnvelope"] as JsonObject)["samples"] as JsonArray
        for (s in samples) {
            val sample = s as JsonObject
            val body = (sample["body"] as JsonObject).toString()
            val expected = sample["expect"] as JsonObject
            if ((expected["ok"] as JsonPrimitive).content == "true") {
                val env = WireCodec.decodeErrorEnvelope(body)
                assertEquals((expected["code"] as JsonPrimitive).content, env.code)
            } else {
                // Phase 09 ErrorEnvelope OpenAPI schema maps legacy INVALID_ERROR_ENVELOPE pattern
                // failures to INVALID_FIELD_TYPE at the exact property (code/requestId).
                val expectedErrorCode = (expected["errorCode"] as JsonPrimitive).content
                val schemaCode = if (expectedErrorCode == "INVALID_ERROR_ENVELOPE") "INVALID_FIELD_TYPE" else expectedErrorCode
                expectRejectAny(expectedErrorCode, schemaCode) {
                    WireCodec.decodeErrorEnvelope(body)
                }
            }
        }
    }

    private fun expectRejectAny(legacyCode: String, expectedSchemaCode: String, block: () -> Unit) {
        try {
            block()
            fail("Expected $expectedSchemaCode ($legacyCode) but succeeded")
        } catch (e: ContractViolationException) {
            assertEquals(expectedSchemaCode, e.errorCode)
        }
    }
}
