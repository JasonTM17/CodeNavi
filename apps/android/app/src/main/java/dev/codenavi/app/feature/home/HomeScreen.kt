package dev.codenavi.app.feature.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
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

@Composable
fun HomeScreen(
    viewModel: HomeViewModel,
    onOpenCatalog: () -> Unit,
    onOpenSettings: () -> Unit,
    onContinueProblem: (Int) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    HomeScreen(
        state = state,
        onOpenCatalog = onOpenCatalog,
        onOpenSettings = onOpenSettings,
        onContinueProblem = onContinueProblem,
        modifier = modifier,
    )
}

@Composable
fun HomeScreen(
    state: HomeUiState,
    onOpenCatalog: () -> Unit,
    onOpenSettings: () -> Unit,
    onContinueProblem: (Int) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(
                text = stringResource(R.string.home_title),
                style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.testTag("home_title"),
            )

            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = if (state.accountId == null) {
                            stringResource(R.string.settings_session_guest)
                        } else {
                            stringResource(R.string.settings_session_signed_in, state.accountId)
                        },
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.testTag("home_session_status"),
                    )
                    Button(
                        onClick = onOpenCatalog,
                        modifier = Modifier
                            .heightIn(min = DesignTokens.MinTouchTarget)
                            .testTag("home_open_catalog"),
                    ) {
                        Text(stringResource(R.string.nav_catalog))
                    }
                    state.continueProblemId?.let { pid ->
                        OutlinedButton(
                            onClick = { onContinueProblem(pid) },
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("home_continue_problem"),
                        ) {
                            Text(stringResource(R.string.problem_detail_open_workspace))
                        }
                    }
                    OutlinedButton(
                        onClick = onOpenSettings,
                        modifier = Modifier
                            .heightIn(min = DesignTokens.MinTouchTarget)
                            .testTag("home_open_settings"),
                    ) {
                        Text(stringResource(R.string.nav_settings))
                    }
                }
            }
        }
    }
}
