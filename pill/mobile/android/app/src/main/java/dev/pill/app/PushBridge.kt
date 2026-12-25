package dev.pill.app

import android.content.Context

/**
 * The push service a build carries, as [PillNativePlugin] uses it. Each flavor has its own `FlavorPush`: Firebase Cloud
 * Messaging in `src/play`, none in `src/foss` (F-Droid and stores without Google services), so no Firebase or Google Play
 * services class is compiled into a foss build.
 */
internal interface PushBridge {
    /** Whether this build can register for push at all. The others are called only when it can. */
    fun available(context: Context): Boolean

    /** Turns push on and gets the device's token: `done` has the token, or null and why. May throw instead. */
    fun register(done: (token: String?, error: Exception?) -> Unit)

    /** Turns push off and drops the device's token; `done` runs whether or not the token could be dropped. May throw instead. */
    fun unregister(done: () -> Unit)
}
