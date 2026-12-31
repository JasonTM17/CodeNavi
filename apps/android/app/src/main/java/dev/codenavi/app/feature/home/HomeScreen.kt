package dev.codenavi.app.feature.home

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.codenavi.app.R
import dev.codenavi.app.core.designsystem.CodeNaviCard
import dev.codenavi.app.core.designsystem.CodeNaviThemeTokens
import dev.codenavi.app.core.designsystem.DesignTokens
import dev.codenavi.app.core.designsystem.EmeraldSubmitButton
import dev.codenavi.app.core.designsystem.PrismCompassMark
import dev.codenavi.app.core.designsystem.StatusPill
import dev.codenavi.app.feature.learning.GameSubject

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
    val ext = CodeNaviThemeTokens.colors
    Surface(modifier = modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            // Brand Hero Bar
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                PrismCompassMark(size = 38.dp)
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.home_title),
                        style = MaterialTheme.typography.headlineSmall,
                        color = MaterialTheme.colorScheme.onBackground,
                        modifier = Modifier.testTag("home_title"),
                    )
                    Text(
                        text = "Algorithm · SQL · System Design · Patterns",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            // Session & Quick Actions Card
            CodeNaviCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Person,
                        contentDescription = null,
                        tint = if (state.accountId != null) ext.ok else MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(20.dp),
                    )
                    Text(
                        text = if (state.accountId == null) {
                            stringResource(R.string.settings_session_guest)
                        } else {
                            stringResource(R.string.settings_session_signed_in, state.accountId)
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("home_session_status"),
                    )
                    if (state.accountId != null) {
                        StatusPill(
                            text = "PRO",
                            containerColor = ext.okSoft,
                            contentColor = ext.ok,
                            mono = true,
                        )
                    }
                }

                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

                EmeraldSubmitButton(
                    text = stringResource(R.string.nav_catalog),
                    onClick = onOpenCatalog,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("home_open_catalog"),
                )

                Row(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    state.continueProblemId?.let { pid ->
                        OutlinedButton(
                            onClick = { onContinueProblem(pid) },
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier
                                .weight(1f)
                                .heightIn(min = DesignTokens.MinTouchTarget)
                                .testTag("home_continue_problem"),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.PlayArrow,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = stringResource(R.string.problem_detail_open_workspace),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    OutlinedButton(
                        onClick = onOpenSettings,
                        shape = MaterialTheme.shapes.small,
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = DesignTokens.MinTouchTarget)
                            .testTag("home_open_settings"),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Settings,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = stringResource(R.string.nav_settings),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            // 4-Pillar Engineering Track Hub (Algorithm, SQL, Design Patterns, System Design)
            val subjects = GameSubject.entries
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                subjects.chunked(2).forEach { pair ->
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        pair.forEach { subject ->
                            PillarHubCard(
                                subject = subject,
                                onClick = onOpenCatalog,
                                modifier = Modifier.weight(1f),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PillarHubCard(
    subject: GameSubject,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val ext = CodeNaviThemeTokens.colors
    val (accent, codeLabel) = when (subject) {
        GameSubject.ALGORITHM -> ext.ok to "DSA"
        GameSubject.SQL -> ext.info to "SQL"
        GameSubject.DESIGN_PATTERNS -> ext.violet to "OOP"
        GameSubject.SYSTEM_DESIGN -> ext.brandGold to "SYS"
    }
    CodeNaviCard(
        onClick = onClick,
        contentPadding = PaddingValues(14.dp),
        modifier = modifier.heightIn(min = 96.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(accent),
                )
                Text(
                    text = codeLabel,
                    style = MaterialTheme.typography.labelSmall.copy(
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.Bold,
                    ),
                    color = accent,
                )
            }
            Icon(
                imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(16.dp),
            )
        }
        Spacer(modifier = Modifier.height(2.dp))
        Text(
            text = subject.displayName,
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
