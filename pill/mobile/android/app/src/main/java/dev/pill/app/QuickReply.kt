package dev.pill.app

import android.content.Context
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * A reply typed on the lock screen to the assistant's In-app message, kept on the device until the hub has it.
 * `clientMsgId` (`qr` and 32 hex) is chosen as it is typed: the web app sends it as `channel.in_app_send` under the
 * command id `qr_<clientMsgId>`, so sent again the hub keeps it once. `at` is ms since the epoch. `hubId` is the hub the
 * device was paired with when it was typed (`push.hub_id`): it goes to that hub or to none.
 */
data class QuickReplyEntry(val clientMsgId: String, val channel: String, val text: String, val at: Long, val hubId: String)

/**
 * The replies waiting for the hub (`qa.replies` in the Keystore vault), oldest first. The receiver appends; the web app
 * reads them (`quickRepliesRead`, nothing taken) and lets go of each once the hub has it (`quickRepliesDone`). Never
 * more than [MAX]: a reply past that is refused (the person is asked to open Pill) rather than one waiting dropped.
 * Each is bound to the hub paired when it was typed: read only while that hub is paired, and wiped when the device is
 * unpaired or paired with another hub.
 */
class QuickReplyQueue(private val store: Store, private val now: () -> Long = System::currentTimeMillis) {

    constructor(vault: KeystoreVault, now: () -> Long = System::currentTimeMillis) : this(VaultStore(vault), now)

    /** Where the queue and the paired hub are read from: the Keystore vault ([VaultStore]), or a map in the tests. */
    interface Store {
        fun get(key: String): String?
        fun set(key: String, value: String)
        fun delete(key: String)
    }

    private class VaultStore(private val vault: KeystoreVault) : Store {
        override fun get(key: String): String? = vault.get(key)
        override fun set(key: String, value: String) = vault.set(key, value)
        override fun delete(key: String) = vault.delete(key)
    }

    /**
     * Every reply waiting for [pairedHub], oldest first; any typed for another hub is let go of. None with no hub paired,
     * and then nothing is let go of (unpairing already wiped them; a hub id that failed to read must not).
     */
    fun forHub(pairedHub: String?): List<QuickReplyEntry> = synchronized(LOCK) {
        if (pairedHub == null) return emptyList()
        val list = read()
        val kept = ofHub(fresh(list, now()), pairedHub)
        if (kept.size != list.size) write(kept)
        kept
    }

    /**
     * Queues a reply under a new id, for the hub the notification was shown for ([hubId]) when that is still the paired
     * one; null (nothing kept) for another hub or none, words not worth sending, a bad channel or a full queue.
     */
    fun add(hubId: String?, channel: String, text: String): QuickReplyEntry? = synchronized(LOCK) {
        val hub = captureHub(hubId, store.get(KeystoreVault.PUSH_HUB_ID)) ?: return null
        val entry = QuickReplyEntry(newClientMsgId(), channel, text, now(), hub)
        val list = append(fresh(read(), entry.at), entry) ?: return null
        write(list)
        entry
    }

    /** The hub paired now (`push.hub_id`), or null for none; throws when the vault cannot be read. */
    fun pairedHub(): String? = store.get(KeystoreVault.PUSH_HUB_ID)

    /** Lets go of the replies the hub has (or refused for good). */
    fun remove(ids: Collection<String>) = synchronized(LOCK) {
        val list = read()
        val kept = fresh(list, now()).filterNot { it.clientMsgId in ids }
        if (kept.size != list.size) write(kept)
    }

    /** Lets go of every reply: the device was unpaired, or paired with another hub. */
    fun clear() = synchronized(LOCK) { store.delete(KeystoreVault.QR_QUEUE) }

    private fun read(): List<QuickReplyEntry> = decode(store.get(KeystoreVault.QR_QUEUE))

    private fun write(list: List<QuickReplyEntry>) {
        if (list.isEmpty()) store.delete(KeystoreVault.QR_QUEUE) else store.set(KeystoreVault.QR_QUEUE, encode(list))
    }

    companion object {
        const val MAX = 50
        /** The longest reply kept, in UTF-16 code units (`MAX_REPLY_TEXT` in `quickReply.ts`). */
        const val MAX_TEXT = 4000
        /** A reply not sent in a week goes: whatever kept it from the hub will not change now. */
        const val MAX_AGE_MS = 7L * 24 * 60 * 60 * 1000
        private val CLIENT_MSG_ID = Regex("[A-Za-z0-9_-]{8,64}")
        private val LOCK = Any()
        private val random = SecureRandom()

        fun get(context: Context) = QuickReplyQueue(KeystoreVault.get(context))

        /** Words worth sending: something besides white space, at most [MAX_TEXT] units. */
        fun isText(text: String): Boolean = text.isNotBlank() && text.length <= MAX_TEXT

        fun isClientMsgId(id: String): Boolean = CLIENT_MSG_ID.matches(id)

        fun isValid(e: QuickReplyEntry): Boolean =
            isClientMsgId(e.clientMsgId) && PushPayload.isReplyChannel(e.channel) && isText(e.text) && PushCrypto.isContextId(e.hubId)

        /**
         * The hub a reply typed now is bound to: the one its notification was shown for ([notificationHub]), only while
         * it is still the paired one ([pairedHub]). Null (the reply is refused) for another hub, or none.
         */
        fun captureHub(notificationHub: String?, pairedHub: String?): String? =
            notificationHub?.takeIf { pairedHub != null && it == pairedHub && PushCrypto.isContextId(it) }

        /**
         * The link a refused reply's follow-up opens: the notification's ([link]) only while the hub it was shown for
         * ([notificationHub]) is still the paired one ([pairedHub]). Null otherwise, so Pill opens as it is rather than
         * on a chat of a hub paired before (as on iOS and the desktop).
         */
        fun followUpLink(link: String?, notificationHub: String?, pairedHub: String?): String? =
            link?.takeIf { captureHub(notificationHub, pairedHub) != null }

        /**
         * The hub paired now from the queue [open] gives, or null for none, or a vault that cannot be opened or read (a
         * locked Keystore): a follow-up then opens Pill as it is ([followUpLink]), never a chat it could not check.
         */
        fun pairedHubOrNull(open: () -> QuickReplyQueue): String? = try {
            open().pairedHub()
        } catch (_: Exception) {
            null
        }

        /** The entries typed for [pairedHub]; the rest are never sent, and go. */
        fun ofHub(list: List<QuickReplyEntry>, pairedHub: String): List<QuickReplyEntry> = list.filter { it.hubId == pairedHub }

        /** Pairing with [next] wipes the replies when it is not the hub paired before ([previous]), or none was. */
        fun wipesOnPair(previous: String?, next: String): Boolean = previous != next

        /** `qr` and 32 lowercase hex characters. */
        fun newClientMsgId(): String {
            val bytes = ByteArray(16).also { random.nextBytes(it) }
            return "qr" + bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }
        }

        /** [list] with [entry] at its end, or null when the entry is not one to keep or the queue is full. */
        fun append(list: List<QuickReplyEntry>, entry: QuickReplyEntry): List<QuickReplyEntry>? {
            if (!isValid(entry) || list.size >= MAX) return null
            return list + entry
        }

        /** The entries still worth keeping at [now]: well formed and under a week old. */
        fun fresh(list: List<QuickReplyEntry>, now: Long): List<QuickReplyEntry> = list.filter { isValid(it) && it.at >= now - MAX_AGE_MS }

        fun encode(list: List<QuickReplyEntry>): String {
            val arr = JSONArray()
            for (e in list) arr.put(toJson(e))
            return arr.toString()
        }

        /** As the plugin hands it to the web (`checkReplies` in `quickReply.ts`). */
        fun toJson(e: QuickReplyEntry): JSONObject =
            JSONObject().put("clientMsgId", e.clientMsgId).put("channel", e.channel).put("text", e.text).put("at", e.at).put("hubId", e.hubId)

        /** Reads a stored queue; anything malformed, or kept without its hub, is skipped rather than failing the whole queue. */
        fun decode(json: String?): List<QuickReplyEntry> {
            if (json == null) return emptyList()
            val arr = try {
                JSONArray(json)
            } catch (_: Exception) {
                return emptyList()
            }
            val out = ArrayList<QuickReplyEntry>()
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val id = o.opt("clientMsgId") as? String ?: continue
                val channel = o.opt("channel") as? String ?: continue
                val text = o.opt("text") as? String ?: continue
                val at = (o.opt("at") as? Number)?.toLong() ?: continue
                val hubId = o.opt("hubId") as? String ?: continue
                val e = QuickReplyEntry(id, channel, text, at, hubId)
                if (isValid(e)) out.add(e)
            }
            return out
        }
    }
}

/**
 * Between the reply's receiver (waiting on it) and the plugin (told by the page how each ended): the receiver gives the
 * page a few seconds to hand the reply to the hub, then puts the notification right.
 */
object QuickReplyRelay {
    enum class Result {
        /** The hub has it. */
        SENT,
        /** The hub refused it for good. */
        REFUSED,
        /** No page took it in time: it waits on the device for the app. */
        WAITING,
    }

    /** Stays well inside the ~10 s a receiver may run after goAsync. */
    const val WAIT_MS = 8_000L

    private val waiting = ConcurrentHashMap<String, CompletableDeferred<Result>>()

    /**
     * Waits for how [clientMsgId] ended, after [tell] (the page told a reply waits); [Result.WAITING] past [timeoutMs], or
     * at once when [tell] finds no page to tell (false): none will answer.
     */
    suspend fun await(clientMsgId: String, timeoutMs: Long = WAIT_MS, tell: () -> Boolean): Result {
        val answer = CompletableDeferred<Result>()
        waiting[clientMsgId] = answer
        return try {
            if (!tell()) return Result.WAITING
            withTimeoutOrNull(timeoutMs) { answer.await() } ?: Result.WAITING
        } finally {
            waiting.remove(clientMsgId, answer)
        }
    }

    /** The page let go of these replies: the hub has them ([sent]), or refused them ([refused]). */
    fun settle(sent: Collection<String>, refused: Collection<String>) {
        for (id in sent) waiting[id]?.complete(Result.SENT)
        for (id in refused) waiting[id]?.complete(Result.REFUSED)
    }

    fun isWaiting(clientMsgId: String): Boolean = waiting.containsKey(clientMsgId)
}
