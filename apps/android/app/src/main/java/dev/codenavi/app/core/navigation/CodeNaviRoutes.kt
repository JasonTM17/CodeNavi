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
    const val AUTH = "auth"

    const val ARG_PROBLEM_ID = "problemId"
    const val ARG_REVISION_ID = "revisionId"
    const val ARG_MODE = "mode"
    const val ARG_TITLE = "title"
    const val ARG_STATEMENT = "statement"

    const val PROBLEM_DETAIL_PATTERN = "problem/{$ARG_PROBLEM_ID}"
    const val WORKSPACE_PATTERN =
        "workspace/{$ARG_PROBLEM_ID}?$ARG_REVISION_ID={$ARG_REVISION_ID}&$ARG_MODE={$ARG_MODE}" +
            "&$ARG_TITLE={$ARG_TITLE}&$ARG_STATEMENT={$ARG_STATEMENT}"
    const val HISTORY_PATTERN = "${WorkspaceViewModel.HISTORY_ROUTE}/{$ARG_PROBLEM_ID}"
    const val HISTORY_ALL = WorkspaceViewModel.HISTORY_ROUTE

    val TOP_LEVEL_ROUTES: Set<String> = setOf(HOME, CATALOG, SETTINGS)

    fun problemDetail(problemId: Int): String {
        require(problemId > 0) { "problemId must be positive" }
        return "problem/$problemId"
    }

    /**
     * Carries the problem title and statement into the workspace so it never opens blank.
     * Valueless args are omitted, keeping the canonical route for callers that only know IDs.
     */
    fun workspace(
        problemId: Int,
        revisionId: String,
        mode: String = "",
        title: String = "",
        statement: String = "",
    ): String {
        require(problemId > 0) { "problemId must be positive" }
        val encodedRev = encodeQueryParam(revisionId.ifBlank { "rev-$problemId" })
        val encodedMode = encodeQueryParam(mode)
        val base = "workspace/$problemId?$ARG_REVISION_ID=$encodedRev&$ARG_MODE=$encodedMode"
        val extras = buildList {
            if (title.isNotBlank()) add("$ARG_TITLE=${encodeQueryParam(title)}")
            if (statement.isNotBlank()) add("$ARG_STATEMENT=${encodeQueryParam(statement)}")
        }
        return if (extras.isEmpty()) base else "$base&${extras.joinToString("&")}"
    }

    private fun encodeQueryParam(value: String): String =
        URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")

    fun history(problemId: Int): String {
        require(problemId > 0) { "problemId must be positive" }
        return "${WorkspaceViewModel.HISTORY_ROUTE}/$problemId"
    }
}
