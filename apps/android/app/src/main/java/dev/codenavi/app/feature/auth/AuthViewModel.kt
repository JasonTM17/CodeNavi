package dev.codenavi.app.feature.auth

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.codenavi.app.core.model.ErrorMapper
import dev.codenavi.app.core.network.ApiClient
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.session.SessionManager
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

enum class AuthMode { LOGIN, REGISTER }

data class AuthUiState(
    val mode: AuthMode = AuthMode.LOGIN,
    val username: String = "",
    val password: String = "",
    val displayName: String = "",
    val submitting: Boolean = false,
    val errorMessageKey: String? = null,
) {
    val canSubmit: Boolean
        get() = !submitting && username.isNotBlank() && password.isNotBlank() &&
            (mode == AuthMode.LOGIN || displayName.isNotBlank() || username.isNotBlank())
}

sealed interface AuthUiEffect {
    data object SignedIn : AuthUiEffect

    data class ShowMessage(val messageKey: String) : AuthUiEffect
}

/**
 * Login/register over the real Spring auth endpoints: the transport obtains the native Bearer
 * token (`X-CodeNavi-Client: native`), then [SessionManager] publishes the session so every other
 * client resolves the same token. Credentials never leave the ViewModel except in the request body.
 */
class AuthViewModel(
    private val apiClient: ApiClient,
    private val sessionManager: SessionManager,
) : ViewModel() {
    private val _uiState = MutableStateFlow(AuthUiState())
    val uiState: StateFlow<AuthUiState> = _uiState.asStateFlow()

    private val _effects = Channel<AuthUiEffect>(Channel.BUFFERED)
    val effects = _effects.receiveAsFlow()

    private val submitLock = Mutex()

    fun setMode(mode: AuthMode) {
        _uiState.value = _uiState.value.copy(mode = mode, errorMessageKey = null)
    }

    fun onUsernameChanged(value: String) {
        _uiState.value = _uiState.value.copy(username = value, errorMessageKey = null)
    }

    fun onPasswordChanged(value: String) {
        _uiState.value = _uiState.value.copy(password = value, errorMessageKey = null)
    }

    fun onDisplayNameChanged(value: String) {
        _uiState.value = _uiState.value.copy(displayName = value, errorMessageKey = null)
    }

    fun submit() {
        val state = _uiState.value
        if (!state.canSubmit) {
            _uiState.value = state.copy(errorMessageKey = "error.generic")
            return
        }
        viewModelScope.launch {
            submitLock.withLock {
                if (_uiState.value.submitting) return@withLock
                _uiState.value = _uiState.value.copy(submitting = true, errorMessageKey = null)
                val auth = try {
                    when (_uiState.value.mode) {
                        AuthMode.LOGIN -> apiClient.login(state.username, state.password)
                        AuthMode.REGISTER -> apiClient.register(
                            state.username,
                            state.password,
                            state.displayName.ifBlank { state.username },
                        )
                    }
                } catch (e: ApiException) {
                    fail(ErrorMapper.messageKeyFor(e.code))
                    return@withLock
                } catch (_: Exception) {
                    fail("error.network.offline")
                    return@withLock
                }
                try {
                    sessionManager.login(
                        accountId = auth.accountId,
                        domainId = auth.domainId,
                        tokens = auth.toTokenBundle(),
                    )
                } catch (e: ApiException) {
                    fail(ErrorMapper.messageKeyFor(e.code))
                    return@withLock
                }
                _uiState.value = _uiState.value.copy(submitting = false, password = "")
                _effects.trySend(AuthUiEffect.SignedIn)
            }
        }
    }

    private fun fail(messageKey: String) {
        _uiState.value = _uiState.value.copy(submitting = false, errorMessageKey = messageKey)
        _effects.trySend(AuthUiEffect.ShowMessage(messageKey))
    }

    companion object {
        fun factory(apiClient: ApiClient, sessionManager: SessionManager): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    AuthViewModel(apiClient, sessionManager) as T
            }
    }
}
