package dev.pill.app

import java.io.BufferedInputStream
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.Socket
import java.util.concurrent.Callable
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/** The loopback `206` range proxy and its WebSocket bridge, over real sockets. */
class LoopbackMediaProxyTest {
    private lateinit var proxy: LoopbackMediaProxy
    private lateinit var info: LoopbackMediaProxy.Info
    private val pool: ExecutorService = Executors.newCachedThreadPool()
    private val bridges = ArrayList<TestBridge>()
    private val data = ByteArray(1000) { (it * 7 + 3).toByte() }

    @Before
    fun up() {
        proxy = LoopbackMediaProxy()
        info = proxy.start()
    }

    @After
    fun down() {
        bridges.forEach { it.close() }
        proxy.stop()
        pool.shutdownNow()
    }

    // ------------------------------------------------------------------------------------------------- pure parts

    @Test
    fun rangeTable() {
        val size = 1000L
        assertEquals(MediaRange.Full, parseRange(null, size))
        assertEquals(MediaRange.Partial(0, 1), parseRange("bytes=0-1", size))
        assertEquals(MediaRange.Partial(0, 999), parseRange("bytes=0-", size))
        assertEquals(MediaRange.Partial(100, 999), parseRange("bytes=100-", size))
        assertEquals(MediaRange.Partial(500, 999), parseRange("bytes=-500", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=-0", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=5-2", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=1000-", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=1000-1001", size))
        assertEquals(MediaRange.Partial(0, 999), parseRange("bytes=0-99999999999", size))
        assertEquals(MediaRange.Partial(0, 999), parseRange("bytes=-99999999999", size))
        assertEquals(MediaRange.Partial(10, 20), parseRange("bytes=10-20, 30-40", size))
        assertEquals(MediaRange.Partial(10, 20), parseRange(" BYTES=10-20 ", size))
        assertEquals(MediaRange.Full, parseRange("items=0-1", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=abc", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=-", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=+1-2", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=1-x", size))
        // Spaces around the dash are not trimmed (only the whole spec is), as in the Rust and Swift shells.
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=0 -1", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=0- 1", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=99999999999999999999-", size))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=0-1", 0))
        assertEquals(MediaRange.Unsatisfiable, parseRange("bytes=-5", 0))
        assertEquals(MediaRange.Full, parseRange(null, 0))
    }

    @Test
    fun acceptKeyMatchesTheRfcSample() {
        assertEquals("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", WsCodec.acceptKey("dGhlIHNhbXBsZSBub25jZQ=="))
        assertEquals("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", WsCodec.acceptKey(" dGhlIHNhbXBsZSBub25jZQ== "))
    }

    @Test
    fun framesOfEveryLengthRoundTripMasked() {
        val mask = byteArrayOf(0x12, 0x34, 0x56, 0x78)
        for (n in listOf(0, 5, 125, 126, 300, 65535, 70000)) {
            val payload = ByteArray(n) { (it % 251).toByte() }
            val frame = WsCodec.encodeFrame(WsCodec.OP_BINARY, payload, mask)
            val expectedLenByte = when {
                n < 126 -> n
                n <= 0xFFFF -> 126
                else -> 127
            }
            assertEquals(0x80 or expectedLenByte, frame[1].toInt() and 0xff)
            val event = WsReader(ByteArrayInputStream(frame)).next() as WsEvent.Binary
            assertArrayEquals(payload, event.data)
        }
        // The server's own frames are unmasked.
        val server = WsCodec.encodeFrame(WsCodec.OP_TEXT, "hi".toByteArray())
        assertArrayEquals(byteArrayOf(0x81.toByte(), 2, 'h'.code.toByte(), 'i'.code.toByte()), server)
    }

    @Test
    fun fragmentsAssembleAroundAControlFrame() {
        val mask = byteArrayOf(1, 2, 3, 4)
        val stream = ByteArrayOutputStream()
        stream.write(WsCodec.encodeFrame(WsCodec.OP_TEXT, "hel".toByteArray(), mask, fin = false))
        stream.write(WsCodec.encodeFrame(WsCodec.OP_PING, "p".toByteArray(), mask))
        stream.write(WsCodec.encodeFrame(WsCodec.OP_CONTINUATION, "l".toByteArray(), mask, fin = false))
        stream.write(WsCodec.encodeFrame(WsCodec.OP_CONTINUATION, "o".toByteArray(), mask))
        stream.write(WsCodec.encodeFrame(WsCodec.OP_CLOSE, WsCodec.closePayload(1000), mask))
        val reader = WsReader(ByteArrayInputStream(stream.toByteArray()))
        assertEquals("p", String((reader.next() as WsEvent.Ping).data))
        assertEquals("hello", (reader.next() as WsEvent.Text).text)
        assertArrayEquals(byteArrayOf(0x03, 0xe8.toByte()), (reader.next() as WsEvent.Close).payload)
        assertNull(reader.next())
    }

    @Test
    fun protocolViolationsCloseWithTheRightCode() {
        val mask = byteArrayOf(9, 8, 7, 6)
        fun code(bytes: ByteArray, max: Int = 1 shl 20): Int = try {
            val r = WsReader(ByteArrayInputStream(bytes), max)
            while (r.next() != null) Unit
            -1
        } catch (e: WsProtocolError) {
            e.code
        }
        assertEquals(1002, code(WsCodec.encodeFrame(WsCodec.OP_TEXT, "x".toByteArray())))  // unmasked
        assertEquals(1002, code(WsCodec.encodeFrame(WsCodec.OP_TEXT, "x".toByteArray(), mask).also { it[0] = (it[0].toInt() or 0x40).toByte() }))
        assertEquals(1002, code(WsCodec.encodeFrame(WsCodec.OP_CONTINUATION, "x".toByteArray(), mask)))
        assertEquals(1002, code(WsCodec.encodeFrame(WsCodec.OP_PING, "x".toByteArray(), mask, fin = false)))
        assertEquals(1002, code(WsCodec.encodeFrame(3, "x".toByteArray(), mask)))
        assertEquals(1002, code(WsCodec.encodeFrame(WsCodec.OP_PING, ByteArray(126), mask)))
        val twoStarts = WsCodec.encodeFrame(WsCodec.OP_TEXT, "a".toByteArray(), mask, fin = false) +
            WsCodec.encodeFrame(WsCodec.OP_BINARY, "b".toByteArray(), mask)
        assertEquals(1002, code(twoStarts))
        // A 64-bit length with its top bit set.
        val huge = byteArrayOf(0x82.toByte(), (0x80 or 127).toByte(), 0x80.toByte(), 0, 0, 0, 0, 0, 0, 1) + mask
        assertEquals(1002, code(huge))
        assertEquals(1009, code(WsCodec.encodeFrame(WsCodec.OP_BINARY, ByteArray(11), mask), max = 10))
        val split = WsCodec.encodeFrame(WsCodec.OP_BINARY, ByteArray(6), mask, fin = false) +
            WsCodec.encodeFrame(WsCodec.OP_CONTINUATION, ByteArray(6), mask)
        assertEquals(1009, code(split, max = 10))
        // Not UTF-8: the message is dropped, the line stays up.
        val bad = WsReader(ByteArrayInputStream(WsCodec.encodeFrame(WsCodec.OP_TEXT, byteArrayOf(0xc3.toByte(), 0x28), mask))).next()
        assertNull((bad as WsEvent.Text).text)
        // EOF mid-frame is an I/O error, not a clean end.
        try {
            WsReader(ByteArrayInputStream(WsCodec.encodeFrame(WsCodec.OP_TEXT, "abc".toByteArray(), mask).copyOf(5))).next()
            fail("EOF mid-frame")
        } catch (_: EOFException) {
        }
    }

    @Test
    fun responseHeadsAreAsPinned() {
        assertEquals(
            "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Length: 2\r\nContent-Range: bytes 0-1/10\r\n" +
                "Accept-Ranges: bytes\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n" +
                "Content-Security-Policy: sandbox\r\nConnection: close\r\n\r\n",
            String(LoopbackMediaProxy.mediaHead(206, "video/mp4", 2, "bytes 0-1/10")),
        )
        assertEquals(
            "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */10\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            String(LoopbackMediaProxy.simpleResponse(416, listOf("Content-Range" to "bytes */10"))),
        )
        assertEquals("""{"op":"range","reqId":7,"streamId":"ab","start":0,"end":1}""", LoopbackMediaProxy.rangeJson(7, "ab", 0, 1))
        assertEquals("""{"op":"cancel","reqId":7}""", LoopbackMediaProxy.cancelJson(7))
        assertEquals("abc", LoopbackMediaProxy.queryValue("x=1&t=abc&t=def", "t"))
        assertEquals("", LoopbackMediaProxy.queryValue("t", "t"))
        assertNull(LoopbackMediaProxy.queryValue("tt=1", "t"))
    }

    // ------------------------------------------------------------------------------------------- over real sockets

    @Test
    fun startIsIdempotentWithAStrongToken() {
        assertTrue(Regex("^[0-9a-f]{64}$").matches(info.token))
        assertEquals(info, proxy.start())
        assertTrue(info.port in 1..65535)
        val other = LoopbackMediaProxy()
        try {
            assertFalse(other.token == info.token)
        } finally {
            other.stop()
        }
    }

    @Test
    fun wrongOrMissingTokenIsForbidden() {
        val bridge = bridge()
        bridge.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        assertEquals(403, http("GET", "/m/s1", token = null).status)
        assertEquals(403, http("GET", "/m/s1", token = "0".repeat(64)).status)
        assertEquals(403, http("GET", "/m/s1", token = info.token.substring(1)).status)
        assertEquals(403, http("HEAD", "/m/s1", token = info.token + "0").status)
        assertEquals(403, http("GET", "/nowhere", token = null).status)
        // The upgrade too.
        val ws = rawExchange(
            "GET /bridge?t=${"f".repeat(64)} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
        )
        assertEquals(403, ws.status)
        assertEquals("0", ws.headers["content-length"])
        assertTrue(bridge.ranges.isEmpty())
    }

    @Test
    fun unknownStreamsAndPathsAreNotFound() {
        bridge()
        assertEquals(404, http("GET", "/m/nope").status)
        assertEquals(404, http("HEAD", "/m/nope").status)
        assertEquals(404, http("GET", "/elsewhere").status)
        assertEquals(404, http("GET", "/m/").status)
        val post = http("POST", "/m/nope")
        assertEquals(405, post.status)
        assertEquals("GET, HEAD", post.headers["allow"])
        assertEquals(400, rawExchange("GARBAGE\r\n\r\n").status)
        // A bad upgrade is 400.
        assertEquals(400, http("GET", "/bridge").status)
    }

    @Test
    fun headAnswersAtOnce() {
        val bridge = bridge()
        bridge.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        val r = http("HEAD", "/m/s1", extra = "Range: bytes=0-1\r\n")
        assertEquals(200, r.status)
        assertEquals("1000", r.headers["content-length"])
        assertEquals("video/mp4", r.headers["content-type"])
        assertEquals("bytes", r.headers["accept-ranges"])
        assertEquals("no-store", r.headers["cache-control"])
        assertEquals("nosniff", r.headers["x-content-type-options"])
        assertEquals("sandbox", r.headers["content-security-policy"])
        assertEquals("close", r.headers["connection"])
        assertNull(r.headers["content-range"])
        assertEquals(0, r.body.size)
        assertTrue(bridge.ranges.isEmpty())
    }

    @Test
    fun avPlayerProbeGetsExactlyTwoBytes() {
        val bridge = bridge(serve = true)
        bridge.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        val r = http("GET", "/m/s1", extra = "Range: bytes=0-1\r\n")
        assertEquals(206, r.status)
        assertEquals("bytes 0-1/1000", r.headers["content-range"])
        assertEquals("2", r.headers["content-length"])
        assertEquals("video/mp4", r.headers["content-type"])
        assertEquals("nosniff", r.headers["x-content-type-options"])
        assertEquals("sandbox", r.headers["content-security-policy"])
        assertArrayEquals(data.copyOfRange(0, 2), r.body)
        val range = bridge.ranges.poll(1, TimeUnit.SECONDS)!!
        assertEquals("s1", range.getString("streamId"))
        assertEquals(0L, range.getLong("start"))
        assertEquals(1L, range.getLong("end"))
        assertTrue(range.getLong("reqId") >= 1)
    }

    @Test
    fun openEndedSuffixAndClampedRanges() {
        val bridge = bridge(serve = true, chunk = 37)
        bridge.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        val open = http("GET", "/m/s1", extra = "Range: bytes=900-\r\n")
        assertEquals(206, open.status)
        assertEquals("bytes 900-999/1000", open.headers["content-range"])
        assertArrayEquals(data.copyOfRange(900, 1000), open.body)
        // The moov atom at the end of the file.
        val suffix = http("GET", "/m/s1", extra = "Range: bytes=-120\r\n")
        assertEquals(206, suffix.status)
        assertEquals("bytes 880-999/1000", suffix.headers["content-range"])
        assertEquals("120", suffix.headers["content-length"])
        assertArrayEquals(data.copyOfRange(880, 1000), suffix.body)
        val clamped = http("GET", "/m/s1", extra = "Range: bytes=10-99999\r\n")
        assertEquals("bytes 10-999/1000", clamped.headers["content-range"])
        assertArrayEquals(data.copyOfRange(10, 1000), clamped.body)
        val sent = generateSequence { bridge.ranges.poll() }.map { it.getLong("start") to it.getLong("end") }.toList()
        assertEquals(listOf(900L to 999L, 880L to 999L, 10L to 999L), sent)
    }

    @Test
    fun unsatisfiableIs416WithoutAskingThePage() {
        val bridge = bridge(serve = true)
        bridge.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        for (range in listOf("bytes=1000-", "bytes=5-2", "bytes=-0", "bytes=junk")) {
            val r = http("GET", "/m/s1", extra = "Range: $range\r\n")
            assertEquals(range, 416, r.status)
            assertEquals("bytes */1000", r.headers["content-range"])
            assertEquals("0", r.headers["content-length"])
        }
        assertTrue(bridge.ranges.isEmpty())
    }

    @Test
    fun fullGetStreamsEveryChunk() {
        val bridge = bridge(serve = true, chunk = 64)
        bridge.register("s1", 1000, "audio/mpeg")
        awaitRegistered("s1")
        val r = http("GET", "/m/s1")
        assertEquals(200, r.status)
        assertEquals("1000", r.headers["content-length"])
        assertEquals("audio/mpeg", r.headers["content-type"])
        assertNull(r.headers["content-range"])
        assertArrayEquals(data, r.body)
        val range = bridge.ranges.poll(1, TimeUnit.SECONDS)!!
        assertEquals(0L, range.getLong("start"))
        assertEquals(999L, range.getLong("end"))
    }

    @Test
    fun emptyFileNeedsNoPage() {
        val bridge = bridge(serve = true)
        bridge.register("empty", 0, "video/mp4")
        awaitRegistered("empty")
        val r = http("GET", "/m/empty")
        assertEquals(200, r.status)
        assertEquals("0", r.headers["content-length"])
        assertEquals(0, r.body.size)
        assertEquals(416, http("GET", "/m/empty", extra = "Range: bytes=0-1\r\n").status)
        assertTrue(bridge.ranges.isEmpty())
    }

    @Test
    fun badRegistrationsAreIgnoredAndMimeIsSanitized() {
        val bridge = bridge()
        bridge.text("""{"op":"register","streamId":"bad/id","size":10,"mime":"video/mp4"}""")
        bridge.text("""{"op":"register","streamId":"neg","size":-1,"mime":"video/mp4"}""")
        bridge.text("""{"op":"register","streamId":"frac","size":1.5,"mime":"video/mp4"}""")
        bridge.text("not json")
        bridge.text("""{"op":"register","streamId":"evil","size":10,"mime":"video/mp4\r\nSet-Cookie: x=1"}""")
        awaitRegistered("evil")
        assertEquals(DEFAULT_MIME_FOR_TEST, http("HEAD", "/m/evil").headers["content-type"])
        assertEquals(404, http("HEAD", "/m/neg").status)
        assertEquals(404, http("HEAD", "/m/frac").status)
    }

    @Test
    fun pageErrorsBecomeTheirStatus() {
        val bridge = bridge()
        bridge.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")

        var pending = async { http("GET", "/m/s1", extra = "Range: bytes=0-9\r\n") }
        var id = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        bridge.text("""{"op":"error","reqId":$id,"status":404,"message":"gone"}""")
        assertEquals(404, pending.get(3, TimeUnit.SECONDS).status)

        pending = async { http("GET", "/m/s1", extra = "Range: bytes=0-9\r\n") }
        id = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        bridge.text("""{"op":"error","reqId":$id,"status":99,"message":"?"}""")
        assertEquals(502, pending.get(3, TimeUnit.SECONDS).status)

        // `end` before any byte: nothing to stream.
        pending = async { http("GET", "/m/s1", extra = "Range: bytes=0-9\r\n") }
        id = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        bridge.text("""{"op":"end","reqId":$id}""")
        assertEquals(502, pending.get(3, TimeUnit.SECONDS).status)

        // `end` short of the range: the body stops short of Content-Length.
        pending = async { http("GET", "/m/s1", extra = "Range: bytes=0-9\r\n") }
        id = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        bridge.binary(id, data.copyOfRange(0, 4))
        bridge.text("""{"op":"end","reqId":$id}""")
        val short = pending.get(3, TimeUnit.SECONDS)
        assertEquals(206, short.status)
        assertEquals("10", short.headers["content-length"])
        assertArrayEquals(data.copyOfRange(0, 4), short.body)

        // Extra bytes past the range are dropped; a chunk for no request is ignored.
        bridge.binary(4242, byteArrayOf(1, 2, 3))
        pending = async { http("GET", "/m/s1", extra = "Range: bytes=0-2\r\n") }
        id = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        bridge.binary(id, data.copyOfRange(0, 10))
        assertArrayEquals(data.copyOfRange(0, 3), pending.get(3, TimeUnit.SECONDS).body)
    }

    @Test
    fun noBridgeIsUnavailable() {
        assertEquals(404, http("GET", "/m/s1").status)
        val bridge = bridge()
        bridge.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        bridge.close()
        bridges.remove(bridge)
        // Registrations stay; with nobody to answer, a GET is 503 (HEAD still answers).
        val deadline = System.currentTimeMillis() + 3000
        var status = 0
        while (System.currentTimeMillis() < deadline) {
            status = http("GET", "/m/s1", extra = "Range: bytes=0-1\r\n").status
            if (status == 503) break
            Thread.sleep(20)
        }
        assertEquals(503, status)
        assertEquals(200, http("HEAD", "/m/s1").status)
    }

    @Test
    fun aDroppedPlayerIsCancelledAtOnce() {
        val bridge = bridge()
        bridge.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        val player = Socket(InetAddress.getByName("127.0.0.1"), info.port)
        player.getOutputStream().write("GET /m/s1?t=${info.token} HTTP/1.1\r\nHost: x\r\nRange: bytes=0-\r\n\r\n".toByteArray())
        val id = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        // Mid-stream: some bytes went out, then the player seeks away.
        bridge.binary(id, data.copyOfRange(0, 100))
        Thread.sleep(50)
        val closedAt = System.nanoTime()
        player.close()
        val cancel = bridge.cancels.poll(1, TimeUnit.SECONDS)
        assertNotNull("cancel within 1 s", cancel)
        assertEquals(id, cancel!!.getLong("reqId"))
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - closedAt) < 1000)

        // Before any byte too.
        val second = Socket(InetAddress.getByName("127.0.0.1"), info.port)
        second.getOutputStream().write("GET /m/s1?t=${info.token} HTTP/1.1\r\nRange: bytes=0-1\r\n\r\n".toByteArray())
        val id2 = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        second.close()
        assertEquals(id2, bridge.cancels.poll(1, TimeUnit.SECONDS)!!.getLong("reqId"))
        // A finished range is not cancelled.
        bridge.serveFrom = data
        assertEquals(206, http("GET", "/m/s1", extra = "Range: bytes=0-1\r\n").status)
        assertNull(bridge.cancels.poll(300, TimeUnit.MILLISECONDS))
    }

    @Test
    fun aNewBridgeReplacesTheOldAndFailsWhatWasInFlight() {
        val first = bridge()
        first.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        val pending = async { http("GET", "/m/s1", extra = "Range: bytes=0-9\r\n") }
        first.ranges.poll(2, TimeUnit.SECONDS)!!
        val second = bridge(serve = true)
        assertEquals(502, pending.get(3, TimeUnit.SECONDS).status)
        assertTrue("old bridge closed", first.awaitEnd(2000))
        assertNull(first.cancels.poll())
        // Registrations are kept; the new bridge answers.
        val r = http("GET", "/m/s1", extra = "Range: bytes=0-1\r\n")
        assertEquals(206, r.status)
        assertArrayEquals(data.copyOfRange(0, 2), r.body)
        assertNotNull(second.ranges.poll(1, TimeUnit.SECONDS))
    }

    @Test
    fun theStreamCapEvictsTheOldest() {
        val bridge = bridge()
        for (i in 0 until LoopbackMediaProxy.MAX_STREAMS) bridge.register("s$i", 1000, "video/mp4")
        awaitRegistered("s${LoopbackMediaProxy.MAX_STREAMS - 1}")
        val pending = async { http("GET", "/m/s0", extra = "Range: bytes=0-9\r\n") }
        val id = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        bridge.register("extra", 1000, "video/mp4")
        assertEquals(id, bridge.cancels.poll(2, TimeUnit.SECONDS)!!.getLong("reqId"))
        assertEquals(502, pending.get(3, TimeUnit.SECONDS).status)
        assertEquals(404, http("HEAD", "/m/s0").status)
        assertEquals(200, http("HEAD", "/m/s1").status)
        assertEquals(200, http("HEAD", "/m/extra").status)
        // Unregister fails in-flight ranges of the stream too.
        val again = async { http("GET", "/m/s1", extra = "Range: bytes=0-9\r\n") }
        val id2 = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        bridge.text("""{"op":"unregister","streamId":"s1"}""")
        assertEquals(id2, bridge.cancels.poll(2, TimeUnit.SECONDS)!!.getLong("reqId"))
        assertEquals(502, again.get(3, TimeUnit.SECONDS).status)
        assertEquals(404, http("HEAD", "/m/s1").status)
    }

    @Test
    fun tooManyRangesInFlightIs503() {
        val bridge = bridge()
        bridge.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        val pending = (0 until LoopbackMediaProxy.MAX_ACTIVE_REQUESTS).map { async { http("GET", "/m/s1", extra = "Range: bytes=0-1\r\n") } }
        val ids = (0 until LoopbackMediaProxy.MAX_ACTIVE_REQUESTS).map { bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId") }
        assertEquals(ids.size, ids.toSet().size)
        assertEquals(503, http("GET", "/m/s1", extra = "Range: bytes=0-1\r\n").status)
        ids.forEach { bridge.binary(it, data.copyOfRange(0, 2)) }
        pending.forEach { assertEquals(206, it.get(3, TimeUnit.SECONDS).status) }
    }

    @Test
    fun pingIsAnsweredAndCloseIsEchoed() {
        val bridge = bridge()
        bridge.send(WsCodec.OP_PING, "hi".toByteArray())
        val pong = bridge.controls.poll(2, TimeUnit.SECONDS)!!
        assertEquals(WsCodec.OP_PONG, pong.first)
        assertEquals("hi", String(pong.second))
        bridge.send(WsCodec.OP_CLOSE, WsCodec.closePayload(1000))
        val close = bridge.controls.poll(2, TimeUnit.SECONDS)!!
        assertEquals(WsCodec.OP_CLOSE, close.first)
        assertArrayEquals(WsCodec.closePayload(1000), close.second)
        assertTrue(bridge.awaitEnd(2000))
    }

    @Test
    fun anUnmaskedFrameClosesWith1002() {
        val bridge = bridge()
        bridge.sendRaw(WsCodec.encodeFrame(WsCodec.OP_TEXT, "{}".toByteArray()))
        val close = bridge.controls.poll(2, TimeUnit.SECONDS)!!
        assertEquals(WsCodec.OP_CLOSE, close.first)
        assertArrayEquals(WsCodec.closePayload(1002), close.second)
        assertTrue(bridge.awaitEnd(2000))
    }

    @Test
    fun aLargeFragmentedBinaryMessageStreams() {
        val big = ByteArray(200_000) { (it % 253).toByte() }
        val bridge = bridge()
        bridge.register("big", big.size.toLong(), "video/mp4")
        awaitRegistered("big")
        val pending = async { http("GET", "/m/big") }
        val id = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        val message = byteArrayOf((id shr 24).toByte(), (id shr 16).toByte(), (id shr 8).toByte(), id.toByte()) + big
        // One message in four frames: 64-bit, 16-bit, 16-bit and 7-bit lengths.
        bridge.sendRaw(WsCodec.encodeFrame(WsCodec.OP_BINARY, message.copyOfRange(0, 100_000), MASK, fin = false))
        bridge.sendRaw(WsCodec.encodeFrame(WsCodec.OP_CONTINUATION, message.copyOfRange(100_000, 160_000), MASK, fin = false))
        bridge.sendRaw(WsCodec.encodeFrame(WsCodec.OP_CONTINUATION, message.copyOfRange(160_000, message.size - 50), MASK, fin = false))
        bridge.sendRaw(WsCodec.encodeFrame(WsCodec.OP_CONTINUATION, message.copyOfRange(message.size - 50, message.size), MASK))
        val r = pending.get(5, TimeUnit.SECONDS)
        assertEquals(200, r.status)
        assertArrayEquals(big, r.body)
    }

    // ------------------------------------------------------------------------------------- resilience & edge cases

    @Test
    fun aTransientAcceptFailureKeepsTheListener() {
        val failures = java.util.concurrent.atomic.AtomicInteger(3)
        val p = LoopbackMediaProxy()
        p.acceptOne = { listener ->
            if (failures.getAndDecrement() > 0) throw java.net.SocketException("ECONNABORTED") else listener.accept()
        }
        try {
            val i = p.start()
            // The first accepts fail (the connection waits in the backlog meanwhile); the loop goes on.
            val r = Socket(InetAddress.getByName("127.0.0.1"), i.port).use { s ->
                s.soTimeout = 5000
                s.getOutputStream().write("GET /m/x HTTP/1.1\r\n\r\n".toByteArray())
                s.getInputStream().readBytes()
            }
            assertTrue(String(r, Charsets.ISO_8859_1).startsWith("HTTP/1.1 403 "))
            assertTrue(failures.get() < 0)
            assertEquals(i, p.start())
        } finally {
            p.stop()
        }
    }

    @Test
    fun stopEndsTheAcceptLoop() {
        val loop = proxy.acceptThread!!
        assertTrue(loop.isAlive)
        proxy.stop()
        loop.join(2000)
        assertFalse(loop.isAlive)
        try {
            Socket(InetAddress.getByName("127.0.0.1"), info.port).close()
            fail("still listening")
        } catch (_: IOException) {
        }
        // Started again on a new port, with the same token.
        val again = proxy.start()
        assertEquals(info.token, again.token)
        info = again
        assertEquals(403, http("GET", "/m/x", token = null).status)
    }

    @Test
    fun replacingABridgeNeverWaitsOnTheOldPage() {
        // An old page that stopped reading: it pings until the proxy's pongs fill every buffer, so a close frame
        // written to it on the new bridge's thread would block that thread for good.
        val old = Socket(InetAddress.getByName("127.0.0.1"), info.port)
        old.getOutputStream().write(
            ("GET /bridge?t=${info.token} HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n").toByteArray(),
        )
        val head = StringBuilder()
        while (!head.endsWith("\r\n\r\n")) head.append(old.getInputStream().read().toChar())
        assertTrue(head.startsWith("HTTP/1.1 101 "))
        val pings = ByteArrayOutputStream().apply { repeat(1000) { write(WsCodec.encodeFrame(WsCodec.OP_PING, ByteArray(125), MASK)) } }.toByteArray()
        val lastWrite = java.util.concurrent.atomic.AtomicLong(System.nanoTime())
        val flooding = Thread({
            try {
                while (true) {
                    old.getOutputStream().write(pings)
                    lastWrite.set(System.nanoTime())
                }
            } catch (_: IOException) {
            }
        }, "test-old-page").apply { isDaemon = true; start() }
        // Wait until the flood is stuck (every buffer full both ways), at most 15 s.
        val until = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < until && System.nanoTime() - lastWrite.get() < TimeUnit.MILLISECONDS.toNanos(500)) Thread.sleep(50)
        // A new page connects: its handshake and a first round trip come at once.
        val started = System.nanoTime()
        val fresh = bridge()
        fresh.send(WsCodec.OP_PING, "fresh".toByteArray())
        val pong = fresh.controls.poll(1, TimeUnit.SECONDS)
        assertNotNull("the new bridge answers within 1 s", pong)
        assertEquals("fresh", String(pong!!.second))
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started) < 1000)
        fresh.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        // The old page's socket is closed by the deadline: its flood ends.
        flooding.join(LoopbackMediaProxy.CLOSE_DEADLINE_MS + 5000)
        assertFalse("the old socket was closed", flooding.isAlive)
        runCatching { old.close() }
    }

    @Test
    fun aReplacedBridgeCannotTouchTheNewOnesRanges() {
        val old = bridge()
        old.register("s1", 1000, "video/mp4")
        awaitRegistered("s1")
        val fresh = bridge()
        // The new bridge is current once it answers (its reader starts after it took over).
        fresh.send(WsCodec.OP_PING, "on".toByteArray())
        assertEquals("on", String(fresh.controls.poll(2, TimeUnit.SECONDS)!!.second))
        val pending = async { http("GET", "/m/s1", extra = "Range: bytes=0-9\r\n") }
        val id = fresh.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        assertTrue(old.ranges.isEmpty())
        // The old page, its socket still open (the proxy only half-closed it), answers the new bridge's range.
        old.binary(id, "XXXXXXXXXX".toByteArray())
        old.text("""{"op":"end","reqId":$id}""")
        old.text("""{"op":"error","reqId":$id,"status":404}""")
        old.text("""{"op":"unregister","streamId":"s1"}""")
        Thread.sleep(300)
        assertFalse("the response is untouched", pending.isDone)
        assertNull(fresh.cancels.poll())
        assertEquals(200, http("HEAD", "/m/s1").status)
        // The new bridge serves it as usual.
        fresh.binary(id, data.copyOfRange(0, 10))
        val r = pending.get(3, TimeUnit.SECONDS)
        assertEquals(206, r.status)
        assertArrayEquals(data.copyOfRange(0, 10), r.body)
        assertTrue("the old bridge is gone", old.awaitEnd(LoopbackMediaProxy.CLOSE_DEADLINE_MS + 2000))
    }

    /** A player asking `bytes=0-` of a 64 MiB stream and never reading; the page feeds it 40 MiB from a thread. */
    private inner class StalledPlayer(val bridge: TestBridge) {
        val player = Socket(InetAddress.getByName("127.0.0.1"), info.port).apply {
            receiveBufferSize = 64 * 1024
            getOutputStream().write("GET /m/big?t=${info.token} HTTP/1.1\r\nRange: bytes=0-\r\n\r\n".toByteArray())
        }
        val id = bridge.ranges.poll(2, TimeUnit.SECONDS)!!.getLong("reqId")
        val fedFrom = System.nanoTime()
        val feeding = Thread({
            val piece = ByteArray(1 shl 20)
            repeat(40) { bridge.binary(id, piece) }
        }, "test-feed").apply { isDaemon = true; start() }

        fun awaitPaused() {
            val until = System.currentTimeMillis() + 10_000
            while (System.currentTimeMillis() < until) {
                if (proxy.pausedOnForTest() == id) return
                Thread.sleep(5)
            }
            fail("the bridge never paused on the stalled range")
        }

        fun close() {
            runCatching { player.close() }
            feeding.join(10_000)
        }
    }

    @Test
    fun aStalledPlayerIsDroppedAfterTheStallTimeout() {
        val bridge = bridge()
        bridge.register("big", 64L shl 20, "video/mp4")
        awaitRegistered("big")
        val stalled = StalledPlayer(bridge)
        stalled.awaitPaused()
        val cancel = bridge.cancels.poll(LoopbackMediaProxy.STALL_TIMEOUT_MS + 5000, TimeUnit.MILLISECONDS)
        assertNotNull("cancel after the stall", cancel)
        assertEquals(stalled.id, cancel!!.getLong("reqId"))
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - stalled.fedFrom) >= LoopbackMediaProxy.STALL_TIMEOUT_MS)
        // The bridge reads again: the rest of the feed is dropped, and the next range is served.
        stalled.close()
        assertNull(proxy.pausedOnForTest())
        bridge.serveFrom = ByteArray(64 shl 20)
        assertEquals(206, http("GET", "/m/big", extra = "Range: bytes=0-1\r\n").status)
    }

    @Test
    fun aNewRangeReleasesTheStalledOneAtOnce() {
        val bridge = bridge()
        val size = 64L shl 20
        bridge.register("big", size, "video/mp4")
        awaitRegistered("big")
        val stalled = StalledPlayer(bridge)
        stalled.awaitPaused()
        // The `moov` at the end, while the bridge waits on the stalled range.
        val asked = System.nanoTime()
        val moov = async { http("GET", "/m/big", extra = "Range: bytes=-300\r\n") }
        val range = bridge.ranges.poll(1, TimeUnit.SECONDS)!!
        assertEquals(size - 300, range.getLong("start"))
        val cancel = bridge.cancels.poll(1, TimeUnit.SECONDS)
        assertNotNull("the stalled range is cancelled at once", cancel)
        assertEquals(stalled.id, cancel!!.getLong("reqId"))
        val tookMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - asked)
        assertTrue("released in $tookMs ms", tookMs < 1000 && tookMs < LoopbackMediaProxy.STALL_TIMEOUT_MS)
        // The new range is served once the rest of the stalled feed has been dropped.
        stalled.feeding.join(10_000)
        val tail = ByteArray(300) { (it * 3).toByte() }
        bridge.binary(range.getLong("reqId"), tail)
        val r = moov.get(5, TimeUnit.SECONDS)
        assertEquals(206, r.status)
        assertEquals("bytes ${size - 300}-${size - 1}/$size", r.headers["content-range"])
        assertArrayEquals(tail, r.body)
        stalled.close()
    }

    // --------------------------------------------------------------------------------------------------- helpers

    private class Response(val status: Int, val headers: Map<String, String>, val body: ByteArray)

    private fun <T> async(block: () -> T): Future<T> = pool.submit(Callable { block() })

    private fun http(method: String, path: String, token: String? = info.token, extra: String = ""): Response {
        val target = if (token == null) path else "$path?t=$token"
        return rawExchange("$method $target HTTP/1.1\r\nHost: 127.0.0.1\r\n$extra\r\n")
    }

    private fun rawExchange(request: String): Response {
        Socket(InetAddress.getByName("127.0.0.1"), info.port).use { s ->
            s.soTimeout = 5000
            s.getOutputStream().write(request.toByteArray(Charsets.ISO_8859_1))
            val all = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            try {
                while (true) {
                    val n = s.getInputStream().read(buf)
                    if (n < 0) break
                    all.write(buf, 0, n)
                }
            } catch (_: IOException) {
            }
            val bytes = all.toByteArray()
            var end = -1
            for (i in 0..bytes.size - 4) {
                if (bytes[i] == '\r'.code.toByte() && bytes[i + 1] == '\n'.code.toByte() && bytes[i + 2] == '\r'.code.toByte() && bytes[i + 3] == '\n'.code.toByte()) {
                    end = i
                    break
                }
            }
            if (end < 0) return Response(0, emptyMap(), bytes)
            val lines = String(bytes, 0, end, Charsets.ISO_8859_1).split("\r\n")
            val headers = lines.drop(1).associate { it.substringBefore(':').trim().lowercase() to it.substringAfter(':').trim() }
            return Response(lines[0].split(' ')[1].toInt(), headers, bytes.copyOfRange(end + 4, bytes.size))
        }
    }

    private fun bridge(serve: Boolean = false, chunk: Int = 1 shl 20): TestBridge =
        TestBridge(info, chunk).also {
            if (serve) it.serveFrom = data
            bridges.add(it)
        }

    /** Registration is fire-and-forget: wait until HEAD sees the stream. */
    private fun awaitRegistered(streamId: String) {
        val deadline = System.currentTimeMillis() + 3000
        while (System.currentTimeMillis() < deadline) {
            if (http("HEAD", "/m/$streamId").status == 200) return
            Thread.sleep(10)
        }
        fail("$streamId never registered")
    }

    /** The page's side of the bridge: a raw WebSocket client that masks its frames. */
    private class TestBridge(info: LoopbackMediaProxy.Info, private val chunk: Int) {
        private val socket = Socket(InetAddress.getByName("127.0.0.1"), info.port)
        private val input: InputStream = BufferedInputStream(socket.getInputStream())
        private val out = socket.getOutputStream()
        private val writeLock = Any()
        val ranges = LinkedBlockingQueue<JSONObject>()
        val cancels = LinkedBlockingQueue<JSONObject>()
        val controls = LinkedBlockingQueue<Pair<Int, ByteArray>>()
        @Volatile var serveFrom: ByteArray? = null
        private val ended = java.util.concurrent.CountDownLatch(1)

        init {
            out.write(
                ("GET /bridge?t=${info.token} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: keep-alive, Upgrade\r\n" +
                    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n").toByteArray(),
            )
            val head = StringBuilder()
            while (!head.endsWith("\r\n\r\n")) {
                val b = input.read()
                if (b < 0) throw EOFException("no handshake")
                head.append(b.toChar())
            }
            assertTrue(head.toString(), head.startsWith("HTTP/1.1 101 "))
            assertTrue(head.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n"))
            Thread({ readLoop() }, "test-bridge").apply { isDaemon = true }.start()
        }

        private fun readLoop() {
            try {
                while (true) {
                    val b0 = input.read()
                    if (b0 < 0) break
                    val b1 = input.read()
                    assertEquals("server frames are unmasked", 0, b1 and 0x80)
                    var len = (b1 and 0x7f).toLong()
                    if (len == 126L) len = ((input.read() shl 8) or input.read()).toLong()
                    else if (len == 127L) { len = 0; repeat(8) { len = (len shl 8) or input.read().toLong() } }
                    val payload = ByteArray(len.toInt())
                    var at = 0
                    while (at < payload.size) {
                        val n = input.read(payload, at, payload.size - at)
                        if (n < 0) throw EOFException()
                        at += n
                    }
                    when (val op = b0 and 0x0f) {
                        WsCodec.OP_TEXT -> {
                            val o = JSONObject(String(payload, Charsets.UTF_8))
                            when (o.getString("op")) {
                                "range" -> {
                                    ranges.add(o)
                                    serveFrom?.let { serve(o, it) }
                                }
                                "cancel" -> cancels.add(o)
                            }
                        }
                        else -> controls.add(op to payload)
                    }
                }
            } catch (_: Exception) {
            } finally {
                ended.countDown()
            }
        }

        private fun serve(o: JSONObject, from: ByteArray) {
            val id = o.getLong("reqId")
            var at = o.getLong("start").toInt()
            val end = o.getLong("end").toInt()
            while (at <= end) {
                val n = minOf(chunk, end - at + 1)
                binary(id, from.copyOfRange(at, at + n))
                at += n
            }
            text("""{"op":"end","reqId":$id}""")
        }

        fun register(id: String, size: Long, mime: String) = text("""{"op":"register","streamId":"$id","size":$size,"mime":"$mime"}""")

        fun text(s: String) = send(WsCodec.OP_TEXT, s.toByteArray(Charsets.UTF_8))

        fun binary(id: Long, bytes: ByteArray) =
            send(WsCodec.OP_BINARY, byteArrayOf((id shr 24).toByte(), (id shr 16).toByte(), (id shr 8).toByte(), id.toByte()) + bytes)

        fun send(op: Int, payload: ByteArray) = sendRaw(WsCodec.encodeFrame(op, payload, MASK))

        fun sendRaw(frame: ByteArray) = synchronized(writeLock) {
            runCatching {
                out.write(frame)
                out.flush()
            }
            Unit
        }

        fun awaitEnd(ms: Long) = ended.await(ms, TimeUnit.MILLISECONDS)

        fun close() {
            runCatching { socket.close() }
        }
    }

    companion object {
        private val MASK = byteArrayOf(0x37, 0xfa.toByte(), 0x21, 0x3d)
        private const val DEFAULT_MIME_FOR_TEST = LoopbackMediaProxy.DEFAULT_MIME
    }
}
