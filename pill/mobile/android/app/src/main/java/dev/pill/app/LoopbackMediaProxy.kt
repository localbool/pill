package dev.pill.app

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.math.BigDecimal
import java.math.BigInteger
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.thread
import kotlin.concurrent.withLock
import org.json.JSONObject

/**
 * The loopback media proxy: `<video>`/`<audio>` in the WebView play a file that
 * lives on a node behind `pill.link` through `http://127.0.0.1:<port>/m/<streamId>?t=<token>`, and the page answers
 * each byte range over one binary WebSocket (`ws://127.0.0.1:<port>/bridge?t=<token>`) from its relay range source.
 *
 * - IPv4 loopback only, a port the OS picks; a 256-bit random token per process, checked in constant time on every
 *   request and upgrade (`403` without it). Nothing here logs: not the token, not a URL, not a byte.
 * - At most `MAX_STREAMS` registered streams (oldest evicted), `MAX_ACTIVE_REQUESTS` ranges in flight,
 *   `MAX_CONNECTIONS` sockets open.
 * - A player that drops its connection (a seek, an abort) is told to the page at once (`cancel`), so the page stops
 *   fetching what nobody reads.
 *
 * Plain Java sockets and threads, no `android.*`: the JVM tests run it as is. The behaviour pinned for all three
 * shells (iOS, Android, desktop) is the shared media-proxy contract; keep them identical.
 */
class LoopbackMediaProxy {
    data class Info(val port: Int, val token: String)

    /** The token, made once for this proxy (kept when the listener is started again). */
    val token: String = newToken()

    private val lock = ReentrantLock()
    /** Signalled whenever a request's queue, state or the bridge changes. */
    private val changed = lock.newCondition()
    @Volatile private var server: ServerSocket? = null
    private val streams = LinkedHashMap<String, Stream>()
    private val requests = HashMap<Long, Req>()
    private var bridge: Bridge? = null
    private var nextReqId = 1L
    private val connections = AtomicInteger(0)
    private val sockets: MutableSet<Socket> = Collections.newSetFromMap(ConcurrentHashMap())
    /** The range the bridge reader is waiting on to drain (over `REQ_HIGH_WATER`), if any. Under `lock`. */
    private var pausedOn: Req? = null
    /** How a connection is taken: `ServerSocket.accept` (tests put a failing one in front of it). */
    @Volatile internal var acceptOne: (ServerSocket) -> Socket = { it.accept() }
    /** The accept loop's thread (tests join it). */
    @Volatile internal var acceptThread: Thread? = null

    private class Stream(val size: Long, val mime: String)

    /**
     * One GET being answered from the page: its socket is written by its connection's thread only. `bridge` is the one
     * it was asked of; only that bridge may feed or end it.
     */
    private class Req(val id: Long, val streamId: String, val bridge: Bridge, val socket: Socket, val status: Int, val start: Long, val end: Long, val size: Long, val mime: String) {
        val expected = end - start + 1
        var delivered = 0L
        var headersQueued = false
        val queue = ArrayDeque<ByteArray>()
        var queuedBytes = 0L
        /** No more bytes come: write what is queued, then close. */
        var closing = false
        /** Close now, dropping what is queued. */
        var aborted = false
        /** No longer in flight (complete, failed or its client gone). */
        var done = false
    }

    private class Bridge(val socket: Socket, private val out: OutputStream) {
        private val writeLock = Any()

        fun send(frame: ByteArray) = synchronized(writeLock) {
            out.write(frame)
            out.flush()
        }

        fun sendText(text: String) = send(WsCodec.encodeFrame(WsCodec.OP_TEXT, text.toByteArray(Charsets.UTF_8)))

        fun close(code: Int?) {
            if (code != null) runCatching { send(WsCodec.encodeFrame(WsCodec.OP_CLOSE, WsCodec.closePayload(code))) }
            runCatching { socket.close() }
        }

        /**
         * A replaced bridge's close, off the caller's thread: the close frame, then this side's half closed. Its
         * reader stops at its next frame (anything it sent is no longer heard). A peer that stopped reading would block
         * the frame's write for good (Java sockets have no write timeout), so the socket is closed outright after
         * `CLOSE_DEADLINE_MS` in any case.
         */
        fun closeInBackground(code: Int) {
            val writer = thread(name = "pill-media-bridge-close", isDaemon = true) {
                runCatching { send(WsCodec.encodeFrame(WsCodec.OP_CLOSE, WsCodec.closePayload(code))) }
                runCatching { socket.shutdownOutput() }
            }
            thread(name = "pill-media-bridge-close-deadline", isDaemon = true) {
                runCatching { writer.join(CLOSE_DEADLINE_MS) }
                runCatching { socket.close() }
            }
        }
    }

    /** Starts the listener if it is not running (idempotent) and says where it is. */
    @Synchronized
    fun start(): Info {
        server?.let { if (!it.isClosed) return Info(it.localPort, token) }
        val listener = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        server = listener
        acceptThread = thread(name = "pill-media-accept", isDaemon = true) { acceptLoop(listener) }
        return Info(listener.localPort, token)
    }

    /** Stops the listener and every connection (tests; the app keeps it for its lifetime). */
    @Synchronized
    fun stop() {
        server?.let { runCatching { it.close() } }
        server = null
        val old = lock.withLock {
            val b = bridge
            bridge = null
            failAllLocked()
            b
        }
        old?.close(null)
        // A weakly consistent walk: connections ending meanwhile drop out of the set as it is read.
        for (socket in sockets) runCatching { socket.close() }
    }

    private fun acceptLoop(listener: ServerSocket) {
        try {
            while (!listener.isClosed) {
                val socket = try {
                    acceptOne(listener)
                } catch (_: IOException) {
                    // Closed by `stop()`: done. Anything else (out of descriptors, a connection reset before it was
                    // taken) passes: wait a little rather than spin, and keep the port.
                    if (listener.isClosed) break
                    Thread.sleep(ACCEPT_RETRY_MS)
                    continue
                }
                if (connections.incrementAndGet() > MAX_CONNECTIONS) {
                    connections.decrementAndGet()
                    runCatching { socket.close() }
                    continue
                }
                sockets.add(socket)
                thread(name = "pill-media-conn", isDaemon = true) {
                    try {
                        handle(socket)
                    } catch (_: Exception) {
                    } finally {
                        runCatching { socket.close() }
                        sockets.remove(socket)
                        connections.decrementAndGet()
                    }
                }
            }
        } catch (_: InterruptedException) {
        } finally {
            // A listener that died is started again by the next `start()`.
            runCatching { listener.close() }
        }
    }

    // ------------------------------------------------------------------------------------------------------ http

    private class Head(val method: String, val path: String, val query: String, val headers: Map<String, String>)

    private class HeadTooLarge : IOException()

    private fun handle(socket: Socket) {
        socket.tcpNoDelay = true
        val input = BufferedInputStream(socket.getInputStream(), 16 * 1024)
        val out = socket.getOutputStream()
        val raw = try {
            readHead(socket, input) ?: return
        } catch (_: HeadTooLarge) {
            out.write(simpleResponse(431))
            out.flush()
            return
        }
        socket.soTimeout = 0
        val head = parseHead(raw) ?: return respond(out, simpleResponse(400))
        if (!tokenMatches(queryValue(head.query, "t"))) return respond(out, simpleResponse(403))
        when {
            head.path == "/bridge" -> bridgeConnection(socket, input, out, head)
            head.path.startsWith("/m/") -> media(socket, input, out, head)
            else -> respond(out, simpleResponse(404))
        }
    }

    private fun respond(out: OutputStream, bytes: ByteArray) {
        out.write(bytes)
        out.flush()
    }

    /** The request head up to `\r\n\r\n` (excluded), or null on EOF or `HEADER_TIMEOUT_MS`. */
    private fun readHead(socket: Socket, input: InputStream): ByteArray? {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(HEADER_TIMEOUT_MS)
        socket.soTimeout = HEADER_TIMEOUT_MS.toInt()
        val buf = ByteArrayOutputStream(512)
        var tail = 0
        while (true) {
            val b = try {
                input.read()
            } catch (_: SocketTimeoutException) {
                return null
            }
            if (b < 0) return null
            if (System.nanoTime() > deadline) return null
            buf.write(b)
            tail = (tail shl 8) or b
            if (tail == 0x0d0a0d0a) {
                val bytes = buf.toByteArray()
                return bytes.copyOf(bytes.size - 4)
            }
            if (buf.size() > MAX_HEADER_BYTES) throw HeadTooLarge()
        }
    }

    private fun parseHead(raw: ByteArray): Head? {
        val lines = String(raw, Charsets.ISO_8859_1).split("\r\n")
        val parts = lines[0].split(' ')
        if (parts.size != 3 || parts[0].isEmpty() || !parts[2].startsWith("HTTP/1.")) return null
        val target = parts[1]
        if (!target.startsWith("/")) return null
        val q = target.indexOf('?')
        val path = if (q < 0) target else target.substring(0, q)
        val query = if (q < 0) "" else target.substring(q + 1)
        val headers = HashMap<String, String>()
        for (line in lines.drop(1)) {
            if (line.isEmpty()) continue
            val colon = line.indexOf(':')
            if (colon <= 0) return null
            val name = line.substring(0, colon).trim().lowercase()
            val value = line.substring(colon + 1).trim()
            headers[name] = headers[name]?.let { "$it, $value" } ?: value
        }
        return Head(parts[0], path, query, headers)
    }

    private fun tokenMatches(given: String?): Boolean {
        val expected = token.toByteArray(Charsets.US_ASCII)
        // isEqual runs over all of its first argument whatever the second: a wrong length still costs a full compare.
        val ok = MessageDigest.isEqual(expected, (given ?: "").toByteArray(Charsets.ISO_8859_1))
        return given != null && ok
    }

    private fun media(socket: Socket, input: InputStream, out: OutputStream, head: Head) {
        val streamId = head.path.substring(3)
        if (streamId.isEmpty() || streamId.contains('/')) return respond(out, simpleResponse(404))
        if (head.method != "GET" && head.method != "HEAD") {
            return respond(out, simpleResponse(405, listOf("Allow" to "GET, HEAD")))
        }
        val stream = lock.withLock { streams[streamId] } ?: return respond(out, simpleResponse(404))
        if (head.method == "HEAD") return respond(out, mediaHead(200, stream.mime, stream.size, null))
        val (status, start, end) = when (val range = parseRange(head.headers["range"], stream.size)) {
            is MediaRange.Full -> {
                if (stream.size == 0L) return respond(out, mediaHead(200, stream.mime, 0, null))
                Triple(200, 0L, stream.size - 1)
            }
            is MediaRange.Partial -> Triple(206, range.start, range.end)
            is MediaRange.Unsatisfiable ->
                return respond(out, simpleResponse(416, listOf("Content-Range" to "bytes */${stream.size}")))
        }
        var refusal = 0
        var req: Req? = null
        val via = lock.withLock {
            val b = bridge
            when {
                streams[streamId] !== stream -> refusal = 404
                b == null || requests.size >= MAX_ACTIVE_REQUESTS -> refusal = 503
                else -> {
                    val id = allocateReqIdLocked()
                    req = Req(id, streamId, b!!, socket, status, start, end, stream.size, stream.mime).also { requests[id] = it }
                }
            }
            b
        }
        val r = req ?: return respond(out, simpleResponse(refusal))
        try {
            via!!.sendText(rangeJson(r.id, streamId, start, end))
        } catch (_: IOException) {
            lock.withLock { failLocked(r, 502) }
        }
        // The bridge is held up by another range whose player is not reading: this one (often the `moov` at the
        // end) must not wait behind it, so that one fails now, as its stall timeout would.
        val released = lock.withLock {
            val stalled = pausedOn
            if (stalled != null && stalled !== r && !stalled.done) {
                failLocked(stalled, 502, abort = true)
                stalled.id
            } else {
                null
            }
        }
        released?.let { id -> runCatching { via!!.sendText(cancelJson(id)) } }
        // The player's side: EOF or an error while the range is in flight is a disconnect, told to the page at once.
        thread(name = "pill-media-watch", isDaemon = true) {
            val sink = ByteArray(1024)
            try {
                while (input.read(sink) >= 0) Unit
            } catch (_: IOException) {
            }
            clientGone(r)
        }
        writeResponse(r, out)
    }

    private fun allocateReqIdLocked(): Long {
        while (true) {
            val id = nextReqId
            nextReqId = if (nextReqId >= 0xFFFF_FFFFL) 1 else nextReqId + 1
            if (!requests.containsKey(id)) return id
        }
    }

    /** Writes what the page sends for `req` as it comes, then closes. */
    private fun writeResponse(req: Req, out: OutputStream) {
        try {
            while (true) {
                val chunk = lock.withLock {
                    while (req.queue.isEmpty() && !req.closing && !req.aborted) changed.await()
                    if (req.aborted) return
                    if (req.queue.isEmpty()) null else req.queue.removeFirst()
                } ?: break
                out.write(chunk)
                lock.withLock {
                    req.queuedBytes -= chunk.size
                    changed.signalAll()
                }
            }
            out.flush()
        } catch (_: IOException) {
            clientGone(req)
        } catch (_: InterruptedException) {
        } finally {
            runCatching { req.socket.close() }
        }
    }

    /** The player closed its socket (or a write failed): the page hears `cancel` at once if the range was in flight. */
    private fun clientGone(req: Req) {
        val tell = lock.withLock {
            val wasInFlight = !req.done
            if (wasInFlight) {
                req.done = true
                requests.remove(req.id)
            }
            req.aborted = true
            changed.signalAll()
            if (wasInFlight) bridge else null
        }
        runCatching { req.socket.close() }
        tell?.let { b -> runCatching { b.sendText(cancelJson(req.id)) } }
    }

    /**
     * Ends `req` unfinished: the status as its whole answer if nothing was sent yet, else the socket closed once what
     * is queued is written (a short body the player sees as a failure), or at once when `abort` (a player not reading).
     * Under `lock`.
     */
    private fun failLocked(req: Req, status: Int, abort: Boolean = false) {
        if (req.done) return
        req.done = true
        requests.remove(req.id)
        if (!req.headersQueued) {
            val bytes = simpleResponse(status)
            req.queue.clear()
            req.queue.addLast(bytes)
            req.queuedBytes = bytes.size.toLong()
            req.headersQueued = true
            req.closing = true
        } else if (abort) {
            req.aborted = true
            runCatching { req.socket.close() }
        } else {
            req.closing = true
        }
        changed.signalAll()
    }

    private fun failAllLocked() {
        requests.values.toList().forEach { failLocked(it, 502) }
    }

    /** Fails the stream's ranges in flight; their ids, to cancel. Under `lock`. */
    private fun failStreamLocked(streamId: String): List<Long> {
        val gone = requests.values.filter { it.streamId == streamId }
        gone.forEach { failLocked(it, 502) }
        return gone.map { it.id }
    }

    // ---------------------------------------------------------------------------------------------------- bridge

    private fun bridgeConnection(socket: Socket, input: InputStream, out: OutputStream, head: Head) {
        val key = head.headers["sec-websocket-key"]?.trim().orEmpty()
        val upgrade = head.headers["upgrade"].orEmpty().split(',').any { it.trim().equals("websocket", ignoreCase = true) }
        val connection = head.headers["connection"].orEmpty().split(',').any { it.trim().equals("upgrade", ignoreCase = true) }
        if (head.method != "GET" || !upgrade || !connection || head.headers["sec-websocket-version"]?.trim() != "13" || key.isEmpty()) {
            return respond(out, simpleResponse(400))
        }
        respond(
            out,
            ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: ${WsCodec.acceptKey(key)}\r\n\r\n").toByteArray(Charsets.ISO_8859_1),
        )
        val me = Bridge(socket, out)
        val old = lock.withLock {
            val previous = bridge
            bridge = me
            // The page connected again: what the old line had in flight is orphaned (no one to cancel it with).
            failAllLocked()
            previous
        }
        // Off this thread: the old page may have stopped reading, and this bridge must start at once.
        old?.closeInBackground(1001)
        try {
            val reader = WsReader(input)
            while (true) {
                val event = reader.next() ?: break
                // Replaced by a newer bridge: nothing more from this one counts (as the other shells).
                if (lock.withLock { bridge !== me }) break
                when (event) {
                    is WsEvent.Text -> event.text?.let { onText(me, it) }
                    is WsEvent.Binary -> onBinary(me, event.data)
                    is WsEvent.Ping -> me.send(WsCodec.encodeFrame(WsCodec.OP_PONG, event.data))
                    is WsEvent.Pong -> Unit
                    is WsEvent.Close -> {
                        me.send(WsCodec.encodeFrame(WsCodec.OP_CLOSE, if (event.payload.size >= 2) event.payload.copyOf(2) else ByteArray(0)))
                        break
                    }
                }
            }
        } catch (e: WsProtocolError) {
            runCatching { me.send(WsCodec.encodeFrame(WsCodec.OP_CLOSE, WsCodec.closePayload(e.code))) }
        } catch (_: IOException) {
        } finally {
            lock.withLock {
                if (bridge === me) {
                    bridge = null
                    failAllLocked()
                }
            }
            runCatching { socket.close() }
        }
    }

    private fun onText(me: Bridge, text: String) {
        val o = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (o.optString("op")) {
            "register" -> {
                val streamId = o.opt("streamId") as? String ?: return
                if (!STREAM_ID.matches(streamId)) return
                val size = integral(o.opt("size")) ?: return
                if (size < 0 || size > MAX_SAFE_INTEGER) return
                val mime = (o.opt("mime") as? String)?.takeIf { MIME_OK.matches(it) } ?: DEFAULT_MIME
                val cancels = lock.withLock {
                    val evicted = ArrayList<Long>()
                    if (streams.remove(streamId) == null && streams.size >= MAX_STREAMS) {
                        val oldest = streams.keys.first()
                        streams.remove(oldest)
                        evicted += failStreamLocked(oldest)
                    }
                    streams[streamId] = Stream(size, mime)
                    evicted
                }
                cancels.forEach { runCatching { me.sendText(cancelJson(it)) } }
            }
            "unregister" -> {
                val streamId = o.opt("streamId") as? String ?: return
                val cancels = lock.withLock {
                    if (streams.remove(streamId) == null) emptyList() else failStreamLocked(streamId)
                }
                cancels.forEach { runCatching { me.sendText(cancelJson(it)) } }
            }
            "end" -> {
                val id = reqIdOf(o) ?: return
                // Complete ranges are gone already: one still here ended short (or empty), which fails it.
                lock.withLock { requests[id]?.takeIf { it.bridge === me }?.let { failLocked(it, 502) } }
            }
            "error" -> {
                val id = reqIdOf(o) ?: return
                val status = integral(o.opt("status"))?.takeIf { it in 400..599 }?.toInt() ?: 502
                lock.withLock { requests[id]?.takeIf { it.bridge === me }?.let { failLocked(it, status) } }
            }
        }
    }

    private fun onBinary(me: Bridge, data: ByteArray) {
        if (data.size < 4) return
        val id = ByteBuffer.wrap(data, 0, 4).int.toLong() and 0xFFFF_FFFFL
        var stalled = false
        lock.withLock {
            val req = requests[id]?.takeIf { it.bridge === me } ?: return
            val take = minOf((data.size - 4).toLong(), req.expected - req.delivered)
            if (take <= 0) return
            // Backpressure: wait for the player to read, but never hold up the other ranges for long.
            var wait = TimeUnit.MILLISECONDS.toNanos(STALL_TIMEOUT_MS)
            try {
                while (!req.done && req.queuedBytes > 0 && req.queuedBytes + take > REQ_HIGH_WATER && wait > 0) {
                    pausedOn = req
                    wait = changed.awaitNanos(wait)
                }
            } finally {
                if (pausedOn === req) pausedOn = null
            }
            if (req.done) return
            if (req.queuedBytes > 0 && req.queuedBytes + take > REQ_HIGH_WATER) {
                failLocked(req, 502, abort = true)
                stalled = true
                return@withLock
            }
            if (!req.headersQueued) {
                val range = if (req.status == 206) "bytes ${req.start}-${req.end}/${req.size}" else null
                val headBytes = mediaHead(req.status, req.mime, req.expected, range)
                req.queue.addLast(headBytes)
                req.queuedBytes += headBytes.size
                req.headersQueued = true
            }
            val body = data.copyOfRange(4, 4 + take.toInt())
            req.queue.addLast(body)
            req.queuedBytes += body.size
            req.delivered += take
            if (req.delivered == req.expected) {
                req.done = true
                req.closing = true
                requests.remove(req.id)
            }
            changed.signalAll()
        }
        if (stalled) runCatching { me.sendText(cancelJson(id)) }
    }

    /** The id of the range the bridge reader waits on now (tests). */
    internal fun pausedOnForTest(): Long? = lock.withLock { pausedOn?.id }

    companion object {
        const val MAX_STREAMS = 64
        const val MAX_ACTIVE_REQUESTS = 16
        const val MAX_CONNECTIONS = 64
        const val MAX_HEADER_BYTES = 16 * 1024
        const val HEADER_TIMEOUT_MS = 10_000L
        const val MAX_WS_MESSAGE = 16 * 1024 * 1024
        const val REQ_HIGH_WATER = 4L * 1024 * 1024
        const val STALL_TIMEOUT_MS = 2_000L
        /** How long `accept` waits after a failure that is not the listener closing. */
        const val ACCEPT_RETRY_MS = 50L
        /** How long a replaced bridge gets to take its close frame before its socket is closed outright. */
        const val CLOSE_DEADLINE_MS = 2_000L
        const val DEFAULT_MIME = "application/octet-stream"
        private const val MAX_SAFE_INTEGER = (1L shl 53) - 1
        private val STREAM_ID = Regex("^[A-Za-z0-9_-]{1,128}$")
        private val MIME_OK = Regex("^[\\x20-\\x7e]{1,255}$")

        /** The app's one proxy, started on first `mediaProxyInfo`. */
        val shared: LoopbackMediaProxy by lazy { LoopbackMediaProxy() }

        private fun newToken(): String {
            val bytes = ByteArray(32)
            SecureRandom().nextBytes(bytes)
            return bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }
        }

        internal fun rangeJson(id: Long, streamId: String, start: Long, end: Long) =
            "{\"op\":\"range\",\"reqId\":$id,\"streamId\":\"$streamId\",\"start\":$start,\"end\":$end}"

        internal fun cancelJson(id: Long) = "{\"op\":\"cancel\",\"reqId\":$id}"

        private fun reqIdOf(o: JSONObject): Long? = integral(o.opt("reqId"))?.takeIf { it in 1..0xFFFF_FFFFL }

        /** A JSON number that is a whole number, as a Long; null for anything else. */
        private fun integral(v: Any?): Long? = when (v) {
            is Int -> v.toLong()
            is Long -> v
            is Double -> if (v.isFinite() && v == Math.floor(v) && Math.abs(v) <= MAX_SAFE_INTEGER) v.toLong() else null
            is Float -> integral(v.toDouble())
            is BigDecimal -> runCatching { v.longValueExact() }.getOrNull()
            is BigInteger -> runCatching { v.longValueExact() }.getOrNull()
            else -> null
        }

        /** The value of the first `name` in a query (`a=1&t=…`), raw; null when there is none. */
        internal fun queryValue(query: String, name: String): String? {
            if (query.isEmpty()) return null
            for (pair in query.split('&')) {
                val eq = pair.indexOf('=')
                val key = if (eq < 0) pair else pair.substring(0, eq)
                if (key == name) return if (eq < 0) "" else pair.substring(eq + 1)
            }
            return null
        }

        internal fun reason(status: Int) = when (status) {
            200 -> "OK"
            206 -> "Partial Content"
            400 -> "Bad Request"
            403 -> "Forbidden"
            404 -> "Not Found"
            405 -> "Method Not Allowed"
            416 -> "Range Not Satisfiable"
            431 -> "Request Header Fields Too Large"
            500 -> "Internal Server Error"
            502 -> "Bad Gateway"
            503 -> "Service Unavailable"
            504 -> "Gateway Timeout"
            else -> "Error"
        }

        /** A bodiless answer: the status, any `extra` headers, then `Content-Length: 0`, no-store, close. */
        internal fun simpleResponse(status: Int, extra: List<Pair<String, String>> = emptyList()): ByteArray {
            val sb = StringBuilder("HTTP/1.1 $status ${reason(status)}\r\n")
            extra.forEach { (k, v) -> sb.append(k).append(": ").append(v).append("\r\n") }
            sb.append("Content-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")
            return sb.toString().toByteArray(Charsets.ISO_8859_1)
        }

        /** The head of a 200/206 (and HEAD) answer, in the order the shared media-proxy contract pins. */
        internal fun mediaHead(status: Int, mime: String, length: Long, contentRange: String?): ByteArray {
            val sb = StringBuilder("HTTP/1.1 $status ${reason(status)}\r\n")
            sb.append("Content-Type: ").append(mime).append("\r\n")
            sb.append("Content-Length: ").append(length).append("\r\n")
            if (contentRange != null) sb.append("Content-Range: ").append(contentRange).append("\r\n")
            // `sandbox`: whatever type a page registers, opening the URL never runs it as a page of this origin.
            sb.append("Accept-Ranges: bytes\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n")
            sb.append("Content-Security-Policy: sandbox\r\nConnection: close\r\n\r\n")
            return sb.toString().toByteArray(Charsets.ISO_8859_1)
        }
    }
}

// --------------------------------------------------------------------------------------------------------- ranges

/** What a `Range` header asks of a file of a given size. */
sealed class MediaRange {
    /** No range (or a unit other than bytes): the whole file, `200`. */
    object Full : MediaRange()
    /** `206` for `[start, end]`, both inclusive, `end` clamped to the last byte. */
    data class Partial(val start: Long, val end: Long) : MediaRange()
    /** `416`. */
    object Unsatisfiable : MediaRange()
}

private val DIGITS = Regex("^[0-9]{1,18}$")

/** Reads `Range: bytes=a-b | a- | -n` against `size` (the first range of a list), as the shared media-proxy contract pins. */
fun parseRange(header: String?, size: Long): MediaRange {
    val h = header?.trim() ?: return MediaRange.Full
    if (h.length < 6 || !h.substring(0, 6).equals("bytes=", ignoreCase = true)) return MediaRange.Full
    if (size <= 0) return MediaRange.Unsatisfiable
    val spec = h.substring(6).split(',')[0].trim()
    val dash = spec.indexOf('-')
    if (dash < 0) return MediaRange.Unsatisfiable
    // Only the whole spec is trimmed: `bytes=0 -1` is 416, as in the other shells.
    val a = spec.substring(0, dash)
    val b = spec.substring(dash + 1)
    return when {
        a.isEmpty() -> {
            if (!DIGITS.matches(b)) return MediaRange.Unsatisfiable
            val n = b.toLong()
            if (n == 0L) MediaRange.Unsatisfiable else MediaRange.Partial(maxOf(0L, size - n), size - 1)
        }
        !DIGITS.matches(a) -> MediaRange.Unsatisfiable
        b.isEmpty() -> {
            val start = a.toLong()
            if (start >= size) MediaRange.Unsatisfiable else MediaRange.Partial(start, size - 1)
        }
        !DIGITS.matches(b) -> MediaRange.Unsatisfiable
        else -> {
            val start = a.toLong()
            val end = b.toLong()
            if (start > end || start >= size) MediaRange.Unsatisfiable else MediaRange.Partial(start, minOf(end, size - 1))
        }
    }
}

// ------------------------------------------------------------------------------------------------------ websocket

/** A frame broke RFC 6455 (or a message was too large): the close code to answer with. */
class WsProtocolError(val code: Int) : IOException("websocket close $code")

sealed class WsEvent {
    /** A whole text message; `text` is null when it was not valid UTF-8. */
    class Text(val text: String?) : WsEvent()
    class Binary(val data: ByteArray) : WsEvent()
    class Ping(val data: ByteArray) : WsEvent()
    object Pong : WsEvent()
    class Close(val payload: ByteArray) : WsEvent()
}

object WsCodec {
    const val OP_CONTINUATION = 0
    const val OP_TEXT = 1
    const val OP_BINARY = 2
    const val OP_CLOSE = 8
    const val OP_PING = 9
    const val OP_PONG = 10
    private const val GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

    fun acceptKey(key: String): String =
        Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key.trim() + GUID).toByteArray(Charsets.ISO_8859_1)))

    fun closePayload(code: Int) = byteArrayOf((code shr 8).toByte(), code.toByte())

    /** One frame: unmasked (the server's) when `mask` is null, else masked with it (a client's). */
    fun encodeFrame(opcode: Int, payload: ByteArray, mask: ByteArray? = null, fin: Boolean = true): ByteArray {
        val out = ByteArrayOutputStream(payload.size + 14)
        out.write((if (fin) 0x80 else 0) or opcode)
        val m = if (mask != null) 0x80 else 0
        when {
            payload.size < 126 -> out.write(m or payload.size)
            payload.size <= 0xFFFF -> {
                out.write(m or 126)
                out.write(payload.size shr 8)
                out.write(payload.size and 0xff)
            }
            else -> {
                out.write(m or 127)
                val len = payload.size.toLong()
                for (shift in 56 downTo 0 step 8) out.write((len shr shift).toInt() and 0xff)
            }
        }
        if (mask == null) {
            out.write(payload)
        } else {
            out.write(mask, 0, 4)
            out.write(ByteArray(payload.size) { i -> (payload[i].toInt() xor mask[i and 3].toInt()).toByte() })
        }
        return out.toByteArray()
    }
}

/** Reads a client's frames into messages: masking, 16/64-bit lengths, fragments, control frames between them. */
class WsReader(private val input: InputStream, private val maxMessage: Int = LoopbackMediaProxy.MAX_WS_MESSAGE) {
    private var messageOpcode = -1
    private var message: ByteArrayOutputStream? = null

    /** The next message or control frame; null when the socket ended cleanly between frames. */
    fun next(): WsEvent? {
        while (true) {
            val b0 = input.read()
            if (b0 < 0) return null
            val b1 = readByte()
            val fin = b0 and 0x80 != 0
            if (b0 and 0x70 != 0) throw WsProtocolError(1002)
            val opcode = b0 and 0x0f
            if (b1 and 0x80 == 0) throw WsProtocolError(1002)
            var len = (b1 and 0x7f).toLong()
            if (len == 126L) {
                len = readBig(2)
            } else if (len == 127L) {
                len = readBig(8)
                if (len < 0) throw WsProtocolError(1002)
            }
            val control = opcode >= 8
            if (control) {
                if (opcode > WsCodec.OP_PONG || !fin || len > 125) throw WsProtocolError(1002)
            } else if (opcode > WsCodec.OP_BINARY) {
                throw WsProtocolError(1002)
            }
            if (!control && (message?.size() ?: 0) + len > maxMessage) throw WsProtocolError(1009)
            val mask = readFully(4)
            val payload = readFully(len.toInt())
            for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i and 3].toInt()).toByte()
            when (opcode) {
                WsCodec.OP_CLOSE -> return WsEvent.Close(payload)
                WsCodec.OP_PING -> return WsEvent.Ping(payload)
                WsCodec.OP_PONG -> return WsEvent.Pong
                WsCodec.OP_CONTINUATION -> {
                    val open = message ?: throw WsProtocolError(1002)
                    open.write(payload)
                    if (fin) {
                        message = null
                        return whole(messageOpcode, open.toByteArray())
                    }
                }
                else -> {
                    if (message != null) throw WsProtocolError(1002)
                    if (fin) return whole(opcode, payload)
                    messageOpcode = opcode
                    message = ByteArrayOutputStream().also { it.write(payload) }
                }
            }
        }
    }

    private fun whole(opcode: Int, data: ByteArray): WsEvent =
        if (opcode == WsCodec.OP_TEXT) WsEvent.Text(utf8(data)) else WsEvent.Binary(data)

    private fun utf8(data: ByteArray): String? = runCatching {
        Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(data)).toString()
    }.getOrNull()

    private fun readByte(): Int {
        val b = input.read()
        if (b < 0) throw EOFException()
        return b
    }

    private fun readBig(n: Int): Long {
        var v = 0L
        repeat(n) { v = (v shl 8) or readByte().toLong() }
        return v
    }

    private fun readFully(n: Int): ByteArray {
        val out = ByteArray(n)
        var at = 0
        while (at < n) {
            val got = input.read(out, at, n - at)
            if (got < 0) throw EOFException()
            at += got
        }
        return out
    }
}
