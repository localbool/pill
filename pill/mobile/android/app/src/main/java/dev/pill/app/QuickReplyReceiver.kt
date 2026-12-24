package dev.pill.app

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.RemoteInput
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Reply, typed on the assistant's In-app message (not exported; only Pill's own PendingIntents reach it). Queues the
 * words on the device under an id of their own ([QuickReplyQueue]), tells the page a reply waits
 * ([PillNativePlugin.onQuickReply]) and gives it a few seconds to hand it to the hub ([QuickReplyRelay]): taken, the
 * notification goes (the hub then marks the chat read on every device); refused, or no page in time, the notification
 * says so and opens the chat, where the reply is sent once the app is open. Nothing is sent from a locked device, and
 * nothing typed on a notification shown for another hub than the paired one is kept: Pill opens as it is, not on that
 * hub's chat.
 */
class QuickReplyReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != PillNotifications.ACTION_REPLY) return
        val tag = intent.getStringExtra(PillNotifications.EXTRA_TAG)?.takeIf { it.isNotEmpty() } ?: return
        val link = intent.getStringExtra(PillNotifications.EXTRA_LINK)?.takeIf { DeepLink.isNotificationLink(it) }
        val channel = intent.getStringExtra(PillNotifications.EXTRA_CHANNEL)?.takeIf { PushPayload.isReplyChannel(it) }
        val hubId = intent.getStringExtra(PillNotifications.EXTRA_HUB_ID)
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(PillNotifications.KEY_REPLY_TEXT)?.toString()
        val app = context.applicationContext
        // Before Android 12 the action cannot require the device unlocked by itself: a locked device sends nothing.
        val locked = Build.VERSION.SDK_INT < 31 && app.getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false
        val pending = goAsync()
        scope.launch {
            try {
                if (locked) unlockToReply(app, tag, hubId, link) else reply(app, tag, hubId, channel, link, text)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        /**
         * A reply typed on a locked device (before Android 12): nothing kept, the person unlocks and writes it in the
         * chat. The chat only for the hub still paired ([QuickReplyQueue.followUpLink]); one shown for another, or a
         * Keystore that cannot be read while locked, opens Pill as it is. Read off the main thread, as [reply] reads it.
         */
        fun unlockToReply(context: Context, tag: String, hubId: String?, link: String?) {
            val chat = QuickReplyQueue.followUpLink(link, hubId, pairedHub(context))
            PillNotifications.showReplyFollowUp(context, tag, chat, R.string.notification_unlock_to_reply)
        }

        private fun pairedHub(context: Context): String? = QuickReplyQueue.pairedHubOrNull { QuickReplyQueue.get(context) }

        suspend fun reply(context: Context, tag: String, hubId: String?, channel: String?, link: String?, text: String?) {
            // Kept only for the hub still paired ([QuickReplyQueue.add]): typed for another, or with none, it is dropped.
            val entry = if (channel != null && text != null && QuickReplyQueue.isText(text)) {
                try {
                    QuickReplyQueue.get(context).add(hubId, channel, text)
                } catch (_: Exception) {
                    null
                }
            } else {
                null
            }
            if (entry == null) {
                // Nothing was kept: the person writes it in the chat, never told it was sent. The chat only for the hub
                // still paired: one shown for another (or a vault that cannot be read) opens Pill as it is.
                val chat = QuickReplyQueue.followUpLink(link, hubId, pairedHub(context))
                PillNotifications.showReplyFollowUp(context, tag, chat, R.string.notification_open_to_reply)
                return
            }
            // No page in this process: nothing will answer, so the notification is put right at once, not after the wait.
            when (QuickReplyRelay.await(entry.clientMsgId) { PillNativePlugin.onQuickReply() }) {
                QuickReplyRelay.Result.SENT -> PillNotifications.finishReply(context, tag)
                QuickReplyRelay.Result.REFUSED -> PillNotifications.showReplyFollowUp(context, tag, link, R.string.notification_reply_not_sent)
                QuickReplyRelay.Result.WAITING -> PillNotifications.showReplyFollowUp(context, tag, link, R.string.notification_open_to_send_reply)
            }
        }
    }
}
