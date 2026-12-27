package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.Verdict
import dev.codenavi.app.testing.MobileV1Corpus
import dev.codenavi.app.testing.MobileV1Corpus.assertOutcomeMatches
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileV1ProblemSummaryAndSessionFixtureTest {
    @Test
    fun all24ProblemSummaryAndTc09CasesMatchFrozenExpected() {
        val cases = MobileV1Corpus.cases("problem-summary-cases.json")
        assertEquals(24, cases.size)

        for (c in cases) {
            val id = MobileV1Corpus.str(c, "id")
            assertEquals(id, "ProblemSummary", MobileV1Corpus.str(c, "schema"))
            val wireJson = MobileV1Corpus.str(c, "wireJson")
            val expected = c["expected"] as JsonObject

            var accepted = false
            var code: String? = null
            var field: String? = null
            var data: JsonObject? = null
            try {
                val summary = WireCodec.decodeProblemSummary(wireJson)
                accepted = true
                data = WireCodec.problemSummaryToData(summary)
                // Typed DTO cross-checks
                check(summary.modeRaw.isNotEmpty())
            } catch (e: ContractViolationException) {
                code = e.errorCode
                field = e.field
            }
            assertOutcomeMatches(id, expected, accepted, code, field, data)
        }
    }

    @Test
    fun tc09RequiredRenameRejectedOptionalRenameAcceptedAndRuntimeValidatedOnly() {
        val base = WireCodec.decodeProblemSummary(
            """{"problemId":41,"title":"Map item","mode":"system_design","difficulty":"hard","revisionId":"rev-a","bestStars":2,"bookmarked":true}""",
        )
        assertEquals("hard", base.difficulty)

        // TC-09 required rename mode -> executionMode: even with valid executionMode, required `mode` is absent.
        try {
            WireCodec.decodeProblemSummary(
                """{"problemId":41,"title":"Map item","executionMode":"system_design","difficulty":"hard","revisionId":"rev-a","bestStars":2,"bookmarked":true}""",
            )
            throw AssertionError("TC-09 required rename must reject")
        } catch (e: ContractViolationException) {
            assertEquals("MISSING_REQUIRED_FIELD", e.errorCode)
            assertEquals("mode", e.field)
        }

        // RuntimeId fail-closed on 'c' (C17 deferred) with exact code from fixture.
        try {
            WireCodec.decodeProblemSummary(
                """{"problemId":1,"title":"T","mode":"stdin_stdout","difficulty":"medium","revisionId":"r1","bestStars":null,"bookmarked":false,"runtimeId":"c"}""",
            )
            throw AssertionError("runtimeId 'c' must be rejected fail-closed")
        } catch (e: ContractViolationException) {
            assertEquals("UNKNOWN_ENUM_VALUE", e.errorCode)
            assertEquals("runtimeId", e.field)
        }

        // runtimeId valid is validated-only and omitted from output data.
        val withRt = WireCodec.decodeProblemSummary(
            """{"problemId":1,"title":"T","mode":"stdin_stdout","difficulty":"medium","revisionId":"r1","bestStars":null,"bookmarked":false,"runtimeId":"cpp"}""",
        )
        assertFalse(WireCodec.problemSummaryToData(withRt).containsKey("runtimeId"))
    }

    @Test
    fun all15SessionPayloadAndErrorEnvelopeCasesMatchFrozenExpected() {
        val cases = MobileV1Corpus.cases("session-error-cases.json")
        assertEquals(15, cases.size)

        for (c in cases) {
            val id = MobileV1Corpus.str(c, "id")
            val schema = MobileV1Corpus.str(c, "schema")
            val wireJson = MobileV1Corpus.str(c, "wireJson")
            val expected = c["expected"] as JsonObject

            var accepted = false
            var code: String? = null
            var field: String? = null
            var data: JsonObject? = null
            try {
                when (schema) {
                    "SessionPayload" -> {
                        val s = WireCodec.decodeSession(wireJson)
                        accepted = true
                        data = WireCodec.sessionPayloadToData(s)
                        assertEquals(s.user == null, data?.let { it["user"] is JsonNull })
                    }
                    "ErrorEnvelope" -> {
                        val env = WireCodec.decodeErrorEnvelope(wireJson)
                        accepted = true
                        data = env.toContractData()
                        assertTrue(env.requestId.isNotBlank())
                    }
                    else -> throw AssertionError("Unexpected schema $schema")
                }
            } catch (e: ContractViolationException) {
                code = e.errorCode
                field = e.field
            }
            assertOutcomeMatches(id, expected, accepted, code, field, data)
        }
    }

    @Test
    fun closedVerdictSetIsExactEightPlusNullAndNoIeOrRte() {
        assertEquals(setOf("AC", "WA", "CE", "RE", "TLE", "MLE", "OLE", "SE"), Verdict.WIRE_VALUES)
        assertEquals(8, Verdict.entries.size)
        assertNull(Verdict.fromWire("IE"))
        assertNull(Verdict.fromWire("RTE"))
        assertNull(Verdict.fromWire("PENDING"))

        for (wire in Verdict.WIRE_VALUES) {
            val dto = WireCodec.decodeBoundaryCodec(
                """{"value":"1","label":"L","locale":"en","createdAt":"2026-12-27T17:00:00Z","verdict":"$wire","sampleValue":0.0}""",
            )
            assertEquals(wire, dto.verdict?.wire)
        }
        for (bad in listOf("\"IE\"", "\"RTE\"", "\"XP\"", "1")) {
            try {
                WireCodec.decodeBoundaryCodec(
                    """{"value":"1","label":"L","locale":"en","createdAt":"2026-12-27T17:00:00Z","verdict":$bad,"sampleValue":0.0}""",
                )
                throw AssertionError("Expected verdict $bad to be rejected")
            } catch (e: ContractViolationException) {
                assertTrue(e.errorCode == "UNKNOWN_ENUM_VALUE" || e.errorCode == "INVALID_FIELD_TYPE")
            }
        }
    }
}
