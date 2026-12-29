package dev.codenavi.app.feature.catalog

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.codenavi.app.core.model.ErrorMapper
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.data.catalog.BookmarkToggleResult
import dev.codenavi.app.data.catalog.CatalogFilter
import dev.codenavi.app.data.catalog.CatalogRepository
import dev.codenavi.app.data.catalog.CatalogState
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

sealed interface CatalogAction {
    data class FilterMode(val mode: ProblemMode?) : CatalogAction
    data class FilterDifficulty(val difficulty: String?) : CatalogAction
    data class FilterBookmarked(val only: Boolean) : CatalogAction
    data class SearchQuery(val query: String) : CatalogAction
    data class ToggleBookmark(val problemId: Int, val bookmarked: Boolean) : CatalogAction
    data object ClearFilters : CatalogAction
    data object Retry : CatalogAction
    data class OpenProblem(val problemId: Int) : CatalogAction
}

sealed interface CatalogUiEffect {
    data class NavigateToProblem(val problemId: Int) : CatalogUiEffect
    data class ShowSnackbar(val message: String, val messageKey: String? = null) : CatalogUiEffect
}

class CatalogViewModel(
    private val repository: CatalogRepository,
) : ViewModel() {
    val state: StateFlow<CatalogState> = repository.state

    private val _effects = Channel<CatalogUiEffect>(Channel.BUFFERED)
    val effects = _effects.receiveAsFlow()

    private val _filter = MutableStateFlow(CatalogFilter())
    val filter: StateFlow<CatalogFilter> = _filter.asStateFlow()

    private val _bookmarkInFlight = MutableStateFlow<Set<Int>>(emptySet())
    val bookmarkInFlight: StateFlow<Set<Int>> = _bookmarkInFlight.asStateFlow()

    fun onAction(action: CatalogAction) {
        when (action) {
            is CatalogAction.FilterMode -> updateFilter { it.copy(mode = action.mode) }
            is CatalogAction.FilterDifficulty -> updateFilter { it.copy(difficulty = action.difficulty) }
            is CatalogAction.FilterBookmarked -> updateFilter { it.copy(bookmarkedOnly = action.only) }
            is CatalogAction.SearchQuery -> updateFilter { it.copy(query = action.query) }
            is CatalogAction.ToggleBookmark -> toggleBookmark(action.problemId, action.bookmarked)
            CatalogAction.ClearFilters -> {
                _filter.value = CatalogFilter()
                repository.clearFilters()
            }
            CatalogAction.Retry -> {
                viewModelScope.launch { repository.refreshNow() }
            }
            is CatalogAction.OpenProblem -> {
                if (action.problemId > 0) {
                    _effects.trySend(CatalogUiEffect.NavigateToProblem(action.problemId))
                } else {
                    val key = "error.content.unavailable"
                    _effects.trySend(CatalogUiEffect.ShowSnackbar(ErrorMapper.vietnameseCopy(key), key))
                }
            }
        }
    }

    private fun updateFilter(transform: (CatalogFilter) -> CatalogFilter) {
        val next = transform(_filter.value)
        _filter.value = next
        repository.setFilter(next)
    }

    private fun toggleBookmark(problemId: Int, bookmarked: Boolean) {
        if (problemId <= 0) return
        if (problemId in _bookmarkInFlight.value) return
        _bookmarkInFlight.update { it + problemId }
        viewModelScope.launch {
            try {
                when (val result = repository.setBookmark(problemId, bookmarked)) {
                    is BookmarkToggleResult.Updated -> Unit
                    BookmarkToggleResult.StaleDropped -> Unit
                    BookmarkToggleResult.AuthRequired -> {
                        val key = ErrorMapper.messageKeyFor("AUTHENTICATION_REQUIRED")
                        _effects.trySend(CatalogUiEffect.ShowSnackbar(ErrorMapper.vietnameseCopy(key), key))
                    }
                    is BookmarkToggleResult.Failed -> {
                        _effects.trySend(
                            CatalogUiEffect.ShowSnackbar(ErrorMapper.vietnameseCopy(result.messageKey), result.messageKey),
                        )
                    }
                }
            } finally {
                _bookmarkInFlight.update { it - problemId }
            }
        }
    }
}
