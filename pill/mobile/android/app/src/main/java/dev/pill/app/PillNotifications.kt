package dev.pill.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat

/**
 * Every notification Pill shows: decrypted pushes, the "New Pill notification" fallback, the "Open Pill to send your
 * answer" follow-up and the web app's local notices. Each push is posted under a tag (its `collapse_id`, else its
 * `id`) with one fixed id, so a later push with the same collapse id replaces it and `dismiss` removes it.
 */
object PillNotifications {
    const val CHANNEL_ASKS_BLOCKING = "asks_blocking"
    const val CHANNEL_ASKS_NONBLOCKING = "asks_nonblocking"
    const val CHANNEL_NOTICES = "notices"
    const val CHANNEL_COMPLETIONS = "completions"
    const val CHANNEL_AGENT_PINGS = "agent_pings"
    /** The assistant's In-app messages: in full (heads-up, with sound), and the `subtle` one (sound, no heads-up). */
    const val CHANNEL_ASSISTANT = "assistant"
    const val CHANNEL_ASSISTANT_QUIET = "assistant_quiet"

    private const val ID = 1

    /**
     * How long "Reply sent" stays before it goes by itself ([finishReply]). Past the ~200 ms the system takes to post
     * the update that ends a Direct Reply's lifetime extension: a shorter timeout (or a cancel) lands while the
     * notification is still extended, and Android 15 refuses it (`notification_cancel_prevented`).
     */
    const val REPLY_SENT_DISMISS_MS = 1_500L
    private const val FALLBACK_TAG = "pill.fallback"
    private const val LOCAL_TAG_PREFIX = "local:"

    const val ACTION_ANSWER = "dev.pill.app.action.QUICK_ANSWER"
    const val EXTRA_ASK_ID = "dev.pill.app.extra.ASK_ID"
    const val EXTRA_VALUE = "dev.pill.app.extra.VALUE"
    const val EXTRA_TAG = "dev.pill.app.extra.TAG"

    const val ACTION_REPLY = "dev.pill.app.action.QUICK_REPLY"
    /** The In-app channel a reply is sent on, and the chat a follow-up opens. */
    const val EXTRA_CHANNEL = "dev.pill.app.extra.CHANNEL"
    const val EXTRA_LINK = "dev.pill.app.extra.LINK"
    /** The hub paired when a reply's notification was shown: the reply is kept only while it still is. */
    const val EXTRA_HUB_ID = "dev.pill.app.extra.HUB_ID"
    /** The `RemoteInput` result key of a reply's words. */
    const val KEY_REPLY_TEXT = "dev.pill.app.reply.TEXT"

    fun ensureChannels(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        fun channel(id: String, name: Int, importance: Int) =
            NotificationChannel(id, context.getString(name), importance).apply {
                setShowBadge(true)
                lockscreenVisibility = NotificationCompat.VISIBILITY_PRIVATE
            }
        nm.createNotificationChannels(
            listOf(
                channel(CHANNEL_ASKS_BLOCKING, R.string.channel_asks_blocking, NotificationManager.IMPORTANCE_HIGH),
                channel(CHANNEL_ASKS_NONBLOCKING, R.string.channel_asks_nonblocking, NotificationManager.IMPORTANCE_DEFAULT),
                channel(CHANNEL_NOTICES, R.string.channel_notices, NotificationManager.IMPORTANCE_DEFAULT),
                channel(CHANNEL_COMPLETIONS, R.string.channel_completions, NotificationManager.IMPORTANCE_DEFAULT),
                channel(CHANNEL_AGENT_PINGS, R.string.channel_agent_pings, NotificationManager.IMPORTANCE_LOW),
                channel(CHANNEL_ASSISTANT, R.string.channel_assistant, NotificationManager.IMPORTANCE_HIGH),
                channel(CHANNEL_ASSISTANT_QUIET, R.string.channel_assistant_quiet, NotificationManager.IMPORTANCE_DEFAULT),
            ),
        )
    }

    /**
     * The channel a push is shown on. `subtle` (a softer sound where the device has one) steps a heads-up channel down
     * to its sibling that sounds without the heads-up; the others already do no more. `none` is the channel's own,
     * shown silently ([show]).
     */
    fun channelFor(kind: String, sound: String = "default"): String = when (kind) {
        "inbox_ask_blocking" -> if (sound == "subtle") CHANNEL_ASKS_NONBLOCKING else CHANNEL_ASKS_BLOCKING
        "inbox_ask_nonblocking" -> CHANNEL_ASKS_NONBLOCKING
        "thread_done", "discussion_done", "agent_activity", "task_done" -> CHANNEL_COMPLETIONS
        "agent_ping" -> CHANNEL_AGENT_PINGS
        "in_app_assistant" -> if (sound == "subtle") CHANNEL_ASSISTANT_QUIET else CHANNEL_ASSISTANT
        else -> CHANNEL_NOTICES
    }

    /**
     * The channel a reply's own update ([finishReply], [showReplyFollowUp]) goes on: `assistant_quiet`, else the
     * channel the reply's notification is on ([original]), else `assistant`, the first the person has not turned
     * off ([off]). An update on a channel turned off is dropped, and on Android 15 the notification would stay held
     * by its Direct Reply, Reply field and all, its cancel refused.
     */
    fun replyUpdateChannel(original: String?, off: (String) -> Boolean): String =
        listOfNotNull(CHANNEL_ASSISTANT_QUIET, original, CHANNEL_ASSISTANT).firstOrNull { !off(it) } ?: CHANNEL_ASSISTANT_QUIET

    /** Whether a notification would actually appear (the runtime permission on 13+, and not switched off). */
    fun canPost(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    fun tagFor(payload: PushPayloadV1): String = payload.collapseId ?: payload.id

    /** A decrypted, parsed push. `dismiss` is handled by the caller (it shows nothing). */
    fun show(context: Context, payload: PushPayloadV1) {
        ensureChannels(context)
        val tag = tagFor(payload)
        val title = PushPayload.displayTitle(payload, context.getString(R.string.app_name))
        // The body is the hub's for this device: with private previews it is "New message", never the words.
        val b = base(context, channelFor(payload.kind, payload.sound))
            .setContentTitle(title)
            .setContentIntent(contentIntent(context, payload.deepLink, NotificationIdentity.uri(tag, "open", null)))
        payload.body?.takeIf { it.isNotEmpty() }?.let { b.setContentText(it).setStyle(NotificationCompat.BigTextStyle().bigText(it)) }
        payload.projectName?.takeIf { it.isNotBlank() && it != title }?.let { b.setSubText(it) }
        payload.badge?.let { b.setNumber(it) }
        if (payload.sound == "none") b.setSilent(true)
        if (payload.kind == "inbox_ask_blocking") {
            b.setPriority(if (payload.sound == "subtle") NotificationCompat.PRIORITY_DEFAULT else NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_REMINDER)
        }
        if (payload.kind == "in_app_assistant") {
            b.setPriority(if (payload.sound == "subtle") NotificationCompat.PRIORITY_DEFAULT else NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        }
        // Reply only with a hub paired: the words are bound to it, and go to no other.
        payload.quickReply?.let { qr -> pairedHub(context)?.let { hub -> b.addAction(replyAction(context, tag, qr, payload.deepLink, hub)) } }
        payload.quickApprove?.let { qa ->
            b.addAction(answerAction(context, tag, qa.askId, qa.approveValue, qa.approveLabel, "approve"))
            b.addAction(answerAction(context, tag, qa.askId, qa.declineValue, qa.declineLabel, "decline"))
        }
        post(context, tag, b)
    }

    /** What a push shows when it cannot be opened or read: the generic line and nothing else, silently. */
    fun showFallback(context: Context) {
        ensureChannels(context)
        val b = base(context, CHANNEL_NOTICES)
            .setContentTitle(context.getString(R.string.notification_fallback))
            .setContentIntent(contentIntent(context, null, NotificationIdentity.uri(FALLBACK_TAG, "open", null)))
            .setSilent(true)
        post(context, FALLBACK_TAG, b)
    }

    /** Replaces an ask's notification when its lock-screen answer could not be sent from the background. */
    /**
     * The answer was not sent: open the ask in the app. `saved` says whether it waits in the queue for the app to
     * send; when the queue could not keep it, the notification never claims it did.
     */
    fun showOpenToAnswer(context: Context, tag: String, askId: String, saved: Boolean = true) {
        ensureChannels(context)
        val link = "pill://inbox/$askId"
        val title = if (saved) R.string.notification_open_to_answer else R.string.notification_open_to_answer_unsaved
        val b = base(context, CHANNEL_ASKS_NONBLOCKING)
            .setContentTitle(context.getString(title))
            .setContentIntent(contentIntent(context, link, NotificationIdentity.uri(tag, "open", askId)))
            .setOnlyAlertOnce(true)
            .setSilent(true)
        post(context, tag, b)
    }

    /**
     * Puts a reply's notification right when the reply did not go from the background: it waits for the app, was
     * refused, could not be kept, or the device was locked. Opens the chat ([link]), quietly.
     */
    fun showReplyFollowUp(context: Context, tag: String, link: String?, title: Int) {
        ensureChannels(context)
        val b = base(context, replyChannel(context, tag))
            .setContentTitle(context.getString(title))
            .setContentIntent(contentIntent(context, link?.takeIf { DeepLink.isNotificationLink(it) }, NotificationIdentity.uri(tag, "open", null)))
            .setOnlyAlertOnce(true)
            .setSilent(true)
        post(context, tag, b)
    }

    /** A notice from the web app (`notifyLocal`). The deep link is kept only when it may sit in a notification. */
    fun showLocal(context: Context, title: String, body: String, deepLink: String?, tag: String?): Boolean {
        if (!canPost(context)) return false
        ensureChannels(context)
        val t = LOCAL_TAG_PREFIX + (tag ?: System.nanoTime().toString())
        val link = deepLink?.takeIf { DeepLink.isNotificationLink(it) }
        val b = base(context, CHANNEL_NOTICES)
            .setContentTitle(title.ifBlank { context.getString(R.string.app_name) })
            .setContentIntent(contentIntent(context, link, NotificationIdentity.uri(t, "open", null)))
        if (body.isNotEmpty()) b.setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
        return post(context, t, b)
    }

    /**
     * The reply the person typed on the lock screen went: the notification becomes a silent "Reply sent" without the
     * Reply action, which ends the Direct Reply lifetime extension (`FLAG_LIFETIME_EXTENDED_BY_DIRECT_REPLY`), and goes
     * by itself after [REPLY_SENT_DISMISS_MS]. Never [cancel] here: Android 15 refuses a cancel of a notification still
     * extended by a reply, and it would stay in the shade with its Reply field.
     */
    fun finishReply(context: Context, tag: String) {
        ensureChannels(context)
        val b = base(context, replyChannel(context, tag))
            .setContentTitle(context.getString(R.string.notification_reply_sent))
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setTimeoutAfter(REPLY_SENT_DISMISS_MS)
        post(context, tag, b)
    }

    fun cancel(context: Context, tag: String) {
        NotificationManagerCompat.from(context).cancel(tag, ID)
    }

    /** [replyUpdateChannel] on this device: the channel of the notification under [tag], and which are turned off. */
    private fun replyChannel(context: Context, tag: String): String {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return CHANNEL_ASSISTANT_QUIET
        val original = try {
            nm.activeNotifications.firstOrNull { it.tag == tag && it.id == ID }?.notification?.channelId
        } catch (_: RuntimeException) {
            null
        }
        return replyUpdateChannel(original) { nm.getNotificationChannel(it)?.importance == NotificationManager.IMPORTANCE_NONE }
    }

    private fun base(context: Context, channel: String): NotificationCompat.Builder {
        // The lock screen shows only the generic line; the content needs the device unlocked.
        val publicVersion = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_pill)
            .setContentTitle(context.getString(R.string.notification_fallback))
            .build()
        return NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_pill)
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
    }

    @SuppressLint("MissingPermission") // checked in canPost
    private fun post(context: Context, tag: String, builder: NotificationCompat.Builder): Boolean {
        if (!canPost(context)) return false
        return try {
            NotificationManagerCompat.from(context).notify(tag, ID, builder.build())
            true
        } catch (_: SecurityException) {
            false
        }
    }

    /**
     * Opens the app at [deepLink] (or just opens it). The deep link is the intent's data, so the PendingIntent's
     * identity ([identity], a [NotificationIdentity.uri]) rides in the request code and, on Android 10+, the intent identifier.
     */
    private fun contentIntent(context: Context, deepLink: String?, identity: String): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            if (deepLink != null) {
                action = Intent.ACTION_VIEW
                data = Uri.parse(deepLink)
            } else {
                action = Intent.ACTION_MAIN
                addCategory(Intent.CATEGORY_LAUNCHER)
            }
            if (Build.VERSION.SDK_INT >= 29) setIdentifier(identity)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return PendingIntent.getActivity(
            context,
            identity.hashCode(),
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    /**
     * An action's words as the hub wrote them, or this phone's own for the hub's defaults: it writes `Approve`, `Decline`
     * and `Reply` in English whatever the phone's language, and only other words are ones somebody chose.
     */
    private fun actionWords(context: Context, said: String): String = when (said) {
        PushPayload.APPROVE -> context.getString(R.string.action_approve)
        PushPayload.DECLINE -> context.getString(R.string.action_decline)
        PushPayload.REPLY -> context.getString(R.string.action_reply)
        PushPayload.MESSAGE -> context.getString(R.string.reply_placeholder)
        else -> said
    }

    /** The paired hub (`push.hub_id`), or null when none is or it cannot be read. */
    private fun pairedHub(context: Context): String? = try {
        KeystoreVault.get(context).get(KeystoreVault.PUSH_HUB_ID)?.takeIf { PushCrypto.isContextId(it) }
    } catch (_: Exception) {
        null
    }

    /**
     * Reply, with a text field ([RemoteInput]), on the assistant's In-app message. The words go to [QuickReplyReceiver]
     * with the channel the payload named; on Android 12+ the action needs the device unlocked first, and before 12 the
     * receiver sends nothing from a locked device. The paired hub ([hubId]) rides along: the receiver keeps the words only
     * while it is still paired. `RemoteInput` fills its result into the intent, so the PendingIntent is mutable there
     * (explicit, to Pill's own unexported receiver).
     */
    private fun replyAction(context: Context, tag: String, reply: QuickReplyAction, link: String?, hubId: String): NotificationCompat.Action {
        val identity = Uri.parse(NotificationIdentity.uri(tag, "reply", null))
        val intent = Intent(context, QuickReplyReceiver::class.java)
            .setAction(ACTION_REPLY)
            .setData(identity)
            .putExtra(EXTRA_CHANNEL, reply.channel)
            .putExtra(EXTRA_TAG, tag)
            .putExtra(EXTRA_HUB_ID, hubId)
        link?.let { intent.putExtra(EXTRA_LINK, it) }
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val pending = PendingIntent.getBroadcast(context, identity.toString().hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or mutable)
        val input = RemoteInput.Builder(KEY_REPLY_TEXT).setLabel(actionWords(context, reply.placeholder)).build()
        return NotificationCompat.Action.Builder(0, actionWords(context, reply.replyLabel), pending)
            .addRemoteInput(input)
            .setAllowGeneratedReplies(false)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .setShowsUserInterface(false)
            .setAuthenticationRequired(true)
            .build()
    }

    /**
     * Approve / Decline. On Android 12+ the action itself requires the device unlocked (`setAuthenticationRequired`)
     * and goes straight to [QuickApproveReceiver]; before 12 it goes through [QuickApproveUnlockActivity], which asks
     * for the keyguard to be dismissed first.
     */
    private fun answerAction(
        context: Context,
        tag: String,
        askId: String,
        value: String,
        label: String,
        which: String,
    ): NotificationCompat.Action {
        val identity = Uri.parse(NotificationIdentity.uri(tag, which, askId))
        val requestCode = identity.toString().hashCode()
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val pending = if (Build.VERSION.SDK_INT >= 31) {
            val intent = Intent(context, QuickApproveReceiver::class.java)
                .setAction(ACTION_ANSWER)
                .setData(identity)
                .putExtra(EXTRA_ASK_ID, askId)
                .putExtra(EXTRA_VALUE, value)
                .putExtra(EXTRA_TAG, tag)
            PendingIntent.getBroadcast(context, requestCode, intent, flags)
        } else {
            val intent = Intent(context, QuickApproveUnlockActivity::class.java)
                .setAction(ACTION_ANSWER)
                .setData(identity)
                .putExtra(EXTRA_ASK_ID, askId)
                .putExtra(EXTRA_VALUE, value)
                .putExtra(EXTRA_TAG, tag)
                .addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_HISTORY or
                        Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS,
                )
            PendingIntent.getActivity(context, requestCode, intent, flags)
        }
        return NotificationCompat.Action.Builder(0, actionWords(context, label), pending)
            .setAuthenticationRequired(true)
            .setShowsUserInterface(Build.VERSION.SDK_INT < 31)
            .build()
    }
}
