package dev.codenavi.app.feature.home

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.codenavi.app.core.session.SessionManager
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class HomeUiState(
    val accountId: String?,
    val continueProblemId: Int? = null,
    val title: String = "Trang chủ CodeNavi",
)

class HomeViewModel(private val sessionManager: SessionManager) : ViewModel() {
    private val _uiState = MutableStateFlow(HomeUiState(accountId = sessionManager.currentAccountId))
    val uiState: StateFlow<HomeUiState> = _uiState.asStateFlow()

    init {
        // Reactive session binding: login/logout/account switch updates Home without manual refresh.
        viewModelScope.launch {
            sessionManager.session.collect { session ->
                _uiState.value = _uiState.value.copy(accountId = session?.accountId)
            }
        }
    }

    fun onResumeCurrentSession(sessionManager: SessionManager = this.sessionManager) {
        _uiState.value = _uiState.value.copy(accountId = sessionManager.currentAccountId)
    }
}
