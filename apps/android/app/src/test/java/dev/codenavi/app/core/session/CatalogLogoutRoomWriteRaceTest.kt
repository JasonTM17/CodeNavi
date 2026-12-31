package dev.codenavi.app.core.session

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import dev.codenavi.app.core.database.CatalogCacheEntity
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.testing.FakeApiClient
import dev.codenavi.app.data.catalog.CatalogRepository
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A32 regression: the cheap generation check before the Room write is not enough — a logout can land
 * between that check and the transaction. The write transaction must re-check the session generation
 * so a late catalog response can never repopulate Room for an account that already logged out.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class CatalogLogoutRoomWriteRaceTest {
    private lateinit var db: CodeNaviDatabase
    private lateinit var api: FakeApiClient
    private lateinit var tokenStore: InMemoryTokenStore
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
        sessionManager = SessionManager(
            apiClient = api,
            tokenStore = tokenStore,
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
            onAccountDataCleared = { oldAccountId -> db.catalogDao().deleteByAccount(oldAccountId) },
        )
        repoScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @After
    fun tearDown() {
        repoScope.cancel()
        db.close()
        Dispatchers.resetMain()
    }

    private fun summary(id: Int, title: String) = ProblemSummary(
        problemId = id,
        title = title,
        mode = ProblemMode.StdinStdout,
        modeRaw = "stdin_stdout",
        enumDegraded = false,
        difficulty = "easy",
        difficultyRaw = "easy",
        revisionId = "rev-$id",
        bestStars = null,
        bookmarked = false,
    )

    @Test
    fun logoutBetweenPreCheckAndRoomTransactionNeverWritesStaleRows() = runBlocking {
        api.catalogByAccount["account-A"] = listOf(
            summary(101, "A-PRIVATE-SECRET-101"),
            summary(102, "A-PRIVATE-SECRET-102"),
        )
        val aboutToWrite = CompletableDeferred<Unit>()
        val releaseWrite = CompletableDeferred<Unit>()
        val guestWriteAfterLogout = CompletableDeferred<Unit>()
        val loggedOut = AtomicBoolean(false)
        val aFetches = AtomicInteger(0)
        val repo = CatalogRepository(
            database = db,
            apiClient = api,
            sessionManager = sessionManager,
            scope = repoScope,
            beforeRoomWrite = {
                if (sessionManager.currentSession?.accountId == "account-A") {
                    // The session-collector fetch is tracked and cancelled by logout; the user-triggered
                    // refresh below runs in an independent scope that survives logout. Hold its write
                    // exactly between the pre-check and the Room transaction without cooperative
                    // cancellation so only an in-transaction generation re-check can protect Room.
                    if (aFetches.incrementAndGet() >= 2) {
                        kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
                            aboutToWrite.complete(Unit)
                            releaseWrite.await()
                        }
                    }
                } else if (loggedOut.get()) {
                    // The guest re-fetch that logout schedules runs strictly after A's write attempt.
                    guestWriteAfterLogout.complete(Unit)
                }
            },
        )

        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        withTimeout(10_000) { repo.state.first { it.accountKey == "account-A" } }

        // User-triggered refresh in a scope that logout does NOT cancel.
        val refreshScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        refreshScope.launch { repo.refreshNow() }
        withTimeout(10_000) { aboutToWrite.await() }

        // Logout lands after the pre-check passed but before the Room transaction ran.
        loggedOut.set(true)
        sessionManager.logout()
        releaseWrite.complete(Unit)
        withTimeout(10_000) { guestWriteAfterLogout.await() }

        assertTrue(
            "no stale row may be written after logout",
            db.catalogDao().getCatalogOnce("account-A").isEmpty(),
        )
        assertTrue(
            "late response must not leak into the guest cache",
            db.catalogDao().getCatalogOnce(CatalogCacheEntity.GUEST_CATALOG_ACCOUNT_KEY)
                .none { it.title.contains("A-PRIVATE") },
        )
        assertNull(sessionManager.currentSession)
        refreshScope.cancel()
    }
}
