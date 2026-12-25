package dev.pill.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** When a sign-in's Custom Tab counts as closed by the person, from what the activity under it sees. */
class SignInTabTest {
    private val pending = mutableListOf<Pair<Runnable, Long>>()
    private var closed = 0

    private fun latch(inTab: Boolean = true, inFront: Boolean = true) = SignInTabLatch(
        inTab,
        inFront,
        post = { r, ms -> pending += r to ms },
        unpost = { r -> pending.removeAll { it.first === r } },
        closed = { closed++ },
    )

    private fun letTimePass() {
        val now = pending.toList()
        pending.clear()
        now.forEach { it.first.run() }
    }

    @Test
    fun backInFrontTheTabWasClosed() {
        val latch = latch()
        latch.paused()
        letTimePass()
        assertEquals("behind the tab", 0, closed)
        latch.resumed()
        assertEquals("a return may still be being read", 0, closed)
        assertEquals(listOf(SIGN_IN_CLOSED_MS), pending.map { it.second })
        letTimePass()
        assertEquals(1, closed)
        latch.paused()
        latch.resumed()
        letTimePass()
        assertEquals("once", 1, closed)
    }

    /** The activity resumes for something else before the tab ever showed. */
    @Test
    fun notBeforeTheTabHasShown() {
        val latch = latch()
        latch.resumed()
        letTimePass()
        assertEquals(0, closed)
    }

    /** Pill was already away as the page was opened: Android may never show it, and nothing pauses. */
    @Test
    fun openedWhileAwayAndNeverSeen() {
        val latch = latch(inFront = false)
        letTimePass()
        assertEquals(0, closed)
        latch.resumed()
        letTimePass()
        assertEquals(1, closed)
    }

    @Test
    fun aMinimizedTabIsStillThere() {
        // Told before the activity is in front, or just after.
        for (before in listOf(true, false)) {
            val latch = latch()
            latch.paused()
            if (before) latch.minimized()
            latch.resumed()
            if (!before) latch.minimized()
            letTimePass()
            assertEquals(0, closed)
            // Another app and back, still minimized.
            latch.paused()
            latch.resumed()
            letTimePass()
            assertEquals(0, closed)
            // Its full size again, over Pill.
            latch.unminimized()
            latch.paused()
            letTimePass()
            assertEquals(0, closed)
            latch.resumed()
            letTimePass()
            assertEquals("then closed", 1, closed)
            closed = 0
        }
    }

    @Test
    fun aReturnReadInTimeIsNotAClose() {
        val latch = latch()
        latch.paused()
        latch.resumed()
        latch.over()
        assertTrue(pending.isEmpty())
        latch.unminimized()
        latch.resumed()
        letTimePass()
        assertEquals(0, closed)
    }

    @Test
    fun leavingAgainInTimeIsNotAClose() {
        val latch = latch()
        latch.paused()
        latch.resumed()
        latch.paused()
        letTimePass()
        assertEquals(0, closed)
    }

    /** Timed out, cancelled or failed: Pill comes back over its own tab, never over another app. */
    @Test
    fun onlyOverItsOwnTabUnlessCaught() {
        val latch = latch()
        latch.paused()
        assertFalse("not said to show yet", latch.comesForward(caught = false))
        latch.shown()
        assertTrue(latch.comesForward(caught = false))
        latch.hidden()
        assertFalse("the person is in another app", latch.comesForward(caught = false))
        assertTrue("a return caught is where they are", latch.comesForward(caught = true))
        latch.shown()
        assertTrue("back in the tab", latch.comesForward(caught = false))
        latch.over()
        assertTrue("asked as it ends", latch.comesForward(caught = false))
    }

    /** Its small window floats over whatever app is in front. */
    @Test
    fun aMinimizedTabIsNotTheOneInFront() {
        val latch = latch()
        latch.paused()
        latch.shown()
        latch.minimized()
        latch.resumed()
        assertFalse("Pill is in front already", latch.comesForward(caught = false))
        latch.paused()
        assertFalse("another app is", latch.comesForward(caught = false))
        // Whether or not the browser also says it is shown again.
        latch.hidden()
        latch.unminimized()
        assertTrue(latch.comesForward(caught = false))
    }

    @Test
    fun inFrontOrInABrowserOfItsOwnThereIsNothingToComeOver() {
        val front = latch()
        front.shown()
        assertFalse(front.comesForward(caught = false) || front.comesForward(caught = true))
        val apart = latch(inTab = false)
        apart.paused()
        apart.shown()
        assertFalse(apart.comesForward(caught = false) || apart.comesForward(caught = true))
    }

    @Test
    fun aBrowserOfItsOwnSaysNothing() {
        val latch = latch(inTab = false)
        latch.paused()
        latch.resumed()
        letTimePass()
        assertEquals(0, closed)
    }
}
