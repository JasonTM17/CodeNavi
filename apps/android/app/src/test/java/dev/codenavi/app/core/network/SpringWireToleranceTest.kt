package dev.codenavi.app.core.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * A27 regression: the strict mobile-v1 decoders stay strict, but they must also accept the
 * documented Jackson output of the Spring server (nullable tenant-wide consent, nullable game
 * level labels and `runKind: "sample"`). Payloads below are copied from the Spring DTO shapes
 * (`TutorConsentResponse`, `GameLevelDto`, `SubmissionSummaryView`) as Jackson serializes them.
 */
class SpringWireToleranceTest {
    @Test
    fun springTutorConsentAcceptsTenantWideProblemIdZero() {
        val consent = TutorAndLearningWireCodec.decodeTutorConsent(
            """{"domainId":"default","problemId":0,"consentState":"granted","granted":true,""" +
                """"policyVersion":"tutor-context-v1","updatedAt":null,"erasureInProgress":false,""" +
                """"hasDraftQuestion":false,"hasCodeSelectionOptIn":false}""",
        )

        assertEquals(0, consent.problemId)
        assertEquals("granted", consent.consentState)
        assertTrue(consent.granted)
        assertEquals(null, consent.updatedAt)
    }

    @Test
    fun springTutorConsentAcceptsOmittedUpdatedAtFromJsonIncludeNonNull() {
        val consent = TutorAndLearningWireCodec.decodeTutorConsent(
            """{"domainId":"default","problemId":9002,"consentState":"denied","granted":false,""" +
                """"policyVersion":"tutor-context-v1","erasureInProgress":false,""" +
                """"hasDraftQuestion":true,"hasCodeSelectionOptIn":false}""",
        )

        assertEquals(9002, consent.problemId)
        assertEquals(null, consent.updatedAt)
        assertFalse(consent.granted)
    }

    @Test
    fun springGameMapAcceptsNullableLevelTitleAndDifficulty() {
        val map = WireCodec.decodeGameMap(
            """{"rank":"bronze","totalStars":0,"position":{"worldId":"w1","chapterId":"c1","levelIndex":0},""" +
                """"worlds":[],"levels":[{"levelId":"41","worldId":"w1","chapterId":"c1","isBoss":false,""" +
                """"pillar":"algorithm","title":null,"difficulty":null,"topics":[],"hintTiers":[],""" +
                """"engineStars":0,"worldUnlocked":true,"stars":0}]}""",
        )

        assertEquals(1, map.levels.size)
        assertEquals("41", map.levels[0].levelId)
        assertEquals(null, map.levels[0].title)
        assertEquals(null, map.levels[0].difficulty)
    }

    @Test
    fun springRunKindSampleIsAcceptedByTheStrictRecordDecoder() {
        val record = WireCodec.decodeSubmissionRecord(nodeShapedRecord(runKind = "\"sample\""))

        assertEquals("sample", record.runKind)
        assertEquals("python", record.runtimeId)
    }

    @Test
    fun strictRecordDecoderStillRejectsUnknownRunKindValues() {
        try {
            WireCodec.decodeSubmissionRecord(nodeShapedRecord(runKind = "\"guess\""))
            fail("Expected UNKNOWN_ENUM_VALUE for runKind=guess")
        } catch (e: ContractViolationException) {
            assertEquals("UNKNOWN_ENUM_VALUE", e.errorCode)
            assertEquals("runKind", e.field)
        }
    }

    @Test
    fun strictRecordDecoderStillRejectsSpringSummaryShapeBecauseTheLockedContractRequiresMore() {
        // Characterises the A27 bug: a real `SubmissionSummaryView` is not the locked mobile-v1
        // `SubmissionRecord`, so the strict decoder must fail; the dual Spring bridge is what
        // handles it (see SpringSubmissionShapeTest).
        try {
            WireCodec.decodeSubmissionRecord(springSummaryViewJson())
            fail("Strict mobile-v1 decoder must not silently accept the Spring projection")
        } catch (e: ContractViolationException) {
            assertEquals("MISSING_REQUIRED_FIELD", e.errorCode)
        }
    }

    internal fun springSummaryViewJson(
        recordId: String = "019b2000-0000-7000-8000-000000000001",
        lifecycle: String = "finished",
        runKindSuffix: String = "",
        problemId: Int = 9002,
    ) = """{"recordId":"$recordId","pid":$problemId,"problemId":$problemId,"purpose":"submit",""" +
        """"pillar":"algorithm","runtimeId":"python","lifecycle":"$lifecycle","verdict":"AC",""" +
        """"score":1.0,"stars":3,"generation":1,"createdAt":"2026-12-30T04:05:06.789Z",""" +
        """"revisionId":"019b1000-0000-7000-8000-000000000001","sequence":1$runKindSuffix,"reasonCode":null,""" +
        """"timeMs":12.5,"memoryKiB":1024}"""

    private fun nodeShapedRecord(runKind: String) =
        """{"recordId":"019b2000-0000-7000-8000-000000000001","problemId":9002,""" +
            """"revisionId":"019b1000-0000-7000-8000-000000000001","runtimeId":"python",""" +
            """"mode":"stdin_stdout","purpose":"run","lifecycle":"finished","generation":1,""" +
            """"sequence":1,"verdict":"AC","reasonCode":null,"timeMs":10,"memoryKiB":512,""" +
            """"createdAt":"2026-12-30T04:05:06.789Z","updatedAt":"2026-12-30T04:05:06.789Z",""" +
            """"cleanupPending":false,"runKind":$runKind}"""
}
