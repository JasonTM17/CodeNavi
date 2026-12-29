package dev.codenavi.app.feature.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.codenavi.app.core.preferences.AppLanguage
import dev.codenavi.app.core.preferences.ThemeMode
import dev.codenavi.app.core.preferences.UserPreferences
import dev.codenavi.app.core.preferences.UserPreferencesRepository
import dev.codenavi.app.core.session.SessionManager
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class SettingsUiState(
    val preferences: UserPreferences = UserPreferences(),
    val accountId: String? = null,
    val domainId: String = "default",
    val isGuest: Boolean = true,
)

class SettingsViewModel(
    private val preferencesRepository: UserPreferencesRepository,
    private val sessionManager: SessionManager,
) : ViewModel() {
    val uiState: StateFlow<SettingsUiState> = combine(
        preferencesRepository.preferences,
        sessionManager.session,
    ) { prefs, session ->
        SettingsUiState(
            preferences = prefs,
            accountId = session?.accountId,
            domainId = session?.domainId ?: "default",
            isGuest = session == null,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.Eagerly,
        initialValue = SettingsUiState(
            preferences = UserPreferences(),
            accountId = sessionManager.currentSession?.accountId,
            domainId = sessionManager.currentSession?.domainId ?: "default",
            isGuest = sessionManager.currentSession == null,
        ),
    )

    fun setThemeMode(mode: ThemeMode) {
        viewModelScope.launch {
            preferencesRepository.setThemeMode(mode)
        }
    }

    fun setLanguage(language: AppLanguage) {
        viewModelScope.launch {
            preferencesRepository.setLanguage(language)
        }
    }

    fun setCompactCatalogLayout(compact: Boolean) {
        viewModelScope.launch {
            preferencesRepository.setCompactCatalogLayout(compact)
        }
    }

    fun resetPreferences() {
        viewModelScope.launch {
            preferencesRepository.resetToDefaults()
        }
    }

    fun logout() {
        viewModelScope.launch {
            sessionManager.logout()
        }
    }

    companion object {
        fun factory(
            preferencesRepository: UserPreferencesRepository,
            sessionManager: SessionManager,
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T =
                SettingsViewModel(preferencesRepository, sessionManager) as T
        }
    }
}
