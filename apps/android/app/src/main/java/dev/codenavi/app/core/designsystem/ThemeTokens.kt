package dev.codenavi.app.core.designsystem

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

/**
 * Semantic light/dark tokens mapped from apps/web/src/styles/design-system/tokens/themes.css.
 * Hex sources (read 2026-12-27):
 *  - Light (.cn-app): --bg #f4f6f7, --panel #ffffff, --text #141b18, --muted #535f59,
 *    --accent #047857, --on-accent #ffffff, --accent-2 #0f766e, --soft #e6f5ee,
 *    --line #e2e7e5, --line-strong #737f79, --danger #c81e3f, --on-danger #ffffff.
 *  - Dark (html[data-theme='dark'] .cn-app): --bg #0c0f12, --panel #13171c, --text #e8edf2,
 *    --muted #a3adba, --accent #6ee7b7, --on-accent #04170f, --accent-2 #5eead4,
 *    --soft #122a21, --line #252b33, --line-strong #6d7889, --danger #ffb4ab, --on-danger #3a0910.
 *  - Zinc-Obsidian web redesign (2026-12 dark theme) supersedes the dark values above; the DARK_HEX_*
 *    constants below and android-compose-tokens-v1.json both follow that live Web palette.
 *
 * Skin scope (ADR 0017 conservative default, pending owner sign-off):
 * Soft/Sketch skin axis stays Web-only in v1. Android Compose exposes ONLY light/dark themes
 * (no data-skin switcher, no palette drift from Web dark/light semantic tokens).
 */
object DesignTokens {
    const val LIGHT_HEX_BG = 0xFFF4F6F7L
    const val LIGHT_HEX_PANEL = 0xFFFFFFFFL
    const val LIGHT_HEX_TEXT = 0xFF141B18L
    const val LIGHT_HEX_MUTED = 0xFF535F59L
    const val LIGHT_HEX_ACCENT = 0xFF047857L
    const val LIGHT_HEX_ON_ACCENT = 0xFFFFFFFFL
    const val LIGHT_HEX_ACCENT_2 = 0xFF0F766EL
    const val LIGHT_HEX_SOFT = 0xFFE6F5EEL
    const val LIGHT_HEX_LINE_STRONG = 0xFF737F79L
    const val LIGHT_HEX_LINE = 0xFFE2E7E5L
    const val LIGHT_HEX_DANGER = 0xFFC81E3FL
    const val LIGHT_HEX_ON_DANGER = 0xFFFFFFFFL
    // Standalone focus ring colors matching Web :focus-visible outline var(--accent)
    // (owner sign-off #2=A, 2026-12-29). android-compose-tokens-v1.json captures
    // #00000000 for --focus-ring because primitives.css defines it as a box-shadow shorthand
    // using color-mix(..., transparent); do NOT use #00000000 as a Compose focus indicator.
    const val LIGHT_HEX_FOCUS_RING = 0xFF047857L

    const val DARK_HEX_BG = 0xFF09090BL
    const val DARK_HEX_PANEL = 0xFF111114L
    const val DARK_HEX_TEXT = 0xFFF4F4F5L
    const val DARK_HEX_TEXT_MUTED = 0xFFA1A1AAL
    const val DARK_HEX_ACCENT = 0xFFF4F4F5L
    const val DARK_HEX_ON_ACCENT = 0xFF09090BL
    const val DARK_HEX_ACCENT_2 = 0xFFD4D4D8L
    const val DARK_HEX_SOFT = 0xFF1E1E24L
    const val DARK_HEX_LINE_STRONG = 0xFF6C6C78L
    const val DARK_HEX_LINE = 0xFF232329L
    const val DARK_HEX_DANGER = 0xFFF87171L
    const val DARK_HEX_ON_DANGER = 0xFF1C0709L
    const val DARK_HEX_FOCUS_RING = 0xFFF4F4F5L

    val MinTouchTarget = 48.dp
}

private val LightColors = lightColorScheme(
    background = Color(DesignTokens.LIGHT_HEX_BG),
    surface = Color(DesignTokens.LIGHT_HEX_PANEL),
    onBackground = Color(DesignTokens.LIGHT_HEX_TEXT),
    onSurface = Color(DesignTokens.LIGHT_HEX_TEXT),
    onSurfaceVariant = Color(DesignTokens.LIGHT_HEX_MUTED),
    primary = Color(DesignTokens.LIGHT_HEX_ACCENT),
    onPrimary = Color(DesignTokens.LIGHT_HEX_ON_ACCENT),
    secondary = Color(DesignTokens.LIGHT_HEX_ACCENT_2),
    surfaceVariant = Color(DesignTokens.LIGHT_HEX_SOFT),
    outline = Color(DesignTokens.LIGHT_HEX_LINE_STRONG),
    outlineVariant = Color(DesignTokens.LIGHT_HEX_LINE),
    error = Color(DesignTokens.LIGHT_HEX_DANGER),
    onError = Color(DesignTokens.LIGHT_HEX_ON_DANGER),
)

private val DarkColors = darkColorScheme(
    background = Color(DesignTokens.DARK_HEX_BG),
    surface = Color(DesignTokens.DARK_HEX_PANEL),
    onBackground = Color(DesignTokens.DARK_HEX_TEXT),
    onSurface = Color(DesignTokens.DARK_HEX_TEXT),
    onSurfaceVariant = Color(DesignTokens.DARK_HEX_TEXT_MUTED),
    primary = Color(DesignTokens.DARK_HEX_ACCENT),
    onPrimary = Color(DesignTokens.DARK_HEX_ON_ACCENT),
    secondary = Color(DesignTokens.DARK_HEX_ACCENT_2),
    surfaceVariant = Color(DesignTokens.DARK_HEX_SOFT),
    outline = Color(DesignTokens.DARK_HEX_LINE_STRONG),
    outlineVariant = Color(DesignTokens.DARK_HEX_LINE),
    error = Color(DesignTokens.DARK_HEX_DANGER),
    onError = Color(DesignTokens.DARK_HEX_ON_DANGER),
)

val CodeNaviTypography = Typography()

@Composable
fun CodeNaviTheme(darkTheme: Boolean = false, content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColors else LightColors,
        typography = CodeNaviTypography,
        content = content,
    )
}

object WcagContrast {
    private fun channelToLinear(channel: Int): Double {
        val s = channel / 255.0
        return if (s <= 0.04045) s / 12.92 else Math.pow((s + 0.055) / 1.055, 2.4)
    }

    fun relativeLuminance(argbHex: Long): Double {
        val r = ((argbHex shr 16) and 0xFF).toInt()
        val g = ((argbHex shr 8) and 0xFF).toInt()
        val b = (argbHex and 0xFF).toInt()
        return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b)
    }

    fun contrastRatio(argbHex1: Long, argbHex2: Long): Double {
        val l1 = relativeLuminance(argbHex1)
        val l2 = relativeLuminance(argbHex2)
        val lighter = maxOf(l1, l2)
        val darker = minOf(l1, l2)
        return (lighter + 0.05) / (darker + 0.05)
    }
}
