package dev.pill.app

/**
 * Sends a lock-screen answer to the hub from the background. A later release provides the real transport; until
 * then none is configured, every answer waits in [QuickAnswerQueue], and the web app sends it on its next start.
 */
interface QuickApproveTransport {
    /** True only when the hub has the answer. */
    suspend fun send(askId: String, value: String): Boolean
}

object QuickApproveTransports {
    /** The configured transport, or null (v1.0: none). */
    @Volatile
    var current: QuickApproveTransport? = null
}
