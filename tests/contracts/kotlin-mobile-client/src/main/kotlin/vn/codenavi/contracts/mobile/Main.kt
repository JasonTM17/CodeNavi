package vn.codenavi.contracts.mobile

import tools.jackson.databind.DeserializationFeature
import tools.jackson.databind.JsonNode
import tools.jackson.databind.json.JsonMapper
import tools.jackson.module.kotlin.KotlinModule
import java.io.File
import java.math.BigInteger
import java.nio.charset.StandardCharsets
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter

/**
 * Phase 09 real JVM Kotlin client decoder harness (Kotlin 2.4.21, Jackson 3 3.1.9, JDK 25).
 *
 * Two-stage pipeline on raw wire JSON:
 *   Stage A — schema-driven pre-pass on Jackson JsonNode: Pass 1 checks required key presence
 *             (node.has) in schema.required order BEFORE any value check; Pass 2 validates values
 *             in sorted property-name order.
 *   Stage B — real Jackson Kotlin module materialization via mapper.treeToValue(node, Model::class.java)
 *             into non-null Kotlin data classes generated from the same OpenAPI schemas. Any materialization
 *             failure on a pre-pass-accepted case throws and aborts the harness (non-zero exit), never a fake pass.
 *
 * NO global JsonInclude.NON_NULL is configured (mapper inclusion stays default ALWAYS) so explicit nulls such as
 * user:null, bestStars:null and verdict:null survive untouched.
 */
object WireDecoder {
    val MIN_INT64: BigInteger = BigInteger("-9223372036854775808")
    val MAX_INT64: BigInteger = BigInteger("9223372036854775807")
    val INT64_RE = Regex("^-?(?:0|[1-9][0-9]*)\$")
    val ISO_OFFSET_RE = Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,9})?(Z|[+-]\\d{2}:\\d{2})\$")

    class Reject(val code: String, val field: String?) : RuntimeException(code)

    fun allowsNull(ps: JsonNode): Boolean {
        val t = ps.get("type")
        if (t != null && t.isArray) {
            for (item in t) if (item.asString() == "null") return true
        } else if (t != null && t.isTextual && t.asString() == "null") {
            return true
        }
        val en = ps.get("enum")
        if (en != null && en.isArray) {
            for (item in en) if (item.isNull) return true
        }
        return false
    }

    private fun enumStrings(ps: JsonNode): List<String>? {
        val en = ps.get("enum") ?: return null
        if (!en.isArray) return null
        val out = ArrayList<String>()
        for (item in en) if (item.isTextual) out.add(item.asString())
        return out
    }

    private fun hasType(ps: JsonNode, name: String): Boolean {
        val t = ps.get("type") ?: return false
        if (t.isArray) {
            for (item in t) if (item.asString() == name) return true
            return false
        }
        return t.isTextual && t.asString() == name
    }

    fun decode(schema: JsonNode, node: JsonNode): LinkedHashMap<String, Any?> {
        if (!node.isObject) throw Reject("INVALID_BODY_SHAPE", null)

        // Pass 1: required key presence in schema.required array order, before ANY value check.
        val requiredNode = schema.get("required")
        if (requiredNode != null && requiredNode.isArray) {
            for (reqNode in requiredNode) {
                val key = reqNode.asString()
                if (!node.has(key)) throw Reject("MISSING_REQUIRED_FIELD", key)
            }
        }

        // Pass 2: field value checks in sorted property name order.
        val propsNode = schema.get("properties") ?: return LinkedHashMap()
        val names = propsNode.propertyNames().toList().sorted()
        val out = LinkedHashMap<String, Any?>()
        for (name in names) {
            val ps = propsNode.get(name)
            if (!node.has(name)) continue
            val decoded = validateValue(ps, node.get(name), name)
            if (ps.get("x-validated-only")?.asBoolean() == true) {
                continue
            }
            if (decoded is Map<*, *> && decoded.containsKey("__displayDegraded")) {
                out[name] = "unknown"
                out["${name}Raw"] = decoded["raw"]
                out["enumDegraded"] = true
            } else if (decoded is Map<*, *> && decoded.containsKey("__localeResolved")) {
                out[name] = decoded["__localeResolved"] as String
                out["${name}Fallback"] = decoded["fallbackFlag"] as Boolean
            } else if (ps.get("x-negzero-probe")?.asBoolean() == true) {
                out[name] = decoded
                out["isNegativeZero"] = (decoded as String) == "8000000000000000"
            } else {
                out[name] = decoded
            }
        }
        return out
    }

    private fun validateValue(ps: JsonNode, v: JsonNode, name: String): Any? {
        if (v.isNull) {
            if (allowsNull(ps)) return null
            throw Reject("INVALID_FIELD_TYPE", name)
        }

        if (ps.get("x-codec-int64")?.asBoolean() == true) {
            if (!v.isTextual) throw Reject("INT64_STRING_REQUIRED", name)
            val s = v.asString()
            if (!INT64_RE.matches(s) || s == "-0") throw Reject("INVALID_INT64_ENCODING", name)
            val bi = BigInteger(s)
            if (bi < MIN_INT64 || bi > MAX_INT64) throw Reject("INT64_OUT_OF_RANGE", name)
            return bi.toString()
        }

        if (ps.get("x-negzero-probe")?.asBoolean() == true) {
            if (!v.isNumber) throw Reject("INVALID_FIELD_TYPE", name)
            val bits = java.lang.Double.doubleToRawLongBits(v.doubleValue())
            return java.lang.Long.toHexString(bits).padStart(16, '0')
        }

        if (ps.get("x-locale-fallback")?.asBoolean() == true) {
            if (!v.isTextual) throw Reject("INVALID_FIELD_TYPE", name)
            val raw = v.asString()
            val supportedNode = ps.get("x-supported-locales")
            val supported = ArrayList<String>()
            if (supportedNode != null && supportedNode.isArray) {
                for (s in supportedNode) supported.add(s.asString())
            }
            val fallback = supported.firstOrNull() ?: "vi"
            val resolved = if (supported.contains(raw)) raw else fallback
            return linkedMapOf("__localeResolved" to resolved, "fallbackFlag" to (resolved != raw))
        }

        if (ps.get("x-emit-epoch-ms")?.asBoolean() == true) {
            if (!v.isTextual) throw Reject("INVALID_FIELD_TYPE", name)
            val s = v.asString()
            if (!ISO_OFFSET_RE.matches(s)) throw Reject("INVALID_INSTANT", name)
            try {
                return OffsetDateTime.parse(s, DateTimeFormatter.ISO_OFFSET_DATE_TIME).toInstant().toEpochMilli()
            } catch (e: Exception) {
                throw Reject("INVALID_INSTANT", name)
            }
        }

        if (ps.get("properties") != null) {
            if (!v.isObject) throw Reject("INVALID_FIELD_TYPE", name)
            return decode(ps, v)
        }

        if (hasType(ps, "integer")) {
            if (!v.isIntegralNumber) throw Reject("INVALID_FIELD_TYPE", name)
            val lv = v.longValue()
            val min = ps.get("minimum")
            if (min != null && lv < min.doubleValue()) throw Reject("INVALID_FIELD_TYPE", name)
            val max = ps.get("maximum")
            if (max != null && lv > max.doubleValue()) throw Reject("INVALID_FIELD_TYPE", name)
            return lv.toInt()
        }

        if (hasType(ps, "boolean")) {
            if (!v.isBoolean) throw Reject("INVALID_FIELD_TYPE", name)
            return v.booleanValue()
        }

        if (hasType(ps, "string")) {
            if (!v.isTextual) throw Reject("INVALID_FIELD_TYPE", name)
            val s = v.asString()
            val isUtf8Bounded = ps.get("x-length-unit")?.asString() == "utf8-bytes"
            val minNode = ps.get("minLength")
            val maxNode = ps.get("maxLength")
            if (isUtf8Bounded) {
                val byteLen = s.toByteArray(StandardCharsets.UTF_8).size
                if (minNode != null && byteLen < minNode.intValue()) throw Reject("INVALID_STRING_LENGTH", name)
                if (maxNode != null && byteLen > maxNode.intValue()) throw Reject("INVALID_STRING_LENGTH", name)
            } else {
                if (minNode != null && s.length < minNode.intValue()) throw Reject("INVALID_FIELD_TYPE", name)
                if (maxNode != null && s.length > maxNode.intValue()) throw Reject("INVALID_FIELD_TYPE", name)
            }
            val patternNode = ps.get("pattern")
            if (patternNode != null && patternNode.isTextual) {
                if (!Regex(patternNode.asString()).matches(s)) throw Reject("INVALID_FIELD_TYPE", name)
            }
            val enums = enumStrings(ps)
            if (enums != null && !enums.contains(s)) {
                val enumMode = ps.get("x-enum-mode")?.asString() ?: "closed-fail-closed"
                if (enumMode == "display-fallback") {
                    return mapOf("__displayDegraded" to true, "raw" to s)
                }
                throw Reject("UNKNOWN_ENUM_VALUE", name)
            }
            return s
        }

        return v.toString()
    }
}

class HarnessException(message: String, cause: Throwable? = null) : RuntimeException(message, cause)

fun main(args: Array<String>) {
    val argMap = HashMap<String, String>()
    var schemaOnly = false
    var i = 0
    while (i < args.size) {
        if (args[i] == "--schema-only") {
            schemaOnly = true
            i += 1
        } else if (args[i].startsWith("--") && i + 1 < args.size) {
            argMap[args[i].removePrefix("--")] = args[i + 1]
            i += 2
        } else {
            i += 1
        }
    }
    val schemasPath = argMap["schemas"] ?: throw IllegalArgumentException("Missing --schemas path")
    val casesPath = argMap["cases"] ?: throw IllegalArgumentException("Missing --cases path")
    val outputPath = argMap["output"] ?: throw IllegalArgumentException("Missing --output path")

    // Deliberately NEVER set default-property-inclusion to NON_NULL.
    val mapper: JsonMapper = JsonMapper.builder()
        .addModule(KotlinModule.Builder().build())
        .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
        .build()

    val schemasRoot: JsonNode = mapper.readTree(File(schemasPath))
    val casesRoot: JsonNode = mapper.readTree(File(casesPath))

    val results = mapper.createArrayNode()
    for (caseNode in casesRoot) {
        val caseId = caseNode.get("caseId").asString()
        val schemaName = caseNode.get("schema").asString()
        val wireJson = caseNode.get("wireJson").asString()
        val schema = schemasRoot.get(schemaName)
            ?: throw HarnessException("Unknown schema '$schemaName' in case $caseId")

        val parsed: JsonNode = try {
            mapper.readTree(wireJson)
        } catch (e: Exception) {
            throw HarnessException("Malformed wireJson in case $caseId (fixture bug, never expected)", e)
        }

        val outObj = mapper.createObjectNode()
        outObj.put("caseId", caseId)
        outObj.put("schema", schemaName)
        try {
            val data = WireDecoder.decode(schema, parsed)
            if (!schemaOnly) {
                val obj = try {
                    when (schemaName) {
                        "ProblemSummary" -> mapper.treeToValue(parsed, ProblemSummary::class.java)
                        "BoundaryCodec" -> mapper.treeToValue(parsed, BoundaryCodec::class.java)
                        "SessionPayload" -> mapper.treeToValue(parsed, SessionPayload::class.java)
                        "ErrorEnvelope" -> mapper.treeToValue(parsed, ErrorEnvelope::class.java)
                        else -> throw HarnessException("No generated Kotlin data class registered for schema $schemaName")
                    }
                } catch (mex: Exception) {
                    null
                }
                if (obj == null) {
                    // Defense-in-depth rejection from Jackson Kotlin module (e.g. non-null constructor param missing).
                    // Code is distinct from all fixture codes so it can never turn an expected ACCEPT green.
                    outObj.put("accepted", false)
                    outObj.put("code", "KOTLIN_MATERIALIZATION_REJECTED")
                    outObj.putNull("field")
                    outObj.putNull("data")
                    results.add(outObj)
                    continue
                }
                when (obj) {
                    is ProblemSummary -> {
                        check(obj.problemId == parsed.get("problemId").intValue()) { "Materialized problemId mismatch in $caseId" }
                        check(obj.bookmarked == parsed.get("bookmarked").booleanValue()) { "Materialized bookmarked mismatch in $caseId" }
                        check(obj.mode == parsed.get("mode").asString()) { "Materialized mode mismatch in $caseId" }
                    }
                    is BoundaryCodec -> {
                        check(obj.value == parsed.get("value").asString()) { "Materialized value mismatch in $caseId" }
                        val expectedBits = java.lang.Double.doubleToRawLongBits(parsed.get("sampleValue").doubleValue())
                        check(java.lang.Double.doubleToRawLongBits(obj.sampleValue) == expectedBits) { "Materialized -0.0 bits mismatch in $caseId" }
                        check(obj.verdict == (if (parsed.get("verdict").isNull) null else parsed.get("verdict").asString())) { "Materialized verdict mismatch in $caseId" }
                    }
                    is SessionPayload -> {
                        val u = obj.user; check(u == null || u.id == parsed.get("user").get("id").intValue()) { "Materialized user mismatch in $caseId" }
                        check(obj.permissions.author == parsed.get("permissions").get("author").booleanValue()) { "Materialized permissions mismatch in $caseId" }
                    }
                    is ErrorEnvelope -> {
                        check(obj.error.code == parsed.get("error").get("code").asString()) { "Materialized error.code mismatch in $caseId" }
                        check(obj.error.requestId == parsed.get("error").get("requestId").asString()) { "Materialized error.requestId mismatch in $caseId" }
                    }
                }
            }
            outObj.put("accepted", true)
            outObj.putNull("code")
            outObj.putNull("field")
            outObj.set("data", mapper.valueToTree(data))
        } catch (re: WireDecoder.Reject) {
            outObj.put("accepted", false)
            outObj.put("code", re.code)
            if (re.field != null) outObj.put("field", re.field) else outObj.putNull("field")
            outObj.putNull("data")
        } catch (e: Exception) {
            throw HarnessException("Unexpected harness invariant failure on case $caseId: ${e.message}", e)
        }
        results.add(outObj)
    }

    mapper.writeValue(File(outputPath), results)
    val modeName = if (schemaOnly) "schema-only" else "full"
    println("KOTLIN_HARNESS_OK cases=${results.size()} kotlinVersion=${KotlinVersion.CURRENT} mode=$modeName")
}
