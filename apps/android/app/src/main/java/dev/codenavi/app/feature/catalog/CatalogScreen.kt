package dev.codenavi.app.feature.catalog

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.codenavi.app.R
import dev.codenavi.app.core.designsystem.CatalogLayoutPolicy
import dev.codenavi.app.core.designsystem.DesignTokens
import dev.codenavi.app.core.designsystem.WindowWidthClass
import dev.codenavi.app.core.model.ErrorMapper
import dev.codenavi.app.core.model.ProblemSummary
import dev.codenavi.app.data.catalog.CatalogFilter
import dev.codenavi.app.data.catalog.CatalogState

@Composable
fun CatalogScreen(
    viewModel: CatalogViewModel,
    onNavigateToProblem: (Int) -> Unit = {},
    onShowSnackbar: (String) -> Unit = {},
    compactLayout: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val filter by viewModel.filter.collectAsStateWithLifecycle()
    val bookmarkInFlight by viewModel.bookmarkInFlight.collectAsStateWithLifecycle()
    val navToProblem by rememberUpdatedState(onNavigateToProblem)
    val showSnackbar by rememberUpdatedState(onShowSnackbar)

    LaunchedEffect(viewModel) {
        viewModel.effects.collect { effect ->
            when (effect) {
                is CatalogUiEffect.NavigateToProblem -> navToProblem(effect.problemId)
                is CatalogUiEffect.ShowSnackbar -> showSnackbar(effect.message)
            }
        }
    }

    CatalogScreen(
        state = state,
        filter = filter,
        bookmarkInFlight = bookmarkInFlight,
        compactLayout = compactLayout,
        onAction = viewModel::onAction,
        modifier = modifier,
    )
}

@Composable
fun CatalogScreen(
    state: CatalogState,
    onAction: (CatalogAction) -> Unit,
    modifier: Modifier = Modifier,
    filter: CatalogFilter = CatalogFilter(),
    bookmarkInFlight: Set<Int> = emptySet(),
    compactLayout: Boolean = false,
) {
    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val widthClass = WindowWidthClass.fromWidthDp(maxWidth.value.toInt())
            Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
                Text(
                    text = stringResource(R.string.catalog_title),
                    style = MaterialTheme.typography.headlineSmall,
                )
                Spacer(modifier = Modifier.heightIn(min = 8.dp))
                OutlinedTextField(
                    value = filter.query,
                    onValueChange = { onAction(CatalogAction.SearchQuery(it)) },
                    label = { Text(stringResource(R.string.catalog_search_label)) },
                    placeholder = { Text(stringResource(R.string.catalog_search_placeholder)) },
                    singleLine = true,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("catalog_search_input"),
                )
                Spacer(modifier = Modifier.heightIn(min = 8.dp))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    if (filter.bookmarkedOnly) {
                        Button(
                            onClick = { onAction(CatalogAction.FilterBookmarked(false)) },
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("catalog_filter_bookmarked"),
                        ) {
                            Text(stringResource(R.string.catalog_filter_bookmarked))
                        }
                    } else {
                        OutlinedButton(
                            onClick = { onAction(CatalogAction.FilterBookmarked(true)) },
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("catalog_filter_bookmarked"),
                        ) {
                            Text(stringResource(R.string.catalog_filter_bookmarked))
                        }
                    }
                    OutlinedButton(
                        onClick = { onAction(CatalogAction.ClearFilters) },
                        modifier = Modifier
                            .heightIn(min = DesignTokens.MinTouchTarget)
                            .testTag("catalog_clear_filters"),
                    ) {
                        Text(stringResource(R.string.catalog_clear_filters))
                    }
                }
                Spacer(modifier = Modifier.heightIn(min = 8.dp))
                HorizontalDivider()
                Spacer(modifier = Modifier.heightIn(min = 8.dp))

                CatalogStateBody(
                    state = state,
                    onAction = onAction,
                    widthClass = widthClass,
                    bookmarkInFlight = bookmarkInFlight,
                    compactLayout = compactLayout,
                )
            }
        }
    }
}

@Composable
private fun CatalogStateBody(
    state: CatalogState,
    onAction: (CatalogAction) -> Unit,
    widthClass: WindowWidthClass,
    bookmarkInFlight: Set<Int>,
    compactLayout: Boolean,
) {
    when (state) {
        is CatalogState.Loading -> {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp).testTag("catalog_loading"),
            ) {
                CircularProgressIndicator()
                Spacer(modifier = Modifier.width(12.dp))
                Text(stringResource(R.string.catalog_loading))
            }
        }

        is CatalogState.EmptyCatalog -> InfoCard(
            text = stringResource(R.string.catalog_empty),
            tag = "catalog_empty",
        )

        is CatalogState.FilterTooNarrow -> {
            InfoCard(text = stringResource(R.string.catalog_filter_narrow), tag = "catalog_filter_narrow")
        }

        is CatalogState.StaleContent -> {
            Column {
                Banner(stringResource(R.string.catalog_stale_banner))
                ProblemList(state.items, onAction, widthClass, bookmarkInFlight, compactLayout)
            }
        }

        is CatalogState.JudgePaused -> InfoCard(
            text = ErrorMapper.vietnameseCopy(state.messageKey),
            tag = "catalog_judge_paused",
        )

        is CatalogState.SessionExpired -> {
            ActionCard(
                text = ErrorMapper.vietnameseCopy(state.messageKey),
                actionLabel = stringResource(R.string.catalog_retry),
                onClick = { onAction(CatalogAction.Retry) },
                tag = "catalog_session_expired",
            )
        }

        is CatalogState.ErrorState -> ActionCard(
            text = ErrorMapper.vietnameseCopy(state.messageKey),
            actionLabel = if (state.canRetry) stringResource(R.string.catalog_retry) else null,
            onClick = { onAction(CatalogAction.Retry) },
            tag = "catalog_error",
        )

        is CatalogState.Content -> {
            if (state.isStale) Banner(stringResource(R.string.catalog_stale_banner))
            ProblemList(state.items, onAction, widthClass, bookmarkInFlight, compactLayout)
        }
    }
}

@Composable
private fun ProblemList(
    items: List<ProblemSummary>,
    onAction: (CatalogAction) -> Unit,
    widthClass: WindowWidthClass,
    bookmarkInFlight: Set<Int>,
    compactLayout: Boolean,
) {
    val twoPane = CatalogLayoutPolicy.paneLayout(widthClass) ==
        dev.codenavi.app.core.designsystem.CatalogPaneLayout.ListDetailTwoPane
    val cardPadding = if (compactLayout) 12.dp else 16.dp
    val spacing = if (compactLayout) 6.dp else 8.dp
    LazyColumn(verticalArrangement = Arrangement.spacedBy(spacing), modifier = Modifier.testTag("catalog_list")) {
        items(items, key = { it.problemId }) { problem ->
            val progressLabel = problem.bestStars?.let { "$it/3 sao" } ?: "Chưa có sao"
            val a11y = stringResource(
                R.string.problem_card_a11y,
                problem.title,
                problem.difficulty,
                progressLabel,
            )
            val bookmarkLabel = stringResource(
                if (problem.bookmarked) R.string.bookmark_remove else R.string.bookmark_add,
            )
            val bookmarkBusy = problem.problemId in bookmarkInFlight
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = DesignTokens.MinTouchTarget)
                    .semantics { contentDescription = a11y }
                    .clickable { onAction(CatalogAction.OpenProblem(problem.problemId)) }
                    .testTag("problem_card_${problem.problemId}"),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier.fillMaxWidth().padding(cardPadding),
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(text = problem.title, style = MaterialTheme.typography.titleMedium)
                        Text(
                            text = "${problem.difficulty} · $progressLabel" + (if (twoPane) " · Chi tiết" else ""),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Spacer(modifier = Modifier.width(8.dp))
                    OutlinedButton(
                        onClick = {
                            onAction(CatalogAction.ToggleBookmark(problem.problemId, !problem.bookmarked))
                        },
                        enabled = !bookmarkBusy,
                        modifier = Modifier
                            .heightIn(min = DesignTokens.MinTouchTarget)
                            .semantics { contentDescription = bookmarkLabel }
                            .testTag("problem_bookmark_${problem.problemId}"),
                    ) {
                        Text(bookmarkLabel)
                    }
                }
            }
        }
    }
}

@Composable
private fun Banner(text: String) {
    Text(
        text = text,
        modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp).testTag("catalog_stale_banner"),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.primary,
    )
}

@Composable
private fun InfoCard(text: String, tag: String) {
    Card(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag(tag)) {
        Text(text = text, modifier = Modifier.padding(16.dp), style = MaterialTheme.typography.bodyLarge)
    }
}

@Composable
private fun ActionCard(text: String, actionLabel: String?, onClick: () -> Unit, tag: String) {
    Card(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag(tag)) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(text = text, style = MaterialTheme.typography.bodyLarge)
            if (actionLabel != null) {
                Spacer(modifier = Modifier.heightIn(min = 8.dp))
                Button(
                    onClick = onClick,
                    modifier = Modifier.heightIn(min = DesignTokens.MinTouchTarget),
                ) {
                    Text(actionLabel)
                }
            }
        }
    }
}
