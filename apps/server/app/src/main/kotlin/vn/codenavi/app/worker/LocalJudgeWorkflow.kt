package vn.codenavi.app.worker

import com.fasterxml.jackson.annotation.JsonUnwrapped
import org.springframework.beans.factory.annotation.Value
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Service
import vn.codenavi.authoring.api.AuthoringApi
import vn.codenavi.judging.api.ClaimedTask
import vn.codenavi.judging.api.EnqueueTaskCommand
import vn.codenavi.judging.api.JudgingApi
import vn.codenavi.platform.domain.ConflictError
import vn.codenavi.platform.domain.DomainError
import vn.codenavi.platform.domain.PayloadTooLargeError
import vn.codenavi.platform.domain.ServiceUnavailableError
import vn.codenavi.platform.domain.ValidationError
import vn.codenavi.submission.api.AcceptedSubmission
import vn.codenavi.submission.api.AdmitSubmissionCommand
import vn.codenavi.submission.api.SubmissionApi
import vn.codenavi.submission.api.SubmissionDispatch
import vn.codenavi.submission.api.SubmissionJudgeInput
import java.time.Instant
import java.util.UUID

internal data class LocalWorkerPayload(
    @get:JsonUnwrapped val input: SubmissionJudgeInput,
    val manifestDigest: String,
)

internal data class LocalWorkerClaim(
    @get:JsonUnwrapped val task: ClaimedTask,
    val jobPayload: LocalWorkerPayload,
)

@Service
@Profile("local-judge")
class LocalJudgeWorkflow(
    private val judgingApi: JudgingApi,
    private val submissions: SubmissionApi,
    private val authoring: AuthoringApi,
    @Value("\${server.address:}") bindAddress: String,
    @Value("\${codenavi.worker-token:}") workerToken: String,
) : SubmissionDispatch {
    init {
        require(bindAddress in setOf("127.0.0.1", "::1")) { "local-judge requires a loopback bind address" }
        require(workerToken.length >= 24 && workerToken != "dev-worker-token-change-me") {
            "local-judge requires an explicitly configured worker token"
        }
    }

    override fun enqueue(command: AdmitSubmissionCommand, accepted: AcceptedSubmission, now: Instant) {
        val capabilityKey = "${command.mode}:${command.runtimeId}"
        if (capabilityKey !in LOCAL_CAPABILITIES) throw ServiceUnavailableError("JUDGE_UNAVAILABLE")
        validateCustomInput(command)
        val revision = authoring.findRevision(command.domainId, command.pid, command.revisionId)
        if (revision == null || !MANIFEST_DIGEST.matches(revision.contentDigest)) {
            throw ConflictError("REVISION_CHANGED")
        }
        judgingApi.enqueueTask(
            EnqueueTaskCommand(
                domainId = accepted.domainId,
                recordId = accepted.recordId,
                generation = accepted.generation,
                priority = if (command.purpose == "run") 10 else 5,
                capabilityKey = capabilityKey,
                executorVersion = EXECUTOR_VERSION,
                runtimeDigest = RUNTIME_DIGEST,
                // Code and custom input stay in submission.record_payloads for S5 erasure.
                jobPayload = emptyMap(),
                manifestDigest = revision.contentDigest,
                now = now,
            ),
        )
    }

    /**
     * LBUG-02: custom input is legal only for `run`, bounded by the same 65,536-byte
     * UTF-8 ceiling as `submission.record_payloads.custom_input` (V0005:50-54).
     */
    private fun validateCustomInput(command: AdmitSubmissionCommand) {
        val custom = command.customInput ?: return
        if (command.purpose != "run") throw DomainError("CUSTOM_INPUT_FORBIDDEN_ON_SUBMIT", 422)
        if (custom.toByteArray(Charsets.UTF_8).size > MAX_CUSTOM_INPUT_BYTES) {
            throw PayloadTooLargeError("CUSTOM_INPUT_TOO_LARGE")
        }
    }

    override fun cancelTask(domainId: String, recordId: UUID, generation: Int, now: Instant) {
        judgingApi.cancelDispatchedTask(domainId, recordId, generation, now)
    }

    internal fun payloadFor(task: ClaimedTask): LocalWorkerPayload? {
        val input = submissions.findJudgeInput(task.domainId, task.recordId, task.generation) ?: return null
        val revision = authoring.findRevision(task.domainId, input.problemId, input.revisionId) ?: return null
        val digest = revision.contentDigest.takeIf(MANIFEST_DIGEST::matches) ?: return null
        return LocalWorkerPayload(input, digest)
    }

    companion object {
        private val LOCAL_CAPABILITIES = setOf(
            "stdin_stdout:javascript",
            "stdin_stdout:python",
            "design_pattern:javascript",
            "sql_query:postgresql",
            "sql_query:mysql",
            "system_design:sysdesign_sim",
        )
        private val MANIFEST_DIGEST = Regex("^[0-9a-f]{64}$")
        private const val MAX_CUSTOM_INPUT_BYTES = 65_536
        private const val EXECUTOR_VERSION = "go-runner-v1"
        private const val RUNTIME_DIGEST = "sha256:unattested"
    }
}
