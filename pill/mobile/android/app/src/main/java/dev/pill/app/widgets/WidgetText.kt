package dev.pill.app.widgets

// The widgets' words for time and counts, as the app writes them. Pure (no android.*): the JVM tests check them
// against `test-vectors/widget-vectors.json`.

object WidgetText {
    private const val MINUTE = 60_000L
    private const val HOUR = 60 * MINUTE
    private const val DAY = 24 * HOUR

    /**
     * `shortAgo` in the web client's `shell/threadOrder.ts`, rule for rule: `now`, `12m`, `3h`, `2d`, `3w`, `4mo`,
     * `1y`; whole units past, never rounded up.
     */
    fun shortAgo(at: Long, now: Long): String {
        if (at <= 0) return ""
        val ms = maxOf(0L, now - at)
        return when {
            ms < MINUTE -> "now"
            ms < HOUR -> "${ms / MINUTE}m"
            ms < DAY -> "${ms / HOUR}h"
            ms < 7 * DAY -> "${ms / DAY}d"
            ms < 30 * DAY -> "${ms / (7 * DAY)}w"
            ms < 365 * DAY -> "${ms / (30 * DAY)}mo"
            else -> "${ms / (365 * DAY)}y"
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
     * whole; commas only, never a mid-dot.
     */
    fun projectRole(project: String?, role: String?, maxChars: Int): String {
        val p = project?.trim().orEmpty()
        val r = role?.trim().orEmpty()
        if (p.isEmpty()) return r
        if (r.isEmpty()) return p
        val tail = ", $r"
        if (p.length + tail.length <= maxChars) return p + tail
        val room = maxChars - tail.length - 1
        return if (room >= 2) p.take(room).trimEnd() + "\u2026" + tail else p + tail
    }
}
