package dev.pill.app

import java.security.InvalidKeyException
import java.security.KeyStoreException
import java.security.ProviderException
import java.util.Base64
import javax.crypto.AEADBadTagException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultAndIdentityTest {
    private val goodBlob = VaultReadFailure.join(ByteArray(12) { 1 }, ByteArray(20) { 2 })

    @Test
    fun transientErrorsKeepTheEntry() {
        val transient = listOf(
            KeyStoreException("busy"),
            ProviderException("binder died"),
            InvalidKeyException("key not ready"),
            IllegalStateException("the vault key is not available"),
            RuntimeException("OEM keystore error"),
        )
        for (t in transient) {
            assertFalse(t.toString(), VaultReadFailure.shouldDiscard(t))
            assertEquals(t.toString(), VaultRead.Keep, VaultReadFailure.read(goodBlob) { _, _ -> throw t })
        }
    }

    @Test
    fun corruptionDiscardsTheEntry() {
        assertTrue(VaultReadFailure.shouldDiscard(AEADBadTagException("tag")))
        assertEquals(VaultRead.Discard, VaultReadFailure.read(goodBlob) { _, _ -> throw AEADBadTagException("tag") })
        var opened = false
        assertEquals(VaultRead.Discard, VaultReadFailure.read("not base64!") { _, _ -> opened = true; "x" })
        val short = Base64.getEncoder().encodeToString(ByteArray(27))
        assertEquals(VaultRead.Discard, VaultReadFailure.read(short) { _, _ -> opened = true; "x" })
        assertFalse(opened)
    }

    @Test
    fun readsSplitIvAndCiphertext() {
        val r = VaultReadFailure.read(goodBlob) { iv, ct ->
            assertEquals(12, iv.size)
            assertEquals(20, ct.size)
            assertTrue(iv.all { it == 1.toByte() } && ct.all { it == 2.toByte() })
            "value"
        }
        assertEquals(VaultRead.Value("value"), r)
        // The smallest entry that can hold an IV and a tag.
        assertEquals(VaultRead.Value("ok"), VaultReadFailure.read(Base64.getEncoder().encodeToString(ByteArray(28))) { _, _ -> "ok" })
    }

    @Test
    fun notificationIdentitiesAreDistinctPerButton() {
        val tag = "ask:ask_01M9V5TESTASK00000000000001"
        val approve = NotificationIdentity.uri(tag, "approve", "ask_1")
        val decline = NotificationIdentity.uri(tag, "decline", "ask_1")
        val open = NotificationIdentity.uri(tag, "open", null)
        assertEquals("pill-notification://ask%3Aask_01M9V5TESTASK00000000000001/approve/ask_1", approve)
        assertNotEquals(approve, decline)
        assertNotEquals(approve, open)
        assertNotEquals(approve, NotificationIdentity.uri("ask:other", "approve", "ask_1"))
        assertEquals("pill-notification://%C3%A9%2F%20x/open", NotificationIdentity.uri("é/ x", "open", null))
    }
}
