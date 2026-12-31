package dev.codenavi.app.feature.history

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.codenavi.app.R
import dev.codenavi.app.core.designsystem.CodeNaviCard
import dev.codenavi.app.core.designsystem.CodeNaviTopBar
import dev.codenavi.app.core.designsystem.DesignTokens
import dev.codenavi.app.core.designsystem.VerdictBadge
import dev.codenavi.app.core.model.ErrorMapper

@Composable
fun SubmissionHistoryScreen(
    viewModel: SubmissionHistoryViewModel,
    problemId: Int? = null,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    SubmissionHistoryScreen(
        state = state,
        problemId = problemId,
        onReload = { viewModel.load(reset = true) },
        onLoadMore = { viewModel.load(reset = false) },
        onBack = onBack,
        modifier = modifier,
    )
}

@Composable
fun SubmissionHistoryScreen(
    state: SubmissionHistoryUiState,
    problemId: Int?,
    onReload: () -> Unit,
    onLoadMore: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            CodeNaviTopBar(
                title = if (problemId != null) {
                    stringResource(R.string.history_title, problemId)
                } else {
                    stringResource(R.string.history_all_title)
                },
                onBack = onBack,
                titleTestTag = "history_title",
            )

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            when (state) {
                SubmissionHistoryUiState.Loading -> CircularProgressIndicator(
                    modifier = Modifier
                        .size(24.dp)
                        .testTag("history_loading"),
                    strokeWidth = 2.5.dp,
                )
                SubmissionHistoryUiState.Empty -> CodeNaviCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = stringResource(R.string.history_empty),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.testTag("history_empty"),
                    )
                }
                is SubmissionHistoryUiState.AuthRequired -> {
                    CodeNaviCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = ErrorMapper.vietnameseCopy(state.messageKey),
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.testTag("history_auth_required"),
                        )
                        OutlinedButton(
                            onClick = onBack,
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier.heightIn(min = DesignTokens.MinTouchTarget),
                        ) {
                            Text(stringResource(R.string.nav_back))
                        }
                    }
                }
                is SubmissionHistoryUiState.Error -> {
                    CodeNaviCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = ErrorMapper.vietnameseCopy(state.messageKey),
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.testTag("history_error"),
                        )
                        OutlinedButton(
                            onClick = onReload,
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("history_retry"),
                        ) {
                            Text(stringResource(R.string.history_retry))
                        }
                    }
                }
                is SubmissionHistoryUiState.Content -> {
                    for (row in state.rows) {
                        SubmissionHistoryRowCard(row)
                    }
                    if (state.hasMore) {
                        OutlinedButton(
                            onClick = onLoadMore,
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("history_load_more"),
                        ) {
                            Text(stringResource(R.string.history_load_more))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SubmissionHistoryRowCard(row: SubmissionHistoryRow) {
    CodeNaviCard(
        contentPadding = PaddingValues(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("history_row_${row.recordId}"),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                text = stringResource(R.string.history_row_title, row.problemId, row.verdictLabel),
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
            )
            VerdictBadge(verdict = row.verdictLabel)
        }
        Text(
            text = stringResource(
                R.string.history_row_meta,
                row.createdAt.take(10),
                row.timeMs.toString(),
                row.stars?.toString().orEmpty(),
            ),
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
