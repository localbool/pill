package dev.pill.app

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging

/** Push over Firebase Cloud Messaging; what arrives is read by [PillFirebaseMessagingService]. */
internal object FlavorPush : PushBridge {
    /** Without google-services.json there is no Firebase app, and FCM must not be touched. */
    override fun available(context: Context): Boolean = FirebaseApp.getApps(context).isNotEmpty()

    override fun register(done: (token: String?, error: Exception?) -> Unit) {
        val messaging = FirebaseMessaging.getInstance()
        // Off in the manifest so nothing reaches Firebase until the user turns push on.
        messaging.isAutoInitEnabled = true
        messaging.token.addOnCompleteListener { task -> done(if (task.isSuccessful) task.result else null, task.exception) }
    }

    override fun unregister(done: () -> Unit) {
        val messaging = FirebaseMessaging.getInstance()
        messaging.isAutoInitEnabled = false
        messaging.deleteToken().addOnCompleteListener { done() }
    }
}
