package vn.codenavi.tutor.domain

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import java.util.concurrent.atomic.AtomicInteger

class TutorContextPolicyTest {
    @Test
    fun `24 cell matrix yields exact 10 ALLOW and 14 DENY with static hints only`() {
        val results = mutableListOf<Triple<String, String, TutorContextPolicy.Decision>>()
        for (role in listOf("guest", "student", "author", "admin")) {
            for (mode in listOf("learn", "practice", "exam")) {
                for (pub in listOf("published", "unpublished")) {
                    val decision = TutorContextPolicy.evaluate(
                        TutorContextPolicy.ContextInput(
                            role = role,
                            mode = mode,
                            contestActive = false,
                            levelUnlocked = true,
                            hintCapTier = 4,
                            consentState = "granted",
                            publishState = pub,
                        ),
                    )
                    results += Triple("$role/$mode/$pub", mode, decision)
                    assertThat(decision.productionStaticHintsOnly).isTrue()
                    assertThat(decision.llmDispatchAllowed).isFalse()
                    assertThat(decision.staticFallbackOnly).isTrue()
                }
            }
        }
        assertThat(results).hasSize(24)
        assertThat(results.count { it.third.allowed }).isEqualTo(10)
        assertThat(results.count { !it.third.allowed }).isEqualTo(14)
    }

    @Test
    fun `missing invalid or throwing context fails closed with zero model calls`() {
        val missing = TutorContextPolicy.evaluate(
            TutorContextPolicy.ContextInput(
                role = "student",
                mode = "learn",
                contestActive = null,
                levelUnlocked = true,
                hintCapTier = 4,
                consentState = "granted",
                publishState = "published",
            ),
        )
        assertThat(missing.allowed).isFalse()
        assertThat(missing.reason).isEqualTo("missing-context-dimension")
        assertThat(missing.missingDimensions).containsExactly("contestActive")

        val throwing = TutorContextPolicy.evaluateTurn(
            fetchContext = { error("context store down") },
            staticHintGenerator = { error("must never be called") },
        )
        assertThat(throwing.stage).isEqualTo("initial")
        assertThat(throwing.contentEmitted).isFalse()
        assertThat(throwing.body).isNull()
        assertThat(throwing.modelCalls).isEqualTo(0)
    }

    @Test
    fun `mid turn switch learn to exam stops before prompt and before return`() {
        val callsPrePrompt = AtomicInteger(0)
        val stoppedPrePrompt = TutorContextPolicy.evaluateTurn(
            fetchContext = {
                val n = callsPrePrompt.incrementAndGet()
                TutorContextPolicy.ContextInput(
                    role = "student",
                    mode = if (n == 1) "learn" else "exam",
                    contestActive = n >= 2,
                    levelUnlocked = true,
                    hintCapTier = 4,
                    consentState = "granted",
                    publishState = "published",
                )
            },
            staticHintGenerator = { error("must not generate after pre-prompt deny") },
        )
        assertThat(stoppedPrePrompt.stage).isEqualTo("pre_prompt")
        assertThat(stoppedPrePrompt.contentEmitted).isFalse()
        assertThat(stoppedPrePrompt.body).isNull()
        assertThat(stoppedPrePrompt.modelCalls).isEqualTo(0)

        val callsPreReturn = AtomicInteger(0)
        val stoppedPreReturn = TutorContextPolicy.evaluateTurn(
            fetchContext = {
                val n = callsPreReturn.incrementAndGet()
                TutorContextPolicy.ContextInput(
                    role = "student",
                    mode = "learn",
                    contestActive = n >= 3,
                    levelUnlocked = true,
                    hintCapTier = 3,
                    consentState = "granted",
                    publishState = "published",
                )
            },
            staticHintGenerator = { "STATIC_HINT_TIER_${it.maxHintTier}" },
        )
        assertThat(stoppedPreReturn.stage).isEqualTo("pre_return")
        assertThat(stoppedPreReturn.contentEmitted).isFalse()
        assertThat(stoppedPreReturn.body).isNull()
        assertThat(stoppedPreReturn.modelCalls).isEqualTo(0)
    }
}
