package dev.codenavi.app.feature.learning

/**
 * Test-only server receipt projection: the stored receipt plus the attempt count the simulated
 * server charged for it. Lives in `src/test` because nothing in production reads a receipt charge
 * counter (`PROF-03`, guarded by the `verifyMainSourcePurity` Gradle task).
 */
data class FakeServerReceipt(
    val receipt: StoredReceipt,
    val attemptCountCharged: Int,
)
