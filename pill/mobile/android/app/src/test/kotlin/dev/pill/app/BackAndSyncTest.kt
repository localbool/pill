package dev.pill.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Mobile M7A: Android's system Back taken by the page, and the periodic background wake's schedule. */
class BackAndSyncTest {
    @Test
    fun onlyTruePageAnswerTakesBack() {
        assertTrue(pageTookBack("true"))
        // Nowhere to go back to, no page loaded yet, a page that threw: Android's own Back.
        assertFalse(pageTookBack("false"))
        assertFalse(pageTookBack("null"))
        assertFalse(pageTookBack(null))
        assertFalse(pageTookBack("\"true\""))
    }

    @Test
    fun pageBackCallsTheNamedHookAndNeverThrows() {
        assertTrue(PAGE_BACK_JS.contains("window.pillNativeBack()===true"))
        assertTrue(PAGE_BACK_JS.contains("typeof window.pillNativeBack==='function'"))
        assertTrue(PAGE_BACK_JS.contains("catch(e){return false}"))
    }

    @Test
    fun periodicWakeIsAsOftenAsWorkManagerAllows() {
        assertEquals("dev.pill.app.sync", BackgroundSync.WORK_NAME)
        assertEquals(15L, BackgroundSync.EVERY_MINUTES)
        assertTrue(BackgroundSync.STAY_MS in 1_000L..30_000L)
    }
}
