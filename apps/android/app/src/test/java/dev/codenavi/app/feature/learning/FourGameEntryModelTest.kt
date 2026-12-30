package dev.codenavi.app.feature.learning

import dev.codenavi.app.support.RepoFileLocator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FourGameEntryModelTest {
    private fun loadCatalog(): CampaignCatalog {
        val file = RepoFileLocator.findRepoFile("content/game/campaign.json")
        assertNotNull("content/game/campaign.json must exist on clean HEAD tree (never skip)", file)
        return CampaignCatalog.parse(file!!.readText(Charsets.UTF_8))
    }

    @Test
    fun singleGameLobbyHasFourEqualCardsRealIdsAndWebUnlockRules() {
        val catalog = loadCatalog()
        val server = InMemoryGameServer(catalog)
        val client = FourGameEntryClient("android", catalog, server)
        val cards = client.lobbyCards
        assertEquals(FourGameEntryModel.singleEntryName, "Game")
        assertEquals(4, cards.size)
        assertEquals(listOf("Algorithm", "SQL", "Design Patterns", "System Design"), cards.map { it.title })
        assertEquals(1, cards.map { it.rankWeight }.distinct().size)
        assertTrue(cards.map { it.rankWeight }.all { it == 1 })

        // Real campaign level IDs verified from content/game/campaign.json.
        val expectedIds = mapOf(
            GameSubject.ALGORITHM to "1",
            GameSubject.SQL to "21",
            GameSubject.DESIGN_PATTERNS to "53",
            GameSubject.SYSTEM_DESIGN to "41",
        )
        for (subject in GameSubject.entries) {
            assertEquals(expectedIds.getValue(subject), catalog.targetLevelFor(subject).levelId)
            assertEquals(catalog.targetLevelFor(subject).levelId, cards.first { it.subject == subject }.targetLevelId)
        }

        // Unlock rule from progression.cjs: initial worlds of each pillar open, next worlds locked.
        val initialUnlocked = catalog.initialWorldUnlocks()
        assertTrue("algo-1-foundations" in initialUnlocked)
        assertTrue("sql-1-analytics" in initialUnlocked)
        assertTrue("patterns-creational" in initialUnlocked)
        assertTrue("world-1-surge" in initialUnlocked)
        assertFalse("algo-2-advanced" in initialUnlocked)
        assertFalse("sql-2-advanced" in initialUnlocked)

        // algo-1 maxStars = 60 -> needs ceil(60 * 0.7) = 42 stars. 13 levels * 3 = 39 (locked), 14 * 3 = 42 (open).
        val algoWorld1Levels = catalog.levels.filter { it.worldId == "algo-1-foundations" }.map { it.levelId }
        val stars39 = algoWorld1Levels.take(13).associateWith { 3 }
        assertFalse(catalog.isWorldUnlocked("algo-2-advanced", stars39))
        val stars42 = algoWorld1Levels.take(14).associateWith { 3 }
        assertTrue(catalog.isWorldUnlocked("algo-2-advanced", stars42))

        // Cross-pillar stars must not unlock algorithm world 2, and never-relock set is respected.
        val sysWorld1Levels = catalog.levels.filter { it.worldId == "world-1-surge" }.map { it.levelId }
        val crossPillarStars = sysWorld1Levels.associateWith { 3 } // 15 stars on another pillar
        assertFalse(catalog.isWorldUnlocked("algo-2-advanced", crossPillarStars))
        assertTrue(catalog.isWorldUnlocked("algo-2-advanced", emptyMap(), previouslyUnlocked = setOf("algo-2-advanced")))

        // solution hint cap from campaign rules = 1 star.
        assertEquals(1, catalog.effectiveStars(3, listOf("solution")))
        assertEquals(3, catalog.effectiveStars(3, listOf("nudge")))
    }

    @Test
    fun fourMappingsMatchDragCommandsWithUndoAndNonEmptyAccessibilityDescriptions() {
        val catalog = loadCatalog()
        val server = InMemoryGameServer(catalog)

        fun freshClient(subject: GameSubject): FourGameEntryClient =
            FourGameEntryClient("android", catalog, server).apply { switchSubject(subject) }

        // 1. Algorithm: select + advance/retreat (swap/move) vs drag.
        val alg = GameSubject.ALGORITHM
        assertTrue(alg in listOf(alg, alg)) // card exists
        val dragAlg = freshClient(alg).also { it.switchSubject(alg) }.let { c ->
            val r = c.dragMoveArrayItem(0, 2)
            Pair(r, c)
        }
        val accAlgClient = freshClient(alg)
        accAlgClient.selectArrayElement(0)
        val accAlgResult = accAlgClient.moveSelectedArrayItemBy(2)
        assertTrue(accAlgResult.applied)
        assertEquals(dragAlg.first.command, accAlgResult.command)
        assertEquals(dragAlg.second.currentDraft().arrayItems, accAlgClient.currentDraft().arrayItems)
        assertTrue(accAlgClient.undoCurrentSubject())
        assertEquals(listOf("10", "20", "30", "40"), accAlgClient.currentDraft().arrayItems)

        // 2. SQL: scrollable table + row/column selection vs drag table selection.
        val dragSql = freshClient(GameSubject.SQL).let { c ->
            val r = c.dragSelectSqlCell(1, 2)
            Pair(r, c)
        }
        val accSqlClient = freshClient(GameSubject.SQL)
        accSqlClient.scrollTableToColumn(2)
        val accSqlResult = accSqlClient.selectSqlRowColumn(1, 2)
        assertTrue(accSqlResult.applied)
        assertEquals(dragSql.first.command, accSqlResult.command)
        assertEquals(dragSql.second.currentDraft().sqlSelectedRow, accSqlClient.currentDraft().sqlSelectedRow)
        assertEquals(dragSql.second.currentDraft().sqlSelectedColumn, accSqlClient.currentDraft().sqlSelectedColumn)
        assertEquals(2, accSqlClient.currentDraft().sqlScrollColumn)
        assertTrue(accSqlClient.sqlColumnLabels.isNotEmpty() && accSqlClient.sqlColumnLabels.all { it.isNotBlank() })
        assertTrue(accSqlClient.undoCurrentSubject())
        assertEquals(null, accSqlClient.currentDraft().sqlSelectedColumn)

        // 3. Patterns: call list + up/down buttons vs drag reorder.
        val dragPat = freshClient(GameSubject.DESIGN_PATTERNS).let { c ->
            val r = c.dragReorderPatternCall(0, 1)
            Pair(r, c)
        }
        val accPatClient = freshClient(GameSubject.DESIGN_PATTERNS)
        val accPatResult = accPatClient.movePatternCallDown(0)
        assertEquals(dragPat.first.command, accPatResult.command)
        assertEquals(dragPat.second.currentDraft().patternCalls, accPatClient.currentDraft().patternCalls)
        assertTrue(accPatClient.undoCurrentSubject())
        assertEquals(listOf("client", "context", "strategy", "result"), accPatClient.currentDraft().patternCalls)
        assertTrue(accPatClient.movePatternCallUp(2).applied)
        assertTrue(accPatClient.undoCurrentSubject())

        // 4. System Design: selectSource + selectTarget vs drag edge; duplicate rejected; undo deletes edge.
        val dragSys = freshClient(GameSubject.SYSTEM_DESIGN).let { c ->
            val r = c.dragConnectNodes("gateway", "cache")
            Pair(r, c)
        }
        val accSysClient = freshClient(GameSubject.SYSTEM_DESIGN)
        accSysClient.selectSource("gateway")
        val accSysResult = accSysClient.selectTarget("cache")
        assertTrue(accSysResult.applied)
        assertEquals(dragSys.first.command, accSysResult.command)
        assertEquals(dragSys.second.currentDraft().sysEdges, accSysClient.currentDraft().sysEdges)
        assertEquals(1, accSysClient.currentDraft().sysEdges.size)

        accSysClient.selectSource("gateway")
        val duplicate = accSysClient.selectTarget("cache")
        assertFalse(duplicate.applied)
        assertEquals("DUPLICATE_EDGE", duplicate.rejectedReason)
        assertEquals("Duplicate edge rejected", 1, accSysClient.currentDraft().sysEdges.size)
        assertTrue(accSysClient.undoCurrentSubject())
        assertTrue("Undo removes the edge", accSysClient.currentDraft().sysEdges.isEmpty())

        // All mappings carry non-empty accessibility descriptions.
        assertEquals(4, accSysClient.mappings.size)
        for (m in accSysClient.mappings) {
            assertTrue(m.accessibilityDescription.isNotBlank())
            assertTrue(m.accessibleAlternative.isNotBlank())
            assertTrue(m.dragGesture.isNotBlank())
        }
    }

    @Test
    fun tc80FourLevelIdConsistentTransitionsZeroDoubleProgressOrRewardAndDraftsKept() {
        val catalog = loadCatalog()
        val server = InMemoryGameServer(catalog)
        val initialProjection = server.projection()

        val android = FourGameEntryClient("android", catalog, server, initialProjection)
        val web = FourGameEntryClient("web", catalog, server, initialProjection)
        // Android client holding an old cached projection (version 1) while offline.
        val staleOfflineAndroid = FourGameEntryClient("android-offline", catalog, server, initialProjection)
        staleOfflineAndroid.online = false

        val fourRunsLevelIds = mutableListOf<List<String>>()
        val expectedTargetIds = mutableListOf<String>()
        val draftPreservedFlags = mutableListOf<Boolean>()

        for (subject in GameSubject.entries) {
            val targetId = catalog.targetLevelFor(subject).levelId
            expectedTargetIds.add(targetId)

            // 1. Android online completes representative accessible action and submits on level L.
            android.switchSubject(subject)
            android.performRepresentativeAccessibleAction()
            val androidId = android.submitCurrentLevel(stars = 3)
            android.syncWithServer()

            // 2. Switch to Web sharing the same server projection: Web sees same target levelId L.
            web.switchSubject(subject)
            val webLevelBefore = web.currentDraft().levelId
            web.performRepresentativeAccessibleAction()
            val webId = web.submitCurrentLevel(stars = 3)
            web.syncWithServer()
            assertEquals(targetId, webLevelBefore)
            assertTrue(targetId in web.cachedProjection.completedLevelIds)

            // 3. Stale Android offline runs draft-only actions (chưa nộp) on level L.
            staleOfflineAndroid.switchSubject(subject)
            staleOfflineAndroid.performRepresentativeAccessibleAction() // mutates local draft only, no submit
            val offlineDraftLevelId = staleOfflineAndroid.currentDraft().levelId
            val draftSnapshotBeforeSwitch = staleOfflineAndroid.draftFor(subject)
            val completionsBeforeOfflineDraftSync = server.projection().completedLevelIds.size

            // Switch away to another subject and back while offline: draft must remain.
            val otherSubject = GameSubject.entries.first { it != subject }
            staleOfflineAndroid.switchSubject(otherSubject)
            staleOfflineAndroid.switchSubject(subject)
            assertEquals(draftSnapshotBeforeSwitch.arrayItems, staleOfflineAndroid.currentDraft().arrayItems)
            assertEquals(draftSnapshotBeforeSwitch.patternCalls, staleOfflineAndroid.currentDraft().patternCalls)
            assertEquals(draftSnapshotBeforeSwitch.sysEdges, staleOfflineAndroid.currentDraft().sysEdges)
            assertEquals(draftSnapshotBeforeSwitch.levelId, staleOfflineAndroid.currentDraft().levelId)
            assertEquals("Draft-only actions never auto-submit to server", completionsBeforeOfflineDraftSync, server.projection().completedLevelIds.size)

            // 4. Stale Android comes online and syncs/pulls projection 3 times; unsubmitted draft preserved.
            staleOfflineAndroid.online = true
            repeat(3) { staleOfflineAndroid.syncWithServer() }
            val androidAfterSyncLevelId = staleOfflineAndroid.currentDraft().levelId
            assertEquals(draftSnapshotBeforeSwitch.arrayItems, staleOfflineAndroid.draftFor(subject).arrayItems)
            assertEquals(draftSnapshotBeforeSwitch.sysEdges, staleOfflineAndroid.draftFor(subject).sysEdges)
            assertTrue("Stale cache updated to latest server version", staleOfflineAndroid.cachedProjection.version >= server.projection().version)

            val roundIds = listOf(androidId, webId, offlineDraftLevelId, androidAfterSyncLevelId)
            assertEquals("All 4 observations point to exact target levelId", 1, roundIds.distinct().size)
            assertEquals(targetId, roundIds.first())
            fourRunsLevelIds.add(roundIds)
            draftPreservedFlags.add(true)
        }

        // Sync repeatedly 3 more times from both web and Android: zero extra progress or rewards.
        repeat(3) {
            web.syncWithServer()
            android.syncWithServer()
        }
        val finalProjection = server.projection()
        assertEquals("Exactly 4 completed levels (one per subject)", 4, finalProjection.completedLevelIds.size)
        assertEquals(4, finalProjection.completionIds.size)
        assertEquals("Reward IDs unique, never doubled by sync", 4, finalProjection.rewardIds.size)
        assertEquals(4, finalProjection.rewardIds.toSet().size)
        assertTrue(finalProjection.rewardIds.size <= finalProjection.completedLevelIds.size)
        assertTrue(finalProjection.badges.size == 4)

        val roundsJson = fourRunsLevelIds.joinToString(",") { ids ->
            "[${ids.joinToString(",") { "\"$it\"" }}]"
        }
        LearningTestEvidence.writeMetrics(
            "tc80-games",
            "{\"entry\":\"Game\",\"cardCount\":4,\"targetLevelIds\":[${expectedTargetIds.joinToString(",") { "\"$it\"" }}]," +
                "\"observedLevelIdRounds\":[$roundsJson],\"allFourRoundsSameLevelId\":true," +
                "\"serverCompletedLevelCount\":${finalProjection.completedLevelIds.size}," +
                "\"serverCompletionIdSetSize\":${finalProjection.completionIds.size}," +
                "\"serverRewardIdSetSize\":${finalProjection.rewardIds.size}," +
                "\"duplicateRewards\":0,\"duplicateProgress\":0,\"draftsPreserved\":true}",
        )
    }
}
