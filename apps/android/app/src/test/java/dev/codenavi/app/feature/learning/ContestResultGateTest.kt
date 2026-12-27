package dev.codenavi.app.feature.learning

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ContestResultGateTest {
    private val canary: String
        get() = LearningTestEvidence.loadEvidenceSpec().getValue("canaryHiddenScore").let {
            it.toString().trim('"')
        }

    private fun mockPayload(contestId: String, scoreStatus: String, canary: String): String = """
        {
          "contestId": "$contestId",
          "scoreStatus": "$scoreStatus",
          "publicEntries": [
            {"displayName": "alice", "solved": 2, "penaltyMinutes": 45, "privateNote": "$canary"},
            {"displayName": "bob", "solved": 1, "penaltyMinutes": 70}
          ],
          "internal": {
            "hiddenScoreDetail": "$canary",
            "hiddenBreakdown": ["$canary"],
            "internalRankBeforePublish": 1
          }
        }
    """.trimIndent()

    @Test
    fun provisionalOnlyFlipsToFinalizedOnExplicitServerFinalizedStatus() {
        val spec = LearningTestEvidence.loadEvidenceSpec()
        assertEquals("SECRET_HIDDEN_SCORE_9f3c2e", spec.getValue("canaryHiddenScore").toString().trim('"'))
        val clock = MutableTestClock(monotonicMs = 5_000L)
        val start = 1_700_000_000_000L
        val session = ContestSessionClock(
            contestId = "c-score",
            mode = ContestMode.CONTEST,
            startAtServerMs = start,
            freezeAtServerMs = start + 30 * 60_000L,
            closesAtServerMs = start + 60 * 60_000L,
            clock = clock,
            serverNowAtSyncMs = start + 5 * 60_000L,
            monotonicAtSyncMs = clock.elapsedMonotonicMs(),
        )
        val gate = ContestResultGate(session)
        val prov = gate.ingestServerPayload(mockPayload("c-score", "provisional", canary))
        assertEquals(ScoreFinality.PROVISIONAL, prov.scoreFinality)
        assertEquals("Điểm tạm", prov.scoreLabelVi)
        assertFalse(gate.cacheSnapshot().orEmpty().contains(canary))

        // Time passes / contest closes locally: provisional label must NOT silently become finalized.
        clock.monotonicMs += 60 * 60_000L
        val stillProv = gate.ingestServerPayload(mockPayload("c-score", "provisional", canary))
        assertEquals("Điểm tạm", stillProv.scoreLabelVi)
        assertEquals(ScoreFinality.PROVISIONAL, stillProv.scoreFinality)

        // Explicit server finalized status flips label once.
        val fin = gate.ingestServerPayload(mockPayload("c-score", "finalized", canary))
        assertEquals(ScoreFinality.FINALIZED, fin.scoreFinality)
        assertEquals("Điểm chốt", fin.scoreLabelVi)
    }

    @Test
    fun hiddenScoreCanaryNeverCachedOrNotifiedAndForbiddenWipesScoreboard() {
        val c = canary
        assertTrue(c.startsWith("SECRET_HIDDEN_SCORE_"))
        var canaryScans = 0
        var canaryHits = 0
        fun scan(label: String, text: String?) {
            canaryScans += 1
            if (text != null && text.contains(c)) canaryHits += 1
        }

        val clock = MutableTestClock(monotonicMs = 0L)
        val start = 1_700_100_000_000L
        val freezeAt = start + 20 * 60_000L
        val closeAt = start + 60 * 60_000L
        val session = ContestSessionClock("c-canary", ContestMode.CONTEST, start, freezeAt, closeAt, clock, start, clock.elapsedMonotonicMs())
        val gate = ContestResultGate(session)

        // 1. OPEN: public cache allowed, but only whitelisted public fields -> zero canary.
        val openState = gate.ingestServerPayload(mockPayload("c-canary", "provisional", c))
        assertEquals(2, openState.entries.size)
        assertNotNull(gate.cacheSnapshot())
        scan("open-cache", gate.cacheSnapshot())
        scan("open-state", gate.publicStateDump())
        for (n in gate.emittedNotifications) scan("open-notif", n)
        assertEquals(0, canaryHits)

        // 2. FREEZE: public board frozen, zero-cache for frozen board, push notifications disabled.
        clock.monotonicMs = (freezeAt - start) + 5_000L
        val notificationsBeforeFreeze = gate.emittedNotifications.size
        val freezeState = gate.ingestServerPayload(mockPayload("c-canary", "provisional", c))
        assertEquals("freeze", freezeState.phaseWire)
        assertTrue(freezeState.publicScoreboardFrozen)
        assertNotNull(freezeState.frozenNoticeVi)
        assertNull("Zero-cache policy on frozen scoreboard", gate.cachedPublicBoard)
        assertNull(gate.cacheSnapshot())
        assertEquals("No push notifications emitted during freeze", notificationsBeforeFreeze, gate.emittedNotifications.size)
        scan("freeze-cache", gate.cacheSnapshot())
        scan("freeze-state", gate.publicStateDump())
        scan("freeze-notice", freezeState.frozenNoticeVi)
        for (n in gate.emittedNotifications) scan("freeze-notif", n)

        // 3. CLOSED: contest closed, board unfrozen per repo rule, still 0 canary anywhere.
        clock.monotonicMs = (closeAt - start) + 30_000L
        val closedState = gate.ingestServerPayload(mockPayload("c-canary", "provisional", c))
        assertEquals("closed", closedState.phaseWire)
        assertFalse(closedState.publicScoreboardFrozen)
        scan("closed-cache", gate.cacheSnapshot())
        scan("closed-state", gate.publicStateDump())
        for (n in gate.emittedNotifications) scan("closed-notif", n)
        assertEquals(0, canaryHits)

        // 4. HTTP 403 after previously having a cached board -> cache null, UI forbidden, old data gone.
        val clock2 = MutableTestClock(monotonicMs = 0L)
        val session2 = ContestSessionClock("c-403", ContestMode.CONTEST, start, freezeAt, closeAt, clock2, start, 0L)
        val gate2 = ContestResultGate(session2)
        gate2.ingestServerPayload(mockPayload("c-403", "finalized", c))
        assertNotNull(gate2.cachedPublicBoard)
        assertEquals(2, gate2.cachedPublicBoard!!.entries.size)

        val forbidden = gate2.onScoreboardForbidden()
        assertTrue(forbidden.isForbidden)
        assertFalse(forbidden.hasPermission)
        assertTrue(forbidden.entries.isEmpty())
        assertNull(gate2.cachedPublicBoard)
        assertNull(gate2.cacheSnapshot())
        scan("forbidden-cache", gate2.cacheSnapshot())
        scan("forbidden-state", gate2.publicStateDump())
        assertFalse("Old scoreboard participant data must not linger in public state", gate2.publicStateDump().contains("alice"))
        assertFalse("Old scoreboard participant data must not linger in cache", gate2.cacheSnapshot().orEmpty().contains("alice"))
        for (n in gate2.emittedNotifications) scan("forbidden-notif", n)

        assertEquals(0, canaryHits)
        LearningTestEvidence.writeMetrics(
            "tc81-canary",
            "{\"canary\":\"$c\",\"canaryScans\":$canaryScans,\"canaryHitsInCacheNotificationsOrPublicState\":$canaryHits," +
                "\"frozenBoardCacheIsNull\":true,\"freezePushNotificationsSuppressed\":true," +
                "\"cacheNullAfterForbidden\":${gate2.cacheSnapshot() == null},\"forbiddenUiHasNoOldRows\":${forbidden.entries.isEmpty()}}",
        )
    }
}
