package dev.codenavi.app.feature.problem

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import dev.codenavi.app.data.catalog.BookmarkToggleResult
import dev.codenavi.app.data.catalog.CatalogRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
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
class ProblemDetailViewModelTest {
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
        )
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @After
    fun tearDown() {
        // Join before resetting Main. `cancel()` only marks the job cancelled: a child that
        // is still suspended on Dispatchers.Main can resume while the next test calls
        // `setMain`, and kotlinx-coroutines-test then throws
        // "Dispatchers.Main is used concurrently with setting it" (CI run 53006501744
        // recorded exactly that, twice, in this class).
        runBlocking { repoScope.coroutineContext[Job]?.cancelAndJoin() }
        db.close()
        Dispatchers.resetMain()
    }

    private fun sampleSummary(id: Int, bookmarked: Boolean = false) = ProblemSummary(
        problemId = id,
        title = "Problem #$id",
        mode = ProblemMode.Function,
        modeRaw = "function",
        enumDegraded = false,
        difficulty = "medium",
        difficultyRaw = "medium",
        revisionId = "rev-$id",
        bestStars = 2,
        bookmarked = bookmarked,
    )

    @Test
    fun loadsDetailTogglesBookmarkAndOpensWorkspace() = runBlocking {
        val summary = sampleSummary(42, bookmarked = false)
        api.catalogByAccount["account-1"] = listOf(summary)
        api.problemsById[42] = ProblemDetail(
            summary = summary,
            statement = "Given an array of integers, return indices of two numbers.",
            domainId = "default",
            published = true,
        )
        val repo = CatalogRepository(db, api, sessionManager, repoScope)
        sessionManager.login("account-1", tokens = TokenBundle("tok-1", "ref-1"))
        withTimeout(5_000) { db.catalogDao().observeCatalog("account-1").first { it.isNotEmpty() } }

        val vm = ProblemDetailViewModel(42, api, repo, sessionManager)
        val loaded = withTimeout(5_000) {
            vm.uiState.first { it is ProblemDetailUiState.Content } as ProblemDetailUiState.Content
        }
        assertEquals("Problem #42", loaded.detail.summary.title)
        assertFalse(loaded.isStale)
        assertFalse(loaded.detail.summary.bookmarked)

        val result = vm.toggleBookmarkNow(true)
        assertEquals(BookmarkToggleResult.Updated(42, true), result)
        val updated = vm.uiState.value as ProblemDetailUiState.Content
        assertTrue(updated.detail.summary.bookmarked)
        assertTrue(db.catalogDao().getProblem("account-1", 42)!!.bookmarked)

        vm.openWorkspace()
        val effect = withTimeout(5_000) { vm.effects.first() }
        assertTrue(effect is ProblemDetailUiEffect.OpenWorkspace)
        val ws = effect as ProblemDetailUiEffect.OpenWorkspace
        assertEquals(42, ws.problemId)
        assertEquals("rev-42", ws.revisionId)
        assertEquals("function", ws.mode)
    }

    @Test
    fun missingOrUnpublishedProblemShowsNonRetryableErrorWithoutLeakingStatement() = runBlocking {
        api.problemsById[99] = ProblemDetail(
            summary = sampleSummary(99),
            statement = "SECRET_UNPUBLISHED_STATEMENT",
            domainId = "default",
            published = false,
        )
        val repo = CatalogRepository(db, api, sessionManager, repoScope)
        val vm = ProblemDetailViewModel(99, api, repo, sessionManager)

        val state = withTimeout(5_000) {
            vm.uiState.first { it is ProblemDetailUiState.Error } as ProblemDetailUiState.Error
        }
        assertEquals("PROBLEM_NOT_FOUND", state.code)
        assertFalse(state.canRetry)
        assertFalse(state.toString().contains("SECRET_UNPUBLISHED_STATEMENT"))
    }

    @Test
    fun offlineLoadFallsBackToCachedCatalogRowAsStaleContent() = runBlocking {
        val summary = sampleSummary(77, bookmarked = true)
        api.catalogByAccount["account-1"] = listOf(summary)
        val repo = CatalogRepository(db, api, sessionManager, repoScope)
        sessionManager.login("account-1", tokens = TokenBundle("tok-1", "ref-1"))
        withTimeout(5_000) { db.catalogDao().observeCatalog("account-1").first { it.isNotEmpty() } }

        // Problem endpoint is offline (simulated via failing gate).
        val gate = dev.codenavi.app.core.testing.FakeHttpGate<ProblemDetail>()
        gate.fail(ApiException("NETWORK_OFFLINE", 0))
        api.problemGate = gate

        val vm = ProblemDetailViewModel(77, api, repo, sessionManager)
        val stale = withTimeout(5_000) {
            vm.uiState.first { it is ProblemDetailUiState.Content } as ProblemDetailUiState.Content
        }
        assertTrue(stale.isStale)
        assertEquals(77, stale.detail.summary.problemId)
        assertTrue(stale.detail.summary.bookmarked)
    }
}
