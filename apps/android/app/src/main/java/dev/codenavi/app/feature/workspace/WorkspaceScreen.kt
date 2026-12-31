package dev.codenavi.app.feature.workspace

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.codenavi.app.R
import dev.codenavi.app.core.designsystem.DesignTokens

@Composable
fun WorkspaceScreen(
    viewModel: WorkspaceViewModel,
    modifier: Modifier = Modifier,
    onNavigateToProblem: (Int) -> Unit = {},
    onNavigateToHistory: (Int) -> Unit = {},
    onShowMessage: (String) -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val navToProblem by rememberUpdatedState(onNavigateToProblem)
    val navToHistory by rememberUpdatedState(onNavigateToHistory)
    val showMessage by rememberUpdatedState(onShowMessage)

    // One-shot effects only: Channel-backed, never replayed from state after rotation/recreation.
    LaunchedEffect(viewModel) {
        viewModel.effects.collect { effect ->
            when (effect) {
                is WorkspaceUiEffect.NavigateToProblem -> navToProblem(effect.problemId)
                is WorkspaceUiEffect.NavigateToHistory -> navToHistory(effect.problemId)
                is WorkspaceUiEffect.ShowMessage -> showMessage(effect.messageKey)
            }
        }
    }

    WorkspaceScreen(
        state = state,
        onTextChanged = { text, cursor, selectionEnd ->
            viewModel.onTextChanged(text, cursor, selectionEnd)
        },
        onSave = viewModel::persistNow,
        onSubmit = viewModel::submit,
        modifier = modifier,
    )
}

@Composable
fun WorkspaceScreen(
    state: WorkspaceUiState,
    onTextChanged: (String, Int, Int) -> Unit,
    onSave: () -> Unit,
    onSubmit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (state.problemTitle.isNotBlank()) {
                Text(
                    text = state.problemTitle,
                    style = MaterialTheme.typography.headlineSmall,
                    modifier = Modifier.testTag("workspace_title"),
                )
            }
            if (state.mode.isNotBlank()) {
                Text(
                    text = state.mode,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag("workspace_mode"),
                )
            }

            state.errorMessage?.let { message ->
                ErrorBanner(message)
            }

            if (!state.loaded) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 56.dp)
                        .testTag("workspace_loading"),
                ) {
                    CircularProgressIndicator()
                    Spacer(modifier = Modifier.width(12.dp))
                    Text(stringResource(R.string.workspace_loading))
                }
            } else {
                if (state.problemStatement.isNotBlank()) {
                    Text(
                        text = state.problemStatement,
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.testTag("workspace_statement"),
                    )
                }

                DraftEditor(state = state, onTextChanged = onTextChanged)

                val saving = state.pendingSave || state.dirty
                Text(
                    text = stringResource(
                        if (saving) R.string.workspace_status_saving else R.string.workspace_status_saved,
                    ),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag("workspace_save_status"),
                )

                Row(
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    OutlinedButton(
                        onClick = onSave,
                        enabled = saving,
                        modifier = Modifier
                            .heightIn(min = DesignTokens.MinTouchTarget)
                            .testTag("workspace_save"),
                    ) {
                        Text(stringResource(R.string.workspace_save))
                    }
                    Button(
                        onClick = onSubmit,
                        enabled = !state.submitting,
                        modifier = Modifier
                            .heightIn(min = DesignTokens.MinTouchTarget)
                            .testTag("workspace_submit"),
                    ) {
                        Text(stringResource(R.string.workspace_submit))
                    }
                }
            }
        }
    }
}

@Composable
private fun DraftEditor(
    state: WorkspaceUiState,
    onTextChanged: (String, Int, Int) -> Unit,
) {
    var value by remember { mutableStateOf(state.toTextFieldValue()) }
    // Re-sync only when the ViewModel state moved (restore/rotation); user edits stay untouched.
    LaunchedEffect(state.text, state.cursorPosition, state.selectionEnd) {
        val synced = state.toTextFieldValue()
        if (value.text != synced.text || value.selection != synced.selection) {
            value = synced
        }
    }
    OutlinedTextField(
        value = value,
        onValueChange = { updated ->
            value = updated
            onTextChanged(updated.text, updated.selection.start, updated.selection.end)
        },
        label = { Text(stringResource(R.string.workspace_editor_label)) },
        textStyle = TextStyle(fontFamily = FontFamily.Monospace),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 200.dp)
            .testTag("workspace_editor"),
    )
}

@Composable
private fun ErrorBanner(message: String) {
    Surface(
        color = MaterialTheme.colorScheme.error,
        contentColor = MaterialTheme.colorScheme.onError,
        shape = MaterialTheme.shapes.medium,
        modifier = Modifier
            .fillMaxWidth()
            .semantics { liveRegion = LiveRegionMode.Polite }
            .testTag("workspace_error"),
    ) {
        Text(
            text = message,
            modifier = Modifier.padding(12.dp),
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

private fun WorkspaceUiState.toTextFieldValue(): TextFieldValue {
    val length = text.length
    val start = cursorPosition.coerceIn(0, length)
    val end = if (selectionEnd in 0..length) selectionEnd else start
    return TextFieldValue(text = text, selection = TextRange(start, end))
}
