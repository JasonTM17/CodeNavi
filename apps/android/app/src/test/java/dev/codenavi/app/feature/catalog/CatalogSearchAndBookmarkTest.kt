package dev.codenavi.app.feature.catalog

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.network.BookmarkResult
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import dev.codenavi.app.core.testing.FakeHttpGate
import dev.codenavi.app.data.catalog.BookmarkToggleResult
import dev.codenavi.app.data.catalog.CatalogRepository
import dev.codenavi.app.data.catalog.CatalogState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class CatalogSearchAndBookmarkTest {
    @get:Rule
    val timeout: Timeout = Timeout.seconds(60)

    private lateinit var db: CodeNaviDatabase
    private lateinit var api: FakeApiClient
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
        repoScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        sessionManager = SessionManager(
            apiClient = api,
            tokenStore = InMemoryTokenStore(),
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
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

    private fun item(
        id: Int,
        title: String,
        mode: ProblemMode = ProblemMode.StdinStdout,
        difficulty: String = "easy",
        bookmarked: Boolean = false,
    ) = ProblemSummary(
        problemId = id,
        title = title,
        mode = mode,
        modeRaw = mode.wire,
        enumDegraded = false,
        difficulty = difficulty,
        difficultyRaw = difficulty,
        revisionId = "rev-$id",
        bestStars = null,
        bookmarked = bookmarked,
    )

    @Test
    fun keywordSearchFiltersByTitleIdAndClearsCleanly() = runBlocking {
        api.catalogByAccount["account-1"] = listOf(
            item(101, "Two Sum Classic", ProblemMode.Function, "easy"),
            item(205, "SQL Window Rank", ProblemMode.SqlQuery, "medium"),
            item(309, "Load Balancer Design", ProblemMode.SystemDesign, "hard"),
        )
        val repo = CatalogRepository(db, api, sessionManager, repoScope)
        val vm = CatalogViewModel(repo)
        sessionManager.login("account-1", tokens = TokenBundle("tok-1", "ref-1"))

        val initial = withTimeout(5_000) {
            vm.state.first { it is CatalogState.Content && it.items.size == 3 } as CatalogState.Content
        }
        assertEquals(listOf(101, 205, 309), initial.items.map { it.problemId })

        vm.onAction(CatalogAction.SearchQuery("window"))
        val byTitle = withTimeout(5_000) {
            vm.state.first { it is CatalogState.Content && it.items.size == 1 } as CatalogState.Content
        }
        assertEquals(listOf(205), byTitle.items.map { it.problemId })

        vm.onAction(CatalogAction.SearchQuery("309"))
        val byId = withTimeout(5_000) {
            vm.state.first { it is CatalogState.Content && it.items.singleOrNull()?.problemId == 309 } as CatalogState.Content
        }
        assertEquals("Load Balancer Design", byId.items.single().title)

        vm.onAction(CatalogAction.SearchQuery("non-existent-keyword-xyz"))
        val narrow = withTimeout(5_000) { vm.state.first { it is CatalogState.FilterTooNarrow } }
        assertTrue(narrow is CatalogState.FilterTooNarrow)

        vm.onAction(CatalogAction.ClearFilters)
        assertEquals("", vm.filter.value.query)
        val restored = withTimeout(5_000) {
            vm.state.first { it is CatalogState.Content && it.items.size == 3 } as CatalogState.Content
        }
        assertEquals(3, restored.items.size)
    }

    @Test
    fun signedInBookmarkTogglePostsAndUpdatesRoomCacheWhileGuestFailsClosed() = runBlocking {
        api.catalogByAccount["guest_public"] = listOf(item(10, "Guest Visible", bookmarked = false))
        api.catalogByAccount["account-1"] = listOf(
            item(10, "Alpha Problem", bookmarked = false),
            item(11, "Beta Problem", bookmarked = false),
        )
        val repo = CatalogRepository(db, api, sessionManager, repoScope)
        val vm = CatalogViewModel(repo)

        // Guest bookmark attempt must fail closed without touching network or Room.
        withTimeout(5_000) { vm.state.first { it is CatalogState.Content && it.items.isNotEmpty() } }
        vm.onAction(CatalogAction.ToggleBookmark(10, true))
        val guestEffect = withTimeout(5_000) { vm.effects.first() }
        assertTrue(guestEffect is CatalogUiEffect.ShowSnackbar)
        assertEquals("error.auth.required", (guestEffect as CatalogUiEffect.ShowSnackbar).messageKey)
        assertEquals(0, api.authGateway.bookmarkCalls.get())
        assertFalse(db.catalogDao().getProblem("guest_public", 10)!!.bookmarked)

        // Signed-in toggle sends POST and persists into Room + StateFlow.
        sessionManager.login("account-1", tokens = TokenBundle("tok-1", "ref-1"))
        withTimeout(5_000) {
            vm.state.first { it is CatalogState.Content && it.accountKey == "account-1" && it.items.size == 2 }
        }
        vm.onAction(CatalogAction.ToggleBookmark(10, true))
        val afterAdd = withTimeout(5_000) {
            vm.state.first {
                it is CatalogState.Content && it.items.firstOrNull { p -> p.problemId == 10 }?.bookmarked == true
            } as CatalogState.Content
        }
        assertEquals(1, api.authGateway.bookmarkCalls.get())
        assertEquals(true, api.authGateway.bookmarkStates[10])
        assertTrue(db.catalogDao().getProblem("account-1", 10)!!.bookmarked)
        assertTrue(afterAdd.items.first { it.problemId == 10 }.bookmarked)

        // Bookmarked-only filter shows only problem 10.
        vm.onAction(CatalogAction.FilterBookmarked(true))
        val bookmarkedOnly = withTimeout(5_000) {
            vm.state.first { it is CatalogState.Content && it.items.size == 1 } as CatalogState.Content
        }
        assertEquals(listOf(10), bookmarkedOnly.items.map { it.problemId })
    }

    @Test
    fun accountSwitchDuringInFlightBookmarkToggleDropsStaleResponse() = runBlocking {
        api.catalogByAccount["account-A"] = listOf(item(50, "Problem 50", bookmarked = false))
        api.catalogByAccount["account-B"] = listOf(item(50, "Problem 50", bookmarked = false))
        val gate = FakeHttpGate<BookmarkResult>()
        api.authGateway.bookmarkHandler = { _, _, _ -> gate.await(ignoreCancellation = true) }

        val repo = CatalogRepository(db, api, sessionManager, repoScope)
        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "ref-A"))
        withTimeout(5_000) { db.catalogDao().observeCatalog("account-A").first { it.isNotEmpty() } }

        val toggleDeferred = async { repo.setBookmark(50, true) }
        withTimeout(5_000) { gate.entered.await() }

        // Switch to account B before account A's bookmark POST completes.
        sessionManager.login("account-B", tokens = TokenBundle("tok-B", "ref-B"))
        withTimeout(5_000) { db.catalogDao().observeCatalog("account-B").first { it.isNotEmpty() } }

        gate.complete(BookmarkResult(problemId = 50, bookmarked = true, httpStatus = 200))
        val result = withTimeout(5_000) { toggleDeferred.await() }

        assertEquals(BookmarkToggleResult.StaleDropped, result)
        assertTrue(repo.staleDropEvents.value >= 1)
        assertFalse("Account B row must not be mutated by Account A's stale bookmark response", db.catalogDao().getProblem("account-B", 50)!!.bookmarked)
    }
}
