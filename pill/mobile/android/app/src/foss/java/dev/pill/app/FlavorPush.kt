package dev.pill.app

import android.content.Context

/** No push service: this build learns of anything new only while Pill runs. */
internal object FlavorPush : PushBridge {
    override fun available(context: Context): Boolean = false

    override fun register(done: (token: String?, error: Exception?) -> Unit) = done(null, null)

    override fun unregister(done: () -> Unit) = done()
}
