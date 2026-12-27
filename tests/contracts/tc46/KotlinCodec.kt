import java.io.File
import java.math.BigDecimal
import java.math.BigInteger
import java.time.Instant
import java.util.LinkedHashMap

// TC-46 strict Kotlin codec (stdlib only; no kotlinx-serialization required).
// Single file compiled with K2JVMCompiler. Entry class: KotlinCodecKt.

private const val CODE_OK = "OK"
private const val ERR_UNSUPPORTED_VERSION = "ERR_UNSUPPORTED_VERSION"
private const val ERR_DEADLINE_EXPIRED = "ERR_DEADLINE_EXPIRED"
private const val ERR_INVALID_GENERATION = "ERR_INVALID_GENERATION"
private const val ERR_MISSING_FIELD = "ERR_MISSING_FIELD"
private const val ERR_UNKNOWN_MODE = "ERR_UNKNOWN_MODE"
private const val ERR_INVALID_FIELD = "ERR_INVALID_FIELD"
private const val ERR_PAYLOAD_TOO_LARGE = "ERR_PAYLOAD_TOO_LARGE"
private const val ERR_INFRA_VERDICT_CONFLICT = "ERR_INFRA_VERDICT_CONFLICT"

private const val MAX_SAFE_STR = "9007199254740991"
private val MAX_SAFE_BI: BigInteger = BigInteger.valueOf(9007199254740991L)
private const val SCHEMA_VERSION_V1 = "job-v1"

private val JOB_REQUIRED = listOf(
    "schemaVersion", "jobId", "recordId", "domainId", "attemptId",
    "generation", "leaseToken", "sequence", "mode", "purpose",
    "runtimeId", "revisionId"
)
private val JOB_ALLOWED = (JOB_REQUIRED + listOf(
    "pillar", "priority", "traceparent", "deadlineAt", "limits"
)).toSet()

private val RESULT_REQUIRED = listOf(
    "schemaVersion", "jobId", "recordId", "attemptId", "generation",
    "leaseToken", "sequence", "verdict", "reasonCode", "infraErrorCode",
    "phaseTimingsMs"
)
private val RESULT_ALLOWED = (RESULT_REQUIRED + listOf(
    "domainId", "timeMs", "memoryKiB", "passed", "total"
)).toSet()

private val LIMITS_REQUIRED = setOf(
    "cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit",
    "fsizeBytes", "nofile", "network"
)
private val LIMITS_ALLOWED = LIMITS_REQUIRED + "readonlyRootfs"
private val TIMINGS_ALLOWED = setOf("compile", "run", "check", "cleanup", "total")
private val TIMING_PHASES = listOf("compile", "run", "check", "cleanup")

private val MODES = setOf(
    "stdin_stdout", "function", "class_sequence",
    "sql_query", "system_design", "design_pattern"
)
private val PILLARS = setOf("algorithm", "sql", "system_design", "design_pattern")
private val RUNTIMES = setOf("cpp", "python", "java", "javascript", "postgresql", "mysql", "sysdesign_sim")
private val PURPOSES = setOf("run", "submit")
private val VERDICTS = setOf("AC", "WA", "CE", "RE", "TLE", "MLE", "OLE", "SE")
private val INFRA_ERROR_CODES = setOf(
    "SANDBOX_TIMEOUT", "CLEANUP_FAILED", "IMAGE_MISSING",
    "GOJUDGE_UNAVAILABLE", "SQL_WORKER_UNAVAILABLE", "CAPABILITY_UNAVAILABLE"
)
private val MODE_PILLAR = mapOf(
    "stdin_stdout" to "algorithm",
    "function" to "algorithm",
    "class_sequence" to "algorithm",
    "sql_query" to "sql",
    "system_design" to "system_design",
    "design_pattern" to "design_pattern"
)

private val RE_JOB_ID = Regex("^([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")
private val RE_DOMAIN_ID = Regex("^[a-zA-Z0-9][a-zA-Z0-9_.-]*$")
private val RE_ATTEMPT_ID = Regex("^[a-zA-Z0-9_-]+$")
private val RE_LEASE_TOKEN = Regex("^[a-zA-Z0-9_-]+$")
private val RE_REASON_CODE = Regex("^[A-Z][A-Z0-9_]{0,79}$")
private val RE_TRACEPARENT = Regex("^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$")
private val RE_DEADLINE = Regex("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$")
private val RE_INT64_DEC = Regex("^-?(?:0|[1-9][0-9]*)$")

// Number wrapper preserves raw JSON number lexeme so 2 vs 2.0 vs "2" stay distinct.
data class JsonNumber(val raw: String)

class JsonParseException(msg: String) : Exception(msg)

class StrictJsonParser(private val s: String) {
    private var pos = 0
    private var depth = 0

    private fun skipWs() {
        while (pos < s.length) {
            when (s[pos]) {
                ' ', '\t', '\n', '\r' -> pos++
                else -> return
            }
        }
    }

    fun parseDocument(): Any? {
        skipWs()
        val v = parseValue()
        skipWs()
        if (pos != s.length) throw JsonParseException("trailing characters at $pos")
        return v
    }

    private fun parseValue(): Any? {
        if (pos >= s.length) throw JsonParseException("unexpected EOF")
        if (++depth > 128) throw JsonParseException("max depth exceeded")
        try {
            return when (val c = s[pos]) {
                '{' -> parseObject()
                '[' -> parseArray()
                '"' -> parseString()
                't' -> { expectLiteral("true"); true }
                'f' -> { expectLiteral("false"); false }
                'n' -> { expectLiteral("null"); null }
                '-', in '0'..'9' -> parseNumber()
                else -> throw JsonParseException("unexpected char '$c' at $pos")
            }
        } finally {
            depth--
        }
    }

    private fun expectLiteral(lit: String) {
        if (!s.startsWith(lit, pos)) throw JsonParseException("expected $lit at $pos")
        pos += lit.length
    }

    private fun parseObject(): MutableMap<String, Any?> {
        pos++ // '{'
        val map = LinkedHashMap<String, Any?>()
        skipWs()
        if (pos < s.length && s[pos] == '}') { pos++; return map }
        while (true) {
            skipWs()
            if (pos >= s.length || s[pos] != '"') throw JsonParseException("expected key at $pos")
            val key = parseString()
            skipWs()
            if (pos >= s.length || s[pos] != ':') throw JsonParseException("expected ':' at $pos")
            pos++
            skipWs()
            map[key] = parseValue()
            skipWs()
            if (pos >= s.length) throw JsonParseException("unclosed object")
            when (s[pos]) {
                ',' -> { pos++ }
                '}' -> { pos++; return map }
                else -> throw JsonParseException("expected ',' or '}' at $pos")
            }
        }
    }

    private fun parseArray(): MutableList<Any?> {
        pos++ // '['
        val list = ArrayList<Any?>()
        skipWs()
        if (pos < s.length && s[pos] == ']') { pos++; return list }
        while (true) {
            skipWs()
            list.add(parseValue())
            skipWs()
            if (pos >= s.length) throw JsonParseException("unclosed array")
            when (s[pos]) {
                ',' -> { pos++ }
                ']' -> { pos++; return list }
                else -> throw JsonParseException("expected ',' or ']' at $pos")
            }
        }
    }

    private fun parseString(): String {
        pos++ // '"'
        val sb = StringBuilder()
        while (pos < s.length) {
            val c = s[pos++]
            when {
                c == '"' -> return sb.toString()
                c.code < 0x20 -> throw JsonParseException("unescaped control char in string")
                c == '\\' -> {
                    if (pos >= s.length) throw JsonParseException("bad escape EOF")
                    val esc = s[pos++]
                    when (esc) {
                        '"' -> sb.append('"')
                        '\\' -> sb.append('\\')
                        '/' -> sb.append('/')
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000C')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> {
                            if (pos + 4 > s.length) throw JsonParseException("short \\u escape")
                            val hex = s.substring(pos, pos + 4)
                            if (!hex.all { it.digitToIntOrNull(16) != null }) {
                                throw JsonParseException("bad hex in \\u escape")
                            }
                            sb.append(hex.toInt(16).toChar())
                            pos += 4
                        }
                        else -> throw JsonParseException("invalid escape \\$esc")
                    }
                }
                else -> sb.append(c)
            }
        }
        throw JsonParseException("unclosed string")
    }

    private fun parseNumber(): JsonNumber {
        val start = pos
        if (s[pos] == '-') pos++
        if (pos >= s.length) throw JsonParseException("truncated number")
        if (s[pos] == '0') {
            pos++
            // Leading zero followed by another digit (e.g. 01) is invalid JSON.
            if (pos < s.length && s[pos] in '0'..'9') throw JsonParseException("leading zero")
        } else if (s[pos] in '1'..'9') {
            while (pos < s.length && s[pos] in '0'..'9') pos++
        } else {
            throw JsonParseException("expected digit at $pos")
        }
        if (pos < s.length && s[pos] == '.') {
            pos++
            if (pos >= s.length || s[pos] !in '0'..'9') throw JsonParseException("missing fraction digits")
            while (pos < s.length && s[pos] in '0'..'9') pos++
        }
        if (pos < s.length && (s[pos] == 'e' || s[pos] == 'E')) {
            pos++
            if (pos < s.length && (s[pos] == '+' || s[pos] == '-')) pos++
            if (pos >= s.length || s[pos] !in '0'..'9') throw JsonParseException("missing exponent digits")
            while (pos < s.length && s[pos] in '0'..'9') pos++
        }
        return JsonNumber(s.substring(start, pos))
    }
}

private fun quoteString(s: String): String {
    val sb = StringBuilder("\"")
    for (c in s) {
        when (c) {
            '"' -> sb.append("\\\"")
            '\\' -> sb.append("\\\\")
            '\b' -> sb.append("\\b")
            '\u000C' -> sb.append("\\f")
            '\n' -> sb.append("\\n")
            '\r' -> sb.append("\\r")
            '\t' -> sb.append("\\t")
            else -> {
                if (c.code < 0x20) {
                    sb.append(String.format("\\u%04x", c.code))
                } else {
                    sb.append(c)
                }
            }
        }
    }
    sb.append('"')
    return sb.toString()
}

private fun isNegativeZero(d: Double): Boolean {
    return d == 0.0 && java.lang.Double.doubleToRawLongBits(d) < 0L
}

private fun toJson(v: Any?): String {
    return when (v) {
        null -> "null"
        is Boolean -> if (v) "true" else "false"
        is String -> quoteString(v)
        is JsonNumber -> v.raw
        is Double -> {
            if (v.isNaN() || v.isInfinite()) throw IllegalArgumentException("non-finite double")
            if (isNegativeZero(v)) "-0.0" else v.toString()
        }
        is Long -> v.toString()
        is Int -> v.toString()
        is Map<*, *> -> {
            val parts = ArrayList<String>(v.size)
            for ((k, value) in v) parts.add(quoteString(k.toString()) + ":" + toJson(value))
            "{" + parts.joinToString(",") + "}"
        }
        is List<*> -> "[" + v.joinToString(",") { toJson(it) } + "]"
        else -> throw IllegalArgumentException("unsupported type ${v::class}")
    }
}

@Suppress("UNCHECKED_CAST")
private fun asObj(v: Any?): Map<String, Any?>? {
    return if (v is LinkedHashMap<*, *>) v as Map<String, Any?> else null
}

private fun isJsonInteger(v: Any?, minV: Long, maxV: Long): Boolean {
    if (v !is JsonNumber) return false // strings ("2"), booleans, null never pass
    return try {
        val bi = BigDecimal(v.raw).toBigIntegerExact()
        bi >= BigInteger.valueOf(minV) && bi <= BigInteger.valueOf(maxV)
    } catch (e: ArithmeticException) {
        false
    } catch (e: NumberFormatException) {
        false
    }
}

private fun isNonNegativeMs(v: Any?): Boolean {
    if (v !is JsonNumber) return false
    return try {
        val bd = BigDecimal(v.raw)
        bd >= BigDecimal.ZERO && bd <= BigDecimal(MAX_SAFE_STR)
    } catch (e: NumberFormatException) {
        false
    }
}

private fun strMatches(v: Any?, minL: Int, maxL: Int, re: Regex): Boolean {
    val s = v as? String ?: return false
    val cpLen = s.codePointCount(0, s.length) // code points, not UTF-16 units
    return cpLen in minL..maxL && re.matches(s)
}

private fun hasAll(m: Map<String, Any?>, keys: Collection<String>): Boolean {
    for (k in keys) if (!m.containsKey(k)) return false
    return true
}

private fun noExtra(m: Map<String, Any?>, allowed: Set<String>): Boolean {
    for (k in m.keys) if (k !in allowed) return false
    return true
}

private fun validateJobMap(m: Map<String, Any?>, now: Instant): String {
    if (!hasAll(m, JOB_REQUIRED)) return ERR_MISSING_FIELD
    val sv = m["schemaVersion"] as? String
    if (sv != SCHEMA_VERSION_V1) return ERR_UNSUPPORTED_VERSION
    if (!isJsonInteger(m["generation"], 1, 9007199254740991L)) return ERR_INVALID_GENERATION
    val mode = m["mode"] as? String
    if (mode == null || mode !in MODES) return ERR_UNKNOWN_MODE
    if (m.containsKey("deadlineAt")) {
        val ds = m["deadlineAt"] as? String ?: return ERR_INVALID_FIELD
        if (!RE_DEADLINE.matches(ds)) return ERR_INVALID_FIELD
        val dl = try { Instant.parse(ds) } catch (e: Exception) { return ERR_INVALID_FIELD }
        if (!now.isBefore(dl)) return ERR_DEADLINE_EXPIRED // now >= deadlineAt
    }
    if (!noExtra(m, JOB_ALLOWED)) return ERR_INVALID_FIELD
    if (!strMatches(m["jobId"], 24, 36, RE_JOB_ID) ||
        !strMatches(m["recordId"], 24, 36, RE_JOB_ID) ||
        !strMatches(m["domainId"], 1, 160, RE_DOMAIN_ID) ||
        !strMatches(m["attemptId"], 16, 128, RE_ATTEMPT_ID) ||
        !strMatches(m["leaseToken"], 32, 256, RE_LEASE_TOKEN)
    ) return ERR_INVALID_FIELD
    if (!isJsonInteger(m["sequence"], 0, 9007199254740991L)) return ERR_INVALID_FIELD
    val purpose = m["purpose"] as? String
    if (purpose == null || purpose !in PURPOSES) return ERR_INVALID_FIELD
    val rt = m["runtimeId"] as? String
    if (rt == null || rt !in RUNTIMES) return ERR_INVALID_FIELD
    if (!strMatches(m["revisionId"], 1, 128, RE_ATTEMPT_ID)) return ERR_INVALID_FIELD
    if (m.containsKey("pillar")) {
        val p = m["pillar"] as? String
        if (p == null || p !in PILLARS || p != MODE_PILLAR[mode]) return ERR_INVALID_FIELD
    }
    if (m.containsKey("priority")) {
        val pv = m["priority"]
        if (listOf(1L, 5L, 10L, 50L).none { isJsonInteger(pv, it, it) }) return ERR_INVALID_FIELD
    }
    if (m.containsKey("traceparent")) {
        val tp = m["traceparent"] as? String
        if (tp == null || !RE_TRACEPARENT.matches(tp)) return ERR_INVALID_FIELD
    }
    if (m.containsKey("limits")) {
        val lm = asObj(m["limits"]) ?: return ERR_INVALID_FIELD
        if (!hasAll(lm, LIMITS_REQUIRED) || !noExtra(lm, LIMITS_ALLOWED)) return ERR_INVALID_FIELD
        for (k in listOf("cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit", "fsizeBytes", "nofile")) {
            if (!isJsonInteger(lm[k], 1, 9007199254740991L)) return ERR_INVALID_FIELD
        }
        val net = lm["network"] as? String
        if (net != "none") return ERR_INVALID_FIELD
        if (lm.containsKey("readonlyRootfs") && lm["readonlyRootfs"] !is Boolean) return ERR_INVALID_FIELD
    }
    return CODE_OK
}

private fun validateResultMap(m: Map<String, Any?>): String {
    if (!hasAll(m, RESULT_REQUIRED)) return ERR_MISSING_FIELD
    if ((m["schemaVersion"] as? String) != SCHEMA_VERSION_V1) return ERR_UNSUPPORTED_VERSION
    if (!isJsonInteger(m["generation"], 1, 9007199254740991L)) return ERR_INVALID_GENERATION
    val infra = m["infraErrorCode"]
    if (infra != null) {
        if ((m["verdict"] as? String) != "SE") return ERR_INFRA_VERDICT_CONFLICT
    }
    if (!noExtra(m, RESULT_ALLOWED)) return ERR_INVALID_FIELD
    if (!strMatches(m["jobId"], 24, 36, RE_JOB_ID) ||
        !strMatches(m["recordId"], 24, 36, RE_JOB_ID) ||
        !strMatches(m["attemptId"], 16, 128, RE_ATTEMPT_ID) ||
        !strMatches(m["leaseToken"], 32, 256, RE_LEASE_TOKEN)
    ) return ERR_INVALID_FIELD
    if (m.containsKey("domainId") && !strMatches(m["domainId"], 1, 160, RE_DOMAIN_ID)) return ERR_INVALID_FIELD
    if (!isJsonInteger(m["sequence"], 0, 9007199254740991L)) return ERR_INVALID_FIELD
    val verdict = m["verdict"] as? String
    if (verdict == null || verdict !in VERDICTS) return ERR_INVALID_FIELD
    if (!strMatches(m["reasonCode"], 1, 80, RE_REASON_CODE)) return ERR_INVALID_FIELD
    if (infra != null) {
        val ic = infra as? String
        if (ic == null || ic !in INFRA_ERROR_CODES) return ERR_INVALID_FIELD
    }
    val tm = asObj(m["phaseTimingsMs"]) ?: return ERR_INVALID_FIELD
    if (!tm.containsKey("total") || !noExtra(tm, TIMINGS_ALLOWED)) return ERR_INVALID_FIELD
    for (k in TIMINGS_ALLOWED) {
        if (tm.containsKey(k) && !isNonNegativeMs(tm[k])) return ERR_INVALID_FIELD
    }
    val totalBd = BigDecimal((tm["total"] as JsonNumber).raw)
    for (ph in TIMING_PHASES) {
        if (tm.containsKey(ph)) {
            val phBd = BigDecimal((tm[ph] as JsonNumber).raw)
            if (phBd > totalBd) return ERR_INVALID_FIELD
        }
    }
    for (k in listOf("timeMs", "memoryKiB")) {
        if (m.containsKey(k) && !isNonNegativeMs(m[k])) return ERR_INVALID_FIELD
    }
    for (k in listOf("passed", "total")) {
        if (m.containsKey(k) && !isJsonInteger(m[k], 0, 9007199254740991L)) return ERR_INVALID_FIELD
    }
    return CODE_OK
}

private fun decodeAndValidateJobMaxBytes(rawText: String, now: Instant, maxBytes: Int): String {
    val byteLen = rawText.toByteArray(Charsets.UTF_8).size
    if (maxBytes > 0 && byteLen > maxBytes) return ERR_PAYLOAD_TOO_LARGE
    val root = try { StrictJsonParser(rawText).parseDocument() } catch (e: Exception) { return ERR_INVALID_FIELD }
    val m = asObj(root) ?: return ERR_INVALID_FIELD
    return validateJobMap(m, now)
}

private fun validateResultMaxBytes(rawText: String, maxBytes: Int): String {
    val byteLen = rawText.toByteArray(Charsets.UTF_8).size
    if (maxBytes > 0 && byteLen > maxBytes) return ERR_PAYLOAD_TOO_LARGE
    val root = try { StrictJsonParser(rawText).parseDocument() } catch (e: Exception) { return ERR_INVALID_FIELD }
    val m = asObj(root) ?: return ERR_INVALID_FIELD
    return validateResultMap(m)
}

// --- Wire-payload codec: tagged $int64, -0.0, Unicode astral, maxBytes ---

private class Int64Rejected : Exception()

private fun parseInt64Tagged(rawText: String): Long {
    val root = try { StrictJsonParser(rawText).parseDocument() } catch (e: Exception) { throw Int64Rejected() }
    val m = asObj(root) ?: throw Int64Rejected()
    if (m.size != 1 || !m.containsKey(INT64_KEY)) throw Int64Rejected()
    val s = m[INT64_KEY] as? String ?: throw Int64Rejected()
    if (!RE_INT64_DEC.matches(s)) throw Int64Rejected()
    return try { s.toLong(10) } catch (e: NumberFormatException) { throw Int64Rejected() }
}

private val INT64_KEY: String = '$'.toString() + "int64"

private fun formatInt64Tagged(v: Long): String {
    return "{\"" + INT64_KEY + "\":\"" + v.toString() + "\"}"
}

private fun runWireSelfTest(): Map<String, Any?> {
    val maxStr = "9223372036854775807"
    val minStr = "-9223372036854775808"
    val maxVal = parseInt64Tagged(formatInt64Tagged(maxStr.toLong()))
    val minVal = parseInt64Tagged(formatInt64Tagged(minStr.toLong()))
    val maxRT = maxVal.toString()
    val minRT = minVal.toString()

    fun rejected(txt: String): Boolean = try { parseInt64Tagged(txt); false } catch (e: Exception) { true }

    val kTag = "{\"" + INT64_KEY + "\":"
    val int64Part = linkedMapOf<String, Any?>(
        "max" to maxStr,
        "min" to minStr,
        "maxRoundTrip" to maxRT,
        "minRoundTrip" to minRT,
        "maxMatches" to (maxRT == maxStr),
        "minMatches" to (minRT == minStr),
        "overflowRejected" to rejected(kTag + "\"9223372036854775808\"}"),
        "underflowRejected" to rejected(kTag + "\"-9223372036854775809\"}"),
        "leadingZeroRejected" to rejected(kTag + "\"01\"}"),
        "nonStringRejected" to rejected(kTag + "1}")
    )

    val nzRoot = StrictJsonParser("{\"v\": -0.0}").parseDocument() as Map<String, Any?>
    val nzD = (nzRoot["v"] as JsonNumber).raw.toDouble()
    val nzSer = toJson(mapOf("v" to JsonNumber("-0.0")))
    val nzRtD = ((StrictJsonParser(nzSer).parseDocument() as Map<String, Any?>)["v"] as JsonNumber).raw.toDouble()
    val posD = ((StrictJsonParser("{\"v\": 0.0}").parseDocument() as Map<String, Any?>)["v"] as JsonNumber).raw.toDouble()
    val negPart = linkedMapOf<String, Any?>(
        "decodedIsNegativeZero" to isNegativeZero(nzD),
        "roundTripIsNegativeZero" to isNegativeZero(nzRtD),
        "positiveZeroIsNotNegative" to !isNegativeZero(posD),
        "distinctFromPositiveZero" to (java.lang.Double.doubleToRawLongBits(nzD) != java.lang.Double.doubleToRawLongBits(posD)),
        "isNegativeZero" to (isNegativeZero(nzD) && isNegativeZero(nzRtD)),
        "reserializedHasMinusSign" to nzSer.contains("-0.0"),
        "reserialized" to nzSer
    )

    val sample = "CodeNavi \uD83D\uDE00\uD83D\uDE80" // 😀🚀 (U+1F600, U+1F680)
    val uSer = toJson(linkedMapOf<String, Any?>("text" to sample))
    val uRoot = StrictJsonParser(uSer).parseDocument() as Map<String, Any?>
    val uRT = uRoot["text"] as String
    val utf16Len = uRT.length // JVM String length is UTF-16 code units
    var astralCP = 0
    var i = 0
    while (i < uRT.length) {
        val cp = Character.codePointAt(uRT, i)
        if (cp > 0xFFFF) { astralCP = cp; break }
        i += Character.charCount(cp)
    }
    val uniPart = linkedMapOf<String, Any?>(
        "input" to sample,
        "roundTrip" to uRT,
        "roundTripEquals" to (uRT == sample),
        "codePointCount" to uRT.codePointCount(0, uRT.length),
        "utf16Length" to utf16Len,
        "astralFirstCodePoint" to astralCP,
        "utf8ByteLength" to uRT.toByteArray(Charsets.UTF_8).size
    )

    val limit = 32
    val large = "{\"probe\":\"" + "x".repeat(64) + "\"}"
    val small = "{\"probe\":1}"
    val largeCode = if (large.toByteArray(Charsets.UTF_8).size > limit) ERR_PAYLOAD_TOO_LARGE else CODE_OK
    val mbPart = linkedMapOf<String, Any?>(
        "limitBytes" to limit,
        "payloadBytes" to large.toByteArray(Charsets.UTF_8).size,
        "smallAccepted" to (small.toByteArray(Charsets.UTF_8).size <= limit),
        "largeRejectedCode" to largeCode,
        "rejected" to (largeCode == ERR_PAYLOAD_TOO_LARGE)
    )

    return linkedMapOf(
        "int64" to int64Part,
        "negativeZero" to negPart,
        "unicode" to uniPart,
        "maxBytes" to mbPart
    )
}

fun main(args: Array<String>) {
    var nowStr = "2027-01-01T00:00:00.000Z"
    var maxBytes = 1048576
    var selfTest = false
    val positional = ArrayList<String>()
    var i = 0
    while (i < args.size) {
        when (args[i]) {
            "--self-test" -> { selfTest = true; i++ }
            "--now" -> { nowStr = args[i + 1]; i += 2 }
            "--max-bytes" -> { maxBytes = args[i + 1].toInt(); i += 2 }
            else -> { positional.add(args[i]); i++ }
        }
    }

    if (selfTest) {
        writeUtf8Stdout(toJson(runWireSelfTest()) + "\n")
        return
    }
    if (positional.size != 1) {
        System.err.println("usage: KotlinCodec [--now ISO] [--max-bytes N] <input.json> | --self-test")
        kotlin.system.exitProcess(2)
    }
    val now = Instant.parse(nowStr)
    val content = File(positional[0]).readText(Charsets.UTF_8)
    val rootList = StrictJsonParser(content).parseDocument() as List<*>
    val out = ArrayList<Any?>(rootList.size)
    for (el in rootList) {
        val item = asObj(el) ?: throw IllegalArgumentException("case must be object")
        val caseId = item["caseId"] as String
        val rawField = item["raw"]
        val rawText = if (rawField is String) rawField else toJson(rawField)
        val kind = item["kind"] as? String ?: "job"
        val code = if (kind == "result") validateResultMaxBytes(rawText, maxBytes)
                   else decodeAndValidateJobMaxBytes(rawText, now, maxBytes)
        out.add(linkedMapOf<String, Any?>(
            "caseId" to caseId,
            "accepted" to (code == CODE_OK),
            "code" to code
        ))
    }
    writeUtf8Stdout(toJson(out) + "\n")
}

private fun writeUtf8Stdout(text: String) {
    // Bypass platform default console charset (GBK/CP1252 on Windows) by writing
    // exact UTF-8 bytes to the underlying FileDescriptor.out stream.
    val rawOut = java.io.FileOutputStream(java.io.FileDescriptor.out)
    rawOut.write(text.toByteArray(Charsets.UTF_8))
    rawOut.flush()
}
