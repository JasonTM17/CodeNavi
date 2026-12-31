package vn.codenavi.app.config

import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.catalog.api.PublicProblemRevision
import vn.codenavi.catalog.api.PublicRevisionReadPort
import vn.codenavi.platform.domain.ManifestPublicSanitizer

/**
 * Projects an immutable, strictly public view of a published or archived problem revision.
 * Draft, validated, and approved revisions are never exposed to learners or CDN caches,
 * and every private judge field is stripped before returning.
 */
class PublicRevisionReadAdapter(
    private val authoringApi: AuthoringApi,
) : PublicRevisionReadPort {

    override fun findPublicRevision(domainId: String, docId: Int, revisionId: java.util.UUID): PublicProblemRevision? {
        val revision = authoringApi.findRevision(domainId, docId, revisionId) ?: return null
        if (revision.status !in PUBLIC_STATUSES) return null

        val manifest = revision.manifest
        val runtimes = (manifest["runtimes"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList()
        val tags = (manifest["tags"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList()
        val samples = (manifest["samples"] as? List<*>)
            ?.mapNotNull { it as? Map<*, *> }
            ?.filter { it["hidden"] != true }
            ?.map { sample ->
                val out = linkedMapOf<String, Any?>()
                for (key in listOf("input", "expected", "explanation")) {
                    if (sample.containsKey(key)) out[key] = sanitize(sample[key], emptySet())
                }
                out
            }
            ?: emptyList()
        val starterCode = runtimes.mapNotNull { runtime ->
            val code = (manifest["starterCode"] as? Map<*, *>)?.get(runtime) as? String
            if (code != null) runtime to code else null
        }.toMap()
        val mode = manifest["mode"] as? String
        val sqlSchema = (manifest["sql"] as? Map<*, *>)?.get("publicSchema") as? String
        val algorithmModes = setOf("stdin_stdout", "function", "class_sequence")
        val world = if (mode == "system_design") (manifest["systemDesign"] as? Map<*, *>)?.get("world") as? String else null
        val patternFamily = if (mode == "design_pattern") (manifest["designPattern"] as? Map<*, *>)?.get("patternFamily") as? String else null

        return PublicProblemRevision(
            docId = docId,
            revisionId = revision.id,
            contentDigest = revision.contentDigest,
            status = revision.status,
            title = manifest["title"] as? String,
            mode = mode,
            difficulty = manifest["difficulty"] as? String,
            tags = tags,
            runtimes = runtimes,
            statement = sanitize(manifest["statement"], emptySet()),
            constraints = manifest["constraints"] as? String ?: "",
            samples = samples,
            starterCode = starterCode,
            limits = sanitize(manifest["limits"], emptySet()),
            algorithm = if (mode in algorithmModes) sanitize(manifest["algorithm"], emptySet()) else null,
            sqlSchema = if (mode == "sql_query") sqlSchema else null,
            systemDesign = if (mode == "system_design") sanitize(manifest["systemDesign"], SYSTEM_DESIGN_BLOCKED) else null,
            designPattern = if (mode == "design_pattern") sanitize(manifest["designPattern"], DESIGN_PATTERN_BLOCKED) else null,
            editorial = sanitize(manifest["editorial"], emptySet()),
            world = world,
            patternFamily = patternFamily,
            provenance = sanitize(manifest["provenance"], emptySet()),
        )
    }

    private fun sanitize(value: Any?, blockedKeys: Set<String>): Any? =
        ManifestPublicSanitizer.sanitize(value, blockedKeys)

    companion object {
        private val PUBLIC_STATUSES = setOf("published", "archived")
        private val SYSTEM_DESIGN_BLOCKED = setOf(
            "hiddenWaves",
            "hiddenFaultSchedules",
            "hiddenFaultSchedule",
            "hiddenFaults",
        )
        private val DESIGN_PATTERN_BLOCKED = setOf(
            "probeHarness",
            "probeHarnesses",
            "harness",
            "hiddenHarness",
            "testVectors",
            "hiddenTestVectors",
            "vectors",
            "probes",
            "hiddenProbes",
            "ocpProbeHarness",
            "ocpProbeHarnesses",
            "ocpProbes",
            "expected",
            "reference",
            "cases",
        )
    }
}
