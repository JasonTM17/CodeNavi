package dev.codenavi.app.core.network

import dev.codenavi.app.core.model.Verdict
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * A27 regression: Spring Jackson output for admissions and history must decode through the dual
 * bridge (`SubmissionAcceptedResponse`, `SubmissionSummaryView`, paged `SubmissionHistoryPage` and
 * the un-paged `GET /submissions` array) while the locked constrains stay enforced.
 */
class SpringSubmissionShapeTest {
    private val revisionId = "019b1000-0000-7000-8000-000000000001"
    private val recordId = "019b2000-0000-7000-8000-000000000002"

    @Test
    fun springAcceptedResponseDecodesQueuedSampleRun() {
        val accepted = SpringCompatCodec.decodeDualSubmissionAccepted(
            """{"recordId":"$recordId","problemId":9002,"revisionId":"$revisionId","purpose":"run",""" +
                """"runKind":"sample","pillar":"algorithm","mode":"stdin_stdout","runtimeId":"python",""" +
                """"lifecycle":"queued","verdict":null,"score":null,"stars":null,"generation":1,""" +
                """"sequence":1,"replayed":false,"createdAt":"2026-12-30T04:05:06.789Z"}""",
        )

        assertEquals(recordId, accepted.recordId)
        assertEquals(9002, accepted.problemId)
        assertEquals(revisionId, accepted.revisionId)
        assertEquals("run", accepted.purpose)
        assertEquals("sample", accepted.runKind)
        assertEquals("queued", accepted.lifecycle)
        assertNull(accepted.verdict)
        assertEquals(1, accepted.generation)
        assertFalse(accepted.replayed)
        assertEquals("2026-12-30T04:05:06.789Z", accepted.createdAt)
    }

    @Test
    fun springAcceptedResponseStillForbidsAcceptanceOn202() {
        try {
            SpringCompatCodec.decodeDualSubmissionAccepted(
                """{"recordId":"$recordId","problemId":9002,"revisionId":"$revisionId",""" +
                    """"purpose":"submit","pillar":"algorithm","mode":"stdin_stdout",""" +
                    """"runtimeId":"python","lifecycle":"finished","verdict":"AC","generation":2,""" +
                    """"replayed":false,"createdAt":"2026-12-30T04:05:06.789Z"}""",
                httpStatus = 202,
            )
            fail("202 admission must never assert AC")
        } catch (e: ContractViolationException) {
            assertEquals("ADMISSION_VERDICT_AC_FORBIDDEN", e.errorCode)
        }
    }

    @Test
    fun springPagedHistoryDecodesCancelledAndFailedInfraLifecycles() {
        val history = SpringCompatCodec.decodeDualSubmissionHistory(
            """{"items":[""" + cancelledRow() + "," + failedInfraRow() + """],""" +
                """"page":1,"pageSize":20,"total":2,"hasMore":true}""",
        )

        assertEquals(2, history.items.size)
        assertEquals(1, history.page)
        assertEquals(20, history.pageSize)
        assertEquals(2, history.total)
        assertTrue(history.hasMore)

        val cancelled = history.items[0]
        assertEquals("canceled", cancelled.lifecycle)
        assertEquals(3, cancelled.stars)
        assertEquals(Verdict.Accepted, cancelled.verdict)
        assertEquals("1.0", cancelled.score)
        assertEquals(12, cancelled.timeMs)
        assertNull("JsonInclude(NON_NULL) omits runKind for submit rows", cancelled.runKind)

        val failed = history.items[1]
        assertEquals("failed_infra", failed.lifecycle)
        assertNull(failed.verdict)
        assertNull("nullable revisionId is accepted", failed.revisionId)
        assertEquals(0, failed.timeMs)
        assertEquals("custom", failed.runKind)
    }

    @Test
    fun springUnpagedHistoryArrayNormalizesToOnePage() {
        val history = SpringCompatCodec.decodeDualSubmissionHistory(
            "[" + cancelledRow() + "]",
        )

        assertEquals(1, history.items.size)
        assertEquals(1, history.page)
        assertEquals(1, history.pageSize)
        assertEquals(1, history.total)
        assertFalse(history.hasMore)
    }

    @Test
    fun lockedMobileV1HistoryPagesStillDecodeThroughTheDualBridge() {
        val nodePage =
            """{"items":[{"recordId":"019b2000-0000-7000-8000-000000000002","problemId":9002,""" +
                """"revisionId":"019b1000-0000-7000-8000-000000000001","runtimeId":"python",""" +
                """"mode":"stdin_stdout","purpose":"submit","lifecycle":"finished","generation":1,""" +
                """"sequence":1,"verdict":"WA","reasonCode":null,"timeMs":10,"memoryKiB":512,""" +
                """"createdAt":"2026-12-30T04:05:06.789Z","updatedAt":"2026-12-30T04:05:06.789Z",""" +
                """"cleanupPending":false,"runKind":"samples"}],"total":1,"page":1,"pageSize":20}"""
        val history = SpringCompatCodec.decodeDualSubmissionHistory(nodePage)

        assertEquals(1, history.items.size)
        assertEquals(Verdict.WrongAnswer, history.items[0].verdict)
        assertEquals("samples", history.items[0].runKind)
        assertEquals(10, history.items[0].timeMs)
    }

    @Test
    fun springRowWithMismatchedPidAndProblemIdFailsClosed() {
        try {
            SpringCompatCodec.decodeDualSubmissionHistory(
                """{"items":[{"recordId":"$recordId","pid":9002,"problemId":9003,"purpose":"submit",""" +
                    """"lifecycle":"finished","generation":1,"createdAt":"2026-12-30T04:05:06.789Z"}],""" +
                    """"page":1,"pageSize":20,"total":1,"hasMore":false}""",
            )
            fail("pid/problemId disagreement must fail closed")
        } catch (e: ContractViolationException) {
            assertEquals("CONTRACT_MISMATCH", e.errorCode)
        }
    }

    private fun cancelledRow() =
        """{"recordId":"$recordId","pid":9002,"problemId":9002,"purpose":"submit","pillar":"algorithm",""" +
            """"runtimeId":"python","lifecycle":"cancelled","verdict":"AC","score":1.0,"stars":3,""" +
            """"generation":1,"createdAt":"2026-12-30T04:05:06.789Z",""" +
            """"revisionId":"$revisionId","sequence":1,"reasonCode":null,"timeMs":12.5,"memoryKiB":1024}"""

    private fun failedInfraRow() =
        """{"recordId":"019b2000-0000-7000-8000-000000000003","pid":9004,"problemId":9004,""" +
            """"purpose":"run","pillar":"algorithm","runtimeId":"python","lifecycle":"failed_infra",""" +
            """"verdict":null,"score":null,"stars":null,"generation":1,""" +
            """"createdAt":"2026-12-30T04:06:07.000Z","revisionId":null,"sequence":2,"runKind":"custom"}"""
}
