package vn.codenavi.authoring.service

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import vn.codenavi.authoring.api.RevisionRecord
import vn.codenavi.authoring.dto.PublicRevisionDto
import vn.codenavi.platform.domain.CanonicalJson
import vn.codenavi.platform.domain.CryptoDigest
import vn.codenavi.platform.domain.DomainError
import vn.codenavi.platform.domain.ValidationError
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.zip.ZipInputStream

/**
 * Manifest validation, ZIP import (zip-bomb caps preserved), canonical SHA-256 digest and public
 * sanitization for [AuthoringService] (`OVL2-07`). Pure and stateless: no repository or audit access.
 */
internal class AuthoringManifestCodec(
    private val objectMapper: ObjectMapper,
) {
    private val manifestType = object : TypeReference<Map<String, Any?>>() {}

    internal fun singleField(body: JsonNode?, field: String): JsonNode {
        val obj = requireObjectBody(body)
        val names = obj.fieldNames().asSequence().toList()
        if (names.any { it != field }) throw ValidationError("UNEXPECTED_FIELD")
        if (!obj.has(field)) throw ValidationError("INVALID_MANIFEST")
        return obj.get(field)
    }

    internal fun requireObjectBody(body: JsonNode?): JsonNode {
        if (body == null || !body.isObject) throw ValidationError("INVALID_JSON")
        return body
    }

    internal fun parseImportBody(body: JsonNode?): JsonNode {
        val obj = requireObjectBody(body)
        val names = obj.fieldNames().asSequence().toList()
        if (names.size == 1 && names[0] == "manifest") return obj.get("manifest")
        if (names.size == 1 && names[0] == "archiveBase64" && obj.get("archiveBase64").isTextual) {
            return readManifestZip(obj.get("archiveBase64").asText())
        }
        throw ValidationError("INVALID_IMPORT")
    }
    internal fun readManifestZip(base64: String): JsonNode {
        val maxEncodedLength = ((MAX_ARCHIVE_BYTES * 4) + 2) / 3 + 4
        if (base64.length > maxEncodedLength || !BASE64_PATTERN.matches(base64)) {
            throw ValidationError("INVALID_ARCHIVE_SIZE")
        }
        val bytes = try {
            Base64.getDecoder().decode(base64)
        } catch (_: IllegalArgumentException) {
            throw ValidationError("INVALID_IMPORT")
        }
        if (bytes.size > MAX_ARCHIVE_BYTES) throw ValidationError("INVALID_ARCHIVE_SIZE")
        try {
            ZipInputStream(ByteArrayInputStream(bytes)).use { zip ->
                var entry = zip.nextEntry
                var entryCount = 0
                var totalDecompressed = 0L
                val maxEntries = 64
                val maxTotalBytes = 16L * 1024L * 1024L
                val skipBuffer = ByteArray(8192)
                while (entry != null) {
                    entryCount += 1
                    if (entryCount > maxEntries) throw ValidationError("INVALID_ARCHIVE_SIZE")
                    val entryName = entry.name.replace('\\', '/')
                    if (entryName.startsWith("/") || entryName.split('/').any { it == ".." }) {
                        throw ValidationError("INVALID_IMPORT")
                    }
                    if (!entry.isDirectory && entryName.substringAfterLast('/') == "manifest.json") {
                        val out = ByteArrayOutputStream()
                        val buffer = ByteArray(8192)
                        var total = 0
                        while (true) {
                            val read = zip.read(buffer)
                            if (read < 0) break
                            total += read
                            totalDecompressed += read
                            if (total > MAX_MANIFEST_BYTES || totalDecompressed > maxTotalBytes) {
                                throw ValidationError("INVALID_ARCHIVE_SIZE")
                            }
                            out.write(buffer, 0, read)
                        }
                        return objectMapper.readTree(out.toByteArray().toString(StandardCharsets.UTF_8))
                            ?: throw ValidationError("INVALID_IMPORT")
                    }
                    // Bound bytes drained across non-manifest entries to prevent zip-bomb CPU/stream amplification.
                    if (!entry.isDirectory) {
                        while (true) {
                            val skipped = zip.read(skipBuffer)
                            if (skipped < 0) break
                            totalDecompressed += skipped
                            if (totalDecompressed > maxTotalBytes) throw ValidationError("INVALID_ARCHIVE_SIZE")
                        }
                    }
                    entry = zip.nextEntry
                }
            }
        } catch (ex: ValidationError) {
            throw ex
        } catch (_: Exception) {
            throw ValidationError("INVALID_IMPORT")
        }
        throw ValidationError("INVALID_IMPORT")
    }

    internal fun parseManifest(node: JsonNode?): Map<String, Any?> {
        if (node == null || !node.isObject) throw ValidationError("INVALID_MANIFEST")
        val manifest: Map<String, Any?> = try {
            objectMapper.convertValue(node, manifestType)
        } catch (_: Exception) {
            throw ValidationError("INVALID_MANIFEST")
        }
        val canonical = try {
            CanonicalJson.canonicalizeObject(manifest)
        } catch (ex: DomainError) {
            throw ex
        } catch (_: Exception) {
            throw ValidationError("INVALID_MANIFEST")
        }
        if (canonical.toByteArray(StandardCharsets.UTF_8).size > MAX_MANIFEST_BYTES) {
            throw ValidationError("MANIFEST_TOO_LARGE")
        }
        val title = manifest["title"]
        if (title != null && (title !is String || title.isBlank() || title.length > 300)) {
            throw ValidationError("INVALID_TITLE")
        }
        val mode = manifest["mode"]
        if (mode != null && (mode !is String || mode.isBlank() || mode.length > 64)) {
            throw ValidationError("INVALID_MODE")
        }
        val statement = manifest["statement"]
        if (statement != null) {
            if (statement !is Map<*, *>) throw ValidationError("INVALID_STATEMENT")
            if (statement.keys.any { it != "vi" && it != "en" }) throw ValidationError("INVALID_LOCALE")
            if (statement.values.any { it !is String }) throw ValidationError("INVALID_STATEMENT")
        }
        val difficulty = manifest["difficulty"]
        if (difficulty != null && (difficulty !is String || difficulty !in DIFFICULTIES)) {
            throw ValidationError("INVALID_DIFFICULTY")
        }
        val tags = manifest["tags"]
        if (tags != null && (tags !is List<*> || tags.size > 20 || tags.any { it !is String || it.length > 50 })) {
            throw ValidationError("INVALID_TAGS")
        }
        val testcases = manifest["testcases"]
        if (testcases != null) {
            if (testcases !is List<*>) throw ValidationError("INVALID_TESTCASE")
            for (item in testcases) {
                val tc = item as? Map<*, *> ?: throw ValidationError("INVALID_TESTCASE")
                if (tc["id"] !is String || tc["hidden"] !is Boolean || !tc.containsKey("input") || !tc.containsKey("expected")) {
                    throw ValidationError("INVALID_TESTCASE")
                }
            }
        }
        val samples = manifest["samples"]
        if (samples != null) {
            if (samples !is List<*>) throw ValidationError("INVALID_SAMPLE")
            for (item in samples) {
                val sample = item as? Map<*, *> ?: throw ValidationError("INVALID_SAMPLE")
                if (!sample.containsKey("input") || !sample.containsKey("expected")) {
                    throw ValidationError("INVALID_SAMPLE")
                }
            }
        }
        return manifest
    }

    internal fun digestManifest(manifest: Map<String, Any?>): String =
        CryptoDigest.sha256Hex(CanonicalJson.canonicalizeObject(manifest))
    internal fun publicProjection(revision: RevisionRecord, problemId: Int): PublicRevisionDto {
        val manifest = revision.manifest
        val statement = (manifest["statement"] as? Map<*, *>)
            ?.entries
            ?.filter { (it.key == "vi" || it.key == "en") && it.value is String }
            ?.associate { it.key.toString() to it.value as String }
            ?: emptyMap()
        val editorial = (manifest["editorial"] as? Map<*, *>)
            ?.entries
            ?.filter { (it.key == "vi" || it.key == "en") && it.value is String && (it.value as String).length <= 16384 }
            ?.associate { it.key.toString() to it.value as String }
            ?.takeIf { it.isNotEmpty() }
        val runtimes = (manifest["runtimes"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList()
        val tags = (manifest["tags"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList()
        val samples = (manifest["samples"] as? List<*>)
            ?.mapNotNull { item ->
                val sample = item as? Map<*, *> ?: return@mapNotNull null
                if (sample["hidden"] == true) return@mapNotNull null
                val out = linkedMapOf<String, Any?>()
                out["input"] = sanitizePublicValue(sample["input"], emptySet())
                out["expected"] = sanitizePublicValue(sample["expected"], emptySet())
                (sample["explanation"] as? String)?.let { out["explanation"] = it }
                out
            }
            ?: emptyList()
        val starterCode = runtimes.mapNotNull { runtime ->
            val code = (manifest["starterCode"] as? Map<*, *>)?.get(runtime) as? String
            if (code != null) runtime to code else null
        }.toMap()
        val mode = manifest["mode"] as? String
        val limits = manifest["limits"]?.let { sanitizePublicValue(it, emptySet()) }
        val provenance = (manifest["provenance"] as? Map<*, *>)?.let { prov ->
            val out = linkedMapOf<String, Any?>()
            for (key in listOf("author", "license", "origin")) {
                (prov[key] as? String)?.let { out[key] = it }
            }
            if (out.isEmpty()) null else out
        }
        val algorithm = manifest["algorithm"]?.let { sanitizePublicValue(it, emptySet()) }
        val systemDesign = if (mode == "system_design") {
            manifest["systemDesign"]?.let { sanitizePublicValue(it, SYSTEM_DESIGN_BLOCKED) }
        } else {
            null
        }
        val designPattern = if (mode == "design_pattern") {
            manifest["designPattern"]?.let { sanitizePublicValue(it, DESIGN_PATTERN_BLOCKED) }
        } else {
            null
        }
        val sqlSchema = ((manifest["sql"] as? Map<*, *>)?.get("publicSchema") as? String)
        val world = ((manifest["systemDesign"] as? Map<*, *>)?.get("world") as? String)
        val patternFamily = ((manifest["designPattern"] as? Map<*, *>)?.get("patternFamily") as? String)

        return PublicRevisionDto(
            problemId = problemId,
            revisionId = revision.id,
            title = manifest["title"] as? String,
            statement = statement,
            editorial = editorial,
            mode = mode,
            runtimes = runtimes,
            tags = tags,
            difficulty = manifest["difficulty"] as? String,
            constraints = manifest["constraints"] as? String ?: "",
            samples = samples,
            starterCode = starterCode,
            limits = limits,
            provenance = provenance,
            algorithm = algorithm,
            sqlSchema = sqlSchema,
            world = world,
            patternFamily = patternFamily,
            systemDesign = systemDesign,
            designPattern = designPattern,
        )
    }

    internal fun sanitizePublicValue(value: Any?, blockedKeys: Set<String>): Any? {
        return when (value) {
            is Map<*, *> -> {
                val out = linkedMapOf<String, Any?>()
                for ((rawKey, rawChild) in value) {
                    val key = rawKey?.toString() ?: continue
                    val lower = key.lowercase()
                    if (lower.startsWith("hidden") || key in blockedKeys) continue
                    if (key == "faultSchedule" && rawChild is Map<*, *> && rawChild["hidden"] == true) continue
                    out[key] = sanitizePublicValue(rawChild, blockedKeys)
                }
                out
            }
            is List<*> -> value
                .filterNot { it is Map<*, *> && it["hidden"] == true }
                .map { sanitizePublicValue(it, blockedKeys) }
            else -> value
        }
    }

    companion object {
        private const val MAX_MANIFEST_BYTES = 2 * 1024 * 1024
        private const val MAX_ARCHIVE_BYTES = 8 * 1024 * 1024
        private val DIFFICULTIES = setOf("easy", "medium", "hard")
        private val BASE64_PATTERN = Regex("^[A-Za-z0-9+/]*={0,2}$")
        private val SYSTEM_DESIGN_BLOCKED = setOf(
            "hiddenWaves", "hiddenFaultSchedules", "hiddenFaultSchedule", "hiddenFaults",
        )
        private val DESIGN_PATTERN_BLOCKED = setOf(
            "probeHarness", "probeHarnesses", "harness", "hiddenHarness", "testVectors", "hiddenTestVectors",
            "vectors", "probes", "hiddenProbes", "ocpProbeHarness", "ocpProbeHarnesses", "ocpProbes",
            "expected", "reference", "oracle", "testcases", "cases",
        )
    }
}
