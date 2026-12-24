package dev.pill.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * The share sheet calls this when the user picks a target, which is how `shareOut` knows something was shared:
 * Android's chooser returns "cancelled" either way.
 */
class ShareChosenReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        chosen = true
    }

    companion object {
        @Volatile
        var chosen = false
    }
}
