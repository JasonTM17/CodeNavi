package dev.codenavi.app.feature.history

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.codenavi.app.core.model.ErrorMapper
import dev.codenavi.app.core.model.SubmissionHistoryDto
import dev.codenavi.app.core.model.SubmissionHistoryItemDto
import dev.codenavi.app.core.network.ApiException
import dev.codenavi.app.core.network.SubmissionClient
import dev.codenavi.app.core.session.SessionManager
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Display row derived from a Spring `SubmissionSummaryView`; never carries raw server payloads. */
data class SubmissionHistoryRow(
    val recordId: String,
    val problemId: Int,
    val verdictLabel: String,
    val stars: Int?,
    val lifecycleLabel: String,
    val purpose: String,
    val runKind: String?,
    val timeMs: Long,
    val createdAt: String,
)

sealed interface SubmissionHistoryUiState {
    data object Loading : SubmissionHistoryUiState

    data class Content(
        val rows: List<SubmissionHistoryRow>,
        val page: Int,
        val hasMore: Boolean,
    ) : SubmissionHistoryUiState

    data object Empty : SubmissionHistoryUiState

    data class AuthRequired(val messageKey: String) : SubmissionHistoryUiState

    data class Error(val code: String, val messageKey: String) : SubmissionHistoryUiState
}

/**
 * Real `GET /codenavi/api/v1/submissions` history for the current session. A logout or account
 * switch invalidates the captured generation so a late response can never repopulate the screen.
 */
class SubmissionHistoryViewModel(
    private val submissionClient: SubmissionClient,
    private val sessionManager: SessionManager,
    private val problemId: Int? = null,
    private val pageSize: Int = 20,
) : ViewModel() {
    private val _uiState = MutableStateFlow<SubmissionHistoryUiState>(SubmissionHistoryUiState.Loading)
    val uiState: StateFlow<SubmissionHistoryUiState> = _uiState.asStateFlow()

    private val loadLock = Mutex()
    private var loadedPage = 0

    init {
        load(reset = true)
    }

    fun load(reset: Boolean) {
        viewModelScope.launch {
            loadLock.withLock {
                val session = sessionManager.currentSession
                if (session == null) {
                    _uiState.value = SubmissionHistoryUiState.AuthRequired(ErrorMapper.messageKeyFor("AUTHENTICATION_REQUIRED"))
                    return@withLock
                }
                val generation = sessionManager.currentGeneration
                val nextPage = if (reset) 1 else loadedPage + 1
                if (reset) {
                    _uiState.value = SubmissionHistoryUiState.Loading
                    loadedPage = 0
                }
                val result = try {
                    submissionClient.history(problemId = problemId, page = nextPage, pageSize = pageSize)
                } catch (e: ApiException) {
                    if (!isStillCurrent(generation, session.accountId)) return@withLock
                    _uiState.value = if (e.httpStatus == 401) {
                        SubmissionHistoryUiState.AuthRequired(ErrorMapper.messageKeyFor("AUTHENTICATION_REQUIRED"))
                    } else {
                        SubmissionHistoryUiState.Error(e.code, ErrorMapper.messageKeyFor(e.code))
                    }
                    return@withLock
                } catch (_: Exception) {
                    if (!isStillCurrent(generation, session.accountId)) return@withLock
                    _uiState.value = SubmissionHistoryUiState.Error("NETWORK_OFFLINE", ErrorMapper.messageKeyFor("NETWORK_OFFLINE"))
                    return@withLock
                }
                if (!isStillCurrent(generation, session.accountId)) return@withLock
                publish(result, append = nextPage > 1)
                loadedPage = result.page
            }
        }
    }

    private fun publish(page: SubmissionHistoryDto, append: Boolean) {
        val incoming = page.items.map { it.toRow() }
        val previous = (_uiState.value as? SubmissionHistoryUiState.Content)?.rows.orEmpty()
        val rows = if (append) previous + incoming else incoming
        _uiState.value = if (rows.isEmpty()) {
            SubmissionHistoryUiState.Empty
        } else {
            SubmissionHistoryUiState.Content(rows = rows, page = page.page, hasMore = page.hasMore)
        }
    }

    private fun isStillCurrent(generation: Long, accountId: String): Boolean =
        sessionManager.currentGeneration == generation && sessionManager.isCurrent(generation, accountId)

    private fun SubmissionHistoryItemDto.toRow() = SubmissionHistoryRow(
        recordId = recordId,
        problemId = problemId,
        verdictLabel = verdict?.wire ?: lifecycle,
        stars = stars,
        lifecycleLabel = lifecycle,
        purpose = purpose,
        runKind = runKind,
        timeMs = timeMs,
        createdAt = createdAt,
    )

    companion object {
        fun factory(
            submissionClient: SubmissionClient,
            sessionManager: SessionManager,
            problemId: Int? = null,
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T =
                SubmissionHistoryViewModel(submissionClient, sessionManager, problemId) as T
        }
    }
}
