package dev.pill.app.widgets

import dev.pill.app.Say

// The widgets' words for time and counts, as the app writes them. Pure (no android.*): the JVM tests check them
// against `test-vectors/widget-vectors.json`.

/**
 * Every word a widget draws, in one language: the phone's, read from `widget_strings.xml` (`widgetWords`, WidgetUi.kt).
 * The defaults are the English table's, for the JVM tests, which hold them to it.
 */
data class WidgetWords(
    val waiting: String = "waiting",
    val running: String = "running",
    val notices: String = "Notices",
    val queued: String = "Queued",
    val blocking: String = "Blocking",
    val nonBlocking: String = "Non-blocking",
    val home: String = "Home",
    val project: String = "Project",
    val assistant: String = "Assistant",
    val newThread: String = "New thread",
    val newDiscussion: String = "New discussion",
    /** A thread with no title yet: the thing, where [newThread] is what a tap does. */
    val untitledThread: String = "New thread",
    val dictate: String = "Dictate",
    val type: String = "Type",
    /** Between two names on one line: `project, role`. */
    val separator: String = ", ",
    val now: String = "now",
    val minutes: String = "%1\$sm",
    val hours: String = "%1\$sh",
    val days: String = "%1\$sd",
    val weeks: String = "%1\$sw",
    val months: String = "%1\$smo",
    val years: String = "%1\$sy",
) {
    /** Written in Chinese: its lines are drawn by the system's Chinese font, taller than Roboto's. */
    val cjk: Boolean get() = waiting.any { Say.isHan(it) }

    /** The Assistant as shown: the name it was given, or the word for it when the app wrote its default (in English). */
    fun assistantNamed(name: String?): String = if (name == null || name == WidgetSnapshot.ASSISTANT) assistant else name

    companion object {
        val ENGLISH = WidgetWords()
    }
}

object WidgetText {
    private const val MINUTE = 60_000L
    private const val HOUR = 60 * MINUTE
    private const val DAY = 24 * HOUR

    /**
     * `shortAgo` in the web client's `shell/threadOrder.ts`, rule for rule: `now`, `12m`, `3h`, `2d`, `3w`, `4mo`,
     * `1y`; whole units past, never rounded up. In [words]' language.
     */
    fun shortAgo(at: Long, now: Long, words: WidgetWords = WidgetWords.ENGLISH): String {
        if (at <= 0) return ""
        val ms = maxOf(0L, now - at)
        return when {
            ms < MINUTE -> words.now
            ms < HOUR -> Say.fill(words.minutes, "${ms / MINUTE}")
            ms < DAY -> Say.fill(words.hours, "${ms / HOUR}")
            ms < 7 * DAY -> Say.fill(words.days, "${ms / DAY}")
            ms < 30 * DAY -> Say.fill(words.weeks, "${ms / (7 * DAY)}")
            ms < 365 * DAY -> Say.fill(words.months, "${ms / (30 * DAY)}")
            else -> Say.fill(words.years, "${ms / (365 * DAY)}")
        }
    }

    /** A count as drawn: `999+` above 999. */
    fun countText(n: Int): String = if (n > 999) "999+" else n.toString()

    enum class CountFamily(val sizes: IntArray) {
        SMALL(intArrayOf(44, 36, 32)),
        MEDIUM(intArrayOf(56, 56, 40)),
        LARGE(intArrayOf(56, 56, 44)),
        /** Android's bars and its 2x1. */
        BAR(intArrayOf(40, 40, 32)),
    }

    /** The count's size (sp) by its digits, `999+` counting as three. */
    fun countSize(family: CountFamily, n: Int): Int {
        val digits = minOf(3, countText(n).count { it.isDigit() })
        return family.sizes[maxOf(1, digits) - 1]
    }

    /**
     * `project, role` in a line of about `maxChars`: the project shortens first (with an ellipsis), the role stays
     * whole; commas only, never a mid-dot ([separator] is the language's own). A Chinese character takes the room of two.
     */
    fun projectRole(project: String?, role: String?, maxChars: Int, separator: String = WidgetWords.ENGLISH.separator): String {
        val p = project?.trim().orEmpty()
        val r = role?.trim().orEmpty()
        if (p.isEmpty()) return r
        if (r.isEmpty()) return p
        val tail = separator + r
        if (room(p) + room(tail) <= maxChars) return p + tail
        val left = maxChars - room(tail) - 1
        return if (left >= 2) fitting(p, left).trimEnd() + "\u2026" + tail else p + tail
    }

    /** How much room [s] takes, in letters. */
    private fun room(s: String): Int = s.length + s.count { Say.isWide(it) }

    /** As much of the start of [s] as takes at most [room] letters. */
    private fun fitting(s: String, room: Int): String {
        var left = room
        return s.takeWhile { c -> left -= if (Say.isWide(c)) 2 else 1; left >= 0 }
    }
}
