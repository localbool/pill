package dev.pill.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Approve / Decline from a notification (not exported; only Pill's own PendingIntents reach it). Queues the answer,
 * offers it to the background transport, then removes the notification when sent or replaces it with "Open Pill to
 * send your answer" (deep-linked to the ask) when not.
 */
class QuickApproveReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != PillNotifications.ACTION_ANSWER) return
        val askId = intent.getStringExtra(PillNotifications.EXTRA_ASK_ID)?.takeIf { DeepLink.isSafeId(it) } ?: return
        val value = intent.getStringExtra(PillNotifications.EXTRA_VALUE) ?: return
        // The payload parser already caps values; refuse anything else rather than send a different answer.
        if (!QuickAnswerQueue.isValid(askId, value)) return
        val tag = intent.getStringExtra(PillNotifications.EXTRA_TAG) ?: askId
        val app = context.applicationContext
        val pending = goAsync()
        scope.launch {
            try {
                answer(app, askId, value, tag)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        /** Stays well inside the ~10 s a receiver may run after goAsync. */
        private const val SEND_TIMEOUT_MS = 8_000L

        suspend fun answer(context: Context, askId: String, value: String, tag: String) {
            val queue = QuickAnswerQueue.get(context)
            // Whether the answer waits in the queue for the app: false when it was refused or the write failed.
            val saved = try {
                queue.add(askId, value)
            } catch (_: Exception) {
                // Even unsaved, the follow-up below sends the user to the ask in the app.
                false
            }
            val transport = QuickApproveTransports.current
            val sent = transport != null && try {
                withTimeoutOrNull(SEND_TIMEOUT_MS) { transport.send(askId, value) } == true
            } catch (_: Exception) {
                false
            }
            if (sent) {
                try {
                    queue.remove(askId, value)
                } catch (_: Exception) {
                    // The web app would send it once more; the hub takes an answer to an answered ask as a no-op.
                }
                PillNotifications.cancel(context, tag)
            } else {
                PillNotifications.showOpenToAnswer(context, tag, askId, saved)
            }
        }
    }
}
