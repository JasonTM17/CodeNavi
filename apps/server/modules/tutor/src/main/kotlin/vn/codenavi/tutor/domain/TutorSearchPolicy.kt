package vn.codenavi.tutor.domain

import vn.codenavi.platform.domain.Principal
import vn.codenavi.platform.domain.ValidationError

/**
 * Pure tutor retrieval policy: pillar allowlist, query bounds and server-derived ACL scopes.
 * Clients never declare their own role, index snapshot, source or ACL scope.
 */
object TutorSearchPolicy {
    val PILLARS: List<String> = listOf("algorithm", "sql", "patterns", "sysdesign")
    const val DEFAULT_LIMIT = 5
    const val MAX_LIMIT = 20
    const val MAX_QUERY_LENGTH = 500
    const val MAX_EXACT_TOKEN_LENGTH = 128

    data class SearchQuery(
        val pillar: String,
        val query: String,
        val exactToken: String?,
        val limit: Int,
    )

    fun validate(pillar: String?, query: String?, exactToken: String?, limit: Int?): SearchQuery {
        val safePillar = pillar?.trim() ?: throw ValidationError("INVALID_PILLAR")
        if (safePillar !in PILLARS) throw ValidationError("INVALID_PILLAR")
        val safeQuery = query?.trim() ?: throw ValidationError("INVALID_QUERY")
        if (safeQuery.isEmpty() || safeQuery.length > MAX_QUERY_LENGTH) throw ValidationError("INVALID_QUERY")
        val safeToken = exactToken?.let { raw ->
            val token = raw.trim()
            if (token.isEmpty() || token.length > MAX_EXACT_TOKEN_LENGTH) throw ValidationError("INVALID_EXACT_TOKEN")
            token
        }
        val safeLimit = (limit ?: DEFAULT_LIMIT).coerceIn(1, MAX_LIMIT)
        return SearchQuery(pillar = safePillar, query = safeQuery, exactToken = safeToken, limit = safeLimit)
    }

    /**
     * ACL scopes are derived exclusively from the authenticated principal: public content plus
     * principal-bound scopes. A request body can never widen this list.
     */
    fun allowedAclScopes(principal: Principal): List<String> {
        val scopes = linkedSetOf("public")
        scopes.add("domain:${principal.domainId}")
        scopes.add("user:${principal.uid}")
        for (role in principal.roles.sorted()) {
            if (role.isNotBlank()) scopes.add("role:$role")
        }
        if (principal.isOperationalStaff()) scopes.add("staff")
        return scopes.toList()
    }
}
