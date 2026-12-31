package dev.codenavi.app.feature.history

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.codenavi.app.R
import dev.codenavi.app.core.designsystem.DesignTokens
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
            Text(
                text = if (problemId != null) {
                    stringResource(R.string.history_title, problemId)
                } else {
                    stringResource(R.string.history_all_title)
                },
                style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.testTag("history_title"),
            )

            when (state) {
                SubmissionHistoryUiState.Loading -> CircularProgressIndicator(
                    modifier = Modifier.testTag("history_loading"),
                )
                SubmissionHistoryUiState.Empty -> Text(
                    text = stringResource(R.string.history_empty),
                    style = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.testTag("history_empty"),
                )
                is SubmissionHistoryUiState.AuthRequired -> {
                    Text(
                        text = ErrorMapper.vietnameseCopy(state.messageKey),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.testTag("history_auth_required"),
                    )
                    OutlinedButton(
                        onClick = onBack,
                        modifier = Modifier.heightIn(min = DesignTokens.MinTouchTarget),
                    ) {
                        Text(stringResource(R.string.nav_back))
                    }
                }
                is SubmissionHistoryUiState.Error -> {
                    Text(
                        text = ErrorMapper.vietnameseCopy(state.messageKey),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.testTag("history_error"),
                    )
                    OutlinedButton(
                        onClick = onReload,
                        modifier = Modifier
                            .heightIn(min = DesignTokens.MinTouchTarget)
                            .testTag("history_retry"),
                    ) {
                        Text(stringResource(R.string.history_retry))
                    }
                }
                is SubmissionHistoryUiState.Content -> {
                    for (row in state.rows) {
                        SubmissionHistoryRowCard(row)
                    }
                    if (state.hasMore) {
                        OutlinedButton(
                            onClick = onLoadMore,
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

            if (state !is SubmissionHistoryUiState.AuthRequired) {
                OutlinedButton(
                    onClick = onBack,
                    modifier = Modifier.heightIn(min = DesignTokens.MinTouchTarget),
                ) {
                    Text(stringResource(R.string.nav_back))
                }
            }
        }
    }
}

@Composable
private fun SubmissionHistoryRowCard(row: SubmissionHistoryRow) {
    Card(modifier = Modifier.fillMaxWidth().testTag("history_row_${row.recordId}")) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = stringResource(R.string.history_row_title, row.problemId, row.verdictLabel),
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                text = stringResource(
                    R.string.history_row_meta,
                    row.createdAt.take(10),
                    row.timeMs.toString(),
                    row.stars?.toString().orEmpty(),
                ),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
