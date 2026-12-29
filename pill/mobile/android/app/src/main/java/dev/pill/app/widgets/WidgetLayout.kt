package dev.pill.app.widgets

import dev.pill.app.Say
import dev.pill.app.widgets.WidgetText.CountFamily
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

// How each widget lays out in the bounds a launcher gives it (wiki `ux/widgets` §4): its size class, then what fits.
// Pure, so the JVM tests walk every widget, state and span at the phone's font scale; the Glance widgets draw exactly
// this plan. Every height is a real line height (a Roboto TextView with its font padding, at the phone's font scale),
// never less: what does not fit is stepped down or left out, never clipped.

/** The five Android size classes, by the widget's own bounds in dp. */
enum class WidgetSizeClass(val id: String) {
    NARROW_BAR("narrowBar"),
    BAR("bar"),
    SMALL("small"),
    MEDIUM("medium"),
    LARGE("large");

    val family: CountFamily
        get() = when (this) {
            NARROW_BAR, BAR -> CountFamily.BAR
            SMALL -> CountFamily.SMALL
            MEDIUM -> CountFamily.MEDIUM
            LARGE -> CountFamily.LARGE
        }

    companion object {
        fun of(w: Float, h: Float): WidgetSizeClass = when {
            h < 140 && w < 250 -> NARROW_BAR
            h < 140 -> BAR
            h >= 300 && w >= 250 -> LARGE
            w >= 300 && h < 300 -> MEDIUM
            else -> SMALL
        }
    }
}

enum class WidgetKind { INBOX, RUNNING, CAPTURE }

/** What a widget shows: data to show, nothing waiting or running, or more than fits. */
enum class WidgetState { BUSY, QUIET, FULL }

/**
 * Text as a TextView draws it at the phone's font scale (clamped at 1: a smaller scale only frees room): a line is about
 * 1.35 em with Roboto's font padding; a digit is about 0.56 em wide (0.58 here), a word's letters 0.52 on average, a
 * Chinese character 1. With the widgets in Chinese ([cjk]) a line of words is Noto Sans CJK's 1.448 em (1.45 here); a
 * count's figures are Roboto's still.
 */
data class TextMetrics(val fontScale: Float = 1f, val cjk: Boolean = false) {
    private val scale = max(1f, fontScale)

    /** A line of words. */
    fun line(sp: Int): Int = ceil(sp * (if (cjk) 1.45f else 1.35f) * scale).toInt()

    /** A line of a count's figures alone. */
    fun figures(sp: Int): Int = ceil(sp * 1.35f * scale).toInt()

    fun width(text: String, sp: Int): Int = ceil(text.sumOf { if (Say.isWide(it)) 1.0 else if (it.isDigit() || it == '+') 0.58 else 0.52 } * sp * scale).toInt()

    /** The height of a capital, for a redaction bar standing in for a line of `sp` text. */
    fun cap(sp: Int): Int = max(4, ceil(sp * 0.72f * scale).toInt())
}

/** How the count and its word sit: the size the count draws at, the word over it, beside it, or left out. */
data class CountBlock(val size: Int, val word: Boolean, val inline: Boolean, val gap: Int, val height: Int, val width: Int)

/**
 * One widget's layout at one size. Heights in dp; `contentHeight` is what it stacks inside its 16 dp inset and never
 * more than `availHeight` (the tests hold it to that, with nothing clamped).
 */
data class WidgetPlan(
    val kind: WidgetKind,
    val sizeClass: WidgetSizeClass,
    val metrics: TextMetrics,
    val availWidth: Int,
    val availHeight: Int,
    val count: CountBlock,
    /** The small Buddy in the top trailing corner. */
    val showMark: Boolean = true,
    /** The full Buddy (a quiet Inbox), its height; 0 when not drawn. */
    val buddyHeight: Int = 0,
    /** Lines of the top Ask's title (0: the title left out). */
    val titleLines: Int = 0,
    /** The meta line over the title (`project, role` or the project and age). */
    val showMeta: Boolean = true,
    /** The Blocking chip (Small at 200 dp and up; Medium's bottom row). */
    val showChip: Boolean = false,
    /** `Notices n` / `Queued n`. */
    val showToken: Boolean = true,
    /** Ask rows in a list (Large, Small at 300 dp and up, Medium's next Ask at 200 dp and up). */
    val rows: Int = 0,
    val rowHeight: Int = 0,
    /** Lane slots (Running), filled from the data then rested. */
    val lanes: Int = 0,
    val laneHeight: Int = 0,
    val laneGap: Int = 0,
    /** Medium's leading column. */
    val leadingWidth: Int = 76,
    val capsuleWidth: Int = 0,
    val capsuleHeight: Int = 0,
    /** The gap between the capsule's halves: its 7-unit seam on a 100-unit height, to the nearest 0.5 dp. */
    val capsuleSeam: Float = 0f,
    val contentHeight: Int = 0,
) {
    val countSize: Int get() = count.size

    companion object {
        const val INSET = 16
        const val MARK_H = 24
        const val MARK_W = 18
        const val CHIP_H = 28

        /** The capsule's seam: 7% of its height, to the nearest 0.5. */
        fun seam(height: Int): Float = Math.round(height * 0.07f * 2f) / 2f

        fun plan(kind: WidgetKind, w: Float, h: Float, snapshot: WidgetSnapshot?, fontScale: Float = 1f, words: WidgetWords = WidgetWords.ENGLISH): WidgetPlan {
            val cls = WidgetSizeClass.of(w, h)
            val aw = max(0, floor(w).toInt() - 2 * INSET)
            val ah = max(0, floor(h).toInt() - 2 * INSET)
            val m = TextMetrics(fontScale, words.cjk)
            return when (kind) {
                WidgetKind.INBOX -> inbox(cls, m, aw, ah, h, snapshot, words)
                WidgetKind.RUNNING -> running(cls, m, aw, ah, h, snapshot, words)
                WidgetKind.CAPTURE -> capture(cls, m, aw, ah, w)
            }
        }

        /** The count's sizes to try, its own first, then stepped down. */
        private fun sizes(start: Int): List<Int> = (listOf(start) + listOf(36, 32, 28, 24, 20, 16).filter { it < start })

        /**
         * The count and its word in `width` x `height`: over it (`gap` apart, shrunk to fit) at the largest size that
         * fits, else beside it on one baseline, else the count alone. `stackOnly`/`inlineOnly` say which the layout allows.
         */
        fun countBlock(m: TextMetrics, start: Int, n: Int, word: String, width: Int, height: Int, gap: Int, inline: Boolean, stack: Boolean = true): CountBlock {
            val text = WidgetText.countText(n)
            val wordH = m.line(13)
            val wordW = m.width(word, 13)
            if (stack) {
                for (s in sizes(start)) {
                    if (s < 24 && inline) break
                    val ch = m.figures(s)
                    val cw = m.width(text, s)
                    if (ch + wordH <= height && max(cw, wordW) <= width) {
                        val g = min(gap, height - ch - wordH)
                        return CountBlock(s, true, false, g, ch + g + wordH, max(cw, wordW))
                    }
                }
            }
            if (inline) {
                for (s in sizes(start)) {
                    val ch = m.figures(s)
                    val g = min(gap, 9)
                    val cw = m.width(text, s) + g + wordW
                    if (ch <= height && cw <= width) return CountBlock(s, true, true, g, ch, cw)
                }
            }
            if (stack) {
                for (s in sizes(start)) {
                    val ch = m.figures(s)
                    val cw = m.width(text, s)
                    if (ch + wordH <= height && max(cw, wordW) <= width) return CountBlock(s, true, false, 0, ch + wordH, max(cw, wordW))
                }
            }
            for (s in sizes(start)) {
                val ch = m.figures(s)
                if (ch <= height && m.width(text, s) <= width) return CountBlock(s, false, false, 0, ch, m.width(text, s))
            }
            val s = sizes(start).last()
            return CountBlock(s, false, false, 0, min(m.figures(s), height), min(m.width(text, s), width))
        }

        /** Rows of a Large Inbox: group head, rows `rowH` tall with a hairline between, 10 above the second group. */
        fun largeRows(avail: Int, blocking: Int, other: Int, headH: Int, rowH: Int): Int {
            var used = 0
            var rows = 0
            for ((g, n) in listOf(blocking, other).withIndex()) {
                if (n == 0) continue
                val head = (if (used > 0) 10 else 0) + headH
                if (used + head + rowH > avail) break
                used += head
                for (i in 0 until n) {
                    val add = rowH + if (i > 0) 1 else 0
                    if (used + add > avail) return rows
                    used += add
                    rows++
                }
                if (g == 0 && rows < blocking) return rows
            }
            return rows
        }

        fun largeRowsHeight(rows: Int, blocking: Int, headH: Int, rowH: Int): Int {
            if (rows == 0) return 0
            val b = min(rows, blocking)
            val o = rows - b
            var h = 0
            if (b > 0) h += headH + b * rowH + (b - 1)
            if (o > 0) h += (if (b > 0) 10 else 0) + headH + o * rowH + (o - 1)
            return h
        }

        private fun inbox(cls: WidgetSizeClass, m: TextMetrics, aw: Int, ah: Int, h: Float, s: WidgetSnapshot?, words: WidgetWords): WidgetPlan {
            val waiting = s?.waitingCount ?: 0
            val quiet = waiting == 0 || s?.asks.isNullOrEmpty()
            val start = WidgetText.countSize(cls.family, waiting)
            val three = WidgetText.countText(waiting).length >= 3
            val meta = m.line(12)
            val title14 = m.line(14)
            return when (cls) {
                WidgetSizeClass.NARROW_BAR, WidgetSizeClass.BAR -> {
                    val buddy = if (quiet) min(62, ah) else 0
                    val trailing = if (quiet) ceil(buddy * 330f / 466f).toInt() else MARK_W
                    val budget = if (cls == WidgetSizeClass.NARROW_BAR || quiet) aw - trailing - 10 else min(aw / 2, aw - trailing - 10 - 18 - 60)
                    val c = countBlock(m, start, waiting, words.waiting, budget, ah, 8, inline = true)
                    if (quiet) {
                        WidgetPlan(WidgetKind.INBOX, cls, m, aw, ah, c, showMark = false, buddyHeight = buddy, contentHeight = max(c.height, buddy))
                    } else if (cls == WidgetSizeClass.NARROW_BAR) {
                        WidgetPlan(WidgetKind.INBOX, cls, m, aw, ah, c, contentHeight = max(c.height, min(MARK_H, ah)), showMeta = false)
                    } else {
                        // 4x1: `project, role` and age over a two-line title, 18 from the count.
                        val showMeta = meta <= ah
                        val lines = if (showMeta) min(2, max(0, (ah - meta - 4) / title14)) else 0
                        val right = (if (showMeta) meta else 0) + if (lines > 0) 4 + lines * title14 else 0
                        WidgetPlan(WidgetKind.INBOX, cls, m, aw, ah, c, showMeta = showMeta, titleLines = lines, contentHeight = maxOf(c.height, right, min(MARK_H, ah)))
                    }
                }
                WidgetSizeClass.SMALL -> {
                    val markShown = !three && !quiet
                    val c = countBlock(m, start, waiting, words.waiting, aw - if (markShown) MARK_W + 10 else 0, ah, 7, inline = true, stack = false)
                    val head = max(c.height, if (markShown) MARK_H else 0)
                    if (quiet) {
                        val buddy = min(68, max(0, ah - head - 8))
                        return WidgetPlan(WidgetKind.INBOX, cls, m, aw, ah, c, showMark = false, buddyHeight = buddy, contentHeight = head + if (buddy > 0) 8 + buddy else 0)
                    }
                    val metaH = max(14, meta)
                    var chip = h >= 200 && s!!.asks.first().blocking
                    val rowH = max(77, 1 + 10 + meta + 2 + 2 * title14)
                    fun used(lines: Int, chip: Boolean, rows: Int) =
                        head + 8 + metaH + (if (lines > 0) 3 + lines * title14 else 0) + (if (chip) 7 + CHIP_H else 0) + (if (rows > 0) 10 + rows * rowH else 0)
                    var lines = 3
                    while (lines > 1 && used(lines, chip, 0) > ah) lines--
                    if (used(lines, chip, 0) > ah) chip = false
                    while (lines > 0 && used(lines, chip, 0) > ah) lines--
                    val showMeta = used(lines, chip, 0) <= ah
                    if (!showMeta) {
                        return WidgetPlan(WidgetKind.INBOX, cls, m, aw, ah, c, showMark = markShown, showMeta = false, contentHeight = head)
                    }
                    var rows = 0
                    if (h >= 300) {
                        rows = min(s!!.asks.size - 1, max(0, (ah - used(lines, chip, 0) - 10) / rowH))
                    }
                    WidgetPlan(WidgetKind.INBOX, cls, m, aw, ah, c, showMark = markShown, titleLines = lines, showChip = chip, rows = rows, rowHeight = rowH, contentHeight = used(lines, chip, rows))
                }
                WidgetSizeClass.MEDIUM -> {
                    // Leading column, 76 or the count's width: count over its word (9 apart), `Notices n` at the bottom.
                    val noticesW = m.width("${words.notices} ${WidgetText.countText(s?.noticesCount ?: 0)}", 12) + 4
                    var token = true
                    var c = countBlock(m, start, waiting, words.waiting, max(76, aw / 3), ah - meta - 8, 9, inline = false)
                    if (c.height + 8 + meta > ah || !c.word) {
                        token = false
                        c = countBlock(m, start, waiting, words.waiting, max(76, aw / 3), ah, 9, inline = false)
                    }
                    val leadingW = max(76, max(c.width, if (token) noticesW else 0))
                    val leading = c.height + if (token) 8 + meta else 0
                    if (quiet) {
                        val buddy = min(98, ah)
                        return WidgetPlan(WidgetKind.INBOX, cls, m, aw, ah, c, showMark = false, showToken = token, buddyHeight = buddy, leadingWidth = leadingW, contentHeight = max(leading, buddy))
                    }
                    val top = max(MARK_H, meta)
                    val title18 = m.line(18)
                    val nextH = 1 + 10 + meta + 2 + title14
                    fun used(lines: Int, gapTop: Int, chipRow: Boolean, next: Boolean) =
                        top + gapTop + lines * title18 + (if (chipRow) 10 + CHIP_H else 0) + (if (next) nextH else 0)
                    var lines = 2
                    while (lines > 1 && used(lines, 8, true, false) > ah) lines--
                    var gapTop = 8
                    var chipRow = true
                    if (used(lines, gapTop, chipRow, false) > ah) gapTop = 2
                    if (used(lines, gapTop, chipRow, false) > ah) chipRow = false
                    if (used(lines, gapTop, chipRow, false) > ah) lines = 0
                    val next = h >= 200 && s!!.asks.size > 1 && chipRow && used(lines, gapTop, true, true) <= ah
                    val trailing = used(lines, gapTop, chipRow, next)
                    WidgetPlan(
                        WidgetKind.INBOX, cls, m, aw, ah, c, titleLines = lines, showToken = token,
                        showChip = chipRow, rows = if (next) 1 else 0, leadingWidth = leadingW,
                        contentHeight = max(leading, trailing),
                    )
                }
                WidgetSizeClass.LARGE -> {
                    val noticesW = m.width("${words.notices} ${WidgetText.countText(s?.noticesCount ?: 0)}", 12) + 4
                    val markShown = !quiet
                    val c = countBlock(m, start, waiting, words.waiting, aw - noticesW - 10 - if (markShown) MARK_W + 10 else 0, ah, 9, inline = true, stack = false)
                    val head = max(c.height, if (markShown) MARK_H else 0)
                    if (quiet) {
                        val buddy = min(150, max(0, ah - head - 12))
                        return WidgetPlan(WidgetKind.INBOX, cls, m, aw, ah, c, showMark = false, buddyHeight = buddy, contentHeight = head + if (buddy > 0) 12 + buddy else 0)
                    }
                    val asks = s!!.asks
                    val b = asks.count { it.blocking }
                    val headH = max(16, meta)
                    val rowH = max(50, meta + 2 + title14 + 4)
                    val rows = largeRows(ah - head - 12, b, asks.size - b, headH, rowH)
                    WidgetPlan(WidgetKind.INBOX, cls, m, aw, ah, c, rows = rows, rowHeight = rowH, contentHeight = head + if (rows > 0) 12 + largeRowsHeight(rows, b, headH, rowH) else 0)
                }
            }
        }

        private fun running(cls: WidgetSizeClass, m: TextMetrics, aw: Int, ah: Int, h: Float, s: WidgetSnapshot?, words: WidgetWords): WidgetPlan {
            val count = s?.runningCount ?: 0
            val start = WidgetText.countSize(cls.family, count)
            val three = WidgetText.countText(count).length >= 3
            val hi = floor(h).toInt()
            return when (cls) {
                WidgetSizeClass.NARROW_BAR -> {
                    // 2x1: the count alone (over its word).
                    val c = countBlock(m, start, count, words.running, aw - MARK_W - 10, ah, 8, inline = true)
                    WidgetPlan(WidgetKind.RUNNING, cls, m, aw, ah, c, contentHeight = max(c.height, min(MARK_H, ah)))
                }
                WidgetSizeClass.BAR -> {
                    val c = countBlock(m, start, count, words.running, min(aw / 3, 120), ah, 8, inline = true)
                    val laneH = max(28, m.line(13) + 4)
                    val lanes = min(2, max(0, (ah + 6) / (laneH + 6)))
                    WidgetPlan(
                        WidgetKind.RUNNING, cls, m, aw, ah, c, lanes = lanes, laneHeight = laneH, laneGap = 6,
                        contentHeight = maxOf(c.height, min(MARK_H, ah), if (lanes > 0) lanes * (laneH + 6) - 6 else 0),
                    )
                }
                WidgetSizeClass.SMALL -> {
                    val c = countBlock(m, start, count, words.running, aw - if (!three) MARK_W + 10 else 0, ah, 7, inline = true, stack = false)
                    val head = max(c.height, if (!three) MARK_H else 0)
                    val laneH = max(28, m.line(13) + 4)
                    val fit = (ah - head - 8 + 4) / (laneH + 4)
                    val lanes = max(0, minOf(fit, (hi - 78) / 32, 6))
                    WidgetPlan(WidgetKind.RUNNING, cls, m, aw, ah, c, showMark = !three, lanes = lanes, laneHeight = laneH, laneGap = 4, contentHeight = head + if (lanes > 0) 8 + lanes * (laneH + 4) - 4 else 0)
                }
                WidgetSizeClass.MEDIUM -> {
                    val c = countBlock(m, start, count, words.running, max(76, aw / 3), ah, 9, inline = false)
                    val top = max(MARK_H, m.line(12))
                    val laneH = max(32, m.line(13) + 6)
                    val fit = (ah - top - 8 + 6) / (laneH + 6)
                    val lanes = max(0, minOf(fit, (hi - 60) / 38, 6))
                    val trailing = top + if (lanes > 0) 8 + lanes * (laneH + 6) - 6 else 0
                    WidgetPlan(WidgetKind.RUNNING, cls, m, aw, ah, c, lanes = lanes, laneHeight = laneH, laneGap = 6, leadingWidth = max(76, c.width), contentHeight = max(c.height, trailing))
                }
                WidgetSizeClass.LARGE -> {
                    val queuedW = m.width("${words.queued} ${WidgetText.countText(s?.queuedCount ?: 0)}", 12) + 4
                    val c = countBlock(m, start, count, words.running, aw - queuedW - 10 - MARK_W - 10, ah, 9, inline = true, stack = false)
                    val head = max(c.height, MARK_H)
                    val laneH = max(48, m.line(14) + m.line(12) + 6)
                    val fit = (ah - head - 12 + 6) / (laneH + 6)
                    val lanes = max(0, minOf(fit, (hi - 84) / 54, 8))
                    WidgetPlan(WidgetKind.RUNNING, cls, m, aw, ah, c, lanes = lanes, laneHeight = laneH, laneGap = 6, contentHeight = head + if (lanes > 0) 12 + lanes * (laneH + 6) - 6 else 0)
                }
            }
        }

        private fun capture(cls: WidgetSizeClass, m: TextMetrics, aw: Int, ah: Int, w: Float): WidgetPlan {
            val none = CountBlock(0, false, false, 0, 0, 0)
            val base = WidgetPlan(WidgetKind.CAPTURE, cls, m, aw, ah, none)
            return when (cls) {
                WidgetSizeClass.NARROW_BAR -> base.copy(showMark = false, capsuleWidth = aw, capsuleHeight = ah, capsuleSeam = seam(ah), contentHeight = ah)
                WidgetSizeClass.BAR -> {
                    val ch = min(56, ah)
                    val head = m.line(18) + 2 + m.line(13)
                    val showLabel = head <= ah
                    base.copy(
                        capsuleWidth = min(112, aw / 2), capsuleHeight = ch, capsuleSeam = seam(ch), showMeta = showLabel,
                        contentHeight = maxOf(ch, min(28, ah), if (showLabel) head else min(m.line(18), ah)),
                    )
                }
                WidgetSizeClass.SMALL -> {
                    val head = m.line(18) + 2 + m.line(13)
                    // Two columns: 2:1, the full width; three: 64 tall.
                    val want = if (w >= 250) 64 else aw / 2
                    val ch = max(0, min(want, ah - head - 8))
                    base.copy(capsuleWidth = aw, capsuleHeight = ch, capsuleSeam = seam(ch), contentHeight = head + if (ch > 0) 8 + ch else 0)
                }
                WidgetSizeClass.MEDIUM, WidgetSizeClass.LARGE -> {
                    val head = m.line(22) + 2 + m.line(13)
                    val ch = max(0, min(76, ah - head - 8))
                    base.copy(capsuleWidth = aw, capsuleHeight = ch, capsuleSeam = seam(ch), contentHeight = head + if (ch > 0) 8 + ch else 0)
                }
            }
        }
    }
}
