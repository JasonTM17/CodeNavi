package dev.codenavi.app.feature.catalog

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.codenavi.app.core.model.ErrorMapper
import dev.codenavi.app.core.model.ProblemMode
import dev.codenavi.app.data.catalog.CatalogFilter
import dev.codenavi.app.data.catalog.CatalogRepository
import dev.codenavi.app.data.catalog.CatalogState
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch

sealed interface CatalogAction {
    data class FilterMode(val mode: ProblemMode?) : CatalogAction
    data class FilterDifficulty(val difficulty: String?) : CatalogAction
    data class FilterBookmarked(val only: Boolean) : CatalogAction
    data object ClearFilters : CatalogAction
    data object Retry : CatalogAction
    data class OpenProblem(val problemId: Int) : CatalogAction
}

sealed interface CatalogUiEffect {
    data class NavigateToProblem(val problemId: Int) : CatalogUiEffect
    data class ShowSnackbar(val message: String) : CatalogUiEffect
}

class CatalogViewModel(
    private val repository: CatalogRepository,
) : ViewModel() {
    val state: StateFlow<CatalogState> = repository.state

    private val _effects = Channel<CatalogUiEffect>(Channel.BUFFERED)
    val effects = _effects.receiveAsFlow()

    private val selectedMode = MutableStateFlow<ProblemMode?>(null)
    private val selectedDifficulty = MutableStateFlow<String?>(null)
    private val bookmarkedOnly = MutableStateFlow(false)

    fun onAction(action: CatalogAction) {
        when (action) {
            is CatalogAction.FilterMode -> {
                selectedMode.value = action.mode
                pushFilter()
            }
            is CatalogAction.FilterDifficulty -> {
                selectedDifficulty.value = action.difficulty
                pushFilter()
            }
            is CatalogAction.FilterBookmarked -> {
                bookmarkedOnly.value = action.only
                pushFilter()
            }
            CatalogAction.ClearFilters -> {
                selectedMode.value = null
                selectedDifficulty.value = null
                bookmarkedOnly.value = false
                repository.clearFilters()
            }
            CatalogAction.Retry -> {
                viewModelScope.launch { repository.refreshNow() }
            }
            is CatalogAction.OpenProblem -> {
                if (action.problemId > 0) {
                    _effects.trySend(CatalogUiEffect.NavigateToProblem(action.problemId))
                } else {
                    _effects.trySend(
                        CatalogUiEffect.ShowSnackbar(ErrorMapper.vietnameseCopy("error.content.unavailable")),
                    )
                }
            }
        }
    }

    private fun pushFilter() {
        repository.setFilter(
            CatalogFilter(
                mode = selectedMode.value,
                difficulty = selectedDifficulty.value,
                bookmarkedOnly = bookmarkedOnly.value,
            ),
        )
    }
}
