package dev.pill.app

import dev.pill.app.widgets.CaptureTarget
import dev.pill.app.widgets.TextMetrics
import dev.pill.app.widgets.WidgetFixtures
import dev.pill.app.widgets.WidgetKind
import dev.pill.app.widgets.WidgetPlan
import dev.pill.app.widgets.WidgetSizeClass
import dev.pill.app.widgets.WidgetSnapshot
import dev.pill.app.widgets.WidgetState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Every widget × state × span (3 × 3 × 9 = 81 at the mock's bounds), and again at the size classes' edges, at font scale
 * 1.0 and 1.3: nothing clipped. Heights are the real line metric (a Roboto TextView with font padding, 1.35 em at the
 * font scale), recomputed here independently of the plan, with nothing clamped.
 */
class WidgetLayoutTest {
    private val now = 1_797_791_400_000L
    private val scales = listOf(1.0f, 1.3f)
    private val mockWidths = listOf(174, 269, 364)
    private val mockHeights = listOf(102, 220, 338)
    private val edgeWidths = listOf(174, 249, 250, 269, 299, 300, 364)
    private val edgeHeights = listOf(102, 139, 140, 146, 220, 299, 300, 338)

    private fun snapshots(): List<Pair<String, WidgetSnapshot>> =
        WidgetState.entries.map { it.name to WidgetFixtures.of(it, now) } + ("LOCKED" to WidgetFixtures.locked(now))

    private fun expectedClass(w: Int, h: Int): WidgetSizeClass = when {
        h < 140 && w < 250 -> WidgetSizeClass.NARROW_BAR
        h < 140 -> WidgetSizeClass.BAR
        h >= 300 && w >= 250 -> WidgetSizeClass.LARGE
        w >= 300 -> WidgetSizeClass.MEDIUM
        else -> WidgetSizeClass.SMALL
    }

    /** The real line height, from first principles (not the plan's own helper). */
    private fun line(sp: Int, scale: Float) = Math.ceil(sp * 1.35 * maxOf(1f, scale)).toInt()

    private fun check(kind: WidgetKind, name: String, s: WidgetSnapshot, w: Int, h: Int, scale: Float) {
        val p = WidgetPlan.plan(kind, w.toFloat(), h.toFloat(), s, scale)
        val at = "$kind $name ${w}x$h @$scale"
        assertEquals(at, expectedClass(w, h), p.sizeClass)
        assertEquals(at, w - 32, p.availWidth)
        assertEquals(at, h - 32, p.availHeight)
        assertTrue("$at: content ${p.contentHeight} > ${p.availHeight}", p.contentHeight <= p.availHeight)
        assertTrue(at, p.lanes >= 0 && p.rows >= 0 && p.titleLines >= 0)
        if (kind != WidgetKind.CAPTURE) {
            val c = p.count
            assertTrue("$at: count ${c.size}", c.size >= 16)
            // The count block's own height is real lines: never below what its parts need.
            val need = line(c.size, scale) + if (c.word && !c.inline) c.gap + line(13, scale) else 0
            assertTrue("$at: count block ${c.height} < $need", c.height >= need)
            assertTrue("$at: count block ${c.height} > ${p.availHeight}", c.height <= p.availHeight)
            assertTrue("$at: count block ${c.width} wide > ${p.availWidth}", c.width <= p.availWidth)
            // In the bars the word is never what gives: the count steps down, tightens or moves beside it first.
            if (p.sizeClass == WidgetSizeClass.NARROW_BAR || p.sizeClass == WidgetSizeClass.BAR) assertTrue("$at: word dropped", c.word)
        }
        if (p.lanes > 0) {
            assertTrue(at, p.laneHeight >= line(13, scale))
            assertTrue(at, p.lanes * p.laneHeight + (p.lanes - 1) * p.laneGap <= p.availHeight)
        }
        if (p.rows > 0 && p.rowHeight > 0) assertTrue(at, p.rowHeight >= line(12, scale) + 2 + line(14, scale))
        if (p.capsuleHeight > 0) {
            assertTrue(at, p.capsuleWidth <= p.availWidth && p.capsuleHeight <= p.availHeight)
            assertEquals(at, Math.round(p.capsuleHeight * 0.07f * 2f) / 2f, p.capsuleSeam, 0f)
        }
    }

    @Test
    fun all81MockCombinationsFitAtBothFontScales() {
        var n = 0
        for (scale in scales) {
            for (kind in WidgetKind.entries) for (state in WidgetState.entries) for (w in mockWidths) for (h in mockHeights) {
                check(kind, state.name, WidgetFixtures.of(state, now), w, h, scale)
                if (scale == 1.0f) n++
            }
        }
        assertEquals(81, n)
    }

    @Test
    fun classEdgesFitAtBothFontScalesLockedToo() {
        for (scale in scales) for (kind in WidgetKind.entries) for ((name, s) in snapshots()) for (w in edgeWidths) for (h in edgeHeights) {
            check(kind, name, s, w, h, scale)
        }
    }

    @Test
    fun mediumInboxAt140To146FitsItsLeadingColumn() {
        for (scale in scales) for (h in 140..146) for (state in WidgetState.entries) {
            val p = WidgetPlan.plan(WidgetKind.INBOX, 364f, h.toFloat(), WidgetFixtures.of(state, now), scale)
            assertEquals(WidgetSizeClass.MEDIUM, p.sizeClass)
            val leading = p.count.height + if (p.showToken) 8 + line(12, scale) else 0
            assertTrue("h=$h @$scale $state: leading $leading > ${p.availHeight}", leading <= p.availHeight)
        }
    }

    @Test
    fun textMetricsAreTheRealLine() {
        assertEquals(54, TextMetrics(1f).line(40))
        assertEquals(18, TextMetrics(1f).line(13))
        assertEquals(71, TextMetrics(1.3f).line(40))
        // A smaller font scale never plans less room than 1.0.
        assertEquals(TextMetrics(1f).line(14), TextMetrics(0.85f).line(14))
    }

    @Test
    fun runningNarrowBarShowsTheCountAlone() {
        for (state in WidgetState.entries) {
            val p = WidgetPlan.plan(WidgetKind.RUNNING, 174f, 102f, WidgetFixtures.of(state, now))
            assertEquals(WidgetSizeClass.NARROW_BAR, p.sizeClass)
            assertEquals(0, p.lanes)
        }
    }

    @Test
    fun runningBarShowsTwoThreadLanes() {
        val p = WidgetPlan.plan(WidgetKind.RUNNING, 364f, 102f, WidgetFixtures.busy(now))
        assertEquals(2, p.lanes)
        assertEquals(28, p.laneHeight)
    }

    @Test
    fun runningLanesFollowTheFitFormulas() {
        // Small (h - 78) / 32, Medium (h - 60) / 38, Large (h - 84) / 54, never past what fits: a Small's 44 sp count is a
        // 60 dp line, so it holds 3 lanes at 220 (as iOS), not the formula's 4.
        assertEquals(3, WidgetPlan.plan(WidgetKind.RUNNING, 174f, 220f, WidgetFixtures.busy(now)).lanes)
        assertEquals((220 - 60) / 38, WidgetPlan.plan(WidgetKind.RUNNING, 364f, 220f, WidgetFixtures.busy(now)).lanes)
        val large = WidgetPlan.plan(WidgetKind.RUNNING, 364f, 338f, WidgetFixtures.busy(now))
        assertEquals((338 - 84) / 54, large.lanes)
        // Quiet keeps the same lanes, empty.
        assertEquals(large.lanes, WidgetPlan.plan(WidgetKind.RUNNING, 364f, 338f, WidgetFixtures.quiet(now)).lanes)
    }

    @Test
    fun quietInboxShowsTheFullBuddyAndNoCornerMark() {
        for ((w, h, buddy) in listOf(Triple(174, 102, 62), Triple(364, 102, 62), Triple(174, 220, 68), Triple(364, 220, 98), Triple(364, 338, 150))) {
            val p = WidgetPlan.plan(WidgetKind.INBOX, w.toFloat(), h.toFloat(), WidgetFixtures.quiet(now))
            assertFalse("${w}x$h", p.showMark)
            assertTrue("${w}x$h", p.buddyHeight in 1..buddy)
        }
    }

    @Test
    fun threeDigitSmallDropsTheCornerMark() {
        val full = WidgetPlan.plan(WidgetKind.INBOX, 174f, 220f, WidgetFixtures.full(now))
        assertFalse(full.showMark)
        val busy = WidgetPlan.plan(WidgetKind.INBOX, 174f, 220f, WidgetFixtures.busy(now))
        assertTrue(busy.showMark)
        assertEquals(44, busy.countSize)
    }

    @Test
    fun inboxRules() {
        // Small at 200 dp and up: the Blocking chip; at 300 and up the next Asks as rows.
        val small = WidgetPlan.plan(WidgetKind.INBOX, 174f, 220f, WidgetFixtures.busy(now))
        assertTrue(small.showChip)
        assertTrue(small.titleLines >= 2)
        assertTrue(WidgetPlan.plan(WidgetKind.INBOX, 174f, 338f, WidgetFixtures.busy(now)).rows >= 1)
        // Medium at 200 dp and up: the next Ask under a hairline.
        assertEquals(1, WidgetPlan.plan(WidgetKind.INBOX, 364f, 220f, WidgetFixtures.busy(now)).rows)
        // Large: whole rows only.
        assertTrue(WidgetPlan.plan(WidgetKind.INBOX, 364f, 338f, WidgetFixtures.full(now)).rows in 2..5)
        // A bar's title takes two lines at 1.0, one at 1.3.
        assertEquals(2, WidgetPlan.plan(WidgetKind.INBOX, 364f, 102f, WidgetFixtures.busy(now)).titleLines)
        assertEquals(1, WidgetPlan.plan(WidgetKind.INBOX, 364f, 102f, WidgetFixtures.busy(now), 1.3f).titleLines)
    }

    @Test
    fun captureCapsulesAndTheirSeam() {
        val q = WidgetFixtures.busy(now)
        val small = WidgetPlan.plan(WidgetKind.CAPTURE, 174f, 220f, q)
        assertEquals(142, small.capsuleWidth)
        assertEquals(71, small.capsuleHeight)
        assertEquals(64, WidgetPlan.plan(WidgetKind.CAPTURE, 269f, 220f, q).capsuleHeight)
        assertEquals(4.5f, WidgetPlan.plan(WidgetKind.CAPTURE, 269f, 220f, q).capsuleSeam, 0f)
        val medium = WidgetPlan.plan(WidgetKind.CAPTURE, 364f, 220f, q)
        assertEquals(76, medium.capsuleHeight)
        assertEquals(5.5f, medium.capsuleSeam, 0f)
        val bar = WidgetPlan.plan(WidgetKind.CAPTURE, 364f, 102f, q)
        assertEquals(112, bar.capsuleWidth)
        assertEquals(56, bar.capsuleHeight)
        assertEquals(4f, bar.capsuleSeam, 0f)
        val alone = WidgetPlan.plan(WidgetKind.CAPTURE, 174f, 102f, q)
        assertFalse(alone.showMark)
        assertEquals(alone.availHeight, alone.capsuleHeight)
        assertEquals(5f, alone.capsuleSeam, 0f)
        assertEquals(4.5f, WidgetPlan.seam(63), 0f)
    }

    @Test
    fun lockedCaptureReadsPill() {
        val locked = WidgetFixtures.locked(now)
        assertEquals("Pill", CaptureTarget.resolve(locked, null).name)
        assertEquals("New discussion", CaptureTarget.resolve(locked, null).label)
        assertEquals("Pill", CaptureTarget.resolve(locked, CaptureTarget.ASSISTANT_SETTING).name)
        assertEquals("New thread", CaptureTarget.resolve(locked, CaptureTarget.ASSISTANT_SETTING).label)
    }
}
