package dev.codenavi.app.feature.history

import dev.codenavi.app.core.model.SubmissionAcceptedDto
import dev.codenavi.app.core.model.SubmissionHistoryDto
import dev.codenavi.app.core.model.SubmissionHistoryItemDto
import dev.codenavi.app.core.model.Verdict
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.network.SubmissionClient
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * A17 regression: the History screen used to be a static placeholder. It must render the real
 * `GET /submissions` rows for the signed-in learner and stay auth-gated/fail-closed otherwise.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SubmissionHistoryViewModelTest {
    private lateinit var sessionManager: SessionManager
    private lateinit var tokenStore: InMemoryTokenStore
    private lateinit var submissionClient: FakeSubmissionClient

    private class FakeSubmissionClient(
        var next: SubmissionHistoryDto? = null,
        var error: ApiException? = null,
    ) : SubmissionClient {
        val historyCalls = AtomicInteger(0)
        val submittedPages = mutableListOf<Int>()
        val submittedProblemIds = mutableListOf<Int?>()

        override suspend fun submit(
            problemId: Int,
            revisionId: String,
            runtimeId: String,
            source: String,
            idempotencyKey: String,
            purpose: String,
        ): SubmissionAcceptedDto = throw AssertionError("history view model must never submit")

        override suspend fun history(problemId: Int?, page: Int, pageSize: Int): SubmissionHistoryDto {
            historyCalls.incrementAndGet()
            submittedPages.add(page)
            submittedProblemIds.add(problemId)
            error?.let { throw it }
            return next ?: SubmissionHistoryDto(emptyList(), page, pageSize, 0, false)
        }
    }

    private fun item(recordId: String, verdict: Verdict?, lifecycle: String = "finished") =
        SubmissionHistoryItemDto(
            recordId = recordId,
            problemId = 9002,
            purpose = "submit",
            lifecycle = lifecycle,
            verdict = verdict,
            score = "1.0",
            stars = 3,
            generation = 1,
            sequence = 1,
            runKind = null,
            revisionId = "019b1000-0000-7000-8000-000000000001",
            reasonCode = null,
            timeMs = 12,
            createdAt = "2026-12-30T04:05:06.789Z",
        )

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        val api = FakeApiClient()
        tokenStore = InMemoryTokenStore()
        sessionManager = SessionManager(
            apiClient = api,
            tokenStore = tokenStore,
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
        )
        submissionClient = FakeSubmissionClient()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun signedInLearnerSeesRealHistoryRowsForTheProblem() = runTest {
        sessionManager.login("account-1", tokens = TokenBundle("tok", "tok"))
        submissionClient.next = SubmissionHistoryDto(
            items = listOf(item("019b2000-0000-7000-8000-000000000001", Verdict.Accepted)),
            page = 1,
            pageSize = 20,
            total = 1,
            hasMore = true,
        )

        val vm = SubmissionHistoryViewModel(submissionClient, sessionManager, problemId = 9002)
        advanceUntilIdle()

        val state = vm.uiState.value as SubmissionHistoryUiState.Content
        assertEquals(1, state.rows.size)
        assertEquals("AC", state.rows[0].verdictLabel)
        assertEquals(3, state.rows[0].stars)
        assertEquals(9002, state.rows[0].problemId)
        assertTrue(state.hasMore)
        assertEquals(listOf(1), submissionClient.submittedPages)
        assertEquals(listOf(9002), submissionClient.submittedProblemIds)
    }

    @Test
    fun loadMoreAppendsTheNextPage() = runTest {
        sessionManager.login("account-1", tokens = TokenBundle("tok", "tok"))
        submissionClient.next = SubmissionHistoryDto(
            items = listOf(item("019b2000-0000-7000-8000-000000000011", Verdict.WrongAnswer)),
            page = 1,
            pageSize = 20,
            total = 2,
            hasMore = true,
        )
        val vm = SubmissionHistoryViewModel(submissionClient, sessionManager, problemId = 9002)
        advanceUntilIdle()

        submissionClient.next = SubmissionHistoryDto(
            items = listOf(item("019b2000-0000-7000-8000-000000000012", Verdict.TimeLimitExceeded)),
            page = 2,
            pageSize = 20,
            total = 2,
            hasMore = false,
        )
        vm.load(reset = false)
        advanceUntilIdle()

        val state = vm.uiState.value as SubmissionHistoryUiState.Content
        assertEquals(2, state.rows.size)
        assertEquals("WA", state.rows[0].verdictLabel)
        assertEquals("TLE", state.rows[1].verdictLabel)
        assertEquals(listOf(1, 2), submissionClient.submittedPages)
    }

    @Test
    fun guestIsAuthGatedWithoutAnyNetworkCall() = runTest {
        val vm = SubmissionHistoryViewModel(submissionClient, sessionManager)
        advanceUntilIdle()

        assertTrue(vm.uiState.value is SubmissionHistoryUiState.AuthRequired)
        assertEquals(0, submissionClient.historyCalls.get())
    }

    @Test
    fun zeroRowsRenderTheEmptyState() = runTest {
        sessionManager.login("account-1", tokens = TokenBundle("tok", "tok"))
        val vm = SubmissionHistoryViewModel(submissionClient, sessionManager)
        advanceUntilIdle()

        assertTrue(vm.uiState.value is SubmissionHistoryUiState.Empty)
    }

    @Test
    fun serverErrorMapsToAPersistedMessageKeyAndOffersRetry() = runTest {
        sessionManager.login("account-1", tokens = TokenBundle("tok", "tok"))
        submissionClient.error = ApiException("JUDGE_PAUSED", 503)
        val vm = SubmissionHistoryViewModel(submissionClient, sessionManager)
        advanceUntilIdle()

        val state = vm.uiState.value as SubmissionHistoryUiState.Error
        assertEquals("JUDGE_PAUSED", state.code)
        assertEquals("error.judge.paused", state.messageKey)
    }
}
