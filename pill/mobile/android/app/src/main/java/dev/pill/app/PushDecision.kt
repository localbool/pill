package dev.pill.app

/**
 * What one FCM message becomes. The relay sends `data = {v, ct, h, c, p}`; pill.link does not bind device tokens to
 * hubs, so a message from a hub this device is not paired with is dropped without a trace instead of showing even the
 * fallback line. Pure Kotlin, so the rules are JVM-tested.
 */
sealed class PushDecision {
    /** Show nothing at all. */
    object Drop : PushDecision()

    /** Our hub, but the envelope did not open or the payload did not parse: "New Pill notification" only. */
    object Fallback : PushDecision()

    data class Show(val payload: PushPayloadV1) : PushDecision()

    /** Remove the notification posted under this collapse id (null: nothing to remove). */
    data class Dismiss(val collapseId: String?) : PushDecision()

    companion object {
        /**
         * [h] is the message's hub id, [pairedHub] the one stored at pushRegister, [priority] the relay's `p`
         * (`high`, `normal` or `silent`). [open] decrypts and parses; it runs only for our own hub, and null or a
         * throw means the payload could not be read.
         */
        fun decide(h: String?, pairedHub: String?, priority: String?, open: () -> PushPayloadV1?): PushDecision {
            if (h.isNullOrEmpty() || pairedHub.isNullOrEmpty() || h != pairedHub) return Drop
            val payload = try {
                open()
            } catch (_: Exception) {
                null
            } ?: return Fallback
            if (payload.kind == "dismiss") return Dismiss(payload.collapseId)
            // A silent push updates state only; no banner.
            if (priority == "silent") return Drop
            return Show(payload)
        }
    }
}
