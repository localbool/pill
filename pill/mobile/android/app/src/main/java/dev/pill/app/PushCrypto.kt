package dev.pill.app

import com.google.crypto.tink.subtle.X25519
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.security.GeneralSecurityException
import java.security.InvalidKeyException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Why an envelope was refused: `encoding`, `length`, `version`, `context`, `key`, `zero_shared`, `aead` or `utf8`
 * (the same reasons as `PushCryptoError` in `platform/pushCrypto.ts`).
 */
class PushCryptoException(val reason: String, message: String) : Exception(message)

/**
 * `pill.push.v1`, as the device opens it. A port of `platform/pushCrypto.ts`, checked byte for byte against
 * `mobile/test-vectors/push-e2e-vectors.json`. Pure JVM (Tink's X25519 and javax.crypto), so it runs in JVM tests.
 *
 *   envelope = 0x01 || eph_pk (32) || nonce (12) || AES-256-GCM(key, nonce, aad = info, utf8(json))
 *   shared   = X25519(device_sk, eph_pk)            all-zero refused
 *   salt     = SHA-256(eph_pk || device_pk)
 *   info     = "pill.push.v1\0" || hub_id || "\0" || device_id
 *   key      = HKDF-SHA256(shared, salt, info, 32)
 *   key id   = hex(SHA-256("pill.push.keyid.v1\0" || device_pk)[0..8])
 */
object PushCrypto {
    const val VERSION = 0x01
    /** The largest envelope a device opens, decoded. */
    const val MAX_ENVELOPE = 3072
    /** The largest envelope a hub seals (headroom under the 3072 a device opens). */
    const val MAX_SEALED_ENVELOPE = 2800
    private const val KEY = 32
    private const val NONCE = 12
    private const val TAG = 16
    private const val HEADER = 1 + KEY + NONCE
    /** The smallest envelope: the header and a tag around an empty body. */
    const val MIN_ENVELOPE = HEADER + TAG

    private val B64U = Regex("[A-Za-z0-9_-]*")
    /** A hub or device id: 1-128 printable ASCII characters, no space or NUL. */
    private val CONTEXT_ID = Regex("[\\x21-\\x7e]{1,128}")
    private val encoder = Base64.getUrlEncoder().withoutPadding()
    private val random = SecureRandom()

    /** Bytes as unpadded base64url. */
    fun toBase64Url(bytes: ByteArray): String = encoder.encodeToString(bytes)

    /** Unpadded base64url as bytes; `encoding` on padding, other characters, a 1-mod-4 length or stray tail bits. */
    fun fromBase64Url(text: String): ByteArray {
        if (!B64U.matches(text) || text.length % 4 == 1) throw PushCryptoException("encoding", "not unpadded base64url")
        val out = try {
            Base64.getUrlDecoder().decode(text)
        } catch (_: IllegalArgumentException) {
            throw PushCryptoException("encoding", "not unpadded base64url")
        }
        // java.util.Base64 ignores non-zero leftover bits; re-encoding catches them.
        if (toBase64Url(out) != text) throw PushCryptoException("encoding", "base64url with stray bits")
        return out
    }

    fun toHex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }

    /** `"pill.push.v1\0" || hub_id || "\0" || device_id`: the HKDF info and the AEAD's associated data. */
    internal fun pushInfo(hubId: String, deviceId: String): ByteArray {
        if (!CONTEXT_ID.matches(hubId) || !CONTEXT_ID.matches(deviceId)) {
            throw PushCryptoException("context", "a hub or device id that is not printable ASCII")
        }
        return "pill.push.v1\u0000$hubId\u0000$deviceId".toByteArray(Charsets.US_ASCII)
    }

    fun isContextId(s: String): Boolean = CONTEXT_ID.matches(s)

    /** The push key's id: the first 8 bytes of `SHA-256("pill.push.keyid.v1\0" || device_pk)`, as 16 lowercase hex. */
    fun pushKeyId(devicePk: ByteArray): String {
        if (devicePk.size != KEY) throw PushCryptoException("key", "a push key is 32 bytes")
        return toHex(sha256("pill.push.keyid.v1\u0000".toByteArray(Charsets.US_ASCII) + devicePk).copyOf(8))
    }

    fun pushKeyId(devicePk: String): String = pushKeyId(fromBase64Url(devicePk))

    /** The X25519 public key of a raw private key. */
    fun publicKeyOf(sk: ByteArray): ByteArray {
        if (sk.size != KEY) throw PushCryptoException("key", "a push key is 32 bytes")
        return try {
            X25519.publicFromPrivate(sk)
        } catch (_: InvalidKeyException) {
            throw PushCryptoException("key", "the key is malformed")
        }
    }

    /** The same, both unpadded base64url. */
    fun publicKeyOf(sk: String): String = toBase64Url(publicKeyOf(fromBase64Url(sk)))

    /** A fresh raw X25519 private key (32 bytes, clamped by X25519 itself when used). */
    fun generatePrivateKey(): ByteArray = X25519.generatePrivateKey()

    /**
     * X25519 with the all-zero result refused. Tink refuses low-order points itself (its banned list): the same
     * refusal. Bit 255 of the peer key is cleared first, as RFC 7748 says (Tink does too); the salt still hashes the
     * key exactly as it came on the wire.
     */
    internal fun sharedSecret(sk: ByteArray, peerPk: ByteArray): ByteArray {
        if (peerPk.size != KEY) throw PushCryptoException("key", "a push key is 32 bytes")
        if (sk.size != KEY) throw PushCryptoException("key", "a push key is 32 bytes")
        val masked = peerPk.copyOf().also { it[KEY - 1] = (it[KEY - 1].toInt() and 0x7f).toByte() }
        val shared = try {
            X25519.computeSharedSecret(sk, masked)
        } catch (_: InvalidKeyException) {
            throw PushCryptoException("zero_shared", "the key agreement gave no secret")
        }
        if (shared.all { it == 0.toByte() }) throw PushCryptoException("zero_shared", "the key agreement gave no secret")
        return shared
    }

    /** HKDF-SHA256 (RFC 5869) for one 32-byte block: extract, then expand. */
    internal fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray): ByteArray {
        val prk = hmac(salt, ikm)
        return hmac(prk, info + byteArrayOf(0x01)).copyOf(32)
    }

    internal fun aeadKey(shared: ByteArray, ephPk: ByteArray, devicePk: ByteArray, info: ByteArray): ByteArray =
        hkdf(shared, sha256(ephPk + devicePk), info)

    /** Seals a notification to a device (what the hub does; here as the reference and for tests). */
    fun seal(
        devicePk: String,
        hubId: String,
        deviceId: String,
        plaintext: String,
        ephSk: String? = null,
        nonce: String? = null,
    ): String {
        val pk = fromBase64Url(devicePk)
        if (pk.size != KEY) throw PushCryptoException("key", "a push key is 32 bytes")
        val info = pushInfo(hubId, deviceId)
        val ephRaw = ephSk?.let { fromBase64Url(it) } ?: generatePrivateKey()
        val n = nonce?.let { fromBase64Url(it) } ?: ByteArray(NONCE).also { random.nextBytes(it) }
        if (n.size != NONCE) throw PushCryptoException("length", "a nonce is 12 bytes")
        val ephPk = publicKeyOf(ephRaw)
        val shared = sharedSecret(ephRaw, pk)
        val key = aeadKey(shared, ephPk, pk, info)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG * 8, n))
        cipher.updateAAD(info)
        val body = cipher.doFinal(utf8Encode(plaintext))
        val envelope = byteArrayOf(VERSION.toByte()) + ephPk + n + body
        if (envelope.size > MAX_SEALED_ENVELOPE) {
            throw PushCryptoException("length", "a sealed envelope is at most $MAX_SEALED_ENVELOPE bytes")
        }
        return toBase64Url(envelope)
    }

    /** Opens an envelope (`ct`) to its plaintext JSON text; throws [PushCryptoException] on anything but an intact, own one. */
    fun open(deviceSk: String, hubId: String, deviceId: String, ct: String): String {
        val envelope = fromBase64Url(ct)
        if (envelope.size < MIN_ENVELOPE || envelope.size > MAX_ENVELOPE) {
            throw PushCryptoException("length", "an envelope of the wrong size")
        }
        if (envelope[0].toInt() != VERSION) throw PushCryptoException("version", "envelope version ${envelope[0].toInt() and 0xff}")
        val info = pushInfo(hubId, deviceId)
        val ephPk = envelope.copyOfRange(1, 1 + KEY)
        val nonce = envelope.copyOfRange(1 + KEY, HEADER)
        val body = envelope.copyOfRange(HEADER, envelope.size)
        val sk = fromBase64Url(deviceSk)
        val devicePk = publicKeyOf(sk)
        val shared = sharedSecret(sk, ephPk)
        val key = aeadKey(shared, ephPk, devicePk, info)
        val plain = try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG * 8, nonce))
            cipher.updateAAD(info)
            cipher.doFinal(body)
        } catch (_: GeneralSecurityException) {
            throw PushCryptoException("aead", "the envelope is not this device's, or was changed")
        }
        return utf8DecodeFatal(plain)
    }

    /** `new TextDecoder("utf-8", { fatal: true })`: refuses malformed input, and drops one leading BOM as it does. */
    internal fun utf8DecodeFatal(bytes: ByteArray): String {
        val text = try {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes))
                .toString()
        } catch (_: CharacterCodingException) {
            throw PushCryptoException("utf8", "the payload is not UTF-8")
        }
        return if (text.startsWith('\uFEFF')) text.substring(1) else text
    }

    /** `TextEncoder`: UTF-8, a lone surrogate written as U+FFFD. */
    private fun utf8Encode(s: String): ByteArray {
        val buf = Charsets.UTF_8.newEncoder()
            .onMalformedInput(CodingErrorAction.REPLACE)
            .onUnmappableCharacter(CodingErrorAction.REPLACE)
            .replaceWith(byteArrayOf(0xEF.toByte(), 0xBF.toByte(), 0xBD.toByte()))
            .encode(java.nio.CharBuffer.wrap(s))
        return ByteArray(buf.remaining()).also { buf.get(it) }
    }

    private fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }
}
