package dev.codenavi.app.feature.catalog

import dev.codenavi.app.core.navigation.AppLinkConfig
import java.net.URI

sealed interface DeepLinkTarget {
    data object Home : DeepLinkTarget
    data class Problem(val problemId: Int) : DeepLinkTarget
    data class Contest(val contestId: String) : DeepLinkTarget
}

object DeepLinkParser {
    private val positiveIntRegex = Regex("^[1-9][0-9]{0,8}$")
    private val contestIdRegex = Regex("^[A-Za-z0-9_-]{1,64}$")

    fun parse(
        raw: String,
        activeDomain: String = "default",
        allowedAppLinkHosts: Set<String> = AppLinkConfig.allowedHosts,
    ): DeepLinkTarget? {
        if (raw.isBlank() || raw.any { it.isWhitespace() || it.isISOControl() }) return null
        if ('\\' in raw || ".." in raw) return null
        val uri = try {
            URI(raw)
        } catch (_: Exception) {
            return null
        }
        if (uri.rawUserInfo != null || uri.rawFragment != null) return null
        if (uri.port != -1 && uri.port != 443) return null
        val scheme = uri.scheme?.lowercase() ?: return null

        return when (scheme) {
            "codenavi" -> {
                if (uri.host != null && uri.port != -1) return null
                val host = uri.host ?: return null
                val query = parseQueryStrict(uri.rawQuery, activeDomain) ?: if (uri.rawQuery != null) return null else emptyMap()
                val segments = pathSegments(uri.path) ?: return null
                when (host) {
                    "problem" -> {
                        if (query.isNotEmpty()) return null
                        parseSingleProblemSegment(segments)
                    }
                    "home" -> if (segments.isEmpty()) DeepLinkTarget.Home else null
                    "contest" -> {
                        if (query.isNotEmpty() || segments.size != 1 || !segments[0].matches(contestIdRegex)) null
                        else DeepLinkTarget.Contest(segments[0])
                    }
                    else -> null
                }
            }
            "https" -> {
                val host = uri.host ?: return null
                if (host !in allowedAppLinkHosts) return null
                val query = parseQueryStrict(uri.rawQuery, activeDomain) ?: return null
                val segments = pathSegments(uri.path) ?: return null
                when {
                    segments.size == 2 && segments[0] == "problem" -> {
                        if (query.isNotEmpty()) return null
                        parseSingleProblemSegment(listOf(segments[1]))
                    }
                    // Canonical web problem paths: `/codenavi/problems/{id}` and legacy `/problems/{id}`.
                    segments.size == 3 && segments[0] == "codenavi" && segments[1] == "problems" -> {
                        if (query.isNotEmpty()) return null
                        parseSingleProblemSegment(listOf(segments[2]))
                    }
                    segments.size == 2 && segments[0] == "problems" -> {
                        if (query.isNotEmpty()) return null
                        parseSingleProblemSegment(listOf(segments[1]))
                    }
                    segments.size == 1 && (segments[0] == "problem" || segments[0] == "problems") -> null
                    segments.isEmpty() && query.isEmpty() -> DeepLinkTarget.Home
                    segments.size == 1 && segments[0] == "home" && query.isEmpty() -> DeepLinkTarget.Home
                    segments.size == 2 && segments[0] == "contest" && query.isEmpty() && segments[1].matches(contestIdRegex) ->
                        DeepLinkTarget.Contest(segments[1])
                    else -> null
                }
            }
            else -> null
        }
    }

    private fun pathSegments(path: String?): List<String>? {
        if (path.isNullOrEmpty()) return emptyList()
        if (!path.startsWith('/')) return null
        val trimmed = path.removePrefix("/").removeSuffix("/")
        if (trimmed.isEmpty()) return emptyList()
        val parts = trimmed.split('/')
        if (parts.any { it.isEmpty() || it == "." || it == ".." }) return null
        return parts
    }

    private fun parseSingleProblemSegment(segments: List<String>): DeepLinkTarget.Problem? {
        if (segments.size != 1) return null
        val rawId = segments[0]
        if (!rawId.matches(positiveIntRegex)) return null
        val id = rawId.toIntOrNull() ?: return null
        return if (id >= 1) DeepLinkTarget.Problem(id) else null
    }

    /** Returns null when a query param is malformed or domainId mismatches the active domain. */
    private fun parseQueryStrict(rawQuery: String?, activeDomain: String): Map<String, String>? {
        if (rawQuery == null) return emptyMap()
        if (rawQuery.isEmpty()) return null
        val out = HashMap<String, String>()
        for (pair in rawQuery.split('&')) {
            val kv = pair.split('=')
            if (kv.size != 2 || kv[0].isEmpty() || kv[1].isEmpty()) return null
            val key = kv[0]
            val value = kv[1]
            if (out.containsKey(key)) return null
            when (key) {
                "domainId" -> if (value != activeDomain) return null
                else -> return null // unknown query keys rejected on typed deep links
            }
            out[key] = value
        }
        return out
    }
}
