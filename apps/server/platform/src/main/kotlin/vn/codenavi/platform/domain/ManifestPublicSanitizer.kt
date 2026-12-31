package vn.codenavi.platform.domain

/**
 * C18: single pure-Kotlin source of truth for public manifest projection sanitization.
 * Lives in `platform.domain` (no Spring/SQL/JDBC imports) so both `:modules:authoring` and `:app`
 * share the exact same `GLOBAL_BLOCKED` filter and satisfy `ArchitectureBoundaryTest`.
 */
object ManifestPublicSanitizer {
    val GLOBAL_BLOCKED: Set<String> = setOf(
        "referenceSolutions",
        "mutantSolutions",
        "testcases",
        "privateResult",
        "jobPayload",
        "oracle",
        "secret",
        "canary",
    )

    fun sanitize(value: Any?, blockedKeys: Set<String> = emptySet()): Any? = when (value) {
        is Map<*, *> -> {
            val out = linkedMapOf<String, Any?>()
            for ((rawKey, rawChild) in value) {
                val key = rawKey?.toString() ?: continue
                val lower = key.lowercase()
                if (lower.startsWith("hidden") || key in blockedKeys || key in GLOBAL_BLOCKED) continue
                if (key == "faultSchedule" && rawChild is Map<*, *> && rawChild["hidden"] == true) continue
                out[key] = sanitize(rawChild, blockedKeys)
            }
            out
        }
        is List<*> -> value
            .filterNot { it is Map<*, *> && it["hidden"] == true }
            .map { sanitize(it, blockedKeys) }
        else -> value
    }
}
