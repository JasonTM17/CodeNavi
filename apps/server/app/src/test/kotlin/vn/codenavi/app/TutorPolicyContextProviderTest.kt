package vn.codenavi.app

import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Test
import org.mockito.Mockito
import vn.codenavi.app.config.TutorPolicyConfiguration
import vn.codenavi.catalog.api.ProblemReadPort
import vn.codenavi.contest.api.ContestApi
import vn.codenavi.game.api.TutorProgressionContext
import vn.codenavi.game.service.GameService
import vn.codenavi.platform.domain.Principal
import vn.codenavi.tutor.api.TutorApi
import java.time.Instant
import java.util.UUID

/**
 * A12 regression: an absent Tutor consent record fails closed as `denied`, and
 * `levelUnlocked`/`hintCapTier` come from the learner's real Game progression instead of the
 * previous hardcoded `true`/`4`.
 */
class TutorPolicyContextProviderTest {

    private val principal = Principal("default", UUID.randomUUID(), 21L, "alice", setOf("learner"), "cookie")
    private val now = Instant.parse("2027-01-04T03:00:00Z")

    private fun provider(
        consent: String?,
        progression: TutorProgressionContext,
    ) = TutorPolicyConfiguration().tutorPolicyContextProvider(
        contestApi = Mockito.mock(ContestApi::class.java),
        problemReadPort = Mockito.mock(ProblemReadPort::class.java),
        tutorApi = Mockito.mock(TutorApi::class.java).also { api ->
            Mockito.`when`(api.findConsentState("default", 21L, 41)).thenReturn(consent)
        },
        gameService = Mockito.mock(GameService::class.java).also { game ->
            Mockito.`when`(game.tutorProgressionContext("default", 21L, 41)).thenReturn(progression)
        },
    )

    @Test
    fun `absent consent fails closed as denied`() {
        val context = provider(null, TutorProgressionContext(levelUnlocked = true, hintCapTier = 1))
            .resolve(principal, 41, "algorithm", now)
        assertThat(context.consentState).isEqualTo("denied")
    }

    @Test
    fun `granted consent is preserved from the repository`() {
        val context = provider("granted", TutorProgressionContext(levelUnlocked = true, hintCapTier = 2))
            .resolve(principal, 41, "algorithm", now)
        assertThat(context.consentState).isEqualTo("granted")
    }

    @Test
    fun `locked level and opened hint tier come from game progression`() {
        val context = provider("granted", TutorProgressionContext(levelUnlocked = false, hintCapTier = 2))
            .resolve(principal, 41, "algorithm", now)
        assertThat(context.levelUnlocked).isFalse()
        assertThat(context.hintCapTier).isEqualTo(2)
    }
}
