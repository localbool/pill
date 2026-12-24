package dev.pill.app

import java.util.Base64
import javax.crypto.AEADBadTagException

/** A stored vault entry that can never open: not base64, or too short to hold an IV and a tag. */
class CorruptVaultEntry(message: String) : Exception(message)

/** What reading one vault entry came to. */
sealed class VaultRead {
    data class Value(val value: String) : VaultRead()

    /** Could not be read this time (a Keystore hiccup, a missing key): keep the entry, report nothing. */
    object Keep : VaultRead()

    /** Can never be read: delete it. */
    object Discard : VaultRead()
}

/**
 * When a vault read failure means the entry is gone for good. Only definitive corruption deletes it: a failed GCM
 * tag, bad base64 or a malformed blob. Anything else (KeyStoreException, ProviderException, binder or OEM errors,
 * InvalidKeyException, a missing key alias) may pass, so the entry is kept: wiping the push key or the quick-answer
 * queue on a transient error would lose them for nothing. Pure JVM, so the rule is unit-tested.
 */
object VaultReadFailure {
    const val IV = 12
    const val TAG = 16

    fun shouldDiscard(t: Throwable): Boolean = t is AEADBadTagException || t is CorruptVaultEntry

    /** `base64(iv || ciphertext)` as stored. */
    fun join(iv: ByteArray, ct: ByteArray): String = Base64.getEncoder().encodeToString(iv + ct)

    /** Splits a stored entry into IV and ciphertext (tag included); [CorruptVaultEntry] when it cannot be one. */
    fun split(stored: String): Pair<ByteArray, ByteArray> {
        val blob = try {
            Base64.getDecoder().decode(stored)
        } catch (_: IllegalArgumentException) {
            throw CorruptVaultEntry("not base64")
        }
        if (blob.size < IV + TAG) throw CorruptVaultEntry("shorter than an IV and a tag")
        return blob.copyOfRange(0, IV) to blob.copyOfRange(IV, blob.size)
    }

    /** Reads [stored] with [open] (iv, ciphertext -> plaintext) and classifies any failure. */
    fun read(stored: String, open: (ByteArray, ByteArray) -> String): VaultRead = try {
        val (iv, ct) = split(stored)
        VaultRead.Value(open(iv, ct))
    } catch (e: Exception) {
        if (shouldDiscard(e)) VaultRead.Discard else VaultRead.Keep
    }
}
