package dev.codenavi.app.feature.learning

import dev.codenavi.app.support.RepoFileLocator
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ContestSessionClockTest {
    @Test
    fun wallClockShiftsPlusMinusOneHourAnd24HoursDoNotAffectServerEstimateOrGate() {
        val clock = MutableTestClock(wallMs = 1_700_000_000_000L, monotonicMs = 50_000L)
        val start = 1_700_000_000_000L
        val freezeAt = start + 20 * 60_000L
        val closeAt = start + 40 * 60_000L
        val session = ContestSessionClock(
            contestId = "contest-clock-shift",
            mode = ContestMode.CONTEST,
            startAtServerMs = start,
            freezeAtServerMs = freezeAt,
            closesAtServerMs = closeAt,
            clock = clock,
            serverNowAtSyncMs = start + 5 * 60_000L,
            monotonicAtSyncMs = clock.elapsedMonotonicMs(),
        )

        clock.monotonicMs += 10_000L // real elapsed time advances 10 seconds
        val expectedEstimate = start + 5 * 60_000L + 10_000L
        assertEquals(expectedEstimate, session.serverNowEstimate(clock.elapsedMonotonicMs()))

        val offsets = listOf(0L, 3_600_000L, -3_600_000L, 86_400_000L, -86_400_000L)
        val estimates = mutableListOf<Long>()
        val remainings = mutableListOf<Long>()
        for (offset in offsets) {
            clock.wallMs = 1_700_000_000_000L + offset
            estimates.add(session.serverNowEstimate(clock.elapsedMonotonicMs()))
            remainings.add(session.remainingMs(clock.elapsedMonotonicMs()))
            assertTrue("Submit gate unchanged by wall clock offset $offset", session.canSubmitByClientTime())
        }
        assertEquals(1, estimates.distinct().size)
        assertEquals(1, remainings.distinct().size)

        // Even after crossing close by monotonic time, shifting device wall clock BACK 1h cannot reopen submit.
        clock.monotonicMs = 50_000L + (closeAt - start - 5 * 60_000L) + 1L
        clock.wallMs = 1_700_000_000_000L - 3_600_000L // wall clock -1h
        assertEquals(0L, session.remainingMs())
        assertEquals("closed", session.phaseWire())
        assertFalse(session.canSubmitByClientTime())

        LearningTestEvidence.writeMetrics(
            "tc81-wallclock",
            "{\"offsetsTestedMs\":[${offsets.joinToString(",")}],\"distinctServerNowEstimates\":${estimates.distinct().size}," +
                "\"estimateUnchanged\":true,\"closedEvenWhenWallClockMinus1h\":true,\"canSubmitAfterClose\":false}",
        )
    }

    @Test
    fun backgroundAcrossCloseResumeNeverAutoExtendsAndRequiresServerResync() {
        val clock = MutableTestClock(wallMs = 1_000_000L, monotonicMs = 1_000L)
        val start = 1_000_000L
        val closeAt = start + 60 * 60_000L
        val session = ContestSessionClock(
            contestId = "contest-bg",
            mode = ContestMode.CONTEST,
            startAtServerMs = start,
            freezeAtServerMs = null,
            closesAtServerMs = closeAt,
            clock = clock,
            serverNowAtSyncMs = start,
            monotonicAtSyncMs = clock.elapsedMonotonicMs(),
        )
        assertTrue(session.canSubmitByClientTime())

        // Background for close + 30 minutes in monotonic time; wall clock moved arbitrarily too.
        clock.monotonicMs += (60 * 60_000L) + (30 * 60_000L)
        clock.wallMs -= 10 * 60_000L
        val resume = session.onResume()
        assertEquals("closed", resume.phase)
        assertEquals(0L, resume.remainingMs)
        assertFalse(resume.canSubmitByClientTime)
        assertTrue(resume.requiresServerResync)
        assertTrue(session.countdown().expired)
        assertEquals("Đã kết thúc", session.countdown().textVi)

        // Resync from server returning serverNow > closesAt still yields closed (no extension).
        session.resync(serverNowFromServerMs = closeAt + 60_000L, monotonicNowMs = clock.elapsedMonotonicMs())
        assertEquals(0L, session.remainingMs())
        assertFalse(session.canSubmitByClientTime())
        assertEquals("closed", session.phaseWire())

        // Resume within window also requires resync before client allows submit.
        session.resync(serverNowFromServerMs = closeAt - 5_000L, monotonicNowMs = clock.elapsedMonotonicMs())
        assertEquals(5_000L, session.remainingMs())
        assertTrue(session.canSubmitByClientTime())
        val resumeOpen = session.onResume()
        assertTrue(resumeOpen.requiresServerResync)
        assertFalse(resumeOpen.canSubmitByClientTime)
        session.resync(serverNowFromServerMs = closeAt - 4_000L, monotonicNowMs = clock.elapsedMonotonicMs())
        assertEquals(4_000L, session.remainingMs())
        assertTrue(session.canSubmitByClientTime())

        // Network switch right at expiry: reconnect requires server resync and never extends deadline.
        val netChange = session.onNetworkChanged(monotonicNowMs = clock.elapsedMonotonicMs())
        assertTrue(netChange.requiresServerResync)
        assertFalse(netChange.canSubmitByClientTime)
        session.resync(serverNowFromServerMs = closeAt + 10L, monotonicNowMs = clock.elapsedMonotonicMs())
        assertEquals(0L, session.remainingMs())
        assertEquals("closed", session.phaseWire())
        assertFalse(session.canSubmitByClientTime())
    }

    @Test
    fun modeHintLockLateSubmissionPolicyAndMilestoneWebComparison() {
        val clock = MutableTestClock()
        val start = 1_700_000_000_000L
        val freezeAt = start + 30 * 60_000L
        val closeAt = start + 60 * 60_000L
        val practice = ContestSessionClock("c-mode", ContestMode.PRACTICE, start, freezeAt, closeAt, clock, start + 60_000L, clock.elapsedMonotonicMs())
        val contest = ContestSessionClock("c-mode", ContestMode.CONTEST, start, freezeAt, closeAt, clock, start + 60_000L, clock.elapsedMonotonicMs())
        assertTrue(practice.hintAllowed(subjectRuleAllowsHint = true))
        assertFalse(practice.hintAllowed(subjectRuleAllowsHint = false))
        assertFalse("Hints locked in CONTEST mode", contest.hintAllowed(subjectRuleAllowsHint = true))

        // Submission timestamp after close -> late, acceptedLateSubmission = false.
        val lateSubmit = contest.evaluateSubmissionTiming(submittedAtServerMs = closeAt + 1_000L, responseArrivedAtServerMs = closeAt + 2_000L)
        assertFalse(lateSubmit.acceptedLateSubmission)
        assertTrue(lateSubmit.isLateByServerClock)
        // Response arrives after close -> acceptedLateSubmission = false.
        val lateResponse = contest.evaluateSubmissionTiming(submittedAtServerMs = closeAt - 2_000L, responseArrivedAtServerMs = closeAt + 500L)
        assertFalse(lateResponse.acceptedLateSubmission)
        assertTrue(lateResponse.isLateByServerClock)

        // Milestone table on one contestId matching web rules & labels.
        val table = contest.buildMilestoneComparisonTable()
        assertEquals(3, table.size)
        assertEquals(listOf("open", "freeze", "closed"), table.map { it.milestone })
        assertEquals(1, table.map { it.contestId }.distinct().size)
        assertTrue(table.all { it.contestId == contest.contestId })
        assertEquals(listOf("open", "freeze", "closed"), table.map { it.androidPhaseWire })
        assertEquals(listOf("running", "running", "ended"), table.map { it.webLifecycleState })
        assertEquals(listOf("Đang diễn ra", "Đang diễn ra", "Đã kết thúc"), table.map { it.webLabelVi })
        assertEquals(listOf(false, true, false), table.map { it.publicScoreboardFrozen })
        assertEquals(listOf(false, false, true), table.map { it.countdownExpired })
        assertEquals("Đã kết thúc", table.last().countdownTextVi)
        assertEquals(freezeAt, table[1].publicScoreboardCutoffAtMs)
        assertEquals(closeAt, table[0].publicScoreboardCutoffAtMs)

        // Verify cited web/domain source files exist on clean HEAD and carry the exact labels/rules.
        val webTimeFile = RepoFileLocator.findRepoFile("apps/web/src/features/contests/contest-time.mjs")
        assertNotNull(webTimeFile)
        val webTimeText = webTimeFile!!.readText(Charsets.UTF_8)
        assertTrue(webTimeText.contains("running: () => t('Đang diễn ra', 'Running')"))
        assertTrue(webTimeText.contains("ended: () => t('Đã kết thúc', 'Ended')"))

        val webViewFile = RepoFileLocator.findRepoFile("apps/web/src/features/contests/contest-view.mjs")
        assertNotNull(webViewFile)
        val webText = webViewFile!!.readText(Charsets.UTF_8)
        assertTrue(webText.contains("Bảng điểm công khai đang đóng tại"))

        val serverTimeFile = RepoFileLocator.findRepoFile("apps/web/src/domain/server-time.mjs")
        assertNotNull(serverTimeFile)
        assertTrue(serverTimeFile!!.readText(Charsets.UTF_8).contains("expired ? 'Đã kết thúc' :"))

        // OVL2-02: cross-stack golden vectors are the single source of truth for contest boundaries.
        val goldenVectorsFile = RepoFileLocator.findRepoFile("packages/contracts/domain/golden-vectors-v1.json")
        assertNotNull("packages/contracts/domain/golden-vectors-v1.json must exist on clean HEAD tree", goldenVectorsFile)
        val goldenVectors = Json.parseToJsonElement(goldenVectorsFile!!.readText(Charsets.UTF_8)).jsonObject
        val windowCases = goldenVectors.getValue("contest").jsonObject.getValue("windowCases").jsonArray
        assertEquals(
            listOf("before-start-upcoming", "exact-start-running", "during-freeze-hidden-verdicts", "exact-end-ended"),
            windowCases.map { it.jsonObject.getValue("id").jsonPrimitive.content },
        )
        // Android exposes milestone phases only (no separate "upcoming"): start gating stays server-authoritative (BR-11).
        val androidPhaseFor = mapOf("upcoming" to "open", "running" to "open", "frozen" to "freeze", "ended" to "closed")
        for (windowCase in windowCases) {
            val fields = windowCase.jsonObject
            val caseId = fields.getValue("id").jsonPrimitive.content
            val startAt = Instant.parse(fields.getValue("startAt").jsonPrimitive.content)
            val freezeBoundary = Instant.parse(fields.getValue("freezeAt").jsonPrimitive.content)
            val endAt = Instant.parse(fields.getValue("endAt").jsonPrimitive.content)
            val now = Instant.parse(fields.getValue("now").jsonPrimitive.content)
            val expectedState = fields.getValue("expectedState").jsonPrimitive.content
            val acceptsContestSubmit = fields.getValue("acceptsContestSubmit").jsonPrimitive.content.toBooleanStrict()
            val publicCutoffAt = Instant.parse(fields.getValue("publicCutoffAt").jsonPrimitive.content)

            assertTrue("golden vector $caseId must keep freezeAt <= endAt", !freezeBoundary.isAfter(endAt))
            val caseClock = MutableTestClock(wallMs = now.toEpochMilli(), monotonicMs = 5_000L)
            val caseSession = ContestSessionClock(
                contestId = "golden-$caseId",
                mode = ContestMode.CONTEST,
                startAtServerMs = startAt.toEpochMilli(),
                freezeAtServerMs = freezeBoundary.toEpochMilli(),
                closesAtServerMs = endAt.toEpochMilli(),
                clock = caseClock,
                serverNowAtSyncMs = now.toEpochMilli(),
                monotonicAtSyncMs = caseClock.elapsedMonotonicMs(),
            )
            assertEquals(
                "golden vector $caseId milestone phase",
                androidPhaseFor.getValue(expectedState),
                caseSession.phaseWire(),
            )
            assertEquals(
                "golden vector $caseId remaining time",
                maxOf(0L, endAt.toEpochMilli() - now.toEpochMilli()),
                caseSession.remainingMs(),
            )
            assertEquals(
                "golden vector $caseId submit acceptance (client hint; server decides start gating)",
                acceptsContestSubmit || expectedState == "upcoming",
                caseSession.canSubmitByClientTime(),
            )
            val expectedCutoff = if (!now.isBefore(endAt)) endAt else minOf(now, freezeBoundary)
            assertEquals("golden vector $caseId public projection cutoff", expectedCutoff, publicCutoffAt)
        }

        val spec = LearningTestEvidence.loadEvidenceSpec()
        val milestones = spec.getValue("contestMilestones").toString()
        assertTrue(milestones.contains("open") && milestones.contains("freeze") && milestones.contains("closed"))

        val rowsJson = table.joinToString(",") { r ->
            "{\"milestone\":\"${r.milestone}\",\"androidPhase\":\"${r.androidPhaseWire}\",\"webLifecycle\":\"${r.webLifecycleState}\",\"webLabelVi\":\"${r.webLabelVi}\",\"publicScoreboardFrozen\":${r.publicScoreboardFrozen},\"countdownExpired\":${r.countdownExpired},\"countdownTextVi\":\"${r.countdownTextVi}\"}"
        }
        LearningTestEvidence.writeMetrics(
            "tc81-milestones",
            "{\"contestId\":\"${contest.contestId}\",\"rows\":[$rowsJson],\"freezeRuleNote\":\"public scoreboard frozen on [freezeAt, endAt), full projection after endAt per packages/contracts/domain/golden-vectors-v1.json windowCases projectionCutoff\"}",
        )
    }
}
