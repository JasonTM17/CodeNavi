package vn.codenavi.app.worker

import org.assertj.core.api.Assertions.assertThatNoException
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.verifyNoInteractions
import org.mockito.Mockito.`when`
import vn.codenavi.game.api.GameApi
import vn.codenavi.identity.api.IdentityApi
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset

/**
 * A21 regression: nothing used to call the abandoned-hold and expired-OIDC-state sweeps. The
 * scheduler must call both with a bounded batch, skip work when disabled, and swallow a failing
 * sweep so one maintenance error cannot stop the other or crash the scheduler thread.
 */
class OpsSweepSchedulerTest {

    private val now = Instant.parse("2027-01-04T10:00:00Z")
    private val clock = Clock.fixed(now, ZoneOffset.UTC)

    @Test
    fun `disabled scheduler performs no maintenance`() {
        val game = mock(GameApi::class.java)
        val identity = mock(IdentityApi::class.java)
        OpsSweepScheduler(game, identity, clock, enabled = false).sweep()
        verifyNoInteractions(game, identity)
    }

    @Test
    fun `both sweeps run with the configured age and batch bound`() {
        val game = mock(GameApi::class.java)
        val identity = mock(IdentityApi::class.java)
        `when`(game.sweepAbandonedHolds(now.minusSeconds(30 * 60), 250)).thenReturn(3)
        `when`(identity.sweepExpiredOidcStates(now, 250)).thenReturn(7)

        OpsSweepScheduler(game, identity, clock, holdAgeMinutes = 30, batchSize = 250).sweep()

        verify(game).sweepAbandonedHolds(now.minusSeconds(30 * 60), 250)
        verify(identity).sweepExpiredOidcStates(now, 250)
    }

    @Test
    fun `an unbounded batch or age is clamped`() {
        val game = mock(GameApi::class.java)
        val identity = mock(IdentityApi::class.java)
        `when`(game.sweepAbandonedHolds(now.minusSeconds(60), 1000)).thenReturn(0)
        `when`(identity.sweepExpiredOidcStates(now, 1000)).thenReturn(0)

        OpsSweepScheduler(game, identity, clock, holdAgeMinutes = 0, batchSize = 100000).sweep()

        verify(game).sweepAbandonedHolds(now.minusSeconds(60), 1000)
        verify(identity).sweepExpiredOidcStates(now, 1000)
    }

    @Test
    fun `a failing hold sweep does not prevent the oidc sweep`() {
        val game = mock(GameApi::class.java)
        val identity = mock(IdentityApi::class.java)
        `when`(game.sweepAbandonedHolds(now.minusSeconds(30 * 60), 500)).thenThrow(IllegalStateException("db busy"))
        `when`(identity.sweepExpiredOidcStates(now, 500)).thenReturn(1)

        assertThatNoException().isThrownBy {
            OpsSweepScheduler(game, identity, clock).sweep()
        }
        // The identity sweep still ran with the default batch bound.
        verify(identity).sweepExpiredOidcStates(now, 500)
    }
}
