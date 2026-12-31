package vn.codenavi.app.worker

import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Service
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.JobV1EnvelopeAdapter
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.judging.api.JudgingAttestation
import vn.codenavi.platform.domain.DomainError
import vn.codenavi.platform.domain.PayloadTooLargeError
import vn.codenavi.submission.api.AcceptedSubmission
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionDispatch
import java.time.Instant
import java.util.UUID

/**
 * Production submission dispatcher replacing dev-only [LocalJudgeWorkflow] simulation.
 * Persists durable work items into PostgreSQL 17 (`judging.tasks`) for asynchronous claim
 * by external Go/Python worker daemons over `/internal/judging/v1/` endpoints, never faking verdicts
 * in-process and never copying learner source/custom input into `job_payload` (S5 erasure).
 */
@Service
@Profile("!local-judge")
class ProductionSubmissionDispatcher(
    private val judgingApi: JudgingApi,
    private val authoring: AuthoringApi,
) : SubmissionDispatch {

    override fun enqueue(command: AdmitSubmissionCommand, accepted: AcceptedSubmission, now: Instant) {
        val capabilityKey = "${command.mode}:${command.runtimeId}"
        val priority = when {
            command.contestId != null -> 1
            command.purpose == "run" -> 10
            command.purpose == "rejudge" -> 50
            else -> 5
        }
        val canonicalPurpose = if (command.purpose == "run") "run" else "submit"
        // LBUG-02: custom input is run-only; submit fails closed with 422.
        val customInput = command.customInput
        if (customInput != null) {
            if (canonicalPurpose != "run") throw DomainError("CUSTOM_INPUT_FORBIDDEN_ON_SUBMIT", 422)
            if (customInput.toByteArray(Charsets.UTF_8).size > MAX_CUSTOM_INPUT_BYTES) {
                throw PayloadTooLargeError("CUSTOM_INPUT_TOO_LARGE")
            }
        }
        val liveCapability = judgingApi.listLiveCapabilities(capabilityKey, now).firstOrNull()
        val executorVersion = liveCapability?.executorVersion ?: defaultExecutorVersion(command.mode)
        // A10: with no live heartbeat the task is enqueued capability-scoped with the unattested
        // placeholder, which any worker of this capability key may adopt and stamp on claim.
        // It is never pinned to a dead executor_version/runtime_digest pair.
        val runtimeDigest = liveCapability?.runtimeDigest ?: JudgingAttestation.UNATTESTED_RUNTIME_DIGEST

        val canonicalPillar = JobV1EnvelopeAdapter.MODE_PILLAR[command.mode] ?: command.pillar
        val payload = linkedMapOf<String, Any?>(
            "mode" to command.mode,
            "pillar" to canonicalPillar,
            "purpose" to canonicalPurpose,
            "runtimeId" to command.runtimeId,
            "revisionId" to command.revisionId.toString(),
        )
        command.traceId?.trim()?.takeIf { TRACEPARENT_RE.matches(it) }?.let {
            payload["traceparent"] = it
        }
        extractLimits(command)?.let { payload["limits"] = it }

        // ARCH-01: the envelope carries the approved content pointer only. Source
        // code and custom input stay in submission.record_payloads and are served
        // by the lease-bound /input endpoint, never by job_payload.
        val manifestDigest = authoring.findRevision(command.domainId, command.pid, command.revisionId)
            ?.contentDigest
            ?.trim()
            ?.takeIf { SHA256_HEX.matches(it) }

        judgingApi.enqueueTask(
            EnqueueTaskCommand(
                domainId = accepted.domainId,
                recordId = accepted.recordId,
                generation = accepted.generation,
                priority = priority,
                capabilityKey = capabilityKey,
                executorVersion = executorVersion,
                runtimeDigest = runtimeDigest,
                jobPayload = payload,
                manifestDigest = manifestDigest,
                now = now,
            ),
        )
    }

    override fun cancelTask(domainId: String, recordId: UUID, generation: Int, now: Instant) {
        judgingApi.cancelDispatchedTask(domainId, recordId, generation, now)
    }

    private fun extractLimits(command: AdmitSubmissionCommand): Map<String, Any?>? {
        val revision = authoring.findRevision(command.domainId, command.pid, command.revisionId) ?: return null
        val rawLimits = revision.manifest["limits"] as? Map<*, *> ?: return null
        val cpu = positiveLong(rawLimits["cpuQuotaMs"] ?: rawLimits["cpuMs"]) ?: return null
        val wall = positiveLong(rawLimits["wallMs"]) ?: return null
        val mem = positiveLong(rawLimits["memoryLimitBytes"])
            ?: positiveLong(rawLimits["memoryMb"])?.let { it * 1024L * 1024L }
            ?: return null
        val pids = positiveLong(rawLimits["pidsLimit"] ?: rawLimits["pids"]) ?: return null
        val fsize = positiveLong(rawLimits["fsizeBytes"] ?: rawLimits["outputBytes"]) ?: return null
        val nofile = positiveLong(rawLimits["nofile"]) ?: DEFAULT_NOFILE
        return linkedMapOf(
            "cpuQuotaMs" to cpu,
            "wallMs" to wall,
            "memoryLimitBytes" to mem,
            "pidsLimit" to pids,
            "fsizeBytes" to fsize,
            "nofile" to nofile,
            "network" to "none",
        )
    }

    private fun positiveLong(raw: Any?): Long? {
        val n = (raw as? Number)?.toLong() ?: return null
        return n.takeIf { it in 1L..JobV1EnvelopeAdapter.MAX_SAFE_INT }
    }

    private fun defaultExecutorVersion(mode: String): String =
        if (mode == "sql_query") "sql-worker-v1" else "go-runner-v1"

    companion object {
        private const val DEFAULT_NOFILE = 64L
        private const val MAX_CUSTOM_INPUT_BYTES = 65_536
        private val TRACEPARENT_RE = Regex("^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$")
        private val SHA256_HEX = Regex("^[0-9a-f]{64}$")
    }
}
