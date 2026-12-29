package dev.codenavi.app.feature.problem

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.codenavi.app.core.model.ErrorMapper
import dev.codenavi.app.core.model.ProblemDetail
import dev.codenavi.app.core.network.ApiClient
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.session.SessionManager
import dev.codenavi.app.data.catalog.BookmarkToggleResult
import dev.codenavi.app.data.catalog.CatalogRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch

sealed interface ProblemDetailUiState {
    data class Loading(val problemId: Int) : ProblemDetailUiState

    data class Content(
        val detail: ProblemDetail,
        val isStale: Boolean = false,
        val bookmarkBusy: Boolean = false,
    ) : ProblemDetailUiState

    data class Error(
        val problemId: Int,
        val code: String,
        val messageKey: String,
        val canRetry: Boolean,
    ) : ProblemDetailUiState
}

sealed interface ProblemDetailUiEffect {
    data class OpenWorkspace(
        val problemId: Int,
        val revisionId: String,
        val mode: String,
        val title: String,
        val statement: String,
    ) : ProblemDetailUiEffect

    data class ShowMessage(val message: String, val messageKey: String) : ProblemDetailUiEffect
}

/**
 * Loads a problem's full detail via [ApiClient.getProblem] with session-generation guards and
 * cached catalog fallback when offline. Supports bookmark POST toggle and opening the workspace.
 */
class ProblemDetailViewModel(
    private val problemId: Int,
    private val apiClient: ApiClient,
    private val catalogRepository: CatalogRepository,
    private val sessionManager: SessionManager,
) : ViewModel() {
    private val _uiState = MutableStateFlow<ProblemDetailUiState>(ProblemDetailUiState.Loading(problemId))
    val uiState: StateFlow<ProblemDetailUiState> = _uiState.asStateFlow()

    private val _effects = Channel<ProblemDetailUiEffect>(Channel.BUFFERED)
    val effects = _effects.receiveAsFlow()

    private var activeLoadJob: Job? = null

    init {
        load()
    }

    fun retry() {
        load()
    }

    fun load() {
        activeLoadJob?.cancel()
        activeLoadJob = viewModelScope.launch {
            loadNow()
        }
    }

    suspend fun loadNow() {
        if (problemId <= 0) {
            _uiState.value = ProblemDetailUiState.Error(
                problemId = problemId,
                code = "PROBLEM_NOT_FOUND",
                messageKey = ErrorMapper.messageKeyFor("PROBLEM_NOT_FOUND"),
                canRetry = false,
            )
            return
        }
        val session = sessionManager.currentSession
        val capturedGen = sessionManager.currentGeneration
        val domainId = session?.domainId ?: "default"
        _uiState.value = ProblemDetailUiState.Loading(problemId)

        try {
            val detail = apiClient.getProblem(problemId = problemId, domainId = domainId, accessToken = null)
            if (!isStillCurrent(session?.accountId, capturedGen)) return
            if (detail.domainId != domainId || !detail.published) {
                _uiState.value = ProblemDetailUiState.Error(
                    problemId = problemId,
                    code = "PROBLEM_NOT_FOUND",
                    messageKey = ErrorMapper.messageKeyFor("PROBLEM_NOT_FOUND"),
                    canRetry = false,
                )
                return
            }
            _uiState.value = ProblemDetailUiState.Content(detail = detail, isStale = false, bookmarkBusy = false)
        } catch (ce: CancellationException) {
            throw ce
        } catch (e: ApiException) {
            if (!isStillCurrent(session?.accountId, capturedGen)) return
            val code = if (e.httpStatus == 401) "AUTHENTICATION_REQUIRED" else e.code
            val fallback = if (code == "NETWORK_OFFLINE") catalogRepository.getCachedProblem(problemId) else null
            if (fallback != null) {
                _uiState.value = ProblemDetailUiState.Content(
                    detail = ProblemDetail(summary = fallback, statement = "", domainId = domainId, published = true),
                    isStale = true,
                    bookmarkBusy = false,
                )
            } else {
                val retryable = code == "NETWORK_OFFLINE" || e.httpStatus == 429 || e.httpStatus == 503
                _uiState.value = ProblemDetailUiState.Error(
                    problemId = problemId,
                    code = code,
                    messageKey = ErrorMapper.messageKeyFor(code),
                    canRetry = retryable,
                )
            }
        } catch (_: Exception) {
            if (!isStillCurrent(session?.accountId, capturedGen)) return
            val fallback = catalogRepository.getCachedProblem(problemId)
            if (fallback != null) {
                _uiState.value = ProblemDetailUiState.Content(
                    detail = ProblemDetail(summary = fallback, statement = "", domainId = domainId, published = true),
                    isStale = true,
                    bookmarkBusy = false,
                )
            } else {
                _uiState.value = ProblemDetailUiState.Error(
                    problemId = problemId,
                    code = "NETWORK_OFFLINE",
                    messageKey = ErrorMapper.messageKeyFor("NETWORK_OFFLINE"),
                    canRetry = true,
                )
            }
        }
    }

    fun toggleBookmark() {
        val current = _uiState.value as? ProblemDetailUiState.Content ?: return
        if (current.bookmarkBusy) return
        val desired = !current.detail.summary.bookmarked
        _uiState.value = current.copy(bookmarkBusy = true)
        viewModelScope.launch {
            toggleBookmarkNow(desired)
        }
    }

    suspend fun toggleBookmarkNow(desired: Boolean): BookmarkToggleResult {
        val current = _uiState.value as? ProblemDetailUiState.Content
            ?: return BookmarkToggleResult.Failed("PROBLEM_NOT_FOUND", ErrorMapper.messageKeyFor("PROBLEM_NOT_FOUND"))
        _uiState.value = current.copy(bookmarkBusy = true)
        val result = catalogRepository.setBookmark(problemId, desired)
        val latest = _uiState.value as? ProblemDetailUiState.Content
        when (result) {
            is BookmarkToggleResult.Updated -> {
                if (latest != null) {
                    val updatedSummary = latest.detail.summary.copy(bookmarked = result.bookmarked)
                    _uiState.value = latest.copy(
                        detail = latest.detail.copy(summary = updatedSummary),
                        bookmarkBusy = false,
                    )
                }
            }
            BookmarkToggleResult.StaleDropped -> {
                if (latest != null) _uiState.value = latest.copy(bookmarkBusy = false)
            }
            BookmarkToggleResult.AuthRequired -> {
                if (latest != null) _uiState.value = latest.copy(bookmarkBusy = false)
                val key = ErrorMapper.messageKeyFor("AUTHENTICATION_REQUIRED")
                _effects.trySend(ProblemDetailUiEffect.ShowMessage(ErrorMapper.vietnameseCopy(key), key))
            }
            is BookmarkToggleResult.Failed -> {
                if (latest != null) _uiState.value = latest.copy(bookmarkBusy = false)
                _effects.trySend(
                    ProblemDetailUiEffect.ShowMessage(ErrorMapper.vietnameseCopy(result.messageKey), result.messageKey),
                )
            }
        }
        return result
    }

    fun openWorkspace() {
        val current = _uiState.value as? ProblemDetailUiState.Content ?: return
        val summary = current.detail.summary
        _effects.trySend(
            ProblemDetailUiEffect.OpenWorkspace(
                problemId = summary.problemId,
                revisionId = summary.revisionId,
                mode = summary.mode.wire,
                title = summary.title,
                statement = current.detail.statement,
            ),
        )
    }

    private fun isStillCurrent(accountId: String?, capturedGen: Long): Boolean {
        if (sessionManager.currentGeneration != capturedGen) return false
        return if (accountId == null) sessionManager.currentSession == null
        else sessionManager.isCurrent(capturedGen, accountId)
    }

    companion object {
        fun factory(
            problemId: Int,
            apiClient: ApiClient,
            catalogRepository: CatalogRepository,
            sessionManager: SessionManager,
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T =
                ProblemDetailViewModel(problemId, apiClient, catalogRepository, sessionManager) as T
        }
    }
}
