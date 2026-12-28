package vn.codenavi.judging.domain

import vn.codenavi.judging.api.LiveCapability

/**
 * Public capability advertisement derived from live executor registrations.
 * Only the Node capability allowlist (available, customRunAvailable, mode, runtimeId, version)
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
    fun fromLive(capabilities: List<LiveCapability>): List<PublicCapability> {
        val grouped = linkedMapOf<String, MutableList<LiveCapability>>()
        for (capability in capabilities) {
            grouped.getOrPut(capability.capabilityKey) { mutableListOf() }.add(capability)
        }
        return grouped.entries
            .sortedBy { it.key }
            .map { (key, rows) ->
                val representative = rows.sortedWith(
                    compareByDescending<LiveCapability> { it.executorVersion }
                        .thenByDescending { it.freeSlots }
                        .thenBy { it.instanceId },
                ).first()
                val separator = key.indexOf(':')
                val mode = if (separator >= 0) key.substring(0, separator) else key
                val runtimeId = if (separator >= 0) key.substring(separator + 1) else ""
                PublicCapability(
                    mode = mode,
                    runtimeId = runtimeId,
                    available = true,
                    version = representative.executorVersion,
                    // executor_capabilities has no custom-run certification column; fail closed.
                    customRunAvailable = false,
                )
            }
    }
}
