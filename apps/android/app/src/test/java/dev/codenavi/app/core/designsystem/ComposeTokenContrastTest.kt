package dev.codenavi.app.core.designsystem

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ComposeTokenContrastTest {
    @Test
    fun lightPalettePrimaryAndSupportingTextMeetWcagAA() {
        val ratios = mapOf(
            "text_on_background" to WcagContrast.contrastRatio(DesignTokens.LIGHT_HEX_TEXT, DesignTokens.LIGHT_HEX_BG),
            "text_on_panel" to WcagContrast.contrastRatio(DesignTokens.LIGHT_HEX_TEXT, DesignTokens.LIGHT_HEX_PANEL),
            "muted_on_background" to WcagContrast.contrastRatio(DesignTokens.LIGHT_HEX_MUTED, DesignTokens.LIGHT_HEX_BG),
            "muted_on_panel" to WcagContrast.contrastRatio(DesignTokens.LIGHT_HEX_MUTED, DesignTokens.LIGHT_HEX_PANEL),
            "onAccent_on_accent" to WcagContrast.contrastRatio(DesignTokens.LIGHT_HEX_ON_ACCENT, DesignTokens.LIGHT_HEX_ACCENT),
            "accent_on_panel" to WcagContrast.contrastRatio(DesignTokens.LIGHT_HEX_ACCENT, DesignTokens.LIGHT_HEX_PANEL),
            "onSubmit_on_submit" to WcagContrast.contrastRatio(DesignTokens.LIGHT_HEX_ON_SUBMIT, DesignTokens.LIGHT_HEX_SUBMIT),
        )
        println("LIGHT_WCAG_RATIOS=" + ratios.entries.joinToString(", ") { "${it.key}=${"%.2f".format(it.value)}" })
        for ((name, ratio) in ratios) {
            assertTrue("Light contrast $name=$ratio must be >= 4.5", ratio >= 4.5)
        }
        // Black on white sanity check for luminance formula accuracy (21.0).
        assertEquals(21.0, WcagContrast.contrastRatio(0xFF000000L, 0xFFFFFFFFL), 1e-6)
    }

    @Test
    fun darkPalettePrimaryAndSupportingTextMeetWcagAA() {
        val ratios = mapOf(
            "text_on_background" to WcagContrast.contrastRatio(DesignTokens.DARK_HEX_TEXT, DesignTokens.DARK_HEX_BG),
            "text_on_panel" to WcagContrast.contrastRatio(DesignTokens.DARK_HEX_TEXT, DesignTokens.DARK_HEX_PANEL),
            "muted_on_background" to WcagContrast.contrastRatio(DesignTokens.DARK_HEX_TEXT_MUTED, DesignTokens.DARK_HEX_BG),
            "muted_on_panel" to WcagContrast.contrastRatio(DesignTokens.DARK_HEX_TEXT_MUTED, DesignTokens.DARK_HEX_PANEL),
            "onAccent_on_accent" to WcagContrast.contrastRatio(DesignTokens.DARK_HEX_ON_ACCENT, DesignTokens.DARK_HEX_ACCENT),
            "accent_on_panel" to WcagContrast.contrastRatio(DesignTokens.DARK_HEX_ACCENT, DesignTokens.DARK_HEX_PANEL),
            "onSubmit_on_submit" to WcagContrast.contrastRatio(DesignTokens.DARK_HEX_ON_SUBMIT, DesignTokens.DARK_HEX_SUBMIT),
        )
        println("DARK_WCAG_RATIOS=" + ratios.entries.joinToString(", ") { "${it.key}=${"%.2f".format(it.value)}" })
        for ((name, ratio) in ratios) {
            assertTrue("Dark contrast $name=$ratio must be >= 4.5", ratio >= 4.5)
        }
    }

    @Test
    fun paletteHexValuesMatchWebThemesCssSemanticTokens() {
        fun hex(argb: Long) = "#%06X".format(argb and 0xFFFFFF)
        assertEquals("#F4F6F7", hex(DesignTokens.LIGHT_HEX_BG))
        assertEquals("#FFFFFF", hex(DesignTokens.LIGHT_HEX_PANEL))
        assertEquals("#141B18", hex(DesignTokens.LIGHT_HEX_TEXT))
        assertEquals("#047857", hex(DesignTokens.LIGHT_HEX_ACCENT))
        assertEquals("#09090B", hex(DesignTokens.DARK_HEX_BG))
        assertEquals("#111114", hex(DesignTokens.DARK_HEX_PANEL))
        assertEquals("#F4F4F5", hex(DesignTokens.DARK_HEX_TEXT))
        assertEquals("#F4F4F5", hex(DesignTokens.DARK_HEX_ACCENT))
        assertEquals(DesignTokens.LIGHT_HEX_ACCENT, DesignTokens.LIGHT_HEX_FOCUS_RING)
        assertEquals(DesignTokens.DARK_HEX_ACCENT, DesignTokens.DARK_HEX_FOCUS_RING)
    }

    @Test
    fun focusRingTokensMeetWcagInteractiveContrast() {
        val ratios = mapOf(
            "light_focus_on_bg" to WcagContrast.contrastRatio(DesignTokens.LIGHT_HEX_FOCUS_RING, DesignTokens.LIGHT_HEX_BG),
            "light_focus_on_panel" to WcagContrast.contrastRatio(DesignTokens.LIGHT_HEX_FOCUS_RING, DesignTokens.LIGHT_HEX_PANEL),
            "dark_focus_on_bg" to WcagContrast.contrastRatio(DesignTokens.DARK_HEX_FOCUS_RING, DesignTokens.DARK_HEX_BG),
            "dark_focus_on_panel" to WcagContrast.contrastRatio(DesignTokens.DARK_HEX_FOCUS_RING, DesignTokens.DARK_HEX_PANEL),
        )
        println("FOCUS_RING_WCAG_RATIOS=" + ratios.entries.joinToString(", ") { "${it.key}=${"%.2f".format(it.value)}" })
        for ((name, ratio) in ratios) {
            assertTrue("Focus ring contrast $name=$ratio must be >= 3.0", ratio >= 3.0)
        }
    }

    @Test
    fun minimumTouchTargetAndAdaptivePaneLayoutFollowSpec() {
        assertTrue(DesignTokens.MinTouchTarget >= 48.dp)
        assertEquals(48.dp, DesignTokens.MinTouchTarget)

        assertEquals(WindowWidthClass.Compact, WindowWidthClass.fromWidthDp(360))
        assertEquals(WindowWidthClass.Compact, WindowWidthClass.fromWidthDp(599))
        assertEquals(WindowWidthClass.Medium, WindowWidthClass.fromWidthDp(600))
        assertEquals(WindowWidthClass.Expanded, WindowWidthClass.fromWidthDp(840))

        assertEquals(CatalogPaneLayout.SingleColumn, CatalogLayoutPolicy.paneLayout(WindowWidthClass.Compact))
        assertEquals(1, CatalogLayoutPolicy.gridColumns(WindowWidthClass.Compact))
        assertEquals(CatalogPaneLayout.ListDetailTwoPane, CatalogLayoutPolicy.paneLayout(WindowWidthClass.Medium))
        assertEquals(2, CatalogLayoutPolicy.gridColumns(WindowWidthClass.Medium))
        assertEquals(CatalogPaneLayout.ListDetailTwoPane, CatalogLayoutPolicy.paneLayout(WindowWidthClass.Expanded))
        assertEquals(2, CatalogLayoutPolicy.gridColumns(WindowWidthClass.Expanded))
    }
}
