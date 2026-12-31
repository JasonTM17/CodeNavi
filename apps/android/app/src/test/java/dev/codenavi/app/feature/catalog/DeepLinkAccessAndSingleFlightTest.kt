package dev.codenavi.app.feature.catalog

import dev.codenavi.app.core.model.ErrorMapper
import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.core.network.SessionCheck
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.SessionStaleException
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import dev.codenavi.app.core.testing.FakeHttpGate
import java.util.Collections
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class DeepLinkAccessAndSingleFlightTest {
    private lateinit var api: FakeApiClient
    private lateinit var tokenStore: InMemoryTokenStore
    private lateinit var sessionManager: SessionManager

    private val tokensA = TokenBundle("tok-A-1", "rt-A-1")
    private val tokensB = TokenBundle("tok-B-1", "rt-B-1")

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        api = FakeApiClient()
        tokenStore = InMemoryTokenStore()
        sessionManager = SessionManager(
            apiClient = api,
            tokenStore = tokenStore,
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
        )
        api.tokenToAccount["tok-A-1"] = "account-A"
        api.tokenToAccount["tok-B-1"] = "account-B"
        api.validAccessTokens.add("tok-A-1")
        api.validAccessTokens.add("tok-B-1")

        api.problemsById[10] = detail(10, "Bài tổng hai số hợp lệ", "Nội dung bài 10 công khai", "default")
        api.problemsById[12] = detail(12, "BÍ MẬT MÔN TRƯỜNG RIÊNG 12", "THÂN BÀI RIÊNG TƯ DOMAIN SCHOOL 12", "school")
        api.unpublishedProblemIds.add(11)
        api.problemsById[11] = detail(11, "TIÊU ĐỀ BÍ MẬT BÀI CHƯA XUẤT BẢN 11", "THÂN BÀI NHÁP CHƯA XUẤT BẢN 11", "default")
        api.problemsById[13] = detail(13, "BÍ MẬT ĐỀ CỦA PHIÊN A 13", "THÂN BÀI CỦA TÀI KHOẢN A 13", "default")
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun detail(id: Int, title: String, statement: String, domain: String) = ProblemDetail(
        summary = ProblemSummary(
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
        ),
        statement = statement,
        domainId = domain,
        published = true,
    )

    private fun effectCollectorScope(): CoroutineScope =
        CoroutineScope(UnconfinedTestDispatcher() + SupervisorJob())

    @Test
    fun deepLinkParserAcceptsOnlyTypedPositiveTargetsAndRejectsMaliciousStrings() {
        val active = "default"
        val appLinkHosts = setOf("codenavi.example.edu.vn")
        assertEquals(DeepLinkTarget.Problem(42), DeepLinkParser.parse("codenavi://problem/42", active))
        assertEquals(
            DeepLinkTarget.Problem(42),
            DeepLinkParser.parse("https://codenavi.example.edu.vn/problem/42", active, appLinkHosts),
        )
        assertEquals(DeepLinkTarget.Home, DeepLinkParser.parse("codenavi://home", active))

        val malicious = listOf(
            "codenavi://problem/../../evil",
            "https://evil.example/problem/12",
            "problem/0",
            "problem/abc",
            "codenavi://problem/0",
            "codenavi://problem/-5",
            "codenavi://problem/01",
            "codenavi://problem/abc",
            "codenavi://problem/12/extra",
            "codenavi://problem/12?domainId=school",
            "https://codenavi.example.edu.vn/problem/12?domainId=school",
            "javascript:alert(1)",
            "http://codenavi.example.edu.vn/problem/12",
            "codenavi://evilhost/problem/12",
            "codenavi://problem/12%2F34",
            "codenavi://problem/+12",
            "codenavi://problem/99999999999999999999",
            "codenavi://problem/12#frag",
            " codenavi://problem/12 ",
            "",
        )
        for (link in malicious) {
            assertNull("Expected null for malicious link: $link", DeepLinkParser.parse(link, active))
        }
        assertNull("Strict parser rejects all query params on problem links, even matching domain", DeepLinkParser.parse("codenavi://problem/12?domainId=default", active))
    }

    @Test
    fun fourDeepLinkScenariosProduceExactlyOneNavigationAndZeroLeaksForOtherThree() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        sessionManager.login("account-A", domainId = "default", tokens = tokensA)
        val vm = DeepLinkViewModel(api, sessionManager)
        val effects = Collections.synchronizedList(mutableListOf<DeepLinkUiEffect>())
        val effectScope = effectCollectorScope()
        effectScope.launch(start = CoroutineStart.UNDISPATCHED) { vm.effects.collect { effects.add(it) } }

        try {
            // --- Scenario 1: Valid published problem -> exactly 1 valid navigation ---
            val e1Before = effects.size
            vm.resolveLinkNow("codenavi://problem/10")
            advanceUntilIdle()
            val s1Nav = effects.drop(e1Before).filterIsInstance<DeepLinkUiEffect.NavigateToProblem>()
            assertEquals(1, s1Nav.size)
            assertEquals(10, s1Nav[0].problemId)
            assertEquals(DeepLinkUiState.Navigating(10), vm.uiState.value)

            // --- Scenario 2: Removed / unpublished problem (404) -> 0 navigations, 0 leak ---
            val e2Before = effects.size
            val state2 = vm.resolveLinkNow("codenavi://problem/11")
            advanceUntilIdle()
            assertEquals(0, effects.drop(e2Before).filterIsInstance<DeepLinkUiEffect.NavigateToProblem>().size)
            assertTrue(state2 is DeepLinkUiState.Fallback)
            assertEquals(SafeFallbackDestination.Catalog, (state2 as DeepLinkUiState.Fallback).destination)
            assertTrue(state2.code.isNotBlank())
            assertTrue(ErrorMapper.vietnameseCopy(state2.messageKey).isNotBlank())
            assertFalse(state2.toString().contains("TIÊU ĐỀ BÍ MẬT BÀI CHƯA XUẤT BẢN 11"))
            assertFalse(state2.toString().contains("THÂN BÀI NHÁP CHƯA XUẤT BẢN 11"))

            // --- Scenario 3: Wrong-domain problem -> 0 navigations, 0 cross-domain body leak ---
            val e3Before = effects.size
            val state3 = vm.resolveLinkNow("codenavi://problem/12")
            advanceUntilIdle()
            assertEquals(0, effects.drop(e3Before).filterIsInstance<DeepLinkUiEffect.NavigateToProblem>().size)
            assertTrue(state3 is DeepLinkUiState.Fallback)
            assertEquals(SafeFallbackDestination.Catalog, (state3 as DeepLinkUiState.Fallback).destination)
            assertFalse(state3.toString().contains("BÍ MẬT MÔN TRƯỜNG RIÊNG 12"))
            assertFalse(state3.toString().contains("THÂN BÀI RIÊNG TƯ DOMAIN SCHOOL 12"))

            val problemCallsBefore = api.problemCalls.get()
            val state3b = vm.resolveLinkNow("codenavi://problem/12?domainId=school")
            advanceUntilIdle()
            assertTrue(state3b is DeepLinkUiState.Fallback)
            assertEquals("DEEP_LINK_INVALID", (state3b as DeepLinkUiState.Fallback).code)
            assertEquals(problemCallsBefore, api.problemCalls.get())

            // --- Scenario 4: Account switch DURING session refresh/check ---
            val e4Before = effects.size
            val sessionGate = FakeHttpGate<SessionCheck>()
            api.sessionGate = sessionGate
            val problemCallsBeforeSwitch = api.problemCalls.get()

            val scenario4Deferred = async(start = CoroutineStart.UNDISPATCHED) {
                vm.resolveLinkNow("codenavi://problem/13")
            }
            sessionGate.entered.await()
            assertEquals(problemCallsBeforeSwitch, api.problemCalls.get())

            sessionManager.login("account-B", domainId = "default", tokens = tokensB)
            sessionGate.complete(SessionCheck(accountId = "account-A", domainId = "default"))
            val state4 = scenario4Deferred.await()
            advanceUntilIdle()

            assertEquals(0, effects.drop(e4Before).filterIsInstance<DeepLinkUiEffect.NavigateToProblem>().size)
            assertTrue(state4 is DeepLinkUiState.Fallback)
            assertEquals(SafeFallbackDestination.Catalog, (state4 as DeepLinkUiState.Fallback).destination)
            assertFalse(state4.toString().contains("BÍ MẬT ĐỀ CỦA PHIÊN A 13"))
            assertFalse(state4.toString().contains("THÂN BÀI CỦA TÀI KHOẢN A 13"))
            assertEquals("Never fetch problem content once session changed mid-check", problemCallsBeforeSwitch, api.problemCalls.get())

            println("TC77_4_CASE_NAV_COUNTS=1,0,0,0")
            assertEquals("tok-B-1", tokenStore.getTokens("account-B")?.accessToken)
            assertNull(tokenStore.getTokens("account-A"))
        } finally {
            effectScope.cancel()
        }
    }

    @Test
    fun authRequiredDeepLinkRevalidatesPermissionFromServerAfterLoginBeforeNavigating() = runTest {
        Dispatchers.setMain(UnconfinedTestDispatcher(testScheduler))
        val vm = DeepLinkViewModel(api, sessionManager)
        val effects = Collections.synchronizedList(mutableListOf<DeepLinkUiEffect>())
        val effectScope = effectCollectorScope()
        effectScope.launch(start = CoroutineStart.UNDISPATCHED) { vm.effects.collect { effects.add(it) } }

        try {
            val initial = vm.resolveLinkNow("codenavi://problem/10")
            advanceUntilIdle()
            assertTrue(initial is DeepLinkUiState.AuthRequired)
            assertEquals(10, (initial as DeepLinkUiState.AuthRequired).pendingProblemId)
            assertEquals(0, effects.filterIsInstance<DeepLinkUiEffect.NavigateToProblem>().size)

            // Sub-case A: login user NOT permitted -> re-fetch from server rejects, 0 nav.
            val callsBeforeDenied = api.problemCalls.get()
            sessionManager.login("account-A", domainId = "default", tokens = tokensA)
            api.problemDomainOverrides[10] = "other-domain"
            val afterDeniedLogin = vm.revalidatePendingAfterLoginNow()
            advanceUntilIdle()
            assertTrue("Must hit server permission check, not pre-login cache", api.problemCalls.get() > callsBeforeDenied)
            assertEquals(0, effects.filterIsInstance<DeepLinkUiEffect.NavigateToProblem>().size)
            assertTrue(afterDeniedLogin is DeepLinkUiState.Fallback)
            assertFalse(afterDeniedLogin.toString().contains("Bài tổng hai số hợp lệ"))

            // Sub-case B: another auth-required link, login WITH permission -> re-fetch then exactly 1 nav.
            sessionManager.logout()
            val vm2 = DeepLinkViewModel(api, sessionManager, allowedAppLinkHosts = setOf("codenavi.example.edu.vn"))
            val effects2 = Collections.synchronizedList(mutableListOf<DeepLinkUiEffect>())
            val effectScope2 = effectCollectorScope()
            effectScope2.launch(start = CoroutineStart.UNDISPATCHED) { vm2.effects.collect { effects2.add(it) } }

            try {
                val preLogin = vm2.resolveLinkNow("https://codenavi.example.edu.vn/problem/10")
                advanceUntilIdle()
                assertTrue(preLogin is DeepLinkUiState.AuthRequired)
                assertEquals(0, effects2.filterIsInstance<DeepLinkUiEffect.NavigateToProblem>().size)

                api.problemDomainOverrides.remove(10) // Now user A IS permitted to access problem 10.
                sessionManager.login("account-A", domainId = "default", tokens = tokensA)
                val postLogin = vm2.revalidatePendingAfterLoginNow()
                advanceUntilIdle()
                val navs = effects2.filterIsInstance<DeepLinkUiEffect.NavigateToProblem>()
                assertEquals(1, navs.size)
                assertEquals(10, navs[0].problemId)
                assertEquals(DeepLinkUiState.Navigating(10), postLogin)
            } finally {
                effectScope2.cancel()
            }
        } finally {
            effectScope.cancel()
        }
    }

    @Test
    fun singleFlightTwoAndFiveConcurrent401RefreshesTriggerExactlyOneHttpRefreshCall() = runTest {
        sessionManager.login("account-A", domainId = "default", tokens = tokensA)
        val gate = FakeHttpGate<TokenBundle>()
        api.refreshGate = gate
        api.nextRefreshResult = { _, _ -> TokenBundle("tok-A-rotated", "rt-A-rotated") }

        val c1 = async(start = CoroutineStart.UNDISPATCHED) { sessionManager.refreshSession(failedAccessToken = "tok-A-1") }
        val c2 = async(start = CoroutineStart.UNDISPATCHED) { sessionManager.refreshSession(failedAccessToken = "tok-A-1") }

        gate.entered.await()
        assertEquals(1, api.refreshCallCount.get())
        gate.complete(TokenBundle("tok-A-rotated", "rt-A-rotated"))

        assertEquals("tok-A-rotated", c1.await())
        assertEquals("tok-A-rotated", c2.await())
        assertEquals("Only ONE network refresh for concurrent same-session callers", 1, api.refreshCallCount.get())
        assertEquals("tok-A-rotated", tokenStore.getTokens("account-A")?.accessToken)

        val gate2 = FakeHttpGate<TokenBundle>()
        api.refreshGate = gate2
        api.nextRefreshResult = { _, _ -> TokenBundle("tok-A-rotated-2", "rt-A-rotated-2") }
        val callers = List(5) {
            async(start = CoroutineStart.UNDISPATCHED) {
                sessionManager.refreshSession(failedAccessToken = "tok-A-rotated")
            }
        }
        gate2.entered.await()
        gate2.complete(TokenBundle("tok-A-rotated-2", "rt-A-rotated-2"))
        for (c in callers) assertEquals("tok-A-rotated-2", c.await())
        assertEquals("Second refresh wave triggers exactly one more HTTP call (2 total)", 2, api.refreshCallCount.get())
    }

    @Test
    fun concurrentRefreshPlusAccountSwitchDiscardsOldResultAndNeverOverwritesNewTokens() = runTest {
        sessionManager.login("account-A", domainId = "default", tokens = tokensA)
        val gate = FakeHttpGate<TokenBundle>()
        api.refreshGate = gate

        val refreshResult = async(start = CoroutineStart.UNDISPATCHED) {
            runCatching {
                sessionManager.refreshSession(failedAccessToken = "tok-A-1")
            }
        }
        gate.entered.await()
        assertEquals(1, api.refreshCallCount.get())

        sessionManager.login("account-B", domainId = "default", tokens = tokensB)
        val genB = sessionManager.currentGeneration

        gate.complete(TokenBundle("tok-A-STALE-ROTATED", "rt-A-STALE-ROTATED"))
        val result = refreshResult.await()
        assertTrue("Stale refresh must throw/return stale failure cleanly", result.isFailure)
        assertTrue(result.exceptionOrNull() is SessionStaleException)

        assertEquals("tok-B-1", tokenStore.getTokens("account-B")?.accessToken)
        assertEquals("rt-B-1", tokenStore.getTokens("account-B")?.refreshToken)
        assertNull(tokenStore.getTokens("account-A"))
        assertEquals(genB, sessionManager.currentGeneration)

        val gateB = FakeHttpGate<TokenBundle>()
        api.refreshGate = gateB
        val refreshB = async(start = CoroutineStart.UNDISPATCHED) {
            sessionManager.refreshSession(failedAccessToken = "tok-B-1")
        }
        gateB.entered.await()
        gateB.complete(TokenBundle("tok-B-rotated", "rt-B-rotated"))
        assertEquals("tok-B-rotated", refreshB.await())
        assertEquals("tok-B-rotated", tokenStore.getTokens("account-B")?.accessToken)
    }
}
