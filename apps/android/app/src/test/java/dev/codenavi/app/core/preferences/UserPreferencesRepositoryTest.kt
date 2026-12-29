package dev.codenavi.app.core.preferences

import android.app.Application
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import dev.codenavi.app.core.network.TokenBundle
import dev.codenavi.app.core.session.CacheCleaner
import dev.codenavi.app.core.session.InMemoryTokenStore
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.core.session.WorkCanceller
import dev.codenavi.app.core.testing.FakeApiClient
import dev.codenavi.app.feature.settings.SettingsViewModel
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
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
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class UserPreferencesRepositoryTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    private lateinit var storeScope: CoroutineScope

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Before
    fun setUp() {
        Dispatchers.setMain(Dispatchers.Unconfined)
        storeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @After
    fun tearDown() {
        storeScope.cancel()
        Dispatchers.resetMain()
    }

    @Test
    fun preferencesPersistAndResetCleanlyInDataStore() = runBlocking {
        val prefsFile = File(tempFolder.newFolder("ds-persist"), "user_prefs.preferences_pb")
        val dataStore = PreferenceDataStoreFactory.create(scope = storeScope) { prefsFile }
        val repo = UserPreferencesRepository(dataStore)

        val initial = withTimeout(5_000) { repo.preferences.first() }
        assertEquals(ThemeMode.SYSTEM, initial.themeMode)
        assertEquals(AppLanguage.SYSTEM, initial.language)
        assertFalse(initial.compactCatalogLayout)

        repo.setThemeMode(ThemeMode.DARK)
        repo.setLanguage(AppLanguage.EN)
        repo.setCompactCatalogLayout(true)

        val updated = withTimeout(5_000) { repo.preferences.first() }
        assertEquals(ThemeMode.DARK, updated.themeMode)
        assertEquals(AppLanguage.EN, updated.language)
        assertTrue(updated.compactCatalogLayout)

        repo.resetToDefaults()
        val reset = withTimeout(5_000) { repo.preferences.first() }
        assertEquals(UserPreferences(), reset)
    }

    @Test
    fun unknownWireValuesFallBackSafelyAndKeysContainNoSecretsOrSkinAxis() {
        assertEquals(ThemeMode.SYSTEM, ThemeMode.fromWireOrDefault("soft-sketch"))
        assertEquals(ThemeMode.SYSTEM, ThemeMode.fromWireOrDefault(null))
        assertEquals(AppLanguage.SYSTEM, AppLanguage.fromWireOrDefault("ja"))
        assertEquals(AppLanguage.SYSTEM, AppLanguage.fromWireOrDefault(null))

        val keyNames = listOf(
            UserPreferencesKeys.THEME_MODE.name,
            UserPreferencesKeys.APP_LANGUAGE.name,
            UserPreferencesKeys.COMPACT_CATALOG_LAYOUT.name,
        )
        for (name in keyNames) {
            val lower = name.lowercase()
            assertFalse("DataStore key must never store tokens: $name", "token" in lower)
            assertFalse("DataStore key must never store secrets: $name", "secret" in lower)
            assertFalse("DataStore key must never store Web-only skin axis: $name", "skin" in lower)
        }
    }

    @Test
    fun settingsViewModelReflectsPreferencesAndSessionTransitions() = runBlocking {
        val prefsFile = File(tempFolder.newFolder("ds-vm"), "settings_vm.preferences_pb")
        val dataStore = PreferenceDataStoreFactory.create(scope = storeScope) { prefsFile }
        val prefsRepo = UserPreferencesRepository(dataStore)
        val sessionManager = SessionManager(
            apiClient = FakeApiClient(),
            tokenStore = InMemoryTokenStore(),
            workCanceller = WorkCanceller { },
            cacheCleaner = CacheCleaner { },
        )
        val vm = SettingsViewModel(prefsRepo, sessionManager)

        assertTrue(vm.uiState.value.isGuest)
        assertNull(vm.uiState.value.accountId)

        sessionManager.login("learner-77", domainId = "default", tokens = TokenBundle("acc-1", "ref-1"))
        val signedIn = withTimeout(5_000) { vm.uiState.first { !it.isGuest } }
        assertEquals("learner-77", signedIn.accountId)

        vm.setThemeMode(ThemeMode.LIGHT)
        vm.setLanguage(AppLanguage.VI)
        vm.setCompactCatalogLayout(true)
        val prefsState = withTimeout(5_000) {
            vm.uiState.first {
                it.preferences.themeMode == ThemeMode.LIGHT &&
                    it.preferences.language == AppLanguage.VI &&
                    it.preferences.compactCatalogLayout
            }
        }
        assertEquals(ThemeMode.LIGHT, prefsState.preferences.themeMode)

        vm.logout()
        val loggedOut = withTimeout(5_000) { vm.uiState.first { it.isGuest } }
        assertNull(loggedOut.accountId)
    }
}
