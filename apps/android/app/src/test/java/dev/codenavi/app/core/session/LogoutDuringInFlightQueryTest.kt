package dev.codenavi.app.core.session

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import dev.codenavi.app.core.database.CatalogCacheEntity
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.database.DraftEntity
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.testing.FakeApiClient
import dev.codenavi.app.core.testing.FakeHttpGate
import dev.codenavi.app.data.catalog.CatalogRepository
import dev.codenavi.app.data.catalog.CatalogState
import java.util.Collections
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

class RecordingWorkCanceller : WorkCanceller {
    val tags = Collections.synchronizedList(mutableListOf<String>())
    override fun cancelAllWorkByTag(tag: String) {
        tags.add(tag)
    }
}

class RecordingCacheCleaner : CacheCleaner {
    val clearedAccounts = Collections.synchronizedList(mutableListOf<String>())
    override fun clearForAccount(accountId: String) {
        clearedAccounts.add(accountId)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class LogoutDuringInFlightQueryTest {
    @get:Rule
    val timeout: Timeout = Timeout.seconds(60)

    private lateinit var db: CodeNaviDatabase
    private lateinit var api: FakeApiClient
    private lateinit var tokenStore: InMemoryTokenStore
    private lateinit var workCanceller: RecordingWorkCanceller
    private lateinit var cacheCleaner: RecordingCacheCleaner
    private lateinit var sessionManager: SessionManager
    private lateinit var repoScope: CoroutineScope

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Before
    fun setUp() {
        Dispatchers.setMain(Dispatchers.Unconfined)
        val context = ApplicationProvider.getApplicationContext<Application>()
        db = Room.inMemoryDatabaseBuilder(context, CodeNaviDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        api = FakeApiClient()
        tokenStore = InMemoryTokenStore()
        workCanceller = RecordingWorkCanceller()
        cacheCleaner = RecordingCacheCleaner()
        repoScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        sessionManager = SessionManager(
            apiClient = api,
            tokenStore = tokenStore,
            workCanceller = workCanceller,
            cacheCleaner = cacheCleaner,
            onAccountDataCleared = { oldAccountId ->
                db.catalogDao().deleteByAccount(oldAccountId)
            },
        )
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @After
    fun tearDown() {
        repoScope.cancel()
        db.close()
        Dispatchers.resetMain()
    }

    private fun summary(id: Int, title: String, revisionId: String) = ProblemSummary(
        problemId = id,
        title = title,
        mode = ProblemMode.StdinStdout,
        modeRaw = "stdin_stdout",
        enumDegraded = false,
        difficulty = "medium",
        difficultyRaw = "medium",
        revisionId = revisionId,
        bestStars = null,
        bookmarked = false,
    )

    @Test
    fun tc11LogoutDuringInFlightQueryThenLoginBLeaksZeroRowsOfA() = runBlocking {
        val aItems = listOf(
            summary(101, "A-PRIVATE-SECRET-101", "rev-a-1"),
            summary(102, "A-PRIVATE-SECRET-102", "rev-a-2"),
        )
        val bItems = listOf(summary(202, "B-PUBLIC-202", "rev-b-1"))

        // A's draft and B's draft exist on the shared device before switching.
        db.draftDao().upsertDraft(
            DraftEntity("account-A", 101, "rev-a-1", "code draft cua A", 8, "rev-a-1", 1L),
        )
        db.draftDao().upsertDraft(
            DraftEntity("account-B", 202, "rev-b-1", "code draft cua B", 4, "rev-b-1", 1L),
        )

        val gateA = FakeHttpGate<List<ProblemSummary>>()
        api.ignoreCatalogCancellation = true // Simulate an HTTP layer that ignores cancellation and returns A late.
        api.catalogGateAccountId = "account-A" // Do not let the initial guest fetch consume A's gate.
        api.catalogGate = gateA
        api.catalogByAccount["account-B"] = bItems

        val repo = CatalogRepository(db, api, sessionManager, repoScope)
        val observedStates = Collections.synchronizedList(mutableListOf<CatalogState>())
        val collectJob = repoScope.launch(start = CoroutineStart.UNDISPATCHED) {
            repo.state.collect { observedStates.add(it) }
        }

        sessionManager.login("account-A", tokens = TokenBundle("tok-A-1", "rt-A-1"))
        val genA = sessionManager.currentGeneration

        // Deterministically wait until A's slow HTTP query is suspended on the gate
        // and Room's async observeCatalog("account-A") has emitted the initial A state.
        withTimeout(10_000) { gateA.entered.await() }
        withTimeout(10_000) { repo.state.first { it.accountKey == "account-A" } }
        assertEquals("account-A", api.catalogAccountIds.last())
        val statesBeforeSwitchIndex = observedStates.size

        // TC-11 step 1: logout while query is in flight.
        sessionManager.logout()
        assertFalse("A session scope must be cancelled on logout", sessionManager.isSessionScopeActive(genA))
        assertFalse("Cancelled generation must be pruned from scopesByGeneration map", sessionManager.sessionScopesActive.value.containsKey(genA))
        assertTrue("TokenStore must clear A tokens", tokenStore.clearedAccounts.contains("account-A"))
        assertNull(tokenStore.getTokens("account-A"))
        assertTrue("WorkManager old accountId tag must be cancelled", workCanceller.tags.contains("account-A"))
        assertFalse("Work tags must never contain PII (emails)", workCanceller.tags.any { '@' in it })
        assertTrue("CacheCleaner must clear old account cache", cacheCleaner.clearedAccounts.contains("account-A"))
        assertNull(sessionManager.currentSession)

        // TC-11 step 2: login account B.
        sessionManager.login("account-B", tokens = TokenBundle("tok-B-1", "rt-B-1"))
        assertTrue(sessionManager.currentGeneration > genA)

        // Wait until B's fetch has persisted B's row to Room.
        val bRoomRows = withTimeout(10_000) {
            db.catalogDao().observeCatalog("account-B").first { rows ->
                rows.size == 1 && rows[0].problemId == 202
            }
        }
        assertEquals("B-PUBLIC-202", bRoomRows[0].title)
        val afterBSettledIndex = observedStates.size

        // A's non-cancellable HTTP response arrives NOW (late, after logout + login B).
        gateA.complete(aItems)
        withTimeout(10_000) { repo.staleDropEvents.first { it >= 1 } }

        // Room assertions: 0 rows of A in B's account query, no stale re-insert under A or guest keys.
        val bRowsNow = db.catalogDao().getCatalogOnce("account-B")
        assertEquals(listOf(202), bRowsNow.map { it.problemId })
        assertTrue(bRowsNow.none { it.title.contains("A-PRIVATE") })
        assertTrue("A cache was cleaned and stale late response never re-inserted", db.catalogDao().getCatalogOnce("account-A").isEmpty())
        assertTrue(db.catalogDao().getCatalogOnce(CatalogCacheEntity.GUEST_CATALOG_ACCOUNT_KEY).none { it.title.contains("A-PRIVATE") })

        // StateFlow assertions: after switch, no emission contains A's items or A's account scope.
        val afterSwitchStates = synchronized(observedStates) { observedStates.drop(statesBeforeSwitchIndex) }
        assertTrue(afterSwitchStates.none { st ->
            st.accountKey == "account-A" || st.toString().contains("A-PRIVATE")
        })
        assertTrue(afterBSettledIndex >= statesBeforeSwitchIndex)
        val finalState = repo.state.value
        assertEquals("account-B", finalState.accountKey)
        assertFalse(finalState.toString().contains("A-PRIVATE"))
        if (finalState is CatalogState.Content) {
            assertTrue(finalState.items.all { it.problemId == 202 })
        }

        // Draft DAO scoping assertions.
        assertNull("B's accountId query must never return A's draft", db.draftDao().getDraft("account-B", 101, "rev-a-1"))
        assertEquals("code draft cua A", db.draftDao().getDraft("account-A", 101, "rev-a-1")?.sourceText)
        assertEquals("code draft cua B", db.draftDao().getDraft("account-B", 202, "rev-b-1")?.sourceText)

        collectJob.cancel()
    }

    @Test
    fun directAccountSwitchWithoutExplicitLogoutAlsoCancelsOldScopeAndWorkTag() = runBlocking {
        api.catalogByAccount["account-A"] = listOf(summary(11, "A-ONLY-11", "rev-11"))
        api.catalogByAccount["account-B"] = listOf(summary(22, "B-ONLY-22", "rev-22"))

        val repo = CatalogRepository(db, api, sessionManager, repoScope)
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        val genA = sessionManager.currentGeneration
        // Allow A's fetch to write A's Room cache first.
        withTimeout(10_000) { db.catalogDao().observeCatalog("account-A").first { it.isNotEmpty() } }
        sessionManager.login("account-B", tokens = TokenBundle("tok-B", "rt-B"))
        val genB = sessionManager.currentGeneration

        assertTrue(genB > genA)
        assertFalse(sessionManager.isSessionScopeActive(genA))
        assertTrue(workCanceller.tags.contains("account-A"))
        assertTrue(tokenStore.clearedAccounts.contains("account-A"))

        val bRoom = withTimeout(10_000) {
            db.catalogDao().observeCatalog("account-B").first { rows -> rows.any { it.problemId == 22 } }
        }
        assertTrue(bRoom.all { it.accountId == "account-B" && it.problemId == 22 })
        val state = withTimeout(10_000) {
            repo.state.first { it.accountKey == "account-B" && it !is CatalogState.Loading }
        }
        assertFalse(state.toString().contains("A-ONLY-11"))
    }

    @Test
    fun roomTablesHaveZeroTokenColumnsInLiveSqliteMaster() = runBlocking {
        val cursor = db.openHelper.writableDatabase.query("SELECT name, sql FROM sqlite_master WHERE type='table'")
        cursor.use { c ->
            val tableSql = StringBuilder()
            while (c.moveToNext()) {
                tableSql.append(c.getString(0)).append(' ').append(c.getString(1)).append('\n')
            }
            val sql = tableSql.toString().lowercase()
            assertTrue(sql.contains("catalog_cache"))
            assertTrue(sql.contains("drafts"))
            assertFalse("Live SQLite Room tables must never contain token columns", "token" in sql)
        }
    }
}
