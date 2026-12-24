package dev.pill.app

import dev.pill.app.share.SharePayloadStore
import org.json.JSONObject

/**
 * What a widget's Dictate asked of Pill, handed to the web app as iOS hands a Shortcut's (PillCore `IntentHandoff.swift`,
 * exact parity): kept natively in the Keystore vault under `share.intent` and announced by
 * `pill://intent/<action>[?project=<id>]`; the web app takes it once (`getPendingIntent`) and only a request it takes
 * may start the mic. The prompt never rides in the link. A handoff older than five minutes (or stamped more than a
 * minute ahead of the clock) is dropped unread. Pure Kotlin and `org.json`: no android.* imports, tested on the JVM.
 */
class IntentHandoff(action: Action, prompt: String? = null, destination: SharePayloadStore.Destination? = null, val createdAt: Long) {

    /** What was asked: a message, a dictation, or the Inbox. */
    enum class Action(val raw: String) {
        ASK("ask"),
        DICTATE("dictate"),
        INBOX("inbox"),
        ;

        companion object {
            fun from(raw: String?): Action? = values().firstOrNull { it.raw == raw }
        }
    }

    val action: Action = action

    /** Kept only for Ask: trimmed, cut to [MAX_PROMPT] UTF-16 units. */
    val prompt: String? = prompt?.trim()?.takeIf { action == Action.ASK && it.isNotEmpty() }?.let { SharePayloadStore.cap(it, MAX_PROMPT) }

    /** Kept only for Ask and Dictate. */
    val destination: SharePayloadStore.Destination? = if (action == Action.INBOX) null else destination

    /** Where the handoff is read from: the Keystore vault ([VaultStore]), or a map in the tests. */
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

    /** The link that tells the app: `pill://intent/<action>`, with `?project=<id>` for an Ask or Dictate to a project. */
    fun link(): String {
        val id = (destination as? SharePayloadStore.Destination.Project)?.id
        return if (action != Action.INBOX && id != null && DeepLink.isSafeId(id)) "pill://intent/${action.raw}?project=$id" else "pill://intent/${action.raw}"
    }

    /** As the plugin hands it to the web: `{action, prompt?, destination?}`. */
    fun toJs(): JSONObject = JSONObject().put("action", action.raw).also { o ->
        prompt?.let { o.put("prompt", it) }
        destination?.let { o.put("destination", it.toJson()) }
    }

    /** As it is kept: the web's shape and when it was made. */
    fun toJson(): JSONObject = toJs().put("createdAt", createdAt)

    fun save(store: Store) = synchronized(LOCK) { store.set(KeystoreVault.SHARE_INTENT, toJson().toString()) }

    fun save(vault: KeystoreVault) = save(VaultStore(vault))

    override fun equals(other: Any?): Boolean =
        other is IntentHandoff && other.action == action && other.prompt == prompt && other.destination == destination && other.createdAt == createdAt

    override fun hashCode(): Int = listOf(action, prompt, destination, createdAt).hashCode()

    override fun toString(): String = "IntentHandoff(${action.raw}, ${link()}, $createdAt)"

    companion object {
        /** How long a handoff waits for the web app to take it, in ms. */
        const val TTL_MS = 5 * 60 * 1000L
        /** A handoff stamped further ahead of the clock than this is stale too. */
        const val FUTURE_SKEW_MS = -60_000L
        /** The longest prompt kept, in UTF-16 units. */
        const val MAX_PROMPT = 10_000

        /** One read-and-delete (or save) at a time, so a handoff is never handed over twice nor saved under a take. */
        private val LOCK = Any()

        /**
         * A widget's Dictate: to a project by a safe id, else no destination at all (Home's new thread, as the widget's
         * Type half opens; never the Assistant's In-app chat, which a Shortcut names).
         */
        fun dictate(project: String?, now: Long): IntentHandoff {
            val destination = project?.takeIf { DeepLink.isSafeId(it) }?.let { SharePayloadStore.Destination.Project(it, null) }
            return IntentHandoff(Action.DICTATE, destination = destination, createdAt = now)
        }

        /** A kept handoff, or null when it is not one. */
        fun parse(raw: String?): IntentHandoff? {
            if (raw == null) return null
            val o = runCatching { JSONObject(raw) }.getOrNull() ?: return null
            val action = Action.from(o.opt("action") as? String) ?: return null
            val createdAt = (o.opt("createdAt") as? Number)?.toLong() ?: return null
            val prompt = o.opt("prompt") as? String
            val destination = SharePayloadStore.Destination.fromJson(o.optJSONObject("destination"))
            return IntentHandoff(action, prompt, destination, createdAt)
        }

        /**
         * Reads and deletes the handoff, under one lock: handed over once, and deleted whatever came of the read (stale,
         * unreadable, a value the vault kept for now, or a read that threw), so none is ever left to be taken later.
         * Only one made within five minutes of the request is handed over.
         */
        fun take(store: Store, now: Long = System.currentTimeMillis()): IntentHandoff? {
            val raw = synchronized(LOCK) {
                try {
                    store.get(KeystoreVault.SHARE_INTENT)
                } finally {
                    runCatching { store.delete(KeystoreVault.SHARE_INTENT) }
                }
            } ?: return null
            val handoff = parse(raw) ?: return null
            val age = now - handoff.createdAt
            return if (age >= FUTURE_SKEW_MS && age <= TTL_MS) handoff else null
        }

        fun take(vault: KeystoreVault, now: Long = System.currentTimeMillis()): IntentHandoff? = take(VaultStore(vault), now)
    }
}
