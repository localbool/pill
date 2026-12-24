package dev.pill.app

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The shared `pill.push.v1` vectors (`pill/mobile/test-vectors/push-e2e-vectors.json`), found by walking up. */
object Vectors {
    val json: JSONObject by lazy {
        var dir: File? = File("").absoluteFile
        while (dir != null) {
            for (candidate in listOf(File(dir, "test-vectors"), File(dir, "mobile/test-vectors"))) {
                val f = File(candidate, "push-e2e-vectors.json")
                if (f.isFile) return@lazy JSONObject(f.readText(Charsets.UTF_8))
            }
            dir = dir.parentFile
        }
        throw IllegalStateException("push-e2e-vectors.json not found above ${File("").absolutePath}")
    }
}

class PushCryptoTest {
    private fun hex(s: String): ByteArray = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    private fun refusal(block: () -> Unit): String {
        try {
            block()
        } catch (e: PushCryptoException) {
            return e.reason
        }
        fail("expected a PushCryptoException")
        throw AssertionError()
    }

    @Test
    fun vectorsOpenAndReseal() {
        assertEquals("pill.push.v1", Vectors.json.getString("scheme"))
        val vectors = Vectors.json.getJSONArray("vectors")
        assertTrue(vectors.length() >= 5)
        var resealed = 0
        for (i in 0 until vectors.length()) {
            val v = vectors.getJSONObject(i)
            val name = v.getString("name")
            val sk = v.getString("device_sk")
            val pk = v.getString("device_pk")
            val hub = v.getString("hub_id")
            val dev = v.getString("device_id")

            // Not for a key with bit 255 set on the wire (no private key has it) nor past the 2800 bytes a hub seals.
            val reseal = v.getBoolean("reseal")

            assertEquals(name, pk, PushCrypto.publicKeyOf(sk))
            if (reseal) assertEquals(name, v.getString("eph_pk"), PushCrypto.publicKeyOf(v.getString("eph_sk")))
            assertEquals(name, v.getString("push_key_id"), PushCrypto.pushKeyId(pk))

            // Every intermediate value, so a mismatch says where it starts.
            val skRaw = PushCrypto.fromBase64Url(sk)
            val ephPk = PushCrypto.fromBase64Url(v.getString("eph_pk"))
            val shared = PushCrypto.sharedSecret(skRaw, ephPk)
            assertEquals(name, v.getString("shared_hex"), PushCrypto.toHex(shared))
            val info = PushCrypto.pushInfo(hub, dev)
            assertEquals(name, v.getString("info_hex"), PushCrypto.toHex(info))
            val key = PushCrypto.aeadKey(shared, ephPk, PushCrypto.fromBase64Url(pk), info)
            assertEquals(name, v.getString("aead_key_hex"), PushCrypto.toHex(key))
            val salt = java.security.MessageDigest.getInstance("SHA-256").digest(ephPk + PushCrypto.fromBase64Url(pk))
            assertEquals(name, v.getString("salt_hex"), PushCrypto.toHex(salt))

            assertEquals(name, v.getString("plaintext"), PushCrypto.open(sk, hub, dev, v.getString("ct")))
            if (reseal) {
                val again = PushCrypto.seal(pk, hub, dev, v.getString("plaintext"), v.getString("eph_sk"), v.getString("nonce"))
                assertEquals(name, v.getString("ct"), again)
                resealed++
            }

            // Each vector's plaintext is a payload every device reads.
            assertTrue(name, PushPayload.parse(v.getString("plaintext")) != null)
        }
        assertTrue(resealed >= 3)
    }

    @Test
    fun ephemeralKeyWithBit255SetOpens() {
        val vectors = Vectors.json.getJSONArray("vectors")
        val v = (0 until vectors.length()).map { vectors.getJSONObject(it) }.single { it.getString("name") == "eph_pk_msb_set" }
        val ephWire = PushCrypto.fromBase64Url(v.getString("ct")).copyOfRange(1, 33)
        assertTrue((ephWire[31].toInt() and 0x80) != 0)
        assertEquals(v.getString("plaintext"), PushCrypto.open(v.getString("device_sk"), v.getString("hub_id"), v.getString("device_id"), v.getString("ct")))
    }

    @Test
    fun maxEnvelopeOpensButSealStopsAt2800() {
        val vectors = Vectors.json.getJSONArray("vectors")
        val v = (0 until vectors.length()).map { vectors.getJSONObject(it) }.single { it.getString("name") == "max_envelope_3072" }
        assertEquals(PushCrypto.MAX_ENVELOPE, PushCrypto.fromBase64Url(v.getString("ct")).size)
        assertEquals(v.getString("plaintext"), PushCrypto.open(v.getString("device_sk"), v.getString("hub_id"), v.getString("device_id"), v.getString("ct")))
        assertEquals("length", refusal { PushCrypto.seal(v.getString("device_pk"), "hub", "dev", v.getString("plaintext")) })
        // 61 bytes of header and tag around the body: 2739 bytes seal to exactly 2800, 2740 do not.
        val pk = v.getString("device_pk")
        assertEquals(2800, PushCrypto.fromBase64Url(PushCrypto.seal(pk, "hub", "dev", "x".repeat(2739))).size)
        assertEquals("length", refusal { PushCrypto.seal(pk, "hub", "dev", "x".repeat(2740)) })
    }

    @Test
    fun invalidEnvelopesAreRefusedForTheirReason() {
        val invalid = Vectors.json.getJSONArray("invalid")
        assertTrue(invalid.length() >= 22)
        for (i in 0 until invalid.length()) {
            val v = invalid.getJSONObject(i)
            val reason = refusal {
                PushCrypto.open(v.getString("device_sk"), v.getString("hub_id"), v.getString("device_id"), v.getString("ct"))
            }
            assertEquals(v.getString("name"), v.getString("reason"), reason)
        }
    }

    @Test
    fun freshSealOpens() {
        val sk = PushCrypto.generatePrivateKey()
        val pk = PushCrypto.toBase64Url(PushCrypto.publicKeyOf(sk))
        val text = "{\"v\":1,\"id\":\"ntf_x\",\"kind\":\"agent_ping\",\"title\":\"Résumé ✓ 🚀\"}"
        val ct = PushCrypto.seal(pk, "hub", "dev", text)
        assertEquals(text, PushCrypto.open(PushCrypto.toBase64Url(sk), "hub", "dev", ct))
        assertEquals("aead", refusal { PushCrypto.open(PushCrypto.toBase64Url(sk), "hub", "dev2", ct) })
    }

    @Test
    fun allZeroAndLowOrderSharedAreRefused() {
        val sk = PushCrypto.generatePrivateKey()
        assertEquals("zero_shared", refusal { PushCrypto.sharedSecret(sk, ByteArray(32)) })
        // The point 1 (and its non-canonical twin p + 1) is of low order: the shared secret is all zero.
        val one = ByteArray(32).also { it[0] = 1 }
        assertEquals("zero_shared", refusal { PushCrypto.sharedSecret(sk, one) })
        // An envelope with an all-zero ephemeral key, sealed by hand.
        val envelope = byteArrayOf(1) + ByteArray(32) + ByteArray(12) + ByteArray(20)
        val reason = refusal { PushCrypto.open(PushCrypto.toBase64Url(sk), "hub", "dev", PushCrypto.toBase64Url(envelope)) }
        assertEquals("zero_shared", reason)
    }

    @Test
    fun contextAndKeyRefusals() {
        val v = Vectors.json.getJSONArray("vectors").getJSONObject(0)
        val sk = v.getString("device_sk")
        val ct = v.getString("ct")
        assertEquals("context", refusal { PushCrypto.open(sk, "", "dev", ct) })
        assertEquals("context", refusal { PushCrypto.open(sk, "hub id", "dev", ct) })
        assertEquals("context", refusal { PushCrypto.open(sk, "hub", "d".repeat(129), ct) })
        assertEquals("context", refusal { PushCrypto.open(sk, "hüb", "dev", ct) })
        assertEquals("key", refusal { PushCrypto.open("AAAA", v.getString("hub_id"), v.getString("device_id"), ct) })
        assertEquals("encoding", refusal { PushCrypto.open("not base64!", v.getString("hub_id"), v.getString("device_id"), ct) })
        assertEquals("key", refusal { PushCrypto.pushKeyId(ByteArray(31)) })
        assertEquals(
            "length",
            refusal { PushCrypto.seal(v.getString("device_pk"), "hub", "dev", "x", nonce = PushCrypto.toBase64Url(ByteArray(11))) },
        )
        assertEquals("length", refusal { PushCrypto.seal(v.getString("device_pk"), "hub", "dev", "x".repeat(3100)) })
        // Version: a well-formed envelope with byte 0 changed.
        val raw = PushCrypto.fromBase64Url(ct).also { it[0] = 0 }
        assertEquals("version", refusal { PushCrypto.open(sk, v.getString("hub_id"), v.getString("device_id"), PushCrypto.toBase64Url(raw)) })
    }

    @Test
    fun utf8IsFatalAndDropsOneBom() {
        assertEquals("utf8", refusal { PushCrypto.utf8DecodeFatal(byteArrayOf(0xC3.toByte())) })
        assertEquals("utf8", refusal { PushCrypto.utf8DecodeFatal(byteArrayOf(0xED.toByte(), 0xA0.toByte(), 0x80.toByte())) })
        assertEquals("utf8", refusal { PushCrypto.utf8DecodeFatal(byteArrayOf(0xC0.toByte(), 0xAF.toByte())) })
        assertEquals("{}", PushCrypto.utf8DecodeFatal(byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte(), '{'.code.toByte(), '}'.code.toByte())))
        assertEquals("é", PushCrypto.utf8DecodeFatal("é".toByteArray(Charsets.UTF_8)))
    }

    @Test
    fun base64UrlIsStrict() {
        assertArrayEquals(ByteArray(0), PushCrypto.fromBase64Url(""))
        assertArrayEquals(byteArrayOf(0), PushCrypto.fromBase64Url("AA"))
        assertArrayEquals(byteArrayOf(1), PushCrypto.fromBase64Url("AQ"))
        assertArrayEquals(byteArrayOf(0xFB.toByte(), 0xFF.toByte()), PushCrypto.fromBase64Url("-_8"))
        assertArrayEquals(byteArrayOf(0, 0, 0), PushCrypto.fromBase64Url("AAAA"))
        for (bad in listOf("A", "AAAAA", "AA==", "AA=", "+/8", "AB", "AR", "-_9", " AA", "AA ", "AA\n", "A A", "AÅ")) {
            assertEquals(bad, "encoding", refusal { PushCrypto.fromBase64Url(bad) })
        }
        val all = ByteArray(256) { it.toByte() }
        assertArrayEquals(all, PushCrypto.fromBase64Url(PushCrypto.toBase64Url(all)))
    }
}
