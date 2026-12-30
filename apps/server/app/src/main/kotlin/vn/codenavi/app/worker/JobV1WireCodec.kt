package vn.codenavi.app.worker

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import vn.codenavi.judging.api.JobEnvelopeV1
import vn.codenavi.judging.api.JobV1EnvelopeAdapter
import vn.codenavi.judging.api.JobV1ValidationResult
import vn.codenavi.judging.api.PhaseTimingsV1
import vn.codenavi.judging.api.ResultEnvelopeV1
import java.nio.charset.StandardCharsets

/**
 * Strict JSON wire codec enforcing `job-v1.schema.json` presence semantics (`has()` vs null),
 * exact JSON types (rejecting strings for integers), `additionalProperties: false`, explicit
 * `"infraErrorCode": null` on ResultEnvelopeV1, and omitting null optional properties.
 */
object JobV1WireCodec {
    private val JOB_REQUIRED = listOf(
        "schemaVersion", "jobId", "recordId", "domainId", "attemptId",
        "generation", "leaseToken", "sequence", "mode", "purpose",
        "runtimeId", "revisionId",
    )
    private val JOB_ALLOWED = (JOB_REQUIRED + listOf("pillar", "problemId", "priority", "traceparent", "deadlineAt", "limits", "manifestDigest")).toSet()

    private val RESULT_REQUIRED = listOf(
        "schemaVersion", "jobId", "recordId", "attemptId", "generation",
        "leaseToken", "sequence", "verdict", "reasonCode", "infraErrorCode",
        "phaseTimingsMs",
    )
    private val RESULT_ALLOWED = (RESULT_REQUIRED + listOf("domainId", "lifecycle", "timeMs", "memoryKiB", "passed", "total")).toSet()

    const val CANONICAL_CANCEL_STATE = "canceled"
    const val CANONICAL_PROBLEM_ID_FIELD = "problemId"

    fun requireCanonicalCancelState(value: String): String {
        require(value == CANONICAL_CANCEL_STATE) { "Legacy 'cancelled' spelling is rejected on job-v1 wire; use 'canceled'" }
        return value
    }

    private val LIMITS_REQUIRED = listOf("cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit", "fsizeBytes", "nofile", "network")
    private val LIMITS_ALLOWED = (LIMITS_REQUIRED + "readonlyRootfs").toSet()
    private val TIMING_ALLOWED = setOf("compile", "run", "check", "cleanup", "total")

    fun encodeJob(mapper: ObjectMapper, job: JobEnvelopeV1): ObjectNode {
        val node = mapper.createObjectNode()
        node.put("schemaVersion", job.schemaVersion)
        node.put("jobId", job.jobId)
        node.put("recordId", job.recordId)
        node.put("domainId", job.domainId)
        node.put("attemptId", job.attemptId)
        node.put("generation", job.generation)
        node.put("leaseToken", job.leaseToken)
        node.put("sequence", job.sequence)
        node.put("mode", job.mode)
        job.pillar?.let { node.put("pillar", it) }
        node.put("purpose", job.purpose)
        node.put("runtimeId", job.runtimeId)
        node.put("revisionId", job.revisionId)
        job.problemId?.let { node.put("problemId", it) }
        job.priority?.let { node.put("priority", it) }
        job.traceparent?.let { node.put("traceparent", it) }
        job.deadlineAt?.let { node.put("deadlineAt", it) }
        job.manifestDigest?.let { node.put("manifestDigest", it) }
        job.limits?.let { l ->
            val lim = mapper.createObjectNode()
            lim.put("cpuQuotaMs", l.cpuQuotaMs)
            lim.put("wallMs", l.wallMs)
            lim.put("memoryLimitBytes", l.memoryLimitBytes)
            lim.put("pidsLimit", l.pidsLimit)
            lim.put("fsizeBytes", l.fsizeBytes)
            lim.put("nofile", l.nofile)
            lim.put("network", l.network)
            l.readonlyRootfs?.let { lim.put("readonlyRootfs", it) }
            node.set<JsonNode>("limits", lim)
        }
        return node
    }

    fun encodeResult(mapper: ObjectMapper, res: ResultEnvelopeV1): ObjectNode {
        val node = mapper.createObjectNode()
        node.put("schemaVersion", res.schemaVersion)
        node.put("jobId", res.jobId)
        node.put("recordId", res.recordId)
        res.domainId?.let { node.put("domainId", it) }
        node.put("attemptId", res.attemptId)
        node.put("generation", res.generation)
        node.put("leaseToken", res.leaseToken)
        node.put("sequence", res.sequence)
        node.put("verdict", res.verdict)
        res.lifecycle?.let { node.put("lifecycle", it) }
        node.put("reasonCode", res.reasonCode)
        if (res.infraErrorCode == null) node.putNull("infraErrorCode") else node.put("infraErrorCode", res.infraErrorCode)
        val timings = mapper.createObjectNode()
        res.phaseTimingsMs.compile?.let { timings.put("compile", it) }
        res.phaseTimingsMs.run?.let { timings.put("run", it) }
        res.phaseTimingsMs.check?.let { timings.put("check", it) }
        res.phaseTimingsMs.cleanup?.let { timings.put("cleanup", it) }
        timings.put("total", res.phaseTimingsMs.total)
        node.set<JsonNode>("phaseTimingsMs", timings)
        res.timeMs?.let { node.put("timeMs", it) }
        res.memoryKiB?.let { node.put("memoryKiB", it) }
        res.passed?.let { node.put("passed", it) }
        res.total?.let { node.put("total", it) }
        return node
    }

    fun decodeAndValidateJob(mapper: ObjectMapper, raw: String): JobV1ValidationResult<JobEnvelopeV1> {
        val root = parseObject(mapper, raw) ?: return errOrTooLarge(raw)
        if (root.fieldNames().asSequence().any { it !in JOB_ALLOWED }) {
            return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "unexpectedProperty")
        }
        val verNode = root.get("schemaVersion")
            ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_MISSING_FIELD, "schemaVersion")
        if (!verNode.isTextual || verNode.textValue() != JobV1EnvelopeAdapter.SCHEMA_VERSION) {
            return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_UNSUPPORTED_VERSION, "schemaVersion")
        }
        for (req in JOB_REQUIRED) {
            if (!root.has(req)) {
                val code = if (req == "generation") JobV1EnvelopeAdapter.ERR_INVALID_GENERATION else JobV1EnvelopeAdapter.ERR_MISSING_FIELD
                return JobV1ValidationResult.Err(code, req)
            }
        }
        val jobId = reqText(root, "jobId") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "jobId")
        val recordId = reqText(root, "recordId") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "recordId")
        val domainId = reqText(root, "domainId") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "domainId")
        val attemptId = reqText(root, "attemptId") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "attemptId")
        val generation = reqSafeInt(root, "generation") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_GENERATION, "generation")
        val leaseToken = reqText(root, "leaseToken") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "leaseToken")
        val sequence = reqSafeInt(root, "sequence") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "sequence")
        val mode = reqText(root, "mode") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_UNKNOWN_MODE, "mode")
        val pillar = optText(root, "pillar") ?: if (root.has("pillar")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "pillar") else null
        val purpose = reqText(root, "purpose") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "purpose")
        val runtimeId = reqText(root, "runtimeId") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "runtimeId")
        val revisionId = reqText(root, "revisionId") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "revisionId")
        val problemId = if (root.has("problemId")) {
            reqSafeInt(root, "problemId") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "problemId")
        } else null
        val priority = if (root.has("priority")) {
            val p = reqSafeInt(root, "priority") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "priority")
            if (p > Int.MAX_VALUE || p < Int.MIN_VALUE) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "priority")
            p.toInt()
        } else null
        val traceparent = optText(root, "traceparent") ?: if (root.has("traceparent")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "traceparent") else null
        val deadlineAt = optText(root, "deadlineAt") ?: if (root.has("deadlineAt")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "deadlineAt") else null
        val limits = if (root.has("limits")) {
            when (val lRes = decodeLimits(root.get("limits"))) {
                is JobV1ValidationResult.Ok -> lRes.value
                is JobV1ValidationResult.Err -> return lRes
            }
        } else null
        val manifestDigest = optText(root, "manifestDigest")
            ?: if (root.has("manifestDigest")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "manifestDigest") else null

        return JobV1EnvelopeAdapter.validateJob(
            JobEnvelopeV1(
                schemaVersion = JobV1EnvelopeAdapter.SCHEMA_VERSION,
                jobId = jobId,
                recordId = recordId,
                domainId = domainId,
                attemptId = attemptId,
                generation = generation,
                leaseToken = leaseToken,
                sequence = sequence,
                mode = mode,
                pillar = pillar,
                purpose = purpose,
                runtimeId = runtimeId,
                revisionId = revisionId,
                problemId = problemId,
                priority = priority,
                traceparent = traceparent,
                deadlineAt = deadlineAt,
                limits = limits,
                manifestDigest = manifestDigest,
            ),
        )
    }

    fun decodeAndValidateResult(mapper: ObjectMapper, raw: String): JobV1ValidationResult<ResultEnvelopeV1> {
        val root = parseObject(mapper, raw) ?: return errOrTooLarge(raw)
        if (root.fieldNames().asSequence().any { it !in RESULT_ALLOWED }) {
            return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "unexpectedProperty")
        }
        val verNode = root.get("schemaVersion")
            ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_MISSING_FIELD, "schemaVersion")
        if (!verNode.isTextual || verNode.textValue() != JobV1EnvelopeAdapter.SCHEMA_VERSION) {
            return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_UNSUPPORTED_VERSION, "schemaVersion")
        }
        for (req in RESULT_REQUIRED) {
            if (!root.has(req)) {
                val code = if (req == "generation") JobV1EnvelopeAdapter.ERR_INVALID_GENERATION else JobV1EnvelopeAdapter.ERR_MISSING_FIELD
                return JobV1ValidationResult.Err(code, req)
            }
        }
        val jobId = reqText(root, "jobId") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "jobId")
        val recordId = reqText(root, "recordId") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "recordId")
        val domainId = optText(root, "domainId") ?: if (root.has("domainId")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "domainId") else null
        val attemptId = reqText(root, "attemptId") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "attemptId")
        val generation = reqSafeInt(root, "generation") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_GENERATION, "generation")
        val leaseToken = reqText(root, "leaseToken") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "leaseToken")
        val sequence = reqSafeInt(root, "sequence") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "sequence")
        val verdict = reqText(root, "verdict") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "verdict")
        val lifecycle = optText(root, "lifecycle") ?: if (root.has("lifecycle")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "lifecycle") else null
        val reasonCode = reqText(root, "reasonCode") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "reasonCode")
        val infraNode = root.get("infraErrorCode")
        val infraErrorCode = when {
            infraNode == null || infraNode.isNull -> null
            infraNode.isTextual -> infraNode.textValue()
            else -> return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "infraErrorCode")
        }
        val timings = when (val tRes = decodeTimings(root.get("phaseTimingsMs"))) {
            is JobV1ValidationResult.Ok -> tRes.value
            is JobV1ValidationResult.Err -> return tRes
        }
        val timeMs = optNumber(root, "timeMs") ?: if (root.has("timeMs")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "timeMs") else null
        val memoryKiB = optNumber(root, "memoryKiB") ?: if (root.has("memoryKiB")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "memoryKiB") else null
        val passed = optSafeInt(root, "passed") ?: if (root.has("passed")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "passed") else null
        val total = optSafeInt(root, "total") ?: if (root.has("total")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "total") else null

        return JobV1EnvelopeAdapter.validateResult(
            ResultEnvelopeV1(
                schemaVersion = JobV1EnvelopeAdapter.SCHEMA_VERSION,
                jobId = jobId,
                recordId = recordId,
                domainId = domainId,
                attemptId = attemptId,
                generation = generation,
                leaseToken = leaseToken,
                sequence = sequence,
                verdict = verdict,
                reasonCode = reasonCode,
                infraErrorCode = infraErrorCode,
                phaseTimingsMs = timings,
                lifecycle = lifecycle,
                timeMs = timeMs,
                memoryKiB = memoryKiB,
                passed = passed,
                total = total,
            ),
        )
    }

    private fun decodeLimits(node: JsonNode?): JobV1ValidationResult<vn.codenavi.judging.api.LimitsV1> {
        if (node == null || !node.isObject) {
            return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "limits")
        }
        if (node.fieldNames().asSequence().any { it !in LIMITS_ALLOWED }) {
            return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "limits.unexpectedProperty")
        }
        for (req in LIMITS_REQUIRED) {
            if (!node.has(req)) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_MISSING_FIELD, "limits.$req")
        }
        val cpu = reqSafeInt(node, "cpuQuotaMs") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "limits.cpuQuotaMs")
        val wall = reqSafeInt(node, "wallMs") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "limits.wallMs")
        val mem = reqSafeInt(node, "memoryLimitBytes") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "limits.memoryLimitBytes")
        val pids = reqSafeInt(node, "pidsLimit") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "limits.pidsLimit")
        val fsize = reqSafeInt(node, "fsizeBytes") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "limits.fsizeBytes")
        val nofile = reqSafeInt(node, "nofile") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "limits.nofile")
        val network = reqText(node, "network") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "limits.network")
        val ro = if (node.has("readonlyRootfs")) {
            val n = node.get("readonlyRootfs")
            if (!n.isBoolean) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "limits.readonlyRootfs")
            n.booleanValue()
        } else null
        return JobV1ValidationResult.Ok(vn.codenavi.judging.api.LimitsV1(cpu, wall, mem, pids, fsize, nofile, network, ro))
    }

    private fun decodeTimings(node: JsonNode?): JobV1ValidationResult<PhaseTimingsV1> {
        if (node == null || !node.isObject) {
            return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "phaseTimingsMs")
        }
        if (node.fieldNames().asSequence().any { it !in TIMING_ALLOWED }) {
            return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "phaseTimingsMs.unexpectedProperty")
        }
        if (!node.has("total")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_MISSING_FIELD, "phaseTimingsMs.total")
        val total = optNumber(node, "total") ?: return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "phaseTimingsMs.total")
        val compile = optNumber(node, "compile") ?: if (node.has("compile")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "phaseTimingsMs.compile") else null
        val run = optNumber(node, "run") ?: if (node.has("run")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "phaseTimingsMs.run") else null
        val check = optNumber(node, "check") ?: if (node.has("check")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "phaseTimingsMs.check") else null
        val cleanup = optNumber(node, "cleanup") ?: if (node.has("cleanup")) return JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "phaseTimingsMs.cleanup") else null
        return JobV1ValidationResult.Ok(PhaseTimingsV1(compile, run, check, cleanup, total))
    }

    private fun parseObject(mapper: ObjectMapper, raw: String): JsonNode? {
        if (raw.toByteArray(StandardCharsets.UTF_8).size > JobV1EnvelopeAdapter.MAX_ENVELOPE_BYTES) return null
        val tree = runCatching { mapper.readTree(raw) }.getOrNull() ?: return null
        return tree.takeIf { it.isObject }
    }

    private fun errOrTooLarge(raw: String): JobV1ValidationResult.Err =
        if (raw.toByteArray(StandardCharsets.UTF_8).size > JobV1EnvelopeAdapter.MAX_ENVELOPE_BYTES) {
            JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_PAYLOAD_TOO_LARGE, "envelope")
        } else {
            JobV1ValidationResult.Err(JobV1EnvelopeAdapter.ERR_INVALID_FIELD, "json")
        }

    private fun reqText(node: JsonNode, key: String): String? =
        node.get(key)?.takeIf { it.isTextual }?.textValue()

    private fun optText(node: JsonNode, key: String): String? =
        if (!node.has(key)) null else node.get(key)?.takeIf { it.isTextual }?.textValue()

    private fun reqSafeInt(node: JsonNode, key: String): Long? {
        val child = node.get(key) ?: return null
        if (!child.isIntegralNumber || child.isBoolean || !child.canConvertToLong()) return null
        val v = child.longValue()
        return v.takeIf { it in -JobV1EnvelopeAdapter.MAX_SAFE_INT..JobV1EnvelopeAdapter.MAX_SAFE_INT }
    }

    private fun optSafeInt(node: JsonNode, key: String): Long? =
        if (!node.has(key)) null else reqSafeInt(node, key)

    private fun optNumber(node: JsonNode, key: String): Double? {
        if (!node.has(key)) return null
        val child = node.get(key) ?: return null
        if (!child.isNumber || child.isBoolean) return null
        return child.doubleValue().takeIf { it.isFinite() }
    }
}
