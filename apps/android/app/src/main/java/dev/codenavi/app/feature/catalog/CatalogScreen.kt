package dev.codenavi.app.feature.catalog

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.codenavi.app.R
import dev.codenavi.app.core.designsystem.CatalogLayoutPolicy
import dev.codenavi.app.core.designsystem.CodeNaviCard
import dev.codenavi.app.core.designsystem.CodeNaviThemeTokens
import dev.codenavi.app.core.designsystem.DesignTokens
import dev.codenavi.app.core.designsystem.DifficultyBadge
import dev.codenavi.app.core.designsystem.PrismCompassMark
import dev.codenavi.app.core.designsystem.StatusPill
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
    val ext = CodeNaviThemeTokens.colors
    val itemCount = when (state) {
        is CatalogState.Content -> state.items.size
        is CatalogState.StaleContent -> state.items.size
        else -> null
    }
    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
            val widthClass = WindowWidthClass.fromWidthDp(maxWidth.value.toInt())
            Column(modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 12.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    PrismCompassMark(size = 28.dp)
                    Text(
                        text = stringResource(R.string.catalog_title),
                        style = MaterialTheme.typography.headlineSmall,
                        color = MaterialTheme.colorScheme.onBackground,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (itemCount != null) {
                        StatusPill(
                            text = "$itemCount",
                            containerColor = ext.surfaceElevated,
                            contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                            borderColor = MaterialTheme.colorScheme.outlineVariant,
                            mono = true,
                        )
                    }
                }
                Spacer(modifier = Modifier.height(10.dp))
                OutlinedTextField(
                    value = filter.query,
                    onValueChange = { onAction(CatalogAction.SearchQuery(it)) },
                    label = { Text(stringResource(R.string.catalog_search_label)) },
                    placeholder = { Text(stringResource(R.string.catalog_search_placeholder)) },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Rounded.Search,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    },
                    trailingIcon = {
                        if (filter.query.isNotEmpty()) {
                            IconButton(onClick = { onAction(CatalogAction.SearchQuery("")) }) {
                                Icon(
                                    imageVector = Icons.Rounded.Close,
                                    contentDescription = stringResource(R.string.catalog_clear_filters),
                                )
                            }
                        }
                    },
                    singleLine = true,
                    shape = MaterialTheme.shapes.medium,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("catalog_search_input"),
                )
                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    if (filter.bookmarkedOnly) {
                        Button(
                            onClick = { onAction(CatalogAction.FilterBookmarked(false)) },
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("catalog_filter_bookmarked"),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Star,
                                contentDescription = null,
                                tint = ext.brandGold,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(stringResource(R.string.catalog_filter_bookmarked))
                        }
                    } else {
                        OutlinedButton(
                            onClick = { onAction(CatalogAction.FilterBookmarked(true)) },
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("catalog_filter_bookmarked"),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Star,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(stringResource(R.string.catalog_filter_bookmarked))
                        }
                    }
                    OutlinedButton(
                        onClick = { onAction(CatalogAction.ClearFilters) },
                        shape = MaterialTheme.shapes.small,
                        modifier = Modifier
                            .heightIn(min = DesignTokens.MinTouchTarget)
                            .testTag("catalog_clear_filters"),
                    ) {
                        Text(stringResource(R.string.catalog_clear_filters))
                    }
                }
                Spacer(modifier = Modifier.height(10.dp))
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                Spacer(modifier = Modifier.height(10.dp))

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
                CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.5.dp)
                Spacer(modifier = Modifier.width(12.dp))
                Text(
                    text = stringResource(R.string.catalog_loading),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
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
    val ext = CodeNaviThemeTokens.colors
    val twoPane = CatalogLayoutPolicy.paneLayout(widthClass) ==
        dev.codenavi.app.core.designsystem.CatalogPaneLayout.ListDetailTwoPane
    val cardPadding = if (compactLayout) 12.dp else 14.dp
    val spacing = if (compactLayout) 8.dp else 10.dp
    LazyColumn(
        verticalArrangement = Arrangement.spacedBy(spacing),
        contentPadding = PaddingValues(bottom = 16.dp),
        modifier = Modifier.testTag("catalog_list"),
    ) {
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
            CodeNaviCard(
                contentPadding = PaddingValues(cardPadding),
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = DesignTokens.MinTouchTarget)
                    .semantics { contentDescription = a11y }
                    .clickable { onAction(CatalogAction.OpenProblem(problem.problemId)) }
                    .testTag("problem_card_${problem.problemId}"),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = "#${problem.problemId}",
                                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                text = problem.title,
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            DifficultyBadge(difficulty = problem.difficulty)
                            StatusPill(
                                text = problem.mode.wire,
                                containerColor = ext.surfaceElevated,
                                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                borderColor = MaterialTheme.colorScheme.outlineVariant,
                                mono = true,
                            )
                            problem.bestStars?.let { stars ->
                                StatusPill(
                                    text = "★ $stars/3",
                                    containerColor = ext.warnSoft,
                                    contentColor = ext.brandGold,
                                    mono = true,
                                )
                            }
                            if (twoPane) {
                                Text(
                                    text = "· Chi tiết",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                    IconButton(
                        onClick = {
                            onAction(CatalogAction.ToggleBookmark(problem.problemId, !problem.bookmarked))
                        },
                        enabled = !bookmarkBusy,
                        modifier = Modifier
                            .size(DesignTokens.MinTouchTarget)
                            .semantics { contentDescription = bookmarkLabel }
                            .testTag("problem_bookmark_${problem.problemId}"),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Star,
                            contentDescription = bookmarkLabel,
                            tint = if (problem.bookmarked) ext.brandGold else MaterialTheme.colorScheme.outline,
                            modifier = Modifier.size(22.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun Banner(text: String) {
    val ext = CodeNaviThemeTokens.colors
    Surface(
        shape = MaterialTheme.shapes.small,
        color = ext.warnSoft,
        border = BorderStroke(1.dp, ext.warn.copy(alpha = 0.35f)),
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 10.dp)
            .testTag("catalog_stale_banner"),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
        ) {
            Icon(
                imageVector = Icons.Rounded.Warning,
                contentDescription = null,
                tint = ext.warn,
                modifier = Modifier.size(16.dp),
            )
            Text(
                text = text,
                style = MaterialTheme.typography.bodySmall,
                color = ext.warn,
            )
        }
    }
}

@Composable
private fun InfoCard(text: String, tag: String) {
    CodeNaviCard(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag(tag)) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun ActionCard(text: String, actionLabel: String?, onClick: () -> Unit, tag: String) {
    CodeNaviCard(modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag(tag)) {
        Text(text = text, style = MaterialTheme.typography.bodyLarge)
        if (actionLabel != null) {
            Spacer(modifier = Modifier.height(4.dp))
            Button(
                onClick = onClick,
                shape = MaterialTheme.shapes.small,
                modifier = Modifier.heightIn(min = DesignTokens.MinTouchTarget),
            ) {
                Text(actionLabel)
            }
        }
    }
}
