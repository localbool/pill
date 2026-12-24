package dev.pill.app.widgets

import android.content.Context
import android.content.Intent
import android.net.Uri
import dev.pill.app.BuildConfig
import dev.pill.app.DeepLink

/**
 * The DEBUG-only widget gallery (`pill://debug-widgets-preview?theme=dark|light&state=busy|quiet|full|locked`
 * and `&screen=config` for the settings screen): opened natively, never handed to the page. A release build never has
 * it (`BuildConfig.DEBUG` is a constant false there, and the check is the first thing done).
 */
object WidgetDebug {
    val enabled: Boolean get() = BuildConfig.DEBUG

    /** Whether a link is the gallery's (debug builds only; always false in release). */
    fun isPreviewLink(url: String?): Boolean {
        if (!BuildConfig.DEBUG || url == null) return false
        val lower = DeepLink.asciiLower(url)
        return lower == "pill://debug-widgets-preview" || lower.startsWith("pill://debug-widgets-preview?")
    }

    /** Opens the gallery for a preview link; false (nothing done) for any other link, or in release. */
    fun open(context: Context, url: String?): Boolean {
        if (!isPreviewLink(url)) return false
        val uri = Uri.parse(url)
        val intent = Intent(context, WidgetDebugPreviewActivity::class.java)
            .putExtra(WidgetDebugPreviewActivity.EXTRA_THEME, uri.getQueryParameter("theme") ?: "dark")
            .putExtra(WidgetDebugPreviewActivity.EXTRA_STATE, uri.getQueryParameter("state") ?: "busy")
            .putExtra(WidgetDebugPreviewActivity.EXTRA_SCREEN, uri.getQueryParameter("screen") ?: "widgets")
            // The gallery already up takes the new link (`onNewIntent`) rather than stacking another over it.
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        context.startActivity(intent)
        return true
    }
}
