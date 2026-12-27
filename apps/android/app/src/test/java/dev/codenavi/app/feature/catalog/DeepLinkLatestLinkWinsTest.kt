package dev.codenavi.app.feature.catalog

import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.network.ApiClient
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import dev.codenavi.app.core.testing.FakeHttpGate
import java.util.Collections
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout

@OptIn(ExperimentalCoroutinesApi::class)
class DeepLinkLatestLinkWinsTest {
    @get:Rule
    val timeout: Timeout = Timeout.seconds(30)

    private lateinit var fakeApi: FakeApiClient
    private lateinit var tokenStore: InMemoryTokenStore
    private lateinit var sessionManager: SessionManager

    private class ScriptedApiClient(private val delegate: FakeApiClient) : ApiClient by delegate {
        var problemHandler: (suspend (Int, String, String?) -> ProblemDetail)? = null
        override suspend fun getProblem(problemId: Int, domainId: String, accessToken: String?): ProblemDetail =
            problemHandler?.invoke(problemId, domainId, accessToken) ?: delegate.getProblem(problemId, domainId, accessToken)
    }

    @Before
    fun setUp() {
        Dispatchers.setMain(Dispatchers.Unconfined)
        fakeApi = FakeApiClient()
        tokenStore = InMemoryTokenStore()
        sessionManager = SessionManager(
            apiClient = fakeApi,
            tokenStore = tokenStore,
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
        )
        fakeApi.tokenToAccount["tok-A"] = "account-A"
        fakeApi.validAccessTokens.add("tok-A")
        fakeApi.problemsById[10] = detail(10)
        fakeApi.problemsById[20] = detail(20)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun detail(id: Int) = ProblemDetail(
        summary = ProblemSummary(
            problemId = id,
            title = "Problem $id",
            mode = ProblemMode.StdinStdout,
            modeRaw = "stdin_stdout",
            enumDegraded = false,
            difficulty = "easy",
            difficultyRaw = "easy",
            revisionId = "rev-$id",
            bestStars = null,
            bookmarked = false,
        ),
        statement = "Statement $id",
        domainId = "default",
        published = true,
    )

    private suspend fun runScenario(
        api: ApiClient,
        block: suspend (DeepLinkViewModel, MutableList<DeepLinkUiEffect>) -> Unit,
    ) {
        val vm = DeepLinkViewModel(api, sessionManager)
        val effects = Collections.synchronizedList(mutableListOf<DeepLinkUiEffect>())
        val scope = CoroutineScope(Dispatchers.Unconfined + SupervisorJob())
        val collector = scope.launch(start = CoroutineStart.UNDISPATCHED) { vm.effects.collect { effects.add(it) } }
        try {
            block(vm, effects)
        } finally {
            collector.cancel()
            scope.cancel()
        }
    }

    private suspend fun awaitState(vm: DeepLinkViewModel, expected: DeepLinkUiState): DeepLinkUiState =
        withTimeout(10_000) { vm.uiState.first { it == expected } }

    @Test
    fun openDeepLinkBNeverBlockedByNonCancellableSlowAAndLateAProducesZeroEffects() = runBlocking {
        sessionManager.login("account-A", domainId = "default", tokens = TokenBundle("tok-A", "rt-A"))
        val gateA = FakeHttpGate<ProblemDetail>()
        val api = ScriptedApiClient(fakeApi)
        api.problemHandler = { problemId, domain, token ->
            if (problemId == 10) gateA.await(ignoreCancellation = true) // swallows cancellation via NonCancellable
            else fakeApi.getProblem(problemId, domain, token)
        }

        runScenario(api) { vm, effects ->
            vm.openDeepLink("codenavi://problem/10")
            val jobA = vm.resolveJobForTest()
            assertNotNull(jobA)
            gateA.entered.await()
            assertTrue(vm.uiState.value is DeepLinkUiState.Resolving)

            // B arrives while A is stuck on an uncooperative NonCancellable call: B must NOT queue behind A.
            vm.openDeepLink("codenavi://problem/20")
            val jobB = vm.resolveJobForTest()
            assertNotNull(jobB)
            awaitState(vm, DeepLinkUiState.Navigating(20))
            withTimeout(10_000) { jobB!!.join() }
            assertEquals(listOf(DeepLinkUiEffect.NavigateToProblem(20)), effects.toList())

            // Late A finally returns its problem result after swallowing Job cancellation.
            gateA.complete(detail(10))
            withTimeout(10_000) { jobA!!.join() }

            assertEquals(DeepLinkUiState.Navigating(20), vm.uiState.value)
            assertEquals(listOf(DeepLinkUiEffect.NavigateToProblem(20)), effects.toList())
            assertNull("A must not leave auth pending state after B wins", vm.revalidatePendingAfterLoginNow())
        }
    }

    @Test
    fun concurrentDirectResolveLinkNowLateADropsResultByGenerationGuardEvenWithoutJobCancel() = runBlocking {
        sessionManager.login("account-A", domainId = "default", tokens = TokenBundle("tok-A", "rt-A"))
        val gateA = CompletableDeferred<Unit>()
        val gateAEntered = CompletableDeferred<Unit>()
        val api = ScriptedApiClient(fakeApi)
        api.problemHandler = { problemId, domain, token ->
            if (problemId == 10) {
                gateAEntered.complete(Unit)
                withContext(NonCancellable) { gateA.await() }
                detail(10)
            } else {
                fakeApi.getProblem(problemId, domain, token)
            }
        }

        runScenario(api) { vm, effects ->
            val aDeferred = async(start = CoroutineStart.UNDISPATCHED) {
                vm.resolveLinkNow("codenavi://problem/10")
            }
            gateAEntered.await()
            val bDeferred = async(start = CoroutineStart.UNDISPATCHED) {
                vm.resolveLinkNow("codenavi://problem/20")
            }
            assertEquals(DeepLinkUiState.Navigating(20), bDeferred.await())

            // Release A: A's Job is NOT cancelled here, so generation guard alone must reject A's write.
            gateA.complete(Unit)
            val aReturned = withTimeout(10_000) { aDeferred.await() }

            assertEquals(DeepLinkUiState.Navigating(20), aReturned)
            assertEquals(DeepLinkUiState.Navigating(20), vm.uiState.value)
            assertEquals(listOf(DeepLinkUiEffect.NavigateToProblem(20)), effects.toList())
        }
    }

    @Test
    fun late401FromSupersededLinkASwallowingCancellationDoesNotOverwriteStateOrPendingTarget() = runBlocking {
        sessionManager.login("account-A", domainId = "default", tokens = TokenBundle("tok-A", "rt-A"))
        val gateA = FakeHttpGate<ProblemDetail>()
        val api = ScriptedApiClient(fakeApi)
        api.problemHandler = { problemId, domain, token ->
            if (problemId == 10) {
                try {
                    gateA.await(ignoreCancellation = false)
                } catch (_: CancellationException) {
                    // Deliberately swallow CancellationException and emit a late 401 error!
                }
                throw ApiException("AUTHENTICATION_REQUIRED", 401, requestId = "stale-req-401")
            }
            fakeApi.getProblem(problemId, domain, token)
        }

        runScenario(api) { vm, effects ->
            vm.openDeepLink("codenavi://problem/10")
            val jobA = vm.resolveJobForTest()
            assertNotNull(jobA)
            gateA.entered.await()

            vm.openDeepLink("codenavi://problem/20")
            val jobB = vm.resolveJobForTest()
            assertNotNull(jobB)
            awaitState(vm, DeepLinkUiState.Navigating(20))
            withTimeout(10_000) { jobB!!.join() }

            gateA.complete(detail(10))
            withTimeout(10_000) { jobA!!.join() }

            assertEquals(DeepLinkUiState.Navigating(20), vm.uiState.value)
            assertEquals(listOf(DeepLinkUiEffect.NavigateToProblem(20)), effects.toList())
            assertNull(vm.revalidatePendingAfterLoginNow())
        }
    }
}
