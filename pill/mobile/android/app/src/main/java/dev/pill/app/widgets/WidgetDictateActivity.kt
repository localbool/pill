package dev.pill.app.widgets

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import dev.pill.app.DeepLink
import dev.pill.app.IntentHandoff
import dev.pill.app.KeystoreVault
import dev.pill.app.MainActivity

/**
 * Quick capture's Dictate (Wave N7b): an invisible, non-exported activity (only the app's own widget can start it) that
 * keeps a Dictate handoff natively (`IntentHandoff` under `share.intent` in the Keystore vault, five minutes, taken
 * once) and opens the app at its `pill://intent/dictate[?project=<id>]` link. The web app starts the mic only for a
 * link that matches a handoff it takes (`getPendingIntent`), and never behind the App lock: a bare link from anywhere
 * else only opens the composer. With no project (or one whose id is not safe) the handoff names no destination: Home's
 * new thread. Signed out (no paired widget snapshot), nothing is kept: the app opens as it is, on its pairing screen.
 */
class WidgetDictateActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Another intent's extras can fail to unparcel: read as nothing, the Assistant's.
        val project = runCatching { intent?.getStringExtra(EXTRA_PROJECT) }.getOrNull()?.takeIf { DeepLink.isSafeId(it) }
        if (!paired()) {
            // Signed out: no handoff is left behind for whoever pairs next.
            runCatching { startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            finish()
            return
        }
        val handoff = IntentHandoff.dictate(project, System.currentTimeMillis())
        // Kept or not, the link still opens the composer; only a kept one may start the mic.
        runCatching { handoff.save(KeystoreVault.get(this)) }
        runCatching {
            startActivity(
                Intent(Intent.ACTION_VIEW, Uri.parse(handoff.link()))
                    .setClass(this, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            )
        }
        finish()
    }

    /** Whether the app is paired, as its last widget snapshot says (`WidgetStore`): false when none, or signed out. */
    private fun paired(): Boolean = runCatching { WidgetStore.read(this)?.paired == true }.getOrDefault(false)

    companion object {
        const val EXTRA_PROJECT = "dev.pill.app.widgets.extra.DICTATE_PROJECT"

        /** The widget's Dictate: to [projectId] when it is a safe id, else the Assistant. */
        fun intent(context: Context, projectId: String?): Intent =
            Intent(context, WidgetDictateActivity::class.java).also { i ->
                if (projectId != null && DeepLink.isSafeId(projectId)) i.putExtra(EXTRA_PROJECT, projectId)
            }
    }
}
