package dev.codenavi.app.feature.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.codenavi.app.R
import dev.codenavi.app.core.designsystem.CodeNaviCard
import dev.codenavi.app.core.designsystem.CodeNaviThemeTokens
import dev.codenavi.app.core.designsystem.DesignTokens
import dev.codenavi.app.core.designsystem.EmeraldSubmitButton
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
    val ext = CodeNaviThemeTokens.colors
    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text(
                text = stringResource(R.string.settings_title),
                style = MaterialTheme.typography.headlineSmall,
                color = MaterialTheme.colorScheme.onBackground,
                modifier = Modifier.testTag("settings_title"),
            )

            // Account / Guest status
            CodeNaviCard(modifier = Modifier.fillMaxWidth().testTag("settings_session_card")) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Person,
                        contentDescription = null,
                        tint = if (state.isGuest) MaterialTheme.colorScheme.onSurfaceVariant else ext.ok,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = stringResource(R.string.settings_session_heading),
                        style = MaterialTheme.typography.titleMedium,
                    )
                }
                Text(
                    text = if (state.isGuest) {
                        stringResource(R.string.settings_session_guest)
                    } else {
                        stringResource(R.string.settings_session_signed_in, state.accountId.orEmpty())
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag("settings_session_status"),
                )
                if (!state.isGuest) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        OutlinedButton(
                            onClick = onOpenHistory,
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("settings_history"),
                        ) {
                            Text(
                                text = stringResource(R.string.history_all_title),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        OutlinedButton(
                            onClick = onLogout,
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("settings_logout"),
                        ) {
                            Text(stringResource(R.string.settings_logout))
                        }
                    }
                } else {
                    EmeraldSubmitButton(
                        text = stringResource(R.string.settings_sign_in),
                        onClick = onSignIn,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("settings_sign_in"),
                    )
                }
            }

            // Theme preference (Light / Dark / System — no Web-only skin axis per ADR 0017)
            CodeNaviCard(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = stringResource(R.string.settings_theme_heading),
                    style = MaterialTheme.typography.titleMedium,
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    SegmentedOptionButton(
                        label = stringResource(R.string.settings_theme_system),
                        selected = state.preferences.themeMode == ThemeMode.SYSTEM,
                        onClick = { onSelectTheme(ThemeMode.SYSTEM) },
                        tag = "settings_theme_system",
                        modifier = Modifier.weight(1f),
                    )
                    SegmentedOptionButton(
                        label = stringResource(R.string.settings_theme_light),
                        selected = state.preferences.themeMode == ThemeMode.LIGHT,
                        onClick = { onSelectTheme(ThemeMode.LIGHT) },
                        tag = "settings_theme_light",
                        modifier = Modifier.weight(1f),
                    )
                    SegmentedOptionButton(
                        label = stringResource(R.string.settings_theme_dark),
                        selected = state.preferences.themeMode == ThemeMode.DARK,
                        onClick = { onSelectTheme(ThemeMode.DARK) },
                        tag = "settings_theme_dark",
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            // Language preference (System / vi / en)
            CodeNaviCard(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = stringResource(R.string.settings_language_heading),
                    style = MaterialTheme.typography.titleMedium,
                )
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    SegmentedOptionButton(
                        label = stringResource(R.string.settings_language_system),
                        selected = state.preferences.language == AppLanguage.SYSTEM,
                        onClick = { onSelectLanguage(AppLanguage.SYSTEM) },
                        tag = "settings_lang_system",
                        modifier = Modifier.weight(1f),
                    )
                    SegmentedOptionButton(
                        label = stringResource(R.string.settings_language_vi),
                        selected = state.preferences.language == AppLanguage.VI,
                        onClick = { onSelectLanguage(AppLanguage.VI) },
                        tag = "settings_lang_vi",
                        modifier = Modifier.weight(1f),
                    )
                    SegmentedOptionButton(
                        label = stringResource(R.string.settings_language_en),
                        selected = state.preferences.language == AppLanguage.EN,
                        onClick = { onSelectLanguage(AppLanguage.EN) },
                        tag = "settings_lang_en",
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            // Compact catalog layout toggle
            CodeNaviCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier.fillMaxWidth(),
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

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

            OutlinedButton(
                onClick = onResetPreferences,
                shape = MaterialTheme.shapes.small,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = DesignTokens.MinTouchTarget)
                    .testTag("settings_reset"),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Refresh,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(modifier = Modifier.width(6.dp))
                Text(stringResource(R.string.settings_reset))
            }
        }
    }
}

@Composable
private fun SegmentedOptionButton(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    tag: String,
    modifier: Modifier = Modifier,
) {
    val padding = PaddingValues(horizontal = 8.dp, vertical = 8.dp)
    if (selected) {
        Button(
            onClick = onClick,
            shape = MaterialTheme.shapes.small,
            contentPadding = padding,
            modifier = modifier
                .heightIn(min = DesignTokens.MinTouchTarget)
                .testTag(tag),
        ) {
            Text(text = label, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    } else {
        OutlinedButton(
            onClick = onClick,
            shape = MaterialTheme.shapes.small,
            contentPadding = padding,
            modifier = modifier
                .heightIn(min = DesignTokens.MinTouchTarget)
                .testTag(tag),
        ) {
            Text(text = label, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
