package dev.pill.app

import android.app.Activity
import android.content.pm.ActivityInfo
import android.os.Build
import android.util.DisplayMetrics

/**
 * Portrait only on a phone; a tablet (or an unfolded foldable) turns with the device, and so does a window in split
 * screen or freeform, where Android ignores an orientation request anyway. Set in code, not with
 * `android:screenOrientation` in the manifest, so it follows the screen the activity is on now: called from `onCreate`
 * and again from `onConfigurationChanged`. Written only when it changes, so asking again never sets off another
 * configuration change.
 */
fun Activity.applyOrientationLock() {
    val wanted = if (isInMultiWindowMode || isOnTabletDisplay()) {
        ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    } else {
        ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
    }
    if (requestedOrientation != wanted) requestedOrientation = wanted
}

/**
 * Whether the display this activity is on is tablet-sized, measured on the largest window it could have (the whole
 * display, folded or unfolded), not on the current window or `smallestScreenWidthDp`, which shrink in split screen.
 */
private fun Activity.isOnTabletDisplay(): Boolean {
    val density = resources.displayMetrics.density
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val bounds = windowManager.maximumWindowMetrics.bounds
        isTabletDisplay(bounds.width(), bounds.height(), density)
    } else {
        @Suppress("DEPRECATION")
        val metrics = DisplayMetrics().also { windowManager.defaultDisplay.getRealMetrics(it) }
        isTabletDisplay(metrics.widthPixels, metrics.heightPixels, density)
    }
}

/** A display is tablet-sized when its shorter side is at least 600dp (Android's sw600dp); false for no density. */
internal fun isTabletDisplay(widthPx: Int, heightPx: Int, density: Float): Boolean =
    density > 0f && minOf(widthPx, heightPx) / density >= 600f
