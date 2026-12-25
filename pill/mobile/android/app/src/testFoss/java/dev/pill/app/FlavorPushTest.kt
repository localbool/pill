package dev.pill.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** The foss build has no push service, and nothing of Google's to have one with. */
class FlavorPushTest {
    @Test
    fun carriesNoGoogleServices() {
        for (name in listOf(
            "com.google.firebase.FirebaseApp",
            "com.google.firebase.messaging.FirebaseMessaging",
            "com.google.android.gms.tasks.Task",
            "com.google.android.gms.common.GoogleApiAvailability",
            "dev.pill.app.PillFirebaseMessagingService",
        )) {
            assertThrows(name, ClassNotFoundException::class.java) { Class.forName(name, false, javaClass.classLoader) }
        }
    }

    @Test
    fun answersWithoutAToken() {
        val tokens = mutableListOf<String?>()
        FlavorPush.register { token, _ -> tokens += token }
        assertEquals(listOf<String?>(null), tokens)
        var dropped = 0
        FlavorPush.unregister { dropped++ }
        assertEquals(1, dropped)
    }
}
