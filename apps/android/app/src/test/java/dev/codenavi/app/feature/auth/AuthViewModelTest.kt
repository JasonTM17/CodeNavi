package dev.codenavi.app.feature.auth

import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.network.AuthSession
import dev.codenavi.app.core.model.SessionPermissions
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import java.util.Collections
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * A17 regression: the app previously had no login surface at all. The ViewModel must drive the real
 * `login`/`register` calls, publish the native Bearer session through [SessionManager] and never
 * expose credentials in UI state after a successful sign-in.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AuthViewModelTest {
    private lateinit var api: FakeApiClient
    private lateinit var sessionManager: SessionManager
    private lateinit var tokenStore: InMemoryTokenStore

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
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun springSession(username: String, displayName: String) = AuthSession(
        authenticated = true,
        domainId = "default",
        accountId = "42",
        username = username,
        displayName = displayName,
        roles = listOf("learner"),
        permissions = SessionPermissions(author = false, publish = false, rejudge = false),
        csrfToken = "csrf-token-1",
        bearerToken = "codenavi-api." + "a".repeat(64),
        httpStatus = 200,
    )

    @Test
    fun loginPublishesTheNativeBearerSessionAndClearsThePassword() = runTest {
        api.authGateway.nextAuthSession = { springSession("an", "Học viên") }
        val vm = AuthViewModel(api, sessionManager)
        vm.onUsernameChanged("an")
        vm.onPasswordChanged("password-an")
        vm.submit()
        advanceUntilIdle()

        assertEquals(1, api.authGateway.loginCalls.get())
        assertEquals("42", sessionManager.currentSession?.accountId)
        assertEquals("default", sessionManager.currentSession?.domainId)
        assertTrue(tokenStore.getTokens("42")?.accessToken.orEmpty().startsWith("codenavi-api."))
        assertFalse("credentials must not stay in UI state", vm.uiState.value.submitting)
        assertEquals("", vm.uiState.value.password)
        assertEquals(AuthUiEffect.SignedIn, withTimeout(2_000) { vm.effects.first() })
    }

    @Test
    fun registerModeUsesTheRegisterEndpoint() = runTest {
        api.authGateway.nextAuthSession = { springSession("newbie", "New Learner") }
        val vm = AuthViewModel(api, sessionManager)
        vm.setMode(AuthMode.REGISTER)
        vm.onUsernameChanged("newbie")
        vm.onPasswordChanged("password-new")
        vm.onDisplayNameChanged("New Learner")
        vm.submit()
        advanceUntilIdle()

        assertEquals(1, api.authGateway.registerCalls.get())
        assertEquals(0, api.authGateway.loginCalls.get())
        assertEquals("42", sessionManager.currentSession?.accountId)
    }

    @Test
    fun invalidCredentialsSurfaceAPersistedErrorAndNeverCreateASession() = runTest {
        api.authGateway.nextAuthSession = { throw ApiException("INVALID_CREDENTIALS", 401) }
        val vm = AuthViewModel(api, sessionManager)
        vm.onUsernameChanged("an")
        vm.onPasswordChanged("wrong-password")
        vm.submit()
        advanceUntilIdle()

        assertEquals(null, sessionManager.currentSession)
        assertEquals("error.generic", vm.uiState.value.errorMessageKey)
        assertFalse(vm.uiState.value.submitting)
    }

    @Test
    fun emptyCredentialsNeverHitTheNetwork() = runTest {
        val vm = AuthViewModel(api, sessionManager)
        vm.submit()
        advanceUntilIdle()

        assertEquals(0, api.authGateway.loginCalls.get())
        assertEquals(0, api.authGateway.registerCalls.get())
        assertEquals("error.generic", vm.uiState.value.errorMessageKey)
    }

    @Test
    fun nodeCookieOnlyAuthWithoutNativeTokenFailsClosed() = runTest {
        api.authGateway.nextAuthSession = {
            springSession("an", "An").copy(bearerToken = null)
        }
        val vm = AuthViewModel(api, sessionManager)
        vm.onUsernameChanged("an")
        vm.onPasswordChanged("password-an")
        vm.submit()
        advanceUntilIdle()

        assertEquals(null, sessionManager.currentSession)
        assertEquals("error.generic", vm.uiState.value.errorMessageKey)
    }
}
