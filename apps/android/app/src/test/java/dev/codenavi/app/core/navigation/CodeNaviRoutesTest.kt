package dev.codenavi.app.core.navigation

import dev.codenavi.app.core.preferences.AppLanguage
import dev.codenavi.app.core.preferences.ThemeMode
import dev.codenavi.app.core.preferences.resolveEffectiveDarkTheme
import dev.codenavi.app.core.preferences.resolveEffectiveLanguageTag
import dev.codenavi.app.feature.workspace.WorkspaceViewModel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CodeNaviRoutesTest {
    @Test
    fun typedRoutesBuildExpectedPatternsAndRejectInvalidIds() {
        assertEquals(setOf("home", "catalog", "settings"), CodeNaviRoutes.TOP_LEVEL_ROUTES)
        assertEquals("problem/42", CodeNaviRoutes.problemDetail(42))
        assertEquals("history/42", CodeNaviRoutes.history(42))
        assertTrue(CodeNaviRoutes.HISTORY_PATTERN.startsWith("${WorkspaceViewModel.HISTORY_ROUTE}/"))
        assertEquals(
            "workspace/42?revisionId=rev-1&mode=stdin_stdout",
            CodeNaviRoutes.workspace(42, "rev-1", "stdin_stdout"),
        )
        assertEquals(
            "workspace/7?revisionId=rev-7&mode=",
            CodeNaviRoutes.workspace(7, "", ""),
        )
        assertEquals(
            "workspace/9?revisionId=rev%20with%20space&mode=sql_query",
            CodeNaviRoutes.workspace(9, "rev with space", "sql_query"),
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun problemDetailRejectsZeroId() {
        CodeNaviRoutes.problemDetail(0)
    }

    @Test(expected = IllegalArgumentException::class)
    fun historyRejectsNegativeId() {
        CodeNaviRoutes.history(-5)
    }

    @Test(expected = IllegalArgumentException::class)
    fun workspaceRejectsZeroId() {
        CodeNaviRoutes.workspace(0, "rev-1")
    }

    @Test
    fun workspaceRouteCarriesProblemTitleAndStatementForTheWiredWorkspace() {
        assertEquals(
            "workspace/42?revisionId=rev-1&mode=sql_query&title=B%C3%A0i%20SQL&statement=SELECT%201",
            CodeNaviRoutes.workspace(42, "rev-1", "sql_query", "Bài SQL", "SELECT 1"),
        )
        assertEquals("auth", CodeNaviRoutes.AUTH)
        assertEquals("history", CodeNaviRoutes.HISTORY_ALL)
        assertTrue(CodeNaviRoutes.WORKSPACE_PATTERN.contains("title={title}"))
        assertTrue(CodeNaviRoutes.WORKSPACE_PATTERN.contains("statement={statement}"))
    }

    @Test
    fun effectiveThemeAndLanguageResolutionFollowLockedFourCombos() {
        assertFalse(resolveEffectiveDarkTheme(ThemeMode.LIGHT, systemInDarkTheme = true))
        assertTrue(resolveEffectiveDarkTheme(ThemeMode.DARK, systemInDarkTheme = false))
        assertTrue(resolveEffectiveDarkTheme(ThemeMode.SYSTEM, systemInDarkTheme = true))
        assertFalse(resolveEffectiveDarkTheme(ThemeMode.SYSTEM, systemInDarkTheme = false))

        assertEquals("vi", resolveEffectiveLanguageTag(AppLanguage.VI, systemTag = "en-US"))
        assertEquals("en", resolveEffectiveLanguageTag(AppLanguage.EN, systemTag = "vi-VN"))
        assertEquals("en", resolveEffectiveLanguageTag(AppLanguage.SYSTEM, systemTag = "en-US"))
        assertEquals("en", resolveEffectiveLanguageTag(AppLanguage.SYSTEM, systemTag = "en_GB"))
        assertEquals("vi", resolveEffectiveLanguageTag(AppLanguage.SYSTEM, systemTag = "vi-VN"))
        assertEquals("vi", resolveEffectiveLanguageTag(AppLanguage.SYSTEM, systemTag = "fr-FR"))
    }
}
