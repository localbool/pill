package dev.pill.app

import dev.pill.app.widgets.CaptureTarget
import dev.pill.app.widgets.WidgetFixtures
import dev.pill.app.widgets.WidgetSnapshot
import dev.pill.app.widgets.WidgetTicker
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The minute tick's stop on stale data, and Quick capture keeping the destination it was placed with. */
class WidgetBehaviorTest {
    private val now = 1_797_791_400_000L
    private val min = 60_000L

    @Test
    fun tickerRunsOnlyWhileFreshRunningAndPlaced() {
        val busy = WidgetFixtures.busy(now)
        assertTrue(WidgetTicker.shouldTick(busy, now, placed = true))
        assertTrue(WidgetTicker.shouldTick(busy, now + 59 * min, placed = true))
        assertFalse(WidgetTicker.shouldTick(busy, now, placed = false))
        assertFalse(WidgetTicker.shouldTick(null, now, placed = true))
        assertFalse(WidgetTicker.shouldTick(WidgetFixtures.quiet(now), now, placed = true))
    }

    @Test
    fun tickerStopsAnHourAfterTheNewestWordFromTheApp() {
        // The app was killed while threads ran: the snapshot still says 7 running.
        val stale = WidgetFixtures.busy(now - 3 * 60 * min)
        assertFalse(WidgetTicker.shouldTick(stale, now, placed = true))
        // An hour and a minute after it was written, and after its newest thread started: no more ticks.
        val s = WidgetFixtures.busy(now).copy(threads = WidgetFixtures.busy(now).threads.map { it.copy(startedAt = now - 10 * min) })
        assertTrue(WidgetTicker.shouldTick(s, now + 60 * min, placed = true))
        assertFalse(WidgetTicker.shouldTick(s, now + 61 * min, placed = true))
        // A newer thread start than the snapshot's own time keeps it fresh.
        val late = s.copy(updatedAt = now - 2 * 60 * min, threads = listOf(s.threads[0].copy(startedAt = now)))
        assertTrue(WidgetTicker.shouldTick(late, now + 30 * min, placed = true))
        // A bad far-future time is no heartbeat.
        assertFalse(WidgetTicker.shouldTick(s.copy(updatedAt = Long.MAX_VALUE, threads = emptyList()), now, placed = true))
    }

    @Test
    fun quickCaptureKeepsTheProjectItResolvesToWhenUnset() {
        val busy = WidgetFixtures.busy(now)
        // Unset (placed without its screen, or Done without a pick): kept as the most recent project now.
        assertEquals("prj_pill", CaptureTarget.settingToPersist(busy, null))
        // An explicit pick, project or Assistant, is never replaced.
        assertNull(CaptureTarget.settingToPersist(busy, "prj_site"))
        assertNull(CaptureTarget.settingToPersist(busy, CaptureTarget.ASSISTANT_SETTING))
        // No project yet: stays unset (not the Assistant), so the first project there is becomes it.
        assertNull(CaptureTarget.settingToPersist(WidgetSnapshot(), null))
        assertNull(CaptureTarget.settingToPersist(null, null))
        // Once kept, the widget stays there as the member works elsewhere.
        val kept = CaptureTarget.settingToPersist(busy, null)
        val elsewhere = busy.copy(defaultProjectId = "prj_site")
        assertEquals("prj_pill", CaptureTarget.resolve(elsewhere, kept).projectId)
        assertEquals("prj_site", CaptureTarget.resolve(elsewhere, null).projectId)
    }

    @Test
    fun notPairedIsShownEmpty() {
        // Signed out (or written mid sign-out): whatever the file holds, a widget draws nothing of it.
        val stale = WidgetSnapshot.decode(
            """{"v":1,"paired":false,"inbox":{"waitingCount":3,"asks":[{"id":"a","title":"Secret ask","raisedAt":5,"blocking":true}]},""" +
                """"running":{"runningCount":2,"threads":[{"id":"t","title":"Old thread","startedAt":5,"isDiscussion":false}]},""" +
                """"capture":{"defaultProjectId":"p","projects":[{"id":"p","name":"Old project"}]}}""",
        )!!
        assertFalse(stale.paired)
        assertEquals(3, stale.waitingCount)
        val shown = stale.shown()
        assertEquals(WidgetSnapshot(), shown)
        assertTrue(shown.asks.isEmpty() && shown.threads.isEmpty() && shown.projects.isEmpty())
        assertNull(CaptureTarget.resolve(shown, "p").projectId)
        assertFalse(WidgetTicker.shouldTick(shown, now, placed = true))
        // Paired: shown as it is.
        val paired = stale.copy(paired = true)
        assertEquals(paired, paired.shown())
    }
}
