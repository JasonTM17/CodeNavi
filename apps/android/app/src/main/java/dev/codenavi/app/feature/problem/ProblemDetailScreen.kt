package dev.codenavi.app.feature.problem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import dev.codenavi.app.core.designsystem.CodeNaviCard
import dev.codenavi.app.core.designsystem.CodeNaviThemeTokens
import dev.codenavi.app.core.designsystem.CodeNaviTopBar
import dev.codenavi.app.core.designsystem.DesignTokens
import dev.codenavi.app.core.designsystem.DifficultyBadge
import dev.codenavi.app.core.designsystem.EmeraldSubmitButton
import dev.codenavi.app.core.designsystem.StatusPill
import dev.codenavi.app.core.model.ErrorMapper

@Composable
fun ProblemDetailScreen(
    viewModel: ProblemDetailViewModel,
    onBack: () -> Unit,
    onOpenWorkspace: (problemId: Int, revisionId: String, mode: String, title: String, statement: String) -> Unit,
    onShowMessage: (String) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val openWs by rememberUpdatedState(onOpenWorkspace)
    val showMsg by rememberUpdatedState(onShowMessage)

    LaunchedEffect(viewModel) {
        viewModel.effects.collect { effect ->
            when (effect) {
                is ProblemDetailUiEffect.OpenWorkspace -> openWs(
                    effect.problemId,
                    effect.revisionId,
                    effect.mode,
                    effect.title,
                    effect.statement,
                )
                is ProblemDetailUiEffect.ShowMessage -> showMsg(effect.message)
            }
        }
    }

    ProblemDetailScreen(
        state = state,
        onBack = onBack,
        onRetry = viewModel::retry,
        onToggleBookmark = viewModel::toggleBookmark,
        onOpenWorkspace = viewModel::openWorkspace,
        modifier = modifier,
    )
}

@Composable
fun ProblemDetailScreen(
    state: ProblemDetailUiState,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onToggleBookmark: () -> Unit,
    onOpenWorkspace: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val ext = CodeNaviThemeTokens.colors
    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            CodeNaviTopBar(
                title = stringResource(R.string.problem_detail_title),
                onBack = onBack,
                backTestTag = "problem_detail_back",
            )

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            when (state) {
                is ProblemDetailUiState.Loading -> {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 56.dp)
                            .testTag("problem_detail_loading"),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.5.dp)
                        Spacer(modifier = Modifier.width(12.dp))
                        Text(
                            text = stringResource(R.string.problem_detail_loading),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }

                is ProblemDetailUiState.Error -> {
                    CodeNaviCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("problem_detail_error"),
                    ) {
                        Text(
                            text = ErrorMapper.vietnameseCopy(state.messageKey),
                            style = MaterialTheme.typography.bodyLarge,
                        )
                        if (state.canRetry) {
                            Button(
                                onClick = onRetry,
                                shape = MaterialTheme.shapes.small,
                                modifier = Modifier
                                    .heightIn(min = DesignTokens.MinTouchTarget)
                                    .testTag("problem_detail_retry"),
                            ) {
                                Text(stringResource(R.string.catalog_retry))
                            }
                        }
                    }
                }

                is ProblemDetailUiState.Content -> {
                    val summary = state.detail.summary
                    if (state.isStale) {
                        Surface(
                            shape = MaterialTheme.shapes.small,
                            color = ext.warnSoft,
                            border = BorderStroke(1.dp, ext.warn.copy(alpha = 0.35f)),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("problem_detail_stale_banner"),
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
                                    text = stringResource(R.string.catalog_stale_banner),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = ext.warn,
                                )
                            }
                        }
                    }

                    // Title & metadata header card
                    CodeNaviCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = summary.title,
                            style = MaterialTheme.typography.titleLarge,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.testTag("problem_detail_name"),
                        )
                        val progressLabel = summary.bestStars?.let { "$it/3" } ?: "-"
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            StatusPill(
                                text = "#${summary.problemId}",
                                containerColor = ext.surfaceElevated,
                                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                borderColor = MaterialTheme.colorScheme.outlineVariant,
                                mono = true,
                            )
                            DifficultyBadge(difficulty = summary.difficulty)
                            StatusPill(
                                text = summary.mode.wire,
                                containerColor = ext.surfaceElevated,
                                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                                borderColor = MaterialTheme.colorScheme.outlineVariant,
                                mono = true,
                            )
                            summary.bestStars?.let { stars ->
                                StatusPill(
                                    text = "★ $stars/3",
                                    containerColor = ext.warnSoft,
                                    contentColor = ext.brandGold,
                                    mono = true,
                                )
                            }
                        }
                        Text(
                            text = "#${summary.problemId} · ${summary.difficulty} · ${summary.mode.wire} · $progressLabel",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.testTag("problem_detail_meta"),
                        )
                    }

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        val bookmarkLabel = stringResource(
                            if (summary.bookmarked) R.string.bookmark_remove else R.string.bookmark_add,
                        )
                        OutlinedButton(
                            onClick = onToggleBookmark,
                            enabled = !state.bookmarkBusy,
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .semantics { contentDescription = bookmarkLabel }
                                .testTag("problem_detail_bookmark"),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Star,
                                contentDescription = null,
                                tint = if (summary.bookmarked) ext.brandGold else MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(bookmarkLabel)
                        }
                        EmeraldSubmitButton(
                            text = stringResource(R.string.problem_detail_open_workspace),
                            onClick = onOpenWorkspace,
                            modifier = Modifier
                                .weight(1f)
                                .testTag("problem_detail_open_workspace"),
                        )
                    }

                    CodeNaviCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = state.detail.statement.ifBlank {
                                stringResource(R.string.problem_detail_statement_empty)
                            },
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.testTag("problem_detail_statement"),
                        )
                    }
                }
            }
        }
    }
}
