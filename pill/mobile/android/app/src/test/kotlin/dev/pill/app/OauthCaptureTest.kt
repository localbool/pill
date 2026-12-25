package dev.pill.app

import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/** The loopback catcher for a sign-in's return, over real sockets: the desktop's matrix (`oauth_capture.rs`). */
class OauthCaptureTest {
    private val now = AtomicLong(1_000)
    private val events = LinkedBlockingQueue<OauthCapture.Event>()
    private val capture = OauthCapture(now::get) { events.add(it) }

    @After
    fun stop() = capture.pageLeft()

    private fun ask(host: String = "127.0.0.1", port: Int = 0, state: String = STATE): OauthCapture.Ask =
        OauthCapture.check(host, port.toDouble(), PATH, state, null).first!!

    private fun listening(ask: OauthCapture.Ask): OauthCapture.Started.Listening {
        val started = capture.start(ask)
        assertTrue("$started", started is OauthCapture.Started.Listening)
        return started as OauthCapture.Started.Listening
    }

    private fun event(): OauthCapture.Event = events.poll(5, TimeUnit.SECONDS) ?: throw AssertionError("nobody told")

    private fun nobodyTold() = assertNull(events.poll(100, TimeUnit.MILLISECONDS))

    private fun send(port: Int, raw: ByteArray): String = Socket(InetAddress.getByName("127.0.0.1"), port).use { s ->
        s.soTimeout = 5_000
        s.getOutputStream().run {
            write(raw)
            flush()
        }
        String(s.getInputStream().readBytes(), Charsets.UTF_8)
    }

    private fun send(port: Int, raw: String): String = send(port, raw.toByteArray())

    private fun get(port: Int, target: String): String = send(port, "GET $target HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nAccept: text/html\r\n\r\n")

    private fun status(response: String): Int = response.split(' ')[1].toInt()

    private fun isClosed(port: Int): Boolean = runCatching { Socket(InetAddress.getByName("127.0.0.1"), port).close() }.isFailure

    @Test
    fun aReturnIsCaughtOnceAndThePortLetGo() {
        val (id, port) = listening(ask())
        val page = get(port, GOOD)
        assertEquals(200, status(page))
        assertTrue(page.startsWith("HTTP/1.1 200 OK\r\n"))
        assertTrue(page.contains("<h1>Sign-in received</h1>") && page.endsWith("</html>"))
        val event = event()
        assertEquals(id, event.id)
        assertEquals(OauthCapture.Kind.CAUGHT, event.kind)
        assertEquals("as the browser sent it", GOOD.substringAfter('?'), event.query)
        assertTrue("single use", isClosed(port))
        assertFalse("nothing left to cancel", capture.cancel(id))
        nobodyTold()
    }

    @Test
    fun itListensOnLoopbackAlone() {
        val port = listening(ask()).port
        for (address in NetworkInterface.getNetworkInterfaces().toList().filter { !it.isLoopback }.flatMap { it.inetAddresses.toList() }) {
            val reached = runCatching { Socket().use { it.connect(InetSocketAddress(address, port), 200) } }.isSuccess
            assertFalse("listens on $address", reached)
        }
    }

    @Test
    fun aWrongStateIsRefusedAndTheRightOneStillTaken() {
        val port = listening(ask()).port
        for (query in listOf(
            "", "?code=x", "?code=x&state=", "?code=x&state=${STATE.dropLast(1)}4", "?code=x&state=${STATE}x", "?code=x&state=${STATE.drop(1)}",
            "?code=x&State=$STATE", "?code=x&state=$STATE&state=$STATE", "?code=x&state=wrong&state=$STATE", "?state=$STATE", "?state=$STATE&code=&error=",
        )) {
            val refused = get(port, PATH + query)
            assertEquals(query, 400, status(refused))
            assertTrue(refused.endsWith("\r\n\r\nBad Request"))
            assertFalse(refused.contains(STATE))
        }
        nobodyTold()
        assertEquals(200, status(get(port, GOOD)))
        assertEquals(OauthCapture.Kind.CAUGHT, event().kind)
    }

    @Test
    fun aStateIsReadAsAFormEncodesIt() {
        assertTrue(OauthCapture.isReturn("state=a%2B%2F%3Db&code=1", "a+/=b"))
        assertFalse("a bare + is a space", OauthCapture.isReturn("state=a+/=b&code=1", "a+/=b"))
    }

    @Test
    fun onlyAGetOfThePathOnThisDeviceIsAReturn() {
        val port = listening(ask()).port
        val own = "Host: 127.0.0.1:$port\r\n"
        for ((raw, want) in listOf(
            "POST $GOOD HTTP/1.1\r\n${own}Content-Length: 2\r\n\r\nhi" to 405,
            "HEAD $GOOD HTTP/1.1\r\n$own\r\n" to 405,
            "GET /favicon.ico HTTP/1.1\r\n$own\r\n" to 404,
            "GET $PATH/?state=$STATE HTTP/1.1\r\n$own\r\n" to 404,
            "GET http://127.0.0.1:$port$GOOD HTTP/1.1\r\n$own\r\n" to 400,
            "GET $GOOD HTTP/1.1\r\n\r\n" to 400,
            "GET $GOOD HTTP/1.1\r\nHost: evil.example:$port\r\n\r\n" to 400,
            "GET $GOOD HTTP/1.1\r\nHost: localhost.evil.example:$port\r\n\r\n" to 400,
            "GET $GOOD HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n" to 400,
            "GET $GOOD HTTP/1.1\r\n$own$own\r\n" to 400,
            "GET $GOOD\r\n$own\r\n" to 400,
            "GET $GOOD HTTP/1.9\r\n$own\r\n" to 400,
            "nonsense\r\n\r\n" to 400,
        )) {
            val refused = send(port, raw)
            assertEquals(raw, want, status(refused))
            assertEquals(want == 405, refused.contains("\r\nAllow: GET\r\n"))
        }
        nobodyTold()
        assertEquals(200, status(send(port, "GET $GOOD HTTP/1.1\r\nhOsT: LOCALHOST:$port\r\n\r\n")))
        assertTrue(OauthCapture.isOwnHost("localhost", 80) && OauthCapture.isOwnHost("[::1]:80", 80) && !OauthCapture.isOwnHost("localhost", 5000))
    }

    @Test
    fun anOversizedQueryOrHeadIsRefused() {
        val port = listening(ask()).port
        fun of(length: Int): String = "state=$STATE&code=".let { "$PATH?$it${"c".repeat(length - it.length)}" }
        assertEquals(414, status(get(port, of(OauthCapture.MAX_QUERY + 1))))
        assertEquals(431, status(get(port, of(OauthCapture.MAX_HEAD + 1))))
        nobodyTold()
        assertEquals(200, status(get(port, of(OauthCapture.MAX_QUERY))))
        assertEquals(OauthCapture.MAX_QUERY, event().query!!.length)
    }

    @Test
    fun aCookieOfAnyBytesDoesNotSpoilTheReturn() {
        val port = listening(ask()).port
        fun with(header: ByteArray) = "GET $GOOD HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n".toByteArray() + header + "\r\n\r\n".toByteArray()
        assertEquals("a second Host, whatever it holds", 400, status(send(port, with("HOST: ".toByteArray() + 0xFF.toByte()))))
        assertEquals(200, status(send(port, with("Cookie: other=".toByteArray() + 0xFF.toByte() + 0xFE.toByte()))))
    }

    @Test
    fun aPortAnotherProgramHoldsIsSaidAtOnce() {
        for (held in listOf("127.0.0.1", "0.0.0.0")) {
            ServerSocket(0, 1, InetAddress.getByName(held)).use {
                assertEquals(held, OauthCapture.Started.PortInUse, capture.start(ask(port = it.localPort)))
            }
        }
        nobodyTold()
    }

    /** `[::1]` alone held: a `localhost` redirect may go there. */
    @Test
    fun aLocalhostPortHeldOnIpv6IsInUse() {
        val other = runCatching { ServerSocket(0, 1, InetAddress.getByName("::1")) }.getOrNull()
        assumeTrue("no [::1]", other != null)
        other!!.use {
            assertEquals(OauthCapture.Started.PortInUse, capture.start(ask("localhost", it.localPort)))
            assertTrue("nothing left bound", isClosed(it.localPort))
            assertEquals(it.localPort, listening(ask("127.0.0.1", it.localPort)).port)
        }
    }

    /** The same fixed port, right after a return, a cancel, or a newer sign-in on it. */
    @Test
    fun aFixedPortIsFreeForTheNextSignIn() {
        val port = listening(ask()).port
        repeat(50) {
            assertEquals(200, status(get(port, GOOD)))
            assertEquals(OauthCapture.Kind.CAUGHT, event().kind)
            assertEquals(port, listening(ask("localhost", port)).port)
        }
        val old = listening(ask(port = port))
        assertEquals("the one before is over", OauthCapture.Kind.CANCELLED, event().kind)
        val new = listening(ask(port = port, state = "another"))
        event().let {
            assertEquals(old.id, it.id)
            assertEquals(OauthCapture.Kind.CANCELLED, it.kind)
            assertNotNull(it.detail)
        }
        assertEquals("the old state is nobody's now", 400, status(get(port, GOOD)))
        assertTrue(capture.cancel(new.id))
        assertFalse(capture.cancel(new.id))
        assertEquals(new.id, event().id)
        assertTrue(isClosed(port))
        nobodyTold()
    }

    @Test
    fun itEndsWhenItsTimeRunsOut() {
        val (id, port) = listening(ask())
        now.addAndGet(10 * 60_000L)
        assertEquals("a return too late is refused, or the port closed", true, runCatching { status(get(port, GOOD)) }.getOrDefault(400) == 400)
        event().let {
            assertEquals(id, it.id)
            assertEquals(OauthCapture.Kind.TIMEOUT, it.kind)
            assertNull(it.query)
        }
        assertTrue(isClosed(port))
        nobodyTold()
    }

    @Test
    fun returnsAtOnceAreCaughtOnce() {
        val port = listening(ask()).port
        val caught = AtomicInteger()
        val go = CountDownLatch(1)
        (0 until 8).map {
            thread {
                go.await()
                runCatching { if (status(get(port, GOOD)) == 200) caught.incrementAndGet() }
            }
        }.also { go.countDown() }.forEach { it.join() }
        assertEquals(1, caught.get())
        assertEquals(OauthCapture.Kind.CAUGHT, event().kind)
        nobodyTold()
    }

    /** A browser's spare connections, open and silent, never hold up the return. */
    @Test
    fun silentConnectionsDoNotHoldUpTheReturn() {
        val port = listening(ask()).port
        val spare = (0 until 18).map { Socket(InetAddress.getByName("127.0.0.1"), port) }
        try {
            assertEquals(200, status(get(port, GOOD)))
        } finally {
            spare.forEach { it.close() }
        }
    }

    /** What a frozen app finds once it is back: a request whose browser gave up on it still brought the return. */
    @Test
    fun aBrowserGoneBeforeItsAnswerStillReturned() {
        val port = listening(ask()).port
        Socket(InetAddress.getByName("127.0.0.1"), port).use {
            it.getOutputStream().write("GET $GOOD HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n\r\n".toByteArray())
        }
        assertEquals(GOOD.substringAfter('?'), event().query)
    }

    @Test
    fun aPageThatLeftIsNotTold() {
        val port = listening(ask()).port
        // One connected before, its request sent after.
        Socket(InetAddress.getByName("127.0.0.1"), port).use { early ->
            Thread.sleep(100)
            capture.pageLeft()
            early.soTimeout = 5_000
            early.getOutputStream().write("GET $GOOD HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n\r\n".toByteArray())
            assertEquals("never told it was received", 400, status(String(early.getInputStream().readBytes())))
        }
        nobodyTold()
        assertEquals("nor is its port kept from the next page", port, listening(ask(port = port)).port)
    }

    /** The page goes while its return is being taken: not answered as received, and nobody told. */
    @Test
    fun aReturnIsNeverReceivedWithNoPageToTell() {
        val port = listening(ask()).port
        capture.onTaken = { capture.pageLeft() }
        val refused = get(port, GOOD)
        assertEquals(400, status(refused))
        assertTrue(refused.endsWith("\r\n\r\nBad Request"))
        nobodyTold()
    }

    /** Whoever ends the one before, on whatever thread, a start waits for its port: never found in use. */
    @Test
    fun aStartWaitsForAPortStillBeingLetGo() {
        var last = listening(ask())
        repeat(150) { round ->
            val old = last
            val ending = thread {
                when (round % 3) {
                    0 -> capture.cancel(old.id)
                    1 -> runCatching { get(old.port, GOOD) }
                    else -> capture.pageLeft()
                }
            }
            // A page that left takes a start made before it along: that one is asked for again, as the next page would.
            var started = capture.start(ask(port = old.port))
            if (started == OauthCapture.Started.Failed("the page is gone")) started = capture.start(ask(port = old.port))
            assertTrue("round $round: $started", started is OauthCapture.Started.Listening)
            ending.join()
            last = started as OauthCapture.Started.Listening
            // It may have been the new one that the page took along.
            if (!capture.isOpen(last.id)) last = listening(ask(port = old.port))
        }
    }

    /** On the main thread, as a page reloads: it never waits for the port, however long the accept thread takes to let it go. */
    @Test
    fun aPageLeavesAtOnce() {
        val accepting = CountDownLatch(1)
        val woken = CountDownLatch(1)
        val release = CountDownLatch(1)
        capture.acceptOne = { server ->
            accepting.countDown()
            try {
                server.accept()
            } catch (e: IOException) {
                if (server.isClosed) {
                    woken.countDown()
                    release.await(10, TimeUnit.SECONDS)
                }
                throw e
            }
        }
        val (id, port) = listening(ask())
        assertTrue(capture.isOpen(id))
        // Closed before it gets there, the thread would end with nothing to hold it.
        assertTrue(accepting.await(5, TimeUnit.SECONDS))
        try {
            val from = System.nanoTime()
            capture.pageLeft()
            val tookMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - from)
            assertFalse("no return is taken from here on", capture.isOpen(id))
            assertTrue("$tookMs ms", tookMs < 200)
            assertTrue("the accept thread was held all along", woken.await(5, TimeUnit.SECONDS) && release.count == 1L)
        } finally {
            release.countDown()
        }
        assertEquals(port, listening(ask(port = port)).port)
    }

    @Test
    fun whatIsAskedIsChecked() {
        fun wrong(host: String? = "127.0.0.1", port: Double? = 1455.0, path: String? = "/a", state: String? = "s"): String =
            OauthCapture.check(host, port, path, state, null).let { (ask, wrong) -> if (ask == null) wrong else "" }
        assertEquals("", wrong())
        assertEquals("", wrong(host = "localhost", port = 0.0))
        for (host in listOf(null, "", "0.0.0.0", "::", "::1", "[::1]", "192.168.1.5", "127.0.0.2", "LOCALHOST", "localhost.evil.example")) {
            assertEquals("not a loopback host", wrong(host = host))
        }
        for (port in listOf(null, -1.0, 65536.0, 1.5, Double.NaN, Double.POSITIVE_INFINITY)) assertEquals("$port", "not a port", wrong(port = port))
        for (path in listOf(null, "", "callback", "/a?b", "/a#b", "/a b\r\n", "/é", "/" + "a".repeat(512))) assertEquals("not a path", wrong(path = path))
        for (state in listOf(null, "", "a b", "é", "a".repeat(1025))) assertEquals("not a state", wrong(state = state))
        for ((ms, want) in listOf(null to 600_000L, 0.0 to 5_000L, -1.0 to 5_000L, 60_000.0 to 60_000L, Double.POSITIVE_INFINITY to 900_000L, Double.NaN to 600_000L)) {
            assertEquals(want, OauthCapture.check("localhost", 0.0, "/", "s", ms).first!!.ttlMs)
        }
    }

    @Test
    fun thePageIsSelfContainedAndNeverKept() {
        val (head, body) = String(OauthCapture.completion(GOOD.substringAfter('?'))).split("\r\n\r\n", limit = 2)
        val headers = head.split("\r\n")
        for (header in listOf(
            "Content-Type: text/html; charset=utf-8",
            "Cache-Control: no-store",
            "Referrer-Policy: no-referrer",
            "X-Content-Type-Options: nosniff",
            "Connection: close",
            "Content-Length: ${body.toByteArray().size}",
            "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        )) {
            assertTrue(header, header in headers)
        }
        for (loads in listOf("http", "src=", "href", "url(", "<script", "@import", STATE)) assertFalse(loads, body.contains(loads))
        fun title(query: String): String = String(OauthCapture.completion(query)).let { page ->
            assertFalse("nothing sent is said back", page.contains("access_denied") || page.contains("<b>"))
            listOf("Sign-in received", "Sign-in cancelled", "Sign-in failed").filter { "<h1>$it</h1>" in page && "<title>$it</title>" in page }.joinToString()
        }
        assertEquals("Sign-in received", title("code=1&error="))
        for (query in listOf("error=access_denied&state=<b>x</b>", "code=1&error=access_denied")) assertEquals("Sign-in cancelled", title(query))
        for (query in listOf("error=x&code=", "error=x&code=1", "code=1&error=x", "code=", "")) assertEquals("Sign-in failed", title(query))
    }

    @Test
    fun onlyAProvidersHttpsPageIsOpened() {
        val url = "https://auth.example.com/authorize?client_id=x&state=a%2Bb"
        assertEquals(url, OauthLink.authorizeUrl(url))
        assertEquals("a+b", OauthLink.stateOf(url))
        for (text in listOf(null, "", "http://auth.example.com/", "javascript:alert(1)", "intent://x#Intent;end", "pill://oauth-callback", "https://", "https://u:p@auth.example.com/", "https://auth.example.com/ x")) {
            assertNull(text, OauthLink.authorizeUrl(text))
        }
        for (query in listOf("", "?state=", "?state=a&state=b", "?x=1", "#?state=a")) assertNull(query, OauthLink.stateOf("https://auth.example.com/$query"))
    }

    @Test
    fun aLinkBackIsThatSignInsAlone() {
        assertEquals("code=1&state=s", OauthLink.returned("pill://oauth-callback?code=1&state=s", "s"))
        assertEquals("error=access_denied&state=s", OauthLink.returned("PILL://oauth-callback/?error=access_denied&state=s#_=_", "s"))
        for (link in listOf(
            "pill://oauth-callback?code=1&state=t", "pill://oauth-callback?code=1", "pill://oauth-callback?state=s", "pill://oauth-callback?code=1&state=s&state=s",
            "pill://oauth-callback", "pill://oauth-done?code=1&state=s", "pill://oauth-callback.evil?code=1&state=s", "https://oauth-callback?code=1&state=s",
        )) assertNull(link, OauthLink.returned(link, "s"))
        for (link in listOf("pill://oauth-done", "pill://oauth-done/", "Pill://OAuth-Callback?code=1")) assertTrue(link, OauthLink.isReturn(link))
        for (link in listOf("pill://inbox", "pill://oauth", "pill://oauth-done2", "pill://thread/oauth-done", "pill://oauth-callbac\u212A")) assertFalse(link, OauthLink.isReturn(link))
    }

    private companion object {
        const val STATE = "Zt3-xY_9.abcDEF0123456789~stateSTATEstate123"
        const val PATH = "/oauth/callback"
        const val GOOD = "$PATH?code=a%2Fb&state=$STATE&scope=x+y"
    }
}
