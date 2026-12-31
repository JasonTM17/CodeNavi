package dev.codenavi.app.feature.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.codenavi.app.R
import dev.codenavi.app.core.designsystem.DesignTokens
import dev.codenavi.app.core.model.ErrorMapper

@Composable
fun AuthScreen(
    viewModel: AuthViewModel,
    onSignedIn: () -> Unit,
    onShowMessage: (String) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val signedIn by rememberUpdatedState(onSignedIn)
    val showMessage by rememberUpdatedState(onShowMessage)

    LaunchedEffect(viewModel) {
        viewModel.effects.collect { effect ->
            when (effect) {
                AuthUiEffect.SignedIn -> signedIn()
                is AuthUiEffect.ShowMessage -> showMessage(effect.messageKey)
            }
        }
    }

    AuthScreen(
        state = state,
        onUsernameChanged = viewModel::onUsernameChanged,
        onPasswordChanged = viewModel::onPasswordChanged,
        onDisplayNameChanged = viewModel::onDisplayNameChanged,
        onToggleMode = {
            viewModel.setMode(
                if (state.mode == AuthMode.LOGIN) AuthMode.REGISTER else AuthMode.LOGIN,
            )
        },
        onSubmit = viewModel::submit,
        modifier = modifier,
    )
}

@Composable
fun AuthScreen(
    state: AuthUiState,
    onUsernameChanged: (String) -> Unit,
    onPasswordChanged: (String) -> Unit,
    onDisplayNameChanged: (String) -> Unit,
    onToggleMode: () -> Unit,
    onSubmit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier.fillMaxSize().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = stringResource(R.string.auth_title),
                style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.testTag("auth_title"),
            )
            OutlinedTextField(
                value = state.username,
                onValueChange = onUsernameChanged,
                label = { Text(stringResource(R.string.auth_username)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag("auth_username"),
            )
            OutlinedTextField(
                value = state.password,
                onValueChange = onPasswordChanged,
                label = { Text(stringResource(R.string.auth_password)) },
                singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                modifier = Modifier.fillMaxWidth().testTag("auth_password"),
            )
            if (state.mode == AuthMode.REGISTER) {
                OutlinedTextField(
                    value = state.displayName,
                    onValueChange = onDisplayNameChanged,
                    label = { Text(stringResource(R.string.auth_display_name)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().testTag("auth_display_name"),
                )
            }
            state.errorMessageKey?.let { key ->
                Text(
                    text = ErrorMapper.vietnameseCopy(key),
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.testTag("auth_error"),
                )
            }
            Button(
                onClick = onSubmit,
                enabled = state.canSubmit,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = DesignTokens.MinTouchTarget)
                    .testTag("auth_submit"),
            ) {
                if (state.submitting) {
                    CircularProgressIndicator()
                } else {
                    Text(
                        stringResource(
                            if (state.mode == AuthMode.LOGIN) R.string.auth_login else R.string.auth_register,
                        ),
                    )
                }
            }
            OutlinedButton(
                onClick = onToggleMode,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = DesignTokens.MinTouchTarget)
                    .testTag("auth_toggle_mode"),
            ) {
                Text(
                    stringResource(
                        if (state.mode == AuthMode.LOGIN) {
                            R.string.auth_switch_to_register
                        } else {
                            R.string.auth_switch_to_login
                        },
                    ),
                )
            }
        }
    }
}
