package vn.codenavi.judging.api

import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID

/**
 * Pure Kotlin representation of `packages/contracts/judging/job-v1.schema.json`.
 * Zero Spring, Jackson, or JDBC dependencies so both controllers and contract tests reuse it directly.
 */
data class LimitsV1(
    val cpuQuotaMs: Long,
    val wallMs: Long,
    val memoryLimitBytes: Long,
    val pidsLimit: Long,
    val fsizeBytes: Long,
    val nofile: Long,
    val network: String = "none",
    val readonlyRootfs: Boolean? = null,
)

data class JobEnvelopeV1(
    val schemaVersion: String = JobV1EnvelopeAdapter.SCHEMA_VERSION,
    val jobId: String,
    val recordId: String,
    val domainId: String,
    val attemptId: String,
    val generation: Long,
    val leaseToken: String,
    val sequence: Long,
    val mode: String,
    val pillar: String? = null,
    val purpose: String,
    val runtimeId: String,
    val revisionId: String,
    val problemId: Long? = null,
    val priority: Int? = null,
    val traceparent: String? = null,
    val deadlineAt: String? = null,
    val limits: LimitsV1? = null,
    val manifestDigest: String? = null,
)

data class PhaseTimingsV1(
    val compile: Double? = null,
    val run: Double? = null,
    val check: Double? = null,
    val cleanup: Double? = null,
    val total: Double,
)

data class ResultEnvelopeV1(
    val schemaVersion: String = JobV1EnvelopeAdapter.SCHEMA_VERSION,
    val jobId: String,
    val recordId: String,
    val domainId: String? = null,
    val attemptId: String,
    val generation: Long,
    val leaseToken: String,
    val sequence: Long,
    val verdict: String,
    val reasonCode: String,
    val infraErrorCode: String?,
    val phaseTimingsMs: PhaseTimingsV1,
    val lifecycle: String? = null,
    val timeMs: Double? = null,
    val memoryKiB: Double? = null,
    val passed: Long? = null,
    val total: Long? = null,
)

data class DecodedAttemptId(
    val taskId: UUID,
    val attempt: Int,
)

sealed interface JobV1ValidationResult<out T> {
    data class Ok<T>(val value: T) : JobV1ValidationResult<T>
    data class Err(val code: String, val detail: String) : JobV1ValidationResult<Nothing>
}

object JobV1EnvelopeAdapter {
    const val SCHEMA_VERSION = "job-v1"
    const val MAX_SAFE_INT: Long = 9_007_199_254_740_991L
    const val MAX_ENVELOPE_BYTES: Int = 1_048_576

    const val ERR_UNSUPPORTED_VERSION = "ERR_UNSUPPORTED_VERSION"
    const val ERR_MISSING_FIELD = "ERR_MISSING_FIELD"
    const val ERR_INVALID_GENERATION = "ERR_INVALID_GENERATION"
    const val ERR_UNKNOWN_MODE = "ERR_UNKNOWN_MODE"
    const val ERR_INVALID_FIELD = "ERR_INVALID_FIELD"
    const val ERR_INFRA_VERDICT_CONFLICT = "ERR_INFRA_VERDICT_CONFLICT"
    const val ERR_PAYLOAD_TOO_LARGE = "ERR_PAYLOAD_TOO_LARGE"
    const val ERR_RECORD_OWNERSHIP_MISMATCH = "ERR_RECORD_OWNERSHIP_MISMATCH"
    const val ERR_DOMAIN_OWNERSHIP_MISMATCH = "ERR_DOMAIN_OWNERSHIP_MISMATCH"

    val VALID_MODES = setOf(
        "stdin_stdout", "function", "class_sequence",
        "sql_query", "system_design", "design_pattern",
    )
    val MODE_PILLAR = mapOf(
        "stdin_stdout" to "algorithm",
        "function" to "algorithm",
        "class_sequence" to "algorithm",
        "sql_query" to "sql",
        "system_design" to "system_design",
        "design_pattern" to "design_pattern",
    )
    val MODE_RUNTIMES = mapOf(
        "stdin_stdout" to setOf("cpp", "python", "java", "javascript"),
        "function" to setOf("cpp", "python", "java", "javascript"),
        "class_sequence" to setOf("cpp", "python", "java", "javascript"),
        "sql_query" to setOf("postgresql", "mysql"),
        "system_design" to setOf("sysdesign_sim"),
        "design_pattern" to setOf("cpp", "python", "java", "javascript"),
    )
    val VALID_RUNTIMES = setOf("cpp", "python", "java", "javascript", "postgresql", "mysql", "sysdesign_sim")
    val VALID_PURPOSES = setOf("run", "submit")
    val VALID_LIFECYCLES = setOf("queued", "preparing", "compiling", "running", "checking", "finished", "canceled")
    val VALID_PRIORITIES = setOf(1, 5, 10, 50)
    val VALID_VERDICTS = setOf("AC", "WA", "CE", "RE", "TLE", "MLE", "OLE", "SE")
    val VALID_INFRA_ERROR_CODES = setOf(
        "SANDBOX_TIMEOUT", "CLEANUP_FAILED", "IMAGE_MISSING",
        "GOJUDGE_UNAVAILABLE", "SQL_WORKER_UNAVAILABLE", "CAPABILITY_UNAVAILABLE",
    )

    private val RE_JOB_OR_RECORD_ID = Regex(
        "^([a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$",
    )
    private val RE_DOMAIN_ID = Regex("^[a-zA-Z0-9][a-zA-Z0-9_.-]*$")
    private val RE_ATTEMPT_ID = Regex("^[a-zA-Z0-9_-]+$")
    private val RE_LEASE_TOKEN = Regex("^[a-zA-Z0-9_-]+$")
    private val RE_REVISION_ID = Regex("^[a-zA-Z0-9_-]+$")
    private val RE_REASON_CODE = Regex("^[A-Z][A-Z0-9_]{0,79}$")
    private val RE_TRACEPARENT = Regex("^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$")
    private val RE_DEADLINE = Regex("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$")
    private val RE_SHA256_HEX = Regex("^[0-9a-f]{64}$")
    private val RE_SPRING_ATTEMPT_ID = Regex("^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-a([1-9][0-9]*)$")

    private val DEFAULT_AC_SCORE = BigDecimal("100.00")
    private val HUNDRED = BigDecimal("100")
    private const val SCORE_SCALE = 2
    private const val MAX_STARS = 3
    private val SYSDESIGN_THREE_STAR_BUDGET_USD = BigDecimal("25")

    private val DEADLINE_FMT: DateTimeFormatter =
        DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

    fun encodeAttemptId(taskId: UUID, attempt: Int): String = "$taskId-a$attempt"

    fun decodeAttemptId(attemptId: String): DecodedAttemptId? {
        val m = RE_SPRING_ATTEMPT_ID.matchEntire(attemptId) ?: return null
        val taskId = runCatching { UUID.fromString(m.groupValues[1]) }.getOrNull() ?: return null
        val attempt = m.groupValues[2].toIntOrNull() ?: return null
        if (attempt < 1) return null
        return DecodedAttemptId(taskId, attempt)
    }

    fun formatDeadline(instant: Instant): String = DEADLINE_FMT.format(instant)

    fun toJobEnvelopeV1(
        task: ClaimedTask,
        payloadOverride: Map<String, Any?>? = null,
        sequence: Long = 1L,
    ): JobV1ValidationResult<JobEnvelopeV1> {
        val payload = payloadOverride ?: task.jobPayload
        val mode = (payload["mode"] as? String)?.trim()
            ?: return JobV1ValidationResult.Err(ERR_MISSING_FIELD, "mode")
        val runtimeId = (payload["runtimeId"] as? String)?.trim()
            ?: return JobV1ValidationResult.Err(ERR_MISSING_FIELD, "runtimeId")
        val revisionId = (payload["revisionId"] as? String)?.trim()
            ?: return JobV1ValidationResult.Err(ERR_MISSING_FIELD, "revisionId")
        val purpose = ((payload["purpose"] as? String)?.trim()) ?: if (task.priority == 10) "run" else "submit"
        val declaredPillar = (payload["pillar"] as? String)?.trim()
        val pillar = declaredPillar ?: MODE_PILLAR[mode]
        val traceparent = (payload["traceparent"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val problemId = when (val rawProblemId = payload["problemId"]) {
            null -> null
            is Int -> rawProblemId.toLong()
            is Long -> rawProblemId
            is Number -> {
                val d = rawProblemId.toDouble()
                if (!d.isFinite() || d != kotlin.math.floor(d)) {
                    return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "problemId")
                }
                d.toLong()
            }
            else -> return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "problemId")
        }
        val limits = when (val rawLimits = payload["limits"]) {
            null -> null
            is Map<*, *> -> when (val parsed = parseLimits(rawLimits)) {
                is JobV1ValidationResult.Ok -> parsed.value
                is JobV1ValidationResult.Err -> return parsed
            }
            else -> return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits")
        }
        val envelope = JobEnvelopeV1(
            schemaVersion = SCHEMA_VERSION,
            jobId = task.taskId.toString(),
            recordId = task.recordId.toString(),
            domainId = task.domainId,
            attemptId = encodeAttemptId(task.taskId, task.attempt),
            generation = task.generation.toLong(),
            leaseToken = task.leaseHash,
            sequence = sequence,
            mode = mode,
            pillar = pillar,
            purpose = purpose,
            runtimeId = runtimeId,
            revisionId = revisionId,
            problemId = problemId,
            priority = task.priority,
            traceparent = traceparent,
            deadlineAt = formatDeadline(task.leaseUntil),
            limits = limits,
            manifestDigest = (payload["manifestDigest"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
                ?: task.manifestDigest,
        )
        return validateJob(envelope)
    }

    private fun parseLimits(raw: Map<*, *>): JobV1ValidationResult<LimitsV1> {
        val allowed = setOf(
            "cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit",
            "fsizeBytes", "nofile", "network", "readonlyRootfs",
        )
        val required = setOf("cpuQuotaMs", "wallMs", "memoryLimitBytes", "pidsLimit", "fsizeBytes", "nofile", "network")
        if (raw.keys.any { it !is String || it !in allowed }) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits.unknownKey")
        }
        for (key in required) {
            if (!raw.containsKey(key) || raw[key] == null) {
                return JobV1ValidationResult.Err(ERR_MISSING_FIELD, "limits.$key")
            }
        }
        fun posLong(key: String): Long? {
            val v = raw[key]
            val n = when (v) {
                is Int -> v.toLong()
                is Long -> v
                is Number -> {
                    val d = v.toDouble()
                    if (!d.isFinite() || d != kotlin.math.floor(d)) return null
                    d.toLong()
                }
                else -> return null
            }
            return n.takeIf { it in 1L..MAX_SAFE_INT }
        }
        val cpu = posLong("cpuQuotaMs") ?: return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits.cpuQuotaMs")
        val wall = posLong("wallMs") ?: return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits.wallMs")
        val mem = posLong("memoryLimitBytes") ?: return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits.memoryLimitBytes")
        val pids = posLong("pidsLimit") ?: return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits.pidsLimit")
        val fsize = posLong("fsizeBytes") ?: return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits.fsizeBytes")
        val nofile = posLong("nofile") ?: return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits.nofile")
        val network = raw["network"] as? String ?: return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits.network")
        if (network != "none") return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits.network")
        val readonlyRootfs = when (val ro = raw["readonlyRootfs"]) {
            null -> null
            is Boolean -> ro
            else -> return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits.readonlyRootfs")
        }
        return JobV1ValidationResult.Ok(LimitsV1(cpu, wall, mem, pids, fsize, nofile, network, readonlyRootfs))
    }

    fun validateJob(job: JobEnvelopeV1): JobV1ValidationResult<JobEnvelopeV1> {
        if (job.schemaVersion != SCHEMA_VERSION) return JobV1ValidationResult.Err(ERR_UNSUPPORTED_VERSION, "schemaVersion")
        if (!RE_JOB_OR_RECORD_ID.matches(job.jobId)) return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "jobId")
        if (!RE_JOB_OR_RECORD_ID.matches(job.recordId)) return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "recordId")
        if (job.domainId.isEmpty() || job.domainId.length > 160 || !RE_DOMAIN_ID.matches(job.domainId)) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "domainId")
        }
        if (job.attemptId.length !in 16..128 || !RE_ATTEMPT_ID.matches(job.attemptId)) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "attemptId")
        }
        if (job.generation !in 1L..MAX_SAFE_INT) return JobV1ValidationResult.Err(ERR_INVALID_GENERATION, "generation")
        if (job.leaseToken.length !in 32..256 || !RE_LEASE_TOKEN.matches(job.leaseToken)) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "leaseToken")
        }
        if (job.sequence !in 0L..MAX_SAFE_INT) return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "sequence")
        if (job.mode !in VALID_MODES) return JobV1ValidationResult.Err(ERR_UNKNOWN_MODE, "mode")
        if (job.pillar != null && job.pillar != MODE_PILLAR[job.mode]) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "pillar")
        }
        if (job.purpose !in VALID_PURPOSES) return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "purpose")
        val allowedRuntimes = MODE_RUNTIMES[job.mode]
            ?: return JobV1ValidationResult.Err(ERR_UNKNOWN_MODE, "mode")
        if (job.runtimeId !in allowedRuntimes) return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "runtimeId")
        if (job.revisionId.isEmpty() || job.revisionId.length > 128 || !RE_REVISION_ID.matches(job.revisionId)) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "revisionId")
        }
        if (job.problemId != null && job.problemId !in 1L..MAX_SAFE_INT) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "problemId")
        }
        if (job.priority != null && job.priority !in VALID_PRIORITIES) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "priority")
        }
        if (job.traceparent != null && !RE_TRACEPARENT.matches(job.traceparent)) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "traceparent")
        }
        if (job.deadlineAt != null && !RE_DEADLINE.matches(job.deadlineAt)) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "deadlineAt")
        }
        if (job.manifestDigest != null && !RE_SHA256_HEX.matches(job.manifestDigest)) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "manifestDigest")
        }
        job.limits?.let { l ->
            if (l.cpuQuotaMs !in 1L..MAX_SAFE_INT || l.wallMs !in 1L..MAX_SAFE_INT ||
                l.memoryLimitBytes !in 1L..MAX_SAFE_INT || l.pidsLimit !in 1L..MAX_SAFE_INT ||
                l.fsizeBytes !in 1L..MAX_SAFE_INT || l.nofile !in 1L..MAX_SAFE_INT || l.network != "none"
            ) {
                return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "limits")
            }
        }
        return JobV1ValidationResult.Ok(job)
    }

    fun validateResult(result: ResultEnvelopeV1): JobV1ValidationResult<ResultEnvelopeV1> {
        if (result.schemaVersion != SCHEMA_VERSION) return JobV1ValidationResult.Err(ERR_UNSUPPORTED_VERSION, "schemaVersion")
        if (!RE_JOB_OR_RECORD_ID.matches(result.jobId)) return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "jobId")
        if (!RE_JOB_OR_RECORD_ID.matches(result.recordId)) return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "recordId")
        if (result.domainId != null && (result.domainId.isEmpty() || result.domainId.length > 160 || !RE_DOMAIN_ID.matches(result.domainId))) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "domainId")
        }
        if (result.attemptId.length !in 16..128 || !RE_ATTEMPT_ID.matches(result.attemptId)) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "attemptId")
        }
        if (result.generation !in 1L..MAX_SAFE_INT) return JobV1ValidationResult.Err(ERR_INVALID_GENERATION, "generation")
        if (result.leaseToken.length !in 32..256 || !RE_LEASE_TOKEN.matches(result.leaseToken)) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "leaseToken")
        }
        if (result.sequence !in 0L..MAX_SAFE_INT) return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "sequence")
        if (result.verdict !in VALID_VERDICTS) return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "verdict")
        if (result.lifecycle != null && result.lifecycle !in VALID_LIFECYCLES) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "lifecycle")
        }
        if (!RE_REASON_CODE.matches(result.reasonCode)) return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "reasonCode")
        if (result.infraErrorCode != null) {
            if (result.infraErrorCode !in VALID_INFRA_ERROR_CODES) {
                return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "infraErrorCode")
            }
            if (result.verdict != "SE") {
                return JobV1ValidationResult.Err(ERR_INFRA_VERDICT_CONFLICT, "verdict")
            }
        }
        val t = result.phaseTimingsMs
        val phases = listOfNotNull(t.compile, t.run, t.check, t.cleanup)
        if (!t.total.isFinite() || t.total < 0.0 || t.total > MAX_SAFE_INT.toDouble()) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "phaseTimingsMs.total")
        }
        for (p in phases) {
            if (!p.isFinite() || p < 0.0 || p > MAX_SAFE_INT.toDouble() || p > t.total) {
                return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "phaseTimingsMs")
            }
        }
        if (result.timeMs != null && (!result.timeMs.isFinite() || result.timeMs < 0.0 || result.timeMs > MAX_SAFE_INT.toDouble())) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "timeMs")
        }
        if (result.memoryKiB != null && (!result.memoryKiB.isFinite() || result.memoryKiB < 0.0 || result.memoryKiB > MAX_SAFE_INT.toDouble())) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "memoryKiB")
        }
        if (result.passed != null && result.passed !in 0L..MAX_SAFE_INT) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "passed")
        }
        if (result.total != null && result.total !in 0L..MAX_SAFE_INT) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "total")
        }
        if (result.passed != null && result.total != null && result.passed > result.total) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "passed")
        }
        return JobV1ValidationResult.Ok(result)
    }

    /**
     * Record ownership gate for `/v1/result` (A11): a worker may only finalize the exact
     * record/domain it was leased for. Returns the fail-closed error code, or null when the
     * envelope matches the persisted task.
     */
    fun ownershipError(result: ResultEnvelopeV1, expectedRecordId: UUID, expectedDomainId: String): String? {
        if (result.recordId != expectedRecordId.toString()) return ERR_RECORD_OWNERSHIP_MISMATCH
        // job-v1.schema.json is frozen with additionalProperties=false and does not carry
        // domainId (workers omit it). When a caller does send it, it must match the leased
        // task's domain; recordId + lease token + generation already fence the task itself.
        val declaredDomain = result.domainId
        if (declaredDomain != null && declaredDomain != expectedDomainId) return ERR_DOMAIN_OWNERSHIP_MISMATCH
        return null
    }

    /**
     * A11: the canonical job-v1 result carries `verdict`/`passed`/`total` but no score or stars,
     * so Spring derives them deterministically instead of persisting NULL (which zeroed
     * `weeklyBestStars`, `bestStarsByProblem` and OI contest totals).
     *
     * - `score` = `passed`/`total` as a 0..100 percentage when both counts are present and
     *   `total > 0`; an accepted submission without counts scores the full 100.
     * - `stars` = 3 for `AC` (the game then caps it by hint tier) and null for anything else.
     * - an infra failure (`infraErrorCode != null`, verdict SE) never awards score or stars.
     */
    fun deriveScoreAndStars(
        result: ResultEnvelopeV1,
        explicitScore: BigDecimal? = null,
        explicitStars: Int? = null,
        publicResult: Map<String, Any?> = emptyMap(),
    ): Pair<BigDecimal?, Int?> {
        if (explicitScore != null || explicitStars != null) {
            if (explicitStars != null && explicitStars !in 0..MAX_STARS) {
                throw IllegalArgumentException("stars must be in 0..$MAX_STARS")
            }
            return explicitScore to explicitStars
        }
        if (result.infraErrorCode != null) return null to null
        val score = when {
            result.verdict == "AC" && (result.passed == null || result.total == null) -> DEFAULT_AC_SCORE
            result.passed != null && result.total != null && result.total > 0L ->
                BigDecimal.valueOf(result.passed.toLong())
                    .multiply(HUNDRED)
                    .divide(BigDecimal.valueOf(result.total.toLong()), SCORE_SCALE, RoundingMode.HALF_UP)
            result.verdict == "AC" -> DEFAULT_AC_SCORE
            else -> null
        }
        val stars = starsFromPublicResult(result, publicResult)
        return score to stars
    }

    /**
     * C17: bounded (0..3) star derivation from the existing publicResult payload. `job-v1` stays
     * frozen (`additionalProperties: false`), so we never mutate the wire schema; instead we read
     * an already-present `stars` or `monthlyCostUsd` value, else fall back to the rubric/verdict
     * ratio. An out-of-range `stars` value is rejected by the caller (`validatePublicStars`).
     */
    fun validatePublicStars(publicResult: Map<String, Any?>): Boolean {
        val raw = publicResult["stars"] ?: return true
        if (raw == null) return true
        val number = raw as? Number ?: return false
        val value = number.toDouble()
        if (!value.isFinite() || value != Math.floor(value)) return false
        return value.toInt() in 0..MAX_STARS
    }

    private fun starsFromPublicResult(result: ResultEnvelopeV1, publicResult: Map<String, Any?>): Int? {
        val rawStars = publicResult["stars"]
        if (rawStars is Number) {
            val value = rawStars.toDouble()
            if (value.isFinite() && value == Math.floor(value)) {
                val bounded = value.toInt()
                if (bounded in 0..MAX_STARS) return bounded
            }
        }
        if (result.verdict != "AC") return null
        val monthlyCost = (publicResult["monthlyCostUsd"] as? Number)?.toDouble()
        if (monthlyCost != null && monthlyCost.isFinite() && monthlyCost >= 0.0) {
            val cost = BigDecimal.valueOf(monthlyCost)
            return when {
                cost.compareTo(SYSDESIGN_THREE_STAR_BUDGET_USD) <= 0 -> 3
                cost.compareTo(SYSDESIGN_THREE_STAR_BUDGET_USD.multiply(BigDecimal.TWO)) <= 0 -> 2
                else -> 1
            }
        }
        val passed = result.passed
        val total = result.total
        if (passed == null || total == null || total <= 0L) return MAX_STARS
        val ratio = passed.toDouble() / total.toDouble()
        return when {
            passed <= 0L -> 0
            ratio >= 0.95 -> 3
            ratio >= 0.75 -> 2
            else -> 1
        }
    }

    fun toFinalizeCommand(
        result: ResultEnvelopeV1,
        revisionId: UUID,
        now: Instant,
        score: BigDecimal? = null,
        stars: Int? = null,
        idempotencyKeyOverride: String? = null,
    ): JobV1ValidationResult<FinalizeTaskResultCommand> {
        when (val validated = validateResult(result)) {
            is JobV1ValidationResult.Err -> return validated
            is JobV1ValidationResult.Ok -> Unit
        }
        if (result.sequence < 2L) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "sequence")
        }
        val decoded = decodeAttemptId(result.attemptId)
            ?: return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "attemptId")
        val jobUuid = runCatching { UUID.fromString(result.jobId) }.getOrNull()
            ?: return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "jobId")
        if (decoded.taskId != jobUuid) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "attemptId")
        }
        if (result.generation > Int.MAX_VALUE) {
            return JobV1ValidationResult.Err(ERR_INVALID_GENERATION, "generation")
        }
        val timingsMap = buildMap<String, Any?> {
            result.phaseTimingsMs.compile?.let { put("compile", it) }
            result.phaseTimingsMs.run?.let { put("run", it) }
            result.phaseTimingsMs.check?.let { put("check", it) }
            result.phaseTimingsMs.cleanup?.let { put("cleanup", it) }
            put("total", result.phaseTimingsMs.total)
        }
        val publicResult = buildMap<String, Any?> {
            put("verdict", result.verdict)
            put("reasonCode", result.reasonCode)
            result.timeMs?.let { put("timeMs", it) }
            result.memoryKiB?.let { put("memoryKiB", it) }
            result.passed?.let { put("passed", it) }
            result.total?.let { put("total", it) }
        }
        val idempotencyKey = idempotencyKeyOverride?.trim()?.takeIf { it.isNotEmpty() }
            ?: "${result.attemptId}:seq${result.sequence}"
        if (!validatePublicStars(publicResult)) {
            return JobV1ValidationResult.Err(ERR_INVALID_FIELD, "stars")
        }
        val (derivedScore, derivedStars) = deriveScoreAndStars(result, score, stars, publicResult)
        return JobV1ValidationResult.Ok(
            FinalizeTaskResultCommand(
                taskId = decoded.taskId,
                attempt = decoded.attempt,
                leaseHash = result.leaseToken,
                revisionId = revisionId,
                verdict = result.verdict,
                score = derivedScore,
                stars = derivedStars,
                publicResult = publicResult,
                privateResult = emptyMap(),
                now = now,
                idempotencyKey = idempotencyKey,
                generation = result.generation.toInt(),
                infraErrorCode = result.infraErrorCode,
                phaseTimingsMs = timingsMap,
            ),
        )
    }
}
