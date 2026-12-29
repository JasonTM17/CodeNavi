package dev.codenavi.app.core.navigation

import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import dev.codenavi.app.feature.workspace.WorkspaceViewModel

/**
 * Typed route definitions for the CodeNavi Compose NavHost graph.
 * Reserves [WorkspaceViewModel.HISTORY_ROUTE] (`"history"`) for post-submit navigation.
 */
object CodeNaviRoutes {
    const val HOME = "home"
    const val CATALOG = "catalog"
    const val SETTINGS = "settings"

    const val ARG_PROBLEM_ID = "problemId"
    const val ARG_REVISION_ID = "revisionId"
    const val ARG_MODE = "mode"

    const val PROBLEM_DETAIL_PATTERN = "problem/{$ARG_PROBLEM_ID}"
    const val WORKSPACE_PATTERN =
        "workspace/{$ARG_PROBLEM_ID}?$ARG_REVISION_ID={$ARG_REVISION_ID}&$ARG_MODE={$ARG_MODE}"
    const val HISTORY_PATTERN = "${WorkspaceViewModel.HISTORY_ROUTE}/{$ARG_PROBLEM_ID}"

    val TOP_LEVEL_ROUTES: Set<String> = setOf(HOME, CATALOG, SETTINGS)

    fun problemDetail(problemId: Int): String {
        require(problemId > 0) { "problemId must be positive" }
        return "problem/$problemId"
    }

    fun workspace(problemId: Int, revisionId: String, mode: String = ""): String {
        require(problemId > 0) { "problemId must be positive" }
        val encodedRev = encodeQueryParam(revisionId.ifBlank { "rev-$problemId" })
        val encodedMode = encodeQueryParam(mode)
        return "workspace/$problemId?$ARG_REVISION_ID=$encodedRev&$ARG_MODE=$encodedMode"
    }

    private fun encodeQueryParam(value: String): String =
        URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")

    fun history(problemId: Int): String {
        require(problemId > 0) { "problemId must be positive" }
        return "${WorkspaceViewModel.HISTORY_ROUTE}/$problemId"
    }
}
