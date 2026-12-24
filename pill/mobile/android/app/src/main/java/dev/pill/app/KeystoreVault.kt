package dev.pill.app

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Small secrets, sealed with an AES-256-GCM key that never leaves the Android Keystore, stored in app-private
 * SharedPreferences (`pill_vault`) as base64 of iv || ciphertext. The key needs no user authentication, so the
 * FCM service and the lock-screen receiver can read and write it while the device is locked. Backups exclude it.
 *
 * Native-only keys: `push.sk`, `push.hub_id`, `push.device_id`, `push.token`, `qa.queue`, `qa.replies`,
 * `share.pending`, `share.targets`, `share.recents`, `share.intent`.
 */
class KeystoreVault private constructor(context: Context) {
    private val prefs: SharedPreferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    @Synchronized
    fun get(key: String): String? {
        requireKey(key)
        val stored = prefs.getString(key, null) ?: return null
        return when (val r = VaultReadFailure.read(stored) { iv, ct -> open(key, iv, ct) }) {
            is VaultRead.Value -> r.value
            VaultRead.Keep -> null
            VaultRead.Discard -> {
                // Definitively unreadable (say, sealed under a Keystore key that was wiped): drop it.
                prefs.edit().remove(key).commit()
                null
            }
        }
    }

    private fun open(key: String, iv: ByteArray, ct: ByteArray): String {
        // An existing key only: generating one here would turn a transient Keystore failure into data loss.
        val secret = existingKey() ?: throw IllegalStateException("the vault key is not available")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(TAG_BYTES * 8, iv))
        cipher.updateAAD(aad(key))
        return String(cipher.doFinal(ct), Charsets.UTF_8)
    }

    @Synchronized
    fun set(key: String, value: String) {
        requireKey(key)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        // The Keystore picks the IV (randomized encryption is required by default).
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        cipher.updateAAD(aad(key))
        val ct = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val iv = cipher.iv
        check(iv.size == IV) { "unexpected IV size" }
        prefs.edit().putString(key, VaultReadFailure.join(iv, ct)).commit()
    }

    @Synchronized
    fun delete(key: String) {
        requireKey(key)
        prefs.edit().remove(key).commit()
    }

    private fun requireKey(key: String) {
        require(isValidKey(key)) { "a vault key matches ^[a-z0-9._-]{1,64}$" }
    }

    /** Binds each value to its name, so one entry's ciphertext cannot be moved under another name. */
    private fun aad(key: String): ByteArray = "pill.vault.v1\u0000$key".toByteArray(Charsets.UTF_8)

    private fun existingKey(): SecretKey? {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        return ks.getKey(ALIAS, null) as? SecretKey
    }

    private fun secretKey(): SecretKey {
        existingKey()?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    companion object {
        const val PREFS = "pill_vault"
        private const val ALIAS = "pill.vault"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV = VaultReadFailure.IV
        private const val TAG_BYTES = VaultReadFailure.TAG
        private val KEY = Regex("[a-z0-9._-]{1,64}")

        const val PUSH_SK = "push.sk"
        const val PUSH_HUB_ID = "push.hub_id"
        const val PUSH_DEVICE_ID = "push.device_id"
        const val PUSH_TOKEN = "push.token"
        const val QA_QUEUE = "qa.queue"
        /** Replies typed on the lock screen, until the hub has them ([QuickReplyQueue]). */
        const val QR_QUEUE = "qa.replies"
        const val SHARE_PENDING = "share.pending"
        /** The destinations "Share to Pill" offers, as the app last synced them (`syncShareTargets`). */
        const val SHARE_TARGETS = "share.targets"
        /** Up to 8 project ids shared to on this phone, newest first (`SharePayloadStore.parseRecents`). Native only. */
        const val SHARE_RECENTS = "share.recents"
        /**
         * A widget's Dictate waiting for the web app ([IntentHandoff]): five minutes, taken once (`getPendingIntent`),
         * forgotten on sign-out. Native only (`share.`): the web can neither read nor forge one.
         */
        const val SHARE_INTENT = "share.intent"

        /** Prefixes only native code may read or write. */
        private val NATIVE_PREFIXES = listOf("push.", "qa.", "share.")

        fun isValidKey(key: String): Boolean = KEY.matches(key)

        fun isNativeOnly(key: String): Boolean = NATIVE_PREFIXES.any { key.startsWith(it) }

        @Volatile private var instance: KeystoreVault? = null

        fun get(context: Context): KeystoreVault =
            instance ?: synchronized(this) {
                instance ?: KeystoreVault(context.applicationContext).also { instance = it }
            }
    }
}
