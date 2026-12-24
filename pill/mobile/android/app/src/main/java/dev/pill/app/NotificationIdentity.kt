package dev.pill.app

/**
 * A notification PendingIntent's identity: `pill-notification://<tag>/<action>[/<askId>]`. Android matches
 * PendingIntents by action, data, type, component and categories, never by extras, and request codes from hashCode
 * can collide; with a distinct data URI per notification and button, FLAG_UPDATE_CURRENT cannot hand one
 * notification's Approve extras to another's Decline. Pure Kotlin, so it is unit-tested.
 */
object NotificationIdentity {
    fun uri(tag: String, action: String, askId: String?): String =
        "pill-notification://" + encode(tag) + "/" + encode(action) + (askId?.let { "/" + encode(it) } ?: "")

    /** Percent-encodes everything but RFC 3986 unreserved characters (UTF-8 bytes). */
    internal fun encode(s: String): String = buildString {
        for (b in s.toByteArray(Charsets.UTF_8)) {
            val c = b.toInt() and 0xff
            val ch = c.toChar()
            if (ch in 'A'..'Z' || ch in 'a'..'z' || ch in '0'..'9' || ch == '-' || ch == '_' || ch == '.' || ch == '~') {
                append(ch)
            } else {
                append('%').append("0123456789ABCDEF"[c shr 4]).append("0123456789ABCDEF"[c and 0xf])
            }
        }
    }
}
