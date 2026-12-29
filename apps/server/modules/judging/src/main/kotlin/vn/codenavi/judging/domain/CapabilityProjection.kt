package vn.codenavi.judging.domain

import vn.codenavi.judging.api.CertificationAttestation
import vn.codenavi.judging.api.LiveCapability

/**
 * Public capability advertisement derived from live executor registrations and
 * active external certification attestations across the four judging pillars.
 * Only the public capability allowlist (available, customRunAvailable, mode, runtimeId, version)
 * crosses the HTTP boundary; worker identity, digests, slots and lease timestamps never do.
 */
data class PublicCapability(
    val mode: String,
    val runtimeId: String,
    val available: Boolean,
    val version: String,
    val customRunAvailable: Boolean,
)

object CapabilityProjection {
    private val CUSTOM_RUN_MODES = setOf("stdin_stdout", "function", "class_sequence")

    fun fromLive(capabilities: List<LiveCapability>): List<PublicCapability> =
        fromLive(capabilities, emptyList())

    fun fromLive(
        capabilities: List<LiveCapability>,
        activeAttestations: List<CertificationAttestation>,
    ): List<PublicCapability> {
        val grouped = linkedMapOf<String, MutableList<LiveCapability>>()
        for (capability in capabilities) {
            grouped.getOrPut(capability.capabilityKey) { mutableListOf() }.add(capability)
        }
        return grouped.entries
            .sortedBy { it.key }
            .map { (key, rows) ->
                val representative = rows.sortedWith(
                    compareByDescending<LiveCapability> { isAttested(it, activeAttestations) }
                        .thenByDescending { it.executorVersion }
                        .thenByDescending { it.freeSlots }
                        .thenBy { it.instanceId },
                ).first()
                val separator = key.indexOf(':')
                val mode = if (separator >= 0) key.substring(0, separator) else key
                val runtimeId = if (separator >= 0) key.substring(separator + 1) else ""
                val attested = isAttested(representative, activeAttestations)
                PublicCapability(
                    mode = mode,
                    runtimeId = runtimeId,
                    available = true,
                    version = representative.executorVersion,
                    customRunAvailable = attested && mode in CUSTOM_RUN_MODES,
                )
            }
    }

    private fun isAttested(
        capability: LiveCapability,
        activeAttestations: List<CertificationAttestation>,
    ): Boolean {
        if (capability.profileDigest.isBlank()) return false
        return activeAttestations.any { att ->
            att.isActive &&
                att.profileDigest == capability.profileDigest &&
                att.capabilityKey == capability.capabilityKey &&
                att.executorVersion == capability.executorVersion &&
                att.runtimeDigest == capability.runtimeDigest
        }
    }
}
