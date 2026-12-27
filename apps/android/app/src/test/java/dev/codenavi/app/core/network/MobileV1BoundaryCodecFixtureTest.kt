package dev.codenavi.app.core.network

import dev.codenavi.app.testing.MobileV1Corpus
import dev.codenavi.app.testing.MobileV1Corpus.assertOutcomeMatches
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileV1BoundaryCodecFixtureTest {
    @Test
    fun all43BoundaryCodecCasesMatchFrozenExpectedAndTypedDto() {
        val cases = MobileV1Corpus.cases("boundary-codecs.json")
        assertEquals(43, cases.size)

        for (c in cases) {
            val id = MobileV1Corpus.str(c, "id")
            assertEquals(id, "BoundaryCodec", MobileV1Corpus.str(c, "schema"))
            val wireJson = MobileV1Corpus.str(c, "wireJson")
            val expected = c["expected"] as JsonObject

            var accepted = false
            var code: String? = null
            var field: String? = null
            var data: JsonObject? = null
            try {
                val dto = WireCodec.decodeBoundaryCodec(wireJson)
                accepted = true
                data = WireCodec.boundaryCodecToData(dto)
                // Cross-check typed fields on accepted payloads (no Stage-B materialization silent drop).
                check(dto.value.toBigInteger().toString() == dto.value) { "$id non-canonical int64 output" }
                check(dto.verdict == null || dto.verdict.wire in dev.codenavi.app.core.model.Verdict.WIRE_VALUES)
            } catch (e: ContractViolationException) {
                code = e.errorCode
                field = e.field
            }
            assertOutcomeMatches(id, expected, accepted, code, field, data)
        }
    }

    @Test
    fun all22StandaloneInt64VectorsMatchFrozenExpected() {
        val root = MobileV1Corpus.load("boundary-codecs.json")
        val int64 = root["int64Vectors"] as JsonObject
        val vectors = int64["vectors"] as kotlinx.serialization.json.JsonArray
        assertEquals(22, vectors.size)

        for (el in vectors) {
            val v = el as JsonObject
            val id = MobileV1Corpus.str(v, "id")
            val rawToken = MobileV1Corpus.str(v, "rawToken")
            val expected = v["expected"] as JsonObject

            var accepted = false
            var code: String? = null
            var decimal: String? = null
            try {
                decimal = WireCodec.decodeHttpInt64(rawToken)
                accepted = true
            } catch (e: ContractViolationException) {
                code = e.errorCode
            }
            assertEquals("$id accepted", (expected["accepted"].toString() == "true"), accepted)
            assertEquals("$id code", MobileV1Corpus.strOrNull(expected, "code"), code)
            assertEquals("$id bigintDecimal", MobileV1Corpus.strOrNull(expected, "bigintDecimal"), decimal)
        }
    }

    @Test
    fun utcAndVietnamOffsetInstantCasesProduceIdenticalDecodedData() {
        val cases = MobileV1Corpus.cases("boundary-codecs.json").associateBy { MobileV1Corpus.str(it, "id") }
        val utc = WireCodec.decodeBoundaryCodec(MobileV1Corpus.str(cases.getValue("bc-instant-utc-Z"), "wireJson"))
        val vn = WireCodec.decodeBoundaryCodec(MobileV1Corpus.str(cases.getValue("bc-instant-vn-plus07"), "wireJson"))
        assertEquals(1798390800000L, utc.createdAtEpochMs)
        assertEquals(WireCodec.boundaryCodecToData(utc), WireCodec.boundaryCodecToData(vn))
    }

    @Test
    fun negativeZeroPreservedAtBitLevelAndC17RuntimeRejectedFailClosed() {
        val negZero = WireCodec.decodeBoundaryCodec(
            """{"value":"9007199254740993","label":"ok","locale":"vi","createdAt":"2026-12-27T17:00:00.000Z","verdict":"SE","sampleValue":-0.0}""",
        )
        assertEquals("8000000000000000", negZero.sampleValueBitsHex)
        assertTrue(negZero.isNegativeZero)

        // C17 deferred: exact 7 runtimes only; 'c' and 'rust' both rejected UNKNOWN_ENUM_VALUE at runtimeId.
        assertEquals(7, WireCodec.knownRuntimeIds.size)
        assertTrue("rust" !in WireCodec.knownRuntimeIds && "c" !in WireCodec.knownRuntimeIds)
        for (bad in listOf("c", "c17", "rust", "go", "IE")) {
            try {
                WireCodec.decodeRuntimeIdFailClosed(bad)
                throw AssertionError("Expected $bad to fail closed")
            } catch (e: ContractViolationException) {
                assertEquals("UNKNOWN_ENUM_VALUE", e.errorCode)
                assertEquals("runtimeId", e.field)
            }
        }
    }
}
