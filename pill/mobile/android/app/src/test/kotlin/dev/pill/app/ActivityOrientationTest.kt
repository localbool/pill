package dev.pill.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ActivityOrientationTest {
    @Test
    fun phonesAreUnder600dp() {
        // Pixel 9 (1080x2424 at 2.625), iPhone-sized 390dp at 3x, a small 360dp phone at 2x.
        assertFalse(isTabletDisplay(1080, 2424, 2.625f))
        assertFalse(isTabletDisplay(1170, 2532, 3f))
        assertFalse(isTabletDisplay(720, 1280, 2f))
        // A folded foldable's outer screen.
        assertFalse(isTabletDisplay(1080, 2092, 2.625f))
    }

    @Test
    fun tabletsAreFrom600dp() {
        // Exactly 600dp, a 10" tablet, an unfolded foldable.
        assertTrue(isTabletDisplay(1200, 1920, 2f))
        assertTrue(isTabletDisplay(1600, 2560, 2f))
        assertTrue(isTabletDisplay(2076, 2152, 2.625f))
    }

    @Test
    fun theBoundaryIs600dpOnTheShorterSide() {
        assertFalse(isTabletDisplay(1199, 1920, 2f))
        assertTrue(isTabletDisplay(1200, 1200, 2f))
    }

    @Test
    fun portraitAndLandscapeAgree() {
        val displays = listOf(
            Triple(1080, 2424, 2.625f),
            Triple(1600, 2560, 2f),
            Triple(1200, 1920, 2f),
            Triple(1199, 1920, 2f),
        )
        for ((w, h, d) in displays) {
            assertTrue(isTabletDisplay(w, h, d) == isTabletDisplay(h, w, d))
        }
    }

    @Test
    fun noDensityIsNeverATablet() {
        assertFalse(isTabletDisplay(1600, 2560, 0f))
        assertFalse(isTabletDisplay(1600, 2560, -1f))
        assertFalse(isTabletDisplay(1600, 2560, Float.NaN))
        assertFalse(isTabletDisplay(0, 0, 2f))
    }
}
