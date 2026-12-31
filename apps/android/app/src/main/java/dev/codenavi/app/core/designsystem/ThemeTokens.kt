package dev.codenavi.app.core.designsystem

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Semantic light/dark tokens synced with apps/web/src/styles/design-system/tokens/themes.css
 * (Pro Zinc-Obsidian dark system + Crisp Light paper system).
 *
 * Skin scope (ADR 0017): Soft/Sketch skin axis stays Web-only in v1. Android Compose exposes
 * ONLY light/dark themes aligned with the Web dark/light semantic tokens.
 */
object DesignTokens {
    const val LIGHT_HEX_BG = 0xFFF4F6F7L
    const val LIGHT_HEX_PANEL = 0xFFFFFFFFL
    const val LIGHT_HEX_SURFACE_ELEV = 0xFFF1F5F9L
    const val LIGHT_HEX_CODE_BG = 0xFFF8FAFCL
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
    const val LIGHT_HEX_BRAND_GOLD = 0xFFB45309L
    const val LIGHT_HEX_SUBMIT = 0xFF16794BL
    const val LIGHT_HEX_ON_SUBMIT = 0xFFFFFFFFL
    const val LIGHT_HEX_OK = 0xFF047857L
    const val LIGHT_HEX_WARN = 0xFFB45309L
    // Standalone focus ring colors matching Web :focus-visible outline var(--accent)
    // (owner sign-off #2=A, 2026-12-29). Do NOT use #00000000 as a Compose focus indicator.
    const val LIGHT_HEX_FOCUS_RING = 0xFF047857L

    // Pro Zinc-Obsidian dark tokens matching Web html[data-theme='dark'] .cn-app
    const val DARK_HEX_BG = 0xFF09090BL
    const val DARK_HEX_PANEL = 0xFF111114L
    const val DARK_HEX_SURFACE_ELEV = 0xFF16161AL
    const val DARK_HEX_CODE_BG = 0xFF0D0D10L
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
    const val DARK_HEX_BRAND_GOLD = 0xFFFFA116L
    const val DARK_HEX_SUBMIT = 0xFF1B873FL
    const val DARK_HEX_ON_SUBMIT = 0xFFFFFFFFL
    const val DARK_HEX_OK = 0xFF34D399L
    const val DARK_HEX_WARN = 0xFFF5B942L
    const val DARK_HEX_FOCUS_RING = 0xFFF4F4F5L

    val MinTouchTarget = 48.dp
}

@Immutable
data class CodeNaviExtendedColors(
    val isDark: Boolean,
    val surfaceElevated: Color,
    val codeBackground: Color,
    val brandGold: Color,
    val submit: Color,
    val onSubmit: Color,
    val ok: Color,
    val warn: Color,
    val dangerSoft: Color,
    val okSoft: Color,
    val warnSoft: Color,
    val info: Color,
    val violet: Color,
)

private val LightExtendedColors = CodeNaviExtendedColors(
    isDark = false,
    surfaceElevated = Color(DesignTokens.LIGHT_HEX_SURFACE_ELEV),
    codeBackground = Color(DesignTokens.LIGHT_HEX_CODE_BG),
    brandGold = Color(DesignTokens.LIGHT_HEX_BRAND_GOLD),
    submit = Color(DesignTokens.LIGHT_HEX_SUBMIT),
    onSubmit = Color(DesignTokens.LIGHT_HEX_ON_SUBMIT),
    ok = Color(DesignTokens.LIGHT_HEX_OK),
    warn = Color(DesignTokens.LIGHT_HEX_WARN),
    dangerSoft = Color(0xFFFDECEF),
    okSoft = Color(0xFFE6F5EE),
    warnSoft = Color(0xFFFEF3C7),
    info = Color(0xFF1D4ED8),
    violet = Color(0xFF6D28D9),
)

private val DarkExtendedColors = CodeNaviExtendedColors(
    isDark = true,
    surfaceElevated = Color(DesignTokens.DARK_HEX_SURFACE_ELEV),
    codeBackground = Color(DesignTokens.DARK_HEX_CODE_BG),
    brandGold = Color(DesignTokens.DARK_HEX_BRAND_GOLD),
    submit = Color(DesignTokens.DARK_HEX_SUBMIT),
    onSubmit = Color(DesignTokens.DARK_HEX_ON_SUBMIT),
    ok = Color(DesignTokens.DARK_HEX_OK),
    warn = Color(DesignTokens.DARK_HEX_WARN),
    dangerSoft = Color(0xFF281215),
    okSoft = Color(0xFF10241C),
    warnSoft = Color(0xFF241C0E),
    info = Color(0xFF60A5FA),
    violet = Color(0xFFC4B5FD),
)

val LocalCodeNaviColors = staticCompositionLocalOf { LightExtendedColors }

private val LightColors = lightColorScheme(
    background = Color(DesignTokens.LIGHT_HEX_BG),
    surface = Color(DesignTokens.LIGHT_HEX_PANEL),
    surfaceContainerLowest = Color(DesignTokens.LIGHT_HEX_PANEL),
    surfaceContainerLow = Color(DesignTokens.LIGHT_HEX_PANEL),
    surfaceContainer = Color(DesignTokens.LIGHT_HEX_SURFACE_ELEV),
    surfaceContainerHigh = Color(DesignTokens.LIGHT_HEX_SURFACE_ELEV),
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
    surfaceContainerLowest = Color(DesignTokens.DARK_HEX_BG),
    surfaceContainerLow = Color(DesignTokens.DARK_HEX_PANEL),
    surfaceContainer = Color(DesignTokens.DARK_HEX_SURFACE_ELEV),
    surfaceContainerHigh = Color(DesignTokens.DARK_HEX_SOFT),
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

val CodeNaviShapes = Shapes(
    extraSmall = RoundedCornerShape(4.dp),
    small = RoundedCornerShape(6.dp),
    medium = RoundedCornerShape(10.dp),
    large = RoundedCornerShape(12.dp),
    extraLarge = RoundedCornerShape(16.dp),
)

val CodeNaviTypography = Typography(
    headlineSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Bold,
        fontSize = 22.sp,
        lineHeight = 28.sp,
        letterSpacing = (-0.4).sp,
    ),
    titleLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 18.sp,
        lineHeight = 24.sp,
        letterSpacing = (-0.25).sp,
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 15.sp,
        lineHeight = 21.sp,
        letterSpacing = (-0.1).sp,
    ),
    titleSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 13.sp,
        lineHeight = 18.sp,
    ),
    bodyLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 15.sp,
        lineHeight = 22.sp,
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 13.5.sp,
        lineHeight = 19.sp,
    ),
    bodySmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 12.sp,
        lineHeight = 16.sp,
    ),
    labelLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 13.5.sp,
        lineHeight = 18.sp,
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 12.sp,
        lineHeight = 16.sp,
    ),
    labelSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 11.sp,
        lineHeight = 14.sp,
    ),
)

object CodeNaviThemeTokens {
    val colors: CodeNaviExtendedColors
        @Composable get() = LocalCodeNaviColors.current
}

@Composable
fun CodeNaviTheme(darkTheme: Boolean = false, content: @Composable () -> Unit) {
    val extended = if (darkTheme) DarkExtendedColors else LightExtendedColors
    CompositionLocalProvider(LocalCodeNaviColors provides extended) {
        MaterialTheme(
            colorScheme = if (darkTheme) DarkColors else LightColors,
            shapes = CodeNaviShapes,
            typography = CodeNaviTypography,
            content = content,
        )
    }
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
