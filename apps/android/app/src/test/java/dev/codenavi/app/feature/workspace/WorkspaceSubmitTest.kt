package dev.codenavi.app.feature.workspace

import android.app.Application
import androidx.lifecycle.SavedStateHandle
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import dev.codenavi.app.core.database.CodeNaviDatabase
import dev.codenavi.app.core.model.SubmissionAcceptedDto
import dev.codenavi.app.core.model.SubmissionHistoryDto
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.network.SubmissionClient
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A17 regression: the Submit button only emitted a local navigation stub. It must call the real
 * submission client with the canonical runtime for the problem mode and surface failures.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class WorkspaceSubmitTest {
    private lateinit var db: CodeNaviDatabase
    private lateinit var sessionManager: SessionManager
    private lateinit var draftStore: WorkspaceDraftStore
    private lateinit var submissionClient: RecordingSubmissionClient

    private class RecordingSubmissionClient(
        var error: ApiException? = null,
    ) : SubmissionClient {
        val submitCalls = AtomicInteger(0)
        val runtimeIds = CopyOnWriteArrayList<String>()
        val idempotencyKeys = CopyOnWriteArrayList<String>()
        val sources = CopyOnWriteArrayList<String>()
        var nextAccepted: (Int) -> SubmissionAcceptedDto = { pid ->
            SubmissionAcceptedDto(
                recordId = "019b2000-0000-7000-8000-000000000002",
                problemId = pid,
                revisionId = "019b1000-0000-7000-8000-000000000001",
                purpose = "submit",
                runKind = null,
                mode = "sql_query",
                runtimeId = "postgresql",
                lifecycle = "queued",
                verdict = null,
                generation = 1,
                sequence = 1,
                replayed = false,
                createdAt = "2026-12-30T04:05:06.789Z",
            )
        }

        override suspend fun submit(
            problemId: Int,
            revisionId: String,
            runtimeId: String,
            source: String,
            idempotencyKey: String,
            purpose: String,
        ): SubmissionAcceptedDto {
            submitCalls.incrementAndGet()
            runtimeIds.add(runtimeId)
            idempotencyKeys.add(idempotencyKey)
            sources.add(source)
            error?.let { throw it }
            return nextAccepted(problemId)
        }

        override suspend fun history(problemId: Int?, page: Int, pageSize: Int): SubmissionHistoryDto =
            SubmissionHistoryDto(emptyList(), page, pageSize, 0, false)
    }

    @Before
    fun setUp() {
        Dispatchers.setMain(Dispatchers.Unconfined)
        val context = ApplicationProvider.getApplicationContext<Application>()
        db = Room.inMemoryDatabaseBuilder(context, CodeNaviDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        val tokenStore = InMemoryTokenStore()
        sessionManager = SessionManager(
            apiClient = FakeApiClient(),
            tokenStore = tokenStore,
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
        )
        draftStore = WorkspaceDraftStore(db, sessionManager)
        submissionClient = RecordingSubmissionClient()
    }

    @After
    fun tearDown() {
        db.close()
        Dispatchers.resetMain()
    }

    private fun viewModel(title: String = "Bài SQL", statement: String = "Viết truy vấn") = WorkspaceViewModel(
        savedStateHandle = SavedStateHandle(),
        sessionManager = sessionManager,
        draftStore = draftStore,
        problemId = 9002,
        revisionId = "019b1000-0000-7000-8000-000000000001",
        mode = "sql_query",
        problemTitle = title,
        problemStatement = statement,
        submissionClient = submissionClient,
        idempotencyKeyFactory = { "idem-test-0001" },
    )

    @Test
    fun submitPostsRealRequestAndNavigatesToHistory() = runTest {
        sessionManager.login("account-1", tokens = TokenBundle("tok", "tok"))
        val vm = viewModel()
        vm.onTextChanged("SELECT 1;", 9)
        vm.submit()
        advanceUntilIdle()

        assertEquals(1, submissionClient.submitCalls.get())
        assertEquals(listOf("postgresql"), submissionClient.runtimeIds.toList())
        assertEquals(listOf("idem-test-0001"), submissionClient.idempotencyKeys.toList())
        assertEquals(listOf("SELECT 1;"), submissionClient.sources.toList())
        assertEquals(WorkspaceUiEffect.NavigateToHistory(9002), withTimeout(2_000) { vm.effects.first() })
        assertFalse(vm.uiState.value.submitting)
    }

    @Test
    fun workspaceReceivesProblemTitleAndStatement() {
        val vm = viewModel(title = "Bài SQL", statement = "Viết truy vấn")
        assertEquals("Bài SQL", vm.uiState.value.problemTitle)
        assertEquals("Viết truy vấn", vm.uiState.value.problemStatement)
    }

    @Test
    fun guestSubmitNeverCallsTheServerAndAsksForSignIn() = runTest {
        val vm = viewModel()
        vm.onTextChanged("SELECT 1;", 9)
        vm.submit()
        advanceUntilIdle()

        assertEquals(0, submissionClient.submitCalls.get())
        assertEquals(WorkspaceUiEffect.ShowMessage("error.auth.required"), withTimeout(2_000) { vm.effects.first() })
    }

    @Test
    fun blankSourceIsNeverSubmitted() = runTest {
        sessionManager.login("account-1", tokens = TokenBundle("tok", "tok"))
        val vm = viewModel()
        vm.submit()
        advanceUntilIdle()

        assertEquals(0, submissionClient.submitCalls.get())
        assertEquals(WorkspaceUiEffect.ShowMessage("error.generic"), withTimeout(2_000) { vm.effects.first() })
    }

    @Test
    fun judgedErrorSurfacesAPersistedMessageKey() = runTest {
        sessionManager.login("account-1", tokens = TokenBundle("tok", "tok"))
        submissionClient.error = ApiException("JUDGE_PAUSED", 503)
        val vm = viewModel()
        vm.onTextChanged("SELECT 1;", 9)
        vm.submit()
        advanceUntilIdle()

        assertEquals(1, submissionClient.submitCalls.get())
        assertEquals(WorkspaceUiEffect.ShowMessage("error.judge.paused"), withTimeout(2_000) { vm.effects.first() })
    }

    @Test
    fun canonicalRuntimeMappingFollowsTheProblemMode() {
        assertEquals("postgresql", WorkspaceViewModel.runtimeForMode("sql_query"))
        assertEquals("java", WorkspaceViewModel.runtimeForMode("design_pattern"))
        assertEquals("sysdesign_sim", WorkspaceViewModel.runtimeForMode("system_design"))
        assertEquals("python", WorkspaceViewModel.runtimeForMode("stdin_stdout"))
        assertEquals("python", WorkspaceViewModel.runtimeForMode(""))
    }
}
