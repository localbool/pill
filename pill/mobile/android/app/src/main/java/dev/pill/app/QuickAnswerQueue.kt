package dev.pill.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** An answer given from the lock screen, kept on the device until the app sends it. `at` is ms since the epoch. */
data class QuickAnswer(val askId: String, val value: String, val at: Long)

/**
 * The quick-answer queue (`qa.queue` in the Keystore vault): at most [MAX] entries, a later answer to the same ask
 * replacing the earlier one. The receiver appends; the web app drains it through `quickAnswersTake`.
 */
class QuickAnswerQueue(private val vault: KeystoreVault) {

    /** Queues an answer; false (nothing stored) for an unsafe ask id or a value outside 1-1024 UTF-16 units. */
    fun add(askId: String, value: String, at: Long = System.currentTimeMillis()): Boolean = synchronized(LOCK) {
        if (!isValid(askId, value)) return false
        write(merge(read(), QuickAnswer(askId, value, at)))
        true
    }

    /** Drops an answer once sent, unless a newer answer to the same ask replaced it meanwhile. */
    fun remove(askId: String, value: String) = synchronized(LOCK) {
        val list = read()
        val kept = list.filterNot { it.askId == askId && it.value == value }
        if (kept.size != list.size) write(kept)
    }

    /** Every waiting answer, oldest first; the queue is empty afterwards. */
    fun takeAll(): List<QuickAnswer> = synchronized(LOCK) {
        val list = read()
        vault.delete(KeystoreVault.QA_QUEUE)
        list
    }

    private fun read(): List<QuickAnswer> = decode(vault.get(KeystoreVault.QA_QUEUE))

    private fun write(list: List<QuickAnswer>) {
        if (list.isEmpty()) vault.delete(KeystoreVault.QA_QUEUE) else vault.set(KeystoreVault.QA_QUEUE, encode(list))
    }

    companion object {
        const val MAX = 50
        /** The longest answer value, in UTF-16 code units (as iOS and native.ts). */
        const val MAX_VALUE = PushPayload.MAX_ACTION_VALUE

        fun isValid(askId: String, value: String): Boolean =
            DeepLink.isSafeId(askId) && value.isNotEmpty() && value.length <= MAX_VALUE
        private val LOCK = Any()

        fun get(context: Context) = QuickAnswerQueue(KeystoreVault.get(context))

        /** Appends [answer], replacing any earlier answer to the same ask, and keeps the newest [MAX]. */
        fun merge(list: List<QuickAnswer>, answer: QuickAnswer): List<QuickAnswer> =
            (list.filterNot { it.askId == answer.askId } + answer).takeLast(MAX)

        fun encode(list: List<QuickAnswer>): String {
            val arr = JSONArray()
            for (a in list) arr.put(JSONObject().put("askId", a.askId).put("value", a.value).put("at", a.at))
            return arr.toString()
        }

        /** Reads a stored queue; anything malformed is skipped rather than failing the whole queue. */
        fun decode(json: String?): List<QuickAnswer> {
            if (json == null) return emptyList()
            val arr = try {
                JSONArray(json)
            } catch (_: Exception) {
                return emptyList()
            }
            val out = ArrayList<QuickAnswer>()
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val askId = o.opt("askId") as? String ?: continue
                val value = o.opt("value") as? String ?: continue
                val at = (o.opt("at") as? Number)?.toLong() ?: continue
                if (isValid(askId, value)) out.add(QuickAnswer(askId, value, at))
            }
            return out
        }
    }
}
