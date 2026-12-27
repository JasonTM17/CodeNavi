package dev.codenavi.app.feature.home

import androidx.lifecycle.ViewModel
import dev.codenavi.app.core.session.SessionManager
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class HomeUiState(
    val accountId: String?,
    val continueProblemId: Int? = null,
    val title: String = "Trang chủ CodeNavi",
)

class HomeViewModel(sessionManager: SessionManager) : ViewModel() {
    private val _uiState = MutableStateFlow(HomeUiState(accountId = sessionManager.currentAccountId))
    val uiState: StateFlow<HomeUiState> = _uiState.asStateFlow()

    fun onResumeCurrentSession(sessionManager: SessionManager) {
        _uiState.value = _uiState.value.copy(accountId = sessionManager.currentAccountId)
    }
}
