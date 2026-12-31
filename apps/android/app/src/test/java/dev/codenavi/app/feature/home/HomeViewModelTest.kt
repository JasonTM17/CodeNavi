package dev.codenavi.app.feature.home

import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class HomeViewModelTest {
    @Before
    fun setUp() {
        Dispatchers.setMain(Dispatchers.Unconfined)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun homeUiStateTracksSessionLoginSwitchAndLogoutReactively() = runBlocking {
        val sessionManager = SessionManager(
            apiClient = FakeApiClient(),
            tokenStore = InMemoryTokenStore(),
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
        )
        val vm = HomeViewModel(sessionManager)
        assertNull(vm.uiState.value.accountId)

        sessionManager.login("account-A", tokens = TokenBundle("tok-A", "rt-A"))
        assertEquals("account-A", withTimeout(3_000) { vm.uiState.first { it.accountId == "account-A" } }.accountId)

        sessionManager.login("account-B", tokens = TokenBundle("tok-B", "rt-B"))
        assertEquals("account-B", withTimeout(3_000) { vm.uiState.first { it.accountId == "account-B" } }.accountId)

        sessionManager.logout()
        withTimeout(3_000) { vm.uiState.first { it.accountId == null } }
        assertNull(vm.uiState.value.accountId)
    }
}
