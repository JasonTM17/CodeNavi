package vn.codenavi.tutor.domain

/**
 * Pure Kotlin 6-dimension deny-by-default Tutor Policy Decision Point (Phase 82).
 * Mirrors `workers/tutor-index/src/codenavi_tutor_index/policy.py` and enforces
 * owner sign-off #6=B (2026-12-29): production serves static approved hints only;
 * learner source code and hidden answers are never sent to external LLM providers.
 *
 * No Spring, JDBC, or servlet imports allowed (ArchUnit enforced).
 */
object TutorContextPolicy {
    const val POLICY_VERSION = "tutor-policy-v1.0-spring-static-only"

    val ROLES: Set<String> = setOf("guest", "student", "author", "admin")
    val MODES: Set<String> = setOf("learn", "practice", "exam")
    val PUBLISH_STATES: Set<String> = setOf("published", "unpublished")
    val CONSENT_STATES: Set<String> = setOf("granted", "denied", "revoked")

    val MODE_MAX_HINT_TIER: Map<String, Int> = mapOf(
        "learn" to 4,
        "practice" to 3,
        "exam" to 0,
    )

    val DATA_HANDLING_SUMMARY: Map<String, Map<String, Any>> = mapOf(
        "questionText" to mapOf(
            "owner" to "learner",
            "purpose" to "ephemeral-tutor-request-context",
            "retention" to "request-memory-only-no-telemetry-persistence",
            "retentionSeconds" to 0,
            "deletionRight" to "immediate",
            "providerTransfer" to "disallowed-prod-static-hints-only",
        ),
        "codeSelection" to mapOf(
            "owner" to "learner",
            "purpose" to "opt-in-code-context-only-after-preview-and-consent",
            "optInOnly" to true,
            "defaultIncluded" to false,
            "retention" to "erased-on-privacy-request",
            "deletionRight" to "immediate",
            "providerTransfer" to "disallowed-prod-static-hints-only",
        ),
        "hiddenAnswers" to mapOf(
            "owner" to "platform",
            "purpose" to "grader-only-never-indexed-or-sent",
            "providerTransfer" to "strictly-forbidden",
        ),
    )

    data class ContextInput(
        val role: String?,
        val mode: String?,
        val contestActive: Boolean?,
        val levelUnlocked: Boolean?,
        val hintCapTier: Int?,
        val consentState: String?,
        val publishState: String? = "published",
    )

    data class Decision(
        val decision: String,
        val allowed: Boolean,
        val maxHintTier: Int,
        val reason: String,
        val missingDimensions: List<String>,
        val staticFallbackOnly: Boolean = true,
        val productionStaticHintsOnly: Boolean = true,
        val llmDispatchAllowed: Boolean = false,
        val policyVersion: String = POLICY_VERSION,
    )

    data class TurnEvaluation(
        val stage: String,
        val initialDecision: Decision,
        val prePromptDecision: Decision?,
        val preReturnDecision: Decision?,
        val contentEmitted: Boolean,
        val body: String?,
        val modelCalls: Int,
    )

    /** Maps server-authenticated principal roles to one canonical PDP role. */
    fun canonicalRole(authenticated: Boolean, principalRoles: Set<String>): String {
        if (!authenticated) return "guest"
        val normalized = principalRoles.map { it.lowercase() }.toSet()
        return when {
            "admin" in normalized || "superadmin" in normalized -> "admin"
            "author" in normalized || "reviewer" in normalized -> "author"
            else -> "student"
        }
    }

    fun evaluate(input: ContextInput?): Decision = evaluate(input, llmEnabled = false)

    fun evaluate(input: ContextInput?, llmEnabled: Boolean): Decision {
        if (input == null) return deny("missing-context")

        val missing = buildList {
            if (input.role == null) add("role")
            if (input.mode == null) add("mode")
            if (input.contestActive == null) add("contestActive")
            if (input.levelUnlocked == null) add("levelUnlocked")
            if (input.hintCapTier == null) add("hintCapTier")
            if (input.consentState == null) add("consentState")
            if (input.publishState == null) add("publishState")
        }
        if (missing.isNotEmpty()) return deny("missing-context-dimension", missing)

        val role = input.role.requireDimension("role")
        val mode = input.mode.requireDimension("mode")
        val contestActive = input.contestActive.requireDimension("contestActive")
        val levelUnlocked = input.levelUnlocked.requireDimension("levelUnlocked")
        val hintCapTier = input.hintCapTier.requireDimension("hintCapTier")
        val consentState = input.consentState.requireDimension("consentState")
        val publishState = input.publishState.requireDimension("publishState")

        val invalid = buildList {
            if (role !in ROLES) add("role")
            if (mode !in MODES) add("mode")
            if (hintCapTier !in 1..4) add("hintCapTier")
            if (consentState !in CONSENT_STATES) add("consentState")
            if (publishState !in PUBLISH_STATES) add("publishState")
        }
        if (invalid.isNotEmpty()) return deny("invalid-context-dimension", invalid)

        val denyReason = when {
            mode == "exam" -> "exam-mode-locked"
            contestActive && (role == "guest" || role == "student") -> "contest-active-locked"
            consentState != "granted" -> "consent-not-granted"
            role == "guest" -> "guest-model-hint-disabled"
            publishState == "unpublished" && (role == "guest" || role == "student") -> "unpublished-not-visible"
            !levelUnlocked && (role == "guest" || role == "student") -> "level-not-unlocked"
            else -> null
        }
        if (denyReason != null) return deny(denyReason)

        val maxTier = minOf(hintCapTier, MODE_MAX_HINT_TIER.getValue(mode))
        return Decision(
            decision = "ALLOW",
            allowed = true,
            maxHintTier = maxTier,
            reason = "allowed",
            missingDimensions = emptyList(),
            // Owner sign-off 6=A+DeepSeek: LLM dispatch stays OFF unless runtime flag + env gate are explicitly enabled.
            staticFallbackOnly = !llmEnabled,
            productionStaticHintsOnly = !llmEnabled,
            llmDispatchAllowed = llmEnabled,
        )
    }

    /**
     * Re-evaluates policy at initial admission, before prompt assembly, and before returning content.
     * Any context error or mid-turn shift (e.g., learn -> exam or contestActive -> true) fails closed.
     */
    fun evaluateTurn(
        fetchContext: () -> ContextInput?,
        staticHintGenerator: (Decision) -> String,
    ): TurnEvaluation {
        val initial = safeEvaluate(fetchContext)
        if (!initial.allowed) {
            return TurnEvaluation("initial", initial, null, null, contentEmitted = false, body = null, modelCalls = 0)
        }
        val prePrompt = safeEvaluate(fetchContext)
        if (!prePrompt.allowed) {
            return TurnEvaluation("pre_prompt", initial, prePrompt, null, contentEmitted = false, body = null, modelCalls = 0)
        }
        // Owner sign-off #6=B: zero external LLM calls; static approved hint only.
        val candidate = staticHintGenerator(prePrompt)
        val preReturn = safeEvaluate(fetchContext)
        if (!preReturn.allowed) {
            return TurnEvaluation("pre_return", initial, prePrompt, preReturn, contentEmitted = false, body = null, modelCalls = 0)
        }
        return TurnEvaluation("emitted", initial, prePrompt, preReturn, contentEmitted = true, body = candidate, modelCalls = 0)
    }

    private fun safeEvaluate(fetchContext: () -> ContextInput?): Decision =
        try {
            evaluate(fetchContext())
        } catch (_: RuntimeException) {
            deny("permission-service-error")
        }

    /**
     * Invariant guard for a dimension the missing-context gate above already proved present. A
     * violation means the gate list and [ContextInput] drifted apart, so it fails loudly and names
     * the dimension instead of surfacing a bare `NullPointerException`.
     */
    private fun <T : Any> T?.requireDimension(dimension: String): T =
        requireNotNull(this) {
            "tutor context dimension '$dimension' must be present after the missing-context gate"
        }

    fun deny(reason: String, missing: List<String> = emptyList()): Decision = Decision(
        decision = "DENY",
        allowed = false,
        maxHintTier = 0,
        reason = reason,
        missingDimensions = missing,
        staticFallbackOnly = true,
        productionStaticHintsOnly = true,
        llmDispatchAllowed = false,
    )
}
