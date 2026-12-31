package dev.codenavi.app.core.designsystem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.codenavi.app.R

/**
 * Architectural Prism Compass brand mark matching apps/web/src/assets/codenavi.svg
 * and res/drawable/ic_launcher.xml.
 */
@Composable
fun PrismCompassMark(
    modifier: Modifier = Modifier,
    size: Dp = 32.dp,
) {
    val gold = Color(0xFFFFA116)
    val slate = Color(0xFFA1A1AA)
    val emerald = Color(0xFF34D399)
    val obsidian = Color(0xFF111114)
    val border = Color(0xFF27272F)
    val chevron = Color(0xFF3F3F46)

    Canvas(modifier = modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val r = w * 0.22f
        drawRoundRect(
            color = obsidian,
            cornerRadius = CornerRadius(r, r),
        )
        drawRoundRect(
            color = border,
            cornerRadius = CornerRadius(r, r),
            style = Stroke(width = (w * 0.045f).coerceAtLeast(1f)),
        )
        val strokeW = (w * 0.06f).coerceAtLeast(1.2f)
        val leftChev = Path().apply {
            moveTo(w * 0.34f, h * 0.30f)
            lineTo(w * 0.16f, h * 0.50f)
            lineTo(w * 0.34f, h * 0.70f)
        }
        val rightChev = Path().apply {
            moveTo(w * 0.66f, h * 0.30f)
            lineTo(w * 0.84f, h * 0.50f)
            lineTo(w * 0.66f, h * 0.70f)
        }
        val chevStyle = Stroke(width = strokeW, cap = StrokeCap.Round, join = StrokeJoin.Round)
        drawPath(leftChev, color = chevron, style = chevStyle)
        drawPath(rightChev, color = chevron, style = chevStyle)

        val neBlade = Path().apply {
            moveTo(w * 0.74f, h * 0.26f)
            lineTo(w * 0.56f, h * 0.56f)
            lineTo(w * 0.44f, h * 0.44f)
            close()
        }
        val swBlade = Path().apply {
            moveTo(w * 0.26f, h * 0.74f)
            lineTo(w * 0.44f, h * 0.44f)
            lineTo(w * 0.56f, h * 0.56f)
            close()
        }
        drawPath(neBlade, color = gold)
        drawPath(swBlade, color = slate)
        drawCircle(color = obsidian, radius = w * 0.095f, center = Offset(w * 0.5f, h * 0.5f))
        drawCircle(color = emerald, radius = w * 0.055f, center = Offset(w * 0.5f, h * 0.5f))
    }
}

/**
 * Architectural hairline-bordered card with flat obsidian/paper elevation.
 */
@Composable
fun CodeNaviCard(
    modifier: Modifier = Modifier,
    containerColor: Color = MaterialTheme.colorScheme.surface,
    borderColor: Color = MaterialTheme.colorScheme.outlineVariant,
    contentPadding: PaddingValues = PaddingValues(16.dp),
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = MaterialTheme.shapes.medium
    val border = BorderStroke(1.dp, borderColor)
    if (onClick != null) {
        Surface(
            onClick = onClick,
            modifier = modifier,
            shape = shape,
            color = containerColor,
            border = border,
            tonalElevation = 0.dp,
        ) {
            Column(
                modifier = Modifier.padding(contentPadding),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                content = content,
            )
        }
    } else {
        Surface(
            modifier = modifier,
            shape = shape,
            color = containerColor,
            border = border,
            tonalElevation = 0.dp,
        ) {
            Column(
                modifier = Modifier.padding(contentPadding),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                content = content,
            )
        }
    }
}

@Composable
fun StatusPill(
    text: String,
    containerColor: Color,
    contentColor: Color,
    modifier: Modifier = Modifier,
    borderColor: Color = containerColor,
    mono: Boolean = false,
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(6.dp),
        color = containerColor,
        border = BorderStroke(1.dp, borderColor),
        tonalElevation = 0.dp,
    ) {
        Text(
            text = text,
            color = contentColor,
            style = MaterialTheme.typography.labelSmall.copy(
                fontFamily = if (mono) FontFamily.Monospace else FontFamily.SansSerif,
                fontWeight = FontWeight.SemiBold,
            ),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}

@Composable
fun DifficultyBadge(
    difficulty: String,
    modifier: Modifier = Modifier,
) {
    val ext = CodeNaviThemeTokens.colors
    val norm = difficulty.trim().lowercase()
    val (bg, fg, border) = when {
        norm.contains("easy") || norm.contains("cơ bản") -> Triple(ext.okSoft, ext.ok, ext.ok.copy(alpha = 0.35f))
        norm.contains("medium") || norm.contains("trung") -> Triple(ext.warnSoft, ext.warn, ext.warn.copy(alpha = 0.35f))
        norm.contains("hard") || norm.contains("nâng") || norm.contains("khó") -> Triple(
            ext.dangerSoft,
            MaterialTheme.colorScheme.error,
            MaterialTheme.colorScheme.error.copy(alpha = 0.35f),
        )
        else -> Triple(
            ext.surfaceElevated,
            MaterialTheme.colorScheme.onSurfaceVariant,
            MaterialTheme.colorScheme.outlineVariant,
        )
    }
    StatusPill(
        text = difficulty,
        containerColor = bg,
        contentColor = fg,
        borderColor = border,
        modifier = modifier,
    )
}

@Composable
fun VerdictBadge(
    verdict: String,
    modifier: Modifier = Modifier,
) {
    val ext = CodeNaviThemeTokens.colors
    val norm = verdict.trim().uppercase()
    val (bg, fg, border) = when {
        norm == "AC" || norm.contains("ACCEPTED") || norm.contains("PASS") ->
            Triple(ext.okSoft, ext.ok, ext.ok.copy(alpha = 0.4f))
        norm == "TLE" || norm == "MLE" || norm.contains("PENDING") || norm.contains("RUNNING") ->
            Triple(ext.warnSoft, ext.warn, ext.warn.copy(alpha = 0.4f))
        norm == "WA" || norm == "RE" || norm == "CE" || norm.contains("FAIL") || norm.contains("ERROR") ->
            Triple(ext.dangerSoft, MaterialTheme.colorScheme.error, MaterialTheme.colorScheme.error.copy(alpha = 0.4f))
        else ->
            Triple(ext.surfaceElevated, MaterialTheme.colorScheme.onSurfaceVariant, MaterialTheme.colorScheme.outlineVariant)
    }
    StatusPill(
        text = verdict,
        containerColor = bg,
        contentColor = fg,
        borderColor = border,
        mono = true,
        modifier = modifier,
    )
}

@Composable
fun EmeraldSubmitButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val ext = CodeNaviThemeTokens.colors
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = MaterialTheme.shapes.small,
        colors = ButtonDefaults.buttonColors(
            containerColor = ext.submit,
            contentColor = ext.onSubmit,
        ),
        modifier = modifier.heightIn(min = DesignTokens.MinTouchTarget),
    ) {
        Text(text = text, style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
fun CodeNaviTopBar(
    title: String,
    onBack: (() -> Unit)? = null,
    backTestTag: String? = null,
    titleTestTag: String? = null,
    trailing: (@Composable () -> Unit)? = null,
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        if (onBack != null) {
            IconButton(
                onClick = onBack,
                modifier = Modifier
                    .size(DesignTokens.MinTouchTarget)
                    .let { if (backTestTag != null) it.testTag(backTestTag) else it },
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = stringResource(R.string.nav_back),
                    tint = MaterialTheme.colorScheme.onBackground,
                )
            }
            Spacer(modifier = Modifier.width(4.dp))
        }
        Text(
            text = title,
            style = MaterialTheme.typography.headlineSmall,
            color = MaterialTheme.colorScheme.onBackground,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .let { if (titleTestTag != null) it.testTag(titleTestTag) else it },
        )
        if (trailing != null) {
            Spacer(modifier = Modifier.width(8.dp))
            trailing()
        }
    }
}
