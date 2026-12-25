package dev.pill.app

import org.junit.Assert.assertNotNull
import org.junit.Test

/** The play build carries Firebase Cloud Messaging and the service that reads its messages. */
class FlavorPushTest {
    @Test
    fun carriesFirebase() {
        for (name in listOf("com.google.firebase.messaging.FirebaseMessaging", "dev.pill.app.PillFirebaseMessagingService")) {
            assertNotNull(Class.forName(name, false, javaClass.classLoader))
        }
    }
}
