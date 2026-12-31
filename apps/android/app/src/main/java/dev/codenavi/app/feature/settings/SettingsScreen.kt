package dev.codenavi.app.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.codenavi.app.R
import dev.codenavi.app.core.designsystem.DesignTokens
import dev.codenavi.app.core.preferences.AppLanguage
import dev.codenavi.app.core.preferences.ThemeMode

@Composable
fun SettingsScreen(
    viewModel: SettingsViewModel,
    onSignIn: () -> Unit = {},
    onOpenHistory: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    SettingsScreen(
        state = state,
        onSelectTheme = viewModel::setThemeMode,
        onSelectLanguage = viewModel::setLanguage,
        onToggleCompactLayout = viewModel::setCompactCatalogLayout,
        onResetPreferences = viewModel::resetPreferences,
        onLogout = viewModel::logout,
        onSignIn = onSignIn,
        onOpenHistory = onOpenHistory,
        modifier = modifier,
    )
}

@Composable
fun SettingsScreen(
    state: SettingsUiState,
    onSelectTheme: (ThemeMode) -> Unit,
    onSelectLanguage: (AppLanguage) -> Unit,
    onToggleCompactLayout: (Boolean) -> Unit,
    onResetPreferences: () -> Unit,
    onLogout: () -> Unit,
    onSignIn: () -> Unit = {},
    onOpenHistory: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(
                text = stringResource(R.string.settings_title),
                style = MaterialTheme.typography.headlineSmall,
                modifier = Modifier.testTag("settings_title"),
            )

            // Account / Guest status
            Card(modifier = Modifier.fillMaxWidth().testTag("settings_session_card")) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = stringResource(R.string.settings_session_heading),
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Text(
                        text = if (state.isGuest) {
                            stringResource(R.string.settings_session_guest)
                        } else {
                            stringResource(R.string.settings_session_signed_in, state.accountId.orEmpty())
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.testTag("settings_session_status"),
                    )
                    if (!state.isGuest) {
                        OutlinedButton(
                            onClick = onLogout,
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("settings_logout"),
                        ) {
                            Text(stringResource(R.string.settings_logout))
                        }
                        OutlinedButton(
                            onClick = onOpenHistory,
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("settings_history"),
                        ) {
                            Text(stringResource(R.string.history_all_title))
                        }
                    } else {
                        OutlinedButton(
                            onClick = onSignIn,
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("settings_sign_in"),
                        ) {
                            Text(stringResource(R.string.settings_sign_in))
                        }
                    }
                }
            }

            // Theme preference (Light / Dark / System — no Web-only skin axis per ADR 0017)
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = stringResource(R.string.settings_theme_heading),
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        ThemeOptionButton(
                            label = stringResource(R.string.settings_theme_system),
                            selected = state.preferences.themeMode == ThemeMode.SYSTEM,
                            onClick = { onSelectTheme(ThemeMode.SYSTEM) },
                            tag = "settings_theme_system",
                        )
                        ThemeOptionButton(
                            label = stringResource(R.string.settings_theme_light),
                            selected = state.preferences.themeMode == ThemeMode.LIGHT,
                            onClick = { onSelectTheme(ThemeMode.LIGHT) },
                            tag = "settings_theme_light",
                        )
                        ThemeOptionButton(
                            label = stringResource(R.string.settings_theme_dark),
                            selected = state.preferences.themeMode == ThemeMode.DARK,
                            onClick = { onSelectTheme(ThemeMode.DARK) },
                            tag = "settings_theme_dark",
                        )
                    }
                }
            }

            // Language preference (System / vi / en)
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = stringResource(R.string.settings_language_heading),
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        ThemeOptionButton(
                            label = stringResource(R.string.settings_language_system),
                            selected = state.preferences.language == AppLanguage.SYSTEM,
                            onClick = { onSelectLanguage(AppLanguage.SYSTEM) },
                            tag = "settings_lang_system",
                        )
                        ThemeOptionButton(
                            label = stringResource(R.string.settings_language_vi),
                            selected = state.preferences.language == AppLanguage.VI,
                            onClick = { onSelectLanguage(AppLanguage.VI) },
                            tag = "settings_lang_vi",
                        )
                        ThemeOptionButton(
                            label = stringResource(R.string.settings_language_en),
                            selected = state.preferences.language == AppLanguage.EN,
                            onClick = { onSelectLanguage(AppLanguage.EN) },
                            tag = "settings_lang_en",
                        )
                    }
                }
            }

            // Compact catalog layout toggle
            Card(modifier = Modifier.fillMaxWidth()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                ) {
                    Text(
                        text = stringResource(R.string.settings_compact_layout),
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.weight(1f),
                    )
                    Switch(
                        checked = state.preferences.compactCatalogLayout,
                        onCheckedChange = onToggleCompactLayout,
                        modifier = Modifier.testTag("settings_compact_toggle"),
                    )
                }
            }

            HorizontalDivider()

            OutlinedButton(
                onClick = onResetPreferences,
                modifier = Modifier
                    .heightIn(min = DesignTokens.MinTouchTarget)
                    .testTag("settings_reset"),
            ) {
                Text(stringResource(R.string.settings_reset))
            }
        }
    }
}

@Composable
private fun ThemeOptionButton(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    tag: String,
) {
    if (selected) {
        Button(
            onClick = onClick,
            modifier = Modifier
                .heightIn(min = DesignTokens.MinTouchTarget)
                .testTag(tag),
        ) {
            Text(label)
        }
    } else {
        OutlinedButton(
            onClick = onClick,
            modifier = Modifier
                .heightIn(min = DesignTokens.MinTouchTarget)
                .testTag(tag),
        ) {
            Text(label)
        }
    }
}
