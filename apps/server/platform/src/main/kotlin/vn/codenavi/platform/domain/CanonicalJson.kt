package vn.codenavi.platform.domain

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.MapperFeature
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.databind.node.DecimalNode
import com.fasterxml.jackson.databind.node.DoubleNode
import com.fasterxml.jackson.databind.node.FloatNode
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import java.math.BigDecimal
import java.util.TreeMap

/**
 * Deterministic canonical JSON serializer (sorted keys, depth <= 64, nodes <= 100,000, -0.0 -> 0).
 * Keeps digest parity with the game contract (Q2 / canonicalJsonString).
 */
object CanonicalJson {
    const val MAX_DEPTH = 64
    const val MAX_NODES = 100_000
    private val mapper = ObjectMapper()
        // PROF-01: canonical factory shared by audit hash chains, ETag digests and idempotency
        // fingerprints. Kotlin data classes and java.time values must serialize deterministically
        // instead of failing with "Java 8 date/time type not supported by default".
        .registerKotlinModule()
        .registerModule(JavaTimeModule())
        .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
        .configure(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS, true)
        .configure(MapperFeature.SORT_PROPERTIES_ALPHABETICALLY, true)

    fun canonicalize(rawJson: String): String {
        val tree = try {
            mapper.readTree(rawJson)
        } catch (ex: Exception) {
            throw ValidationError("INVALID_JSON", "Malformed JSON payload")
        } ?: throw ValidationError("INVALID_JSON", "Empty JSON payload")
        val sb = StringBuilder()
        val counter = intArrayOf(0)
        writeCanonical(tree, sb, 0, counter)
        return sb.toString()
    }

    fun canonicalizeObject(map: Map<String, Any?>): String {
        val tree = mapper.valueToTree<JsonNode>(map)
        val sb = StringBuilder()
        val counter = intArrayOf(0)
        writeCanonical(tree, sb, 0, counter)
        return sb.toString()
    }

    private fun writeCanonical(node: JsonNode, sb: StringBuilder, depth: Int, counter: IntArray) {
        if (depth > MAX_DEPTH) throw ValidationError("JSON_DEPTH_EXCEEDED")
        if (++counter[0] > MAX_NODES) throw ValidationError("JSON_NODE_LIMIT_EXCEEDED")
        when {
            node.isObject -> {
                val sorted = TreeMap<String, JsonNode>()
                node.fields().forEachRemaining { (k, v) -> sorted[k] = v }
                sb.append('{')
                var first = true
                for ((k, v) in sorted) {
                    if (!first) sb.append(',')
                    first = false
                    sb.append(mapper.writeValueAsString(k))
                    sb.append(':')
                    writeCanonical(v, sb, depth + 1, counter)
                }
                sb.append('}')
            }
            node.isArray -> {
                sb.append('[')
                for (i in 0 until node.size()) {
                    if (i > 0) sb.append(',')
                    writeCanonical(node[i], sb, depth + 1, counter)
                }
                sb.append(']')
            }
            node is DoubleNode -> {
                val d = node.doubleValue()
                if (!d.isFinite()) throw ValidationError("INVALID_NUMBER")
                sb.append(if (d == 0.0) "0" else BigDecimal.valueOf(d).stripTrailingZeros().toPlainString())
            }
            node is FloatNode -> {
                val f = node.floatValue()
                if (!f.isFinite()) throw ValidationError("INVALID_NUMBER")
                sb.append(if (f == 0.0f) "0" else BigDecimal.valueOf(f.toDouble()).stripTrailingZeros().toPlainString())
            }
            node is DecimalNode -> {
                val bd = node.decimalValue()
                sb.append(if (bd.signum() == 0) "0" else bd.stripTrailingZeros().toPlainString())
            }
            node.isNumber -> sb.append(node.numberValue().toString())
            node.isTextual -> sb.append(mapper.writeValueAsString(node.textValue()))
            node.isBoolean -> sb.append(if (node.booleanValue()) "true" else "false")
            else -> sb.append("null")
        }
    }
}
