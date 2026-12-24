package dev.pill.app

import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A reply typed on the lock screen to the assistant's In-app message: the payload's reply field and sound (the sealed
 * `in_app_assistant_quick_reply` vector among them), the channel a push is shown on, the queue the page reads (bound to
 * the paired hub), and the relay that tells the notification how the reply ended.
 */
class QuickReplyTest {
    private companion object {
        const val HUB = "hub_01M9V5TESTHUB0000000000"
        const val OTHER_HUB = "hub_01M9V5OTHERHUB000000000"
    }

    /** A vault whose every read and write fails, as a Keystore locked with the device. */
    private class LockedStore : QuickReplyQueue.Store {
        override fun get(key: String): String? {
            throw IllegalStateException("Keystore locked")
        }
        override fun set(key: String, value: String) {
            throw IllegalStateException("Keystore locked")
        }
        override fun delete(key: String) {
            throw IllegalStateException("Keystore locked")
        }
    }

    /** The vault, as the queue sees it. */
    private class MapStore(paired: String?) : QuickReplyQueue.Store {
        val map = HashMap<String, String>()
        init {
            paired?.let { map[KeystoreVault.PUSH_HUB_ID] = it }
        }
        override fun get(key: String): String? = map[key]
        override fun set(key: String, value: String) {
            map[key] = value
        }
        override fun delete(key: String) {
            map.remove(key)
        }
    }

    private fun vector(name: String) = Vectors.json.getJSONArray("vectors").let { a -> (0 until a.length()).map { a.getJSONObject(it) }.single { it.getString("name") == name } }

    @Test
    fun theSealedInAppVectorOpensToAPrivateReplyableNotification() {
        val v = vector("in_app_assistant_quick_reply")
        val json = PushCrypto.open(v.getString("device_sk"), v.getString("hub_id"), v.getString("device_id"), v.getString("ct"))
        assertEquals(v.getString("plaintext"), json)
        val p = PushPayload.parse(json)!!
        assertEquals("in_app_assistant", p.kind)
        assertEquals("subtle", p.sound)
        // Private previews: the hub's "New message", never the words.
        assertEquals("New message", p.body)
        assertEquals("Robin", PushPayload.displayTitle(p))
        assertEquals(QuickReplyAction("In-app", "Reply", "Message Robin"), p.quickReply)
        assertNull(p.quickApprove)
        assertEquals("in_app:thr_01M9V5TESTASSISTANT0000000", PillNotifications.tagFor(p))
    }

    /** `pill.push.v1`'s sounds on Android: `subtle` steps a heads-up channel down to its sibling that sounds without it. */
    @Test
    fun soundMapping() {
        val sound = { name: String -> PushPayload.parse("{\"v\":1,\"id\":\"n\",\"kind\":\"in_app_assistant\",\"sound\":\"$name\"}")!!.sound }
        assertEquals("default", sound("default"))
        assertEquals("subtle", sound("subtle"))
        assertEquals("none", sound("none"))
        assertEquals("default", sound("Subtle"))
        assertEquals(PillNotifications.CHANNEL_ASSISTANT, PillNotifications.channelFor("in_app_assistant"))
        assertEquals(PillNotifications.CHANNEL_ASSISTANT, PillNotifications.channelFor("in_app_assistant", "none"))
        assertEquals(PillNotifications.CHANNEL_ASSISTANT_QUIET, PillNotifications.channelFor("in_app_assistant", "subtle"))
        assertEquals(PillNotifications.CHANNEL_ASKS_BLOCKING, PillNotifications.channelFor("inbox_ask_blocking"))
        assertEquals(PillNotifications.CHANNEL_ASKS_NONBLOCKING, PillNotifications.channelFor("inbox_ask_blocking", "subtle"))
        // Channels that never heads-up are the same either way.
        for (k in listOf("inbox_ask_nonblocking", "inbox_notice", "thread_done", "agent_activity", "agent_ping")) {
            assertEquals(k, PillNotifications.channelFor(k), PillNotifications.channelFor(k, "subtle"))
        }
    }

    @Test
    fun replyUpdateSkipsAChannelTurnedOff() {
        val quiet = PillNotifications.CHANNEL_ASSISTANT_QUIET
        val loud = PillNotifications.CHANNEL_ASSISTANT
        val none = { _: String -> false }
        assertEquals(quiet, PillNotifications.replyUpdateChannel(loud, none))
        assertEquals(quiet, PillNotifications.replyUpdateChannel(null, none))
        // `assistant_quiet` off: the reply's own channel, else `assistant`.
        val quietOff = { c: String -> c == quiet }
        assertEquals(loud, PillNotifications.replyUpdateChannel(loud, quietOff))
        assertEquals(loud, PillNotifications.replyUpdateChannel(null, quietOff))
        assertEquals("custom", PillNotifications.replyUpdateChannel("custom", quietOff))
        // Every one off: nothing of it shows, and the quiet one is named.
        assertEquals(quiet, PillNotifications.replyUpdateChannel(loud) { true })
    }

    @Test
    fun replyChannelRule() {
        assertTrue(PushPayload.isReplyChannel("In-app"))
        assertTrue(PushPayload.isReplyChannel("c".repeat(64)))
        assertTrue(PushPayload.isReplyChannel(" a "))
        assertTrue(PushPayload.isReplyChannel("\uD83D\uDE80".repeat(32)))
        for (bad in listOf("", " ", "   ", "In-app\n", "a\u007f", "a\u0085b", "\t", "c".repeat(65), "\uD83D\uDE80".repeat(33))) {
            assertFalse(bad, PushPayload.isReplyChannel(bad))
        }
        // Only on the assistant's message.
        assertNull(PushPayload.parse("{\"v\":1,\"id\":\"n\",\"kind\":\"inbox_ask_blocking\",\"quick_reply\":{\"channel\":\"In-app\"}}")!!.quickReply)
    }

    @Test
    fun theQueueKeepsWellFormedRepliesAndNeverPastFifty() {
        val now = 1_800_000_000_000L
        var list = emptyList<QuickReplyEntry>()
        val ids = ArrayList<String>()
        repeat(QuickReplyQueue.MAX) {
            val e = QuickReplyEntry(QuickReplyQueue.newClientMsgId(), "In-app", "m$it", now, HUB)
            list = QuickReplyQueue.append(list, e)!!
            ids.add(e.clientMsgId)
        }
        // Full: refused rather than one waiting dropped.
        assertNull(QuickReplyQueue.append(list, QuickReplyEntry(QuickReplyQueue.newClientMsgId(), "In-app", "one more", now, HUB)))
        assertEquals(ids, list.map { it.clientMsgId })
        // Words not worth sending, a channel no reply may name, an id that is not one: never kept.
        for (bad in listOf(
            QuickReplyEntry(QuickReplyQueue.newClientMsgId(), "In-app", " \n\t", now, HUB),
            QuickReplyEntry(QuickReplyQueue.newClientMsgId(), "In-app", "x".repeat(4001), now, HUB),
            QuickReplyEntry(QuickReplyQueue.newClientMsgId(), "In-app\n", "x", now, HUB),
            QuickReplyEntry("short", "In-app", "x", now, HUB),
        )) {
            assertNull(bad.toString(), QuickReplyQueue.append(emptyList(), bad))
        }
        assertEquals(1, QuickReplyQueue.append(emptyList(), QuickReplyEntry(QuickReplyQueue.newClientMsgId(), "In-app", "x".repeat(4000), now, HUB))!!.size)
        // A week old: gone.
        val old = QuickReplyEntry(QuickReplyQueue.newClientMsgId(), "In-app", "old", now - QuickReplyQueue.MAX_AGE_MS - 1, HUB)
        assertEquals(emptyList<QuickReplyEntry>(), QuickReplyQueue.fresh(listOf(old), now))
    }

    @Test
    fun theQueueRoundTripsAsThePageReadsIt() {
        val e = QuickReplyEntry("qr" + "a".repeat(32), "In-app", "On my way\nsoon", 5L, HUB)
        val text = QuickReplyQueue.encode(listOf(e))
        assertEquals(listOf(e), QuickReplyQueue.decode(text))
        val o = JSONArray(text).getJSONObject(0)
        assertEquals(setOf("clientMsgId", "channel", "text", "at", "hubId"), o.keys().asSequence().toSet())
        assertEquals(HUB, QuickReplyQueue.toJson(e).getString("hubId"))
        // Malformed entries are skipped, never the whole queue.
        val mixed = "[{\"clientMsgId\":\"${e.clientMsgId}\",\"channel\":\"In-app\",\"text\":\"ok\",\"at\":1,\"hubId\":\"$HUB\"},{\"clientMsgId\":\"x\"},null,5," +
            "{\"clientMsgId\":\"qr${"b".repeat(32)}\",\"channel\":\"In-app\",\"text\":\"  \",\"at\":1,\"hubId\":\"$HUB\"}]"
        assertEquals(listOf(QuickReplyEntry(e.clientMsgId, "In-app", "ok", 1, HUB)), QuickReplyQueue.decode(mixed))
        assertEquals(emptyList<QuickReplyEntry>(), QuickReplyQueue.decode("not json"))
        assertEquals(emptyList<QuickReplyEntry>(), QuickReplyQueue.decode(null))
        val a = QuickReplyQueue.newClientMsgId()
        assertTrue(Regex("qr[0-9a-f]{32}").matches(a))
        assertTrue(QuickReplyQueue.isClientMsgId(a))
        assertNotEquals(a, QuickReplyQueue.newClientMsgId())
    }

    @Test
    fun theRelaySaysHowEachReplyEndedOnce() = runBlocking {
        val sent = async { QuickReplyRelay.await("qraaaaaaaa", 5_000) { true } }
        val refused = async { QuickReplyRelay.await("qrbbbbbbbb", 5_000) { true } }
        while (!QuickReplyRelay.isWaiting("qraaaaaaaa") || !QuickReplyRelay.isWaiting("qrbbbbbbbb")) yield()
        QuickReplyRelay.settle(listOf("qraaaaaaaa", "qrnotwaited"), listOf("qrbbbbbbbb"))
        assertEquals(QuickReplyRelay.Result.SENT, sent.await())
        assertEquals(QuickReplyRelay.Result.REFUSED, refused.await())
        assertFalse(QuickReplyRelay.isWaiting("qraaaaaaaa"))
        // No answer in time: it waits for the app; a late one changes nothing.
        var told = 0
        assertEquals(QuickReplyRelay.Result.WAITING, QuickReplyRelay.await("qrcccccccc", 20) { told++; true })
        assertEquals(1, told)
        QuickReplyRelay.settle(listOf("qrcccccccc"), emptyList())
        assertFalse(QuickReplyRelay.isWaiting("qrcccccccc"))
    }

    /** No page in the process to tell: none will answer, so the reply waits for the app at once, not after the wait. */
    @Test
    fun theRelayDoesNotWaitWithNoPageToTell() = runBlocking {
        val started = System.nanoTime()
        assertEquals(QuickReplyRelay.Result.WAITING, QuickReplyRelay.await("qrdddddddd", 60_000) { false })
        assertTrue(System.nanoTime() - started < 5_000_000_000L)
        assertFalse(QuickReplyRelay.isWaiting("qrdddddddd"))
    }

    /** Stored before replies were bound to a hub, or with a hub that is not one: dropped, never sent. */
    @Test
    fun anEntryWithoutItsHubIsDropped() {
        val id = "qr" + "a".repeat(32)
        val noHub = "[{\"clientMsgId\":\"$id\",\"channel\":\"In-app\",\"text\":\"ok\",\"at\":1}]"
        assertEquals(emptyList<QuickReplyEntry>(), QuickReplyQueue.decode(noHub))
        for (bad in listOf("null", "5", "\"\"", "\"a b\"", "\"${"h".repeat(129)}\"")) {
            val json = "[{\"clientMsgId\":\"$id\",\"channel\":\"In-app\",\"text\":\"ok\",\"at\":1,\"hubId\":$bad}]"
            assertEquals(bad, emptyList<QuickReplyEntry>(), QuickReplyQueue.decode(json))
        }
        assertNull(QuickReplyQueue.append(emptyList(), QuickReplyEntry(id, "In-app", "ok", 1, "")))
        assertFalse(QuickReplyQueue.isValid(QuickReplyEntry(id, "In-app", "ok", 1, "a b")))
    }

    /** A read gives only the paired hub's replies, and what is stored after it holds no other hub's. */
    @Test
    fun aReadKeepsThePairedHubsRepliesAndPurgesTheRest() {
        val store = MapStore(HUB)
        val queue = QuickReplyQueue(store) { 10L }
        val mine = queue.add(HUB, "In-app", "mine")!!
        store.map[KeystoreVault.PUSH_HUB_ID] = OTHER_HUB
        val theirs = queue.add(OTHER_HUB, "In-app", "theirs")!!
        store.map[KeystoreVault.PUSH_HUB_ID] = HUB
        // No hub paired (or its id unreadable): nothing read, nothing let go of.
        assertEquals(emptyList<QuickReplyEntry>(), queue.forHub(null))
        assertEquals(listOf(mine, theirs), QuickReplyQueue.decode(store.map[KeystoreVault.QR_QUEUE]))
        assertEquals(listOf(mine), queue.forHub(HUB))
        assertEquals(listOf(mine), QuickReplyQueue.decode(store.map[KeystoreVault.QR_QUEUE]))
        assertEquals(emptyList<QuickReplyEntry>(), queue.forHub(OTHER_HUB))
        assertNull(store.map[KeystoreVault.QR_QUEUE])
    }

    @Test
    fun theHubFilterKeepsOnlyThePairedHubs() {
        val mine = QuickReplyEntry(QuickReplyQueue.newClientMsgId(), "In-app", "mine", 1, HUB)
        val theirs = QuickReplyEntry(QuickReplyQueue.newClientMsgId(), "In-app", "theirs", 2, OTHER_HUB)
        val mineToo = QuickReplyEntry(QuickReplyQueue.newClientMsgId(), "In-app", "mine too", 3, HUB)
        val stored = listOf(mine, theirs, mineToo)
        val read = QuickReplyQueue.ofHub(stored, HUB)
        assertEquals(listOf(mine, mineToo), read)
        assertEquals(listOf(mine, mineToo), QuickReplyQueue.decode(QuickReplyQueue.encode(read)))
        assertEquals(listOf(theirs), QuickReplyQueue.ofHub(stored, OTHER_HUB))
        assertEquals(emptyList<QuickReplyEntry>(), QuickReplyQueue.ofHub(stored, "hub_unknown"))
        val arr = JSONArray(QuickReplyQueue.encode(read))
        assertEquals(listOf(HUB, HUB), (0 until arr.length()).map { arr.getJSONObject(it).getString("hubId") })
    }

    /** As `pushRegister` and `pushUnregister` do: the same hub again keeps the replies; another, or unpairing, wipes them. */
    @Test
    fun pairingWithAnotherHubWipesTheReplies() {
        assertFalse(QuickReplyQueue.wipesOnPair(HUB, HUB))
        assertTrue(QuickReplyQueue.wipesOnPair(HUB, OTHER_HUB))
        assertTrue(QuickReplyQueue.wipesOnPair(null, HUB))
        val store = MapStore(HUB)
        val queue = QuickReplyQueue(store) { 10L }
        val kept = queue.add(HUB, "In-app", "kept")!!
        fun pair(hub: String) {
            if (QuickReplyQueue.wipesOnPair(store.get(KeystoreVault.PUSH_HUB_ID), hub)) queue.clear()
            store.set(KeystoreVault.PUSH_HUB_ID, hub)
        }
        pair(HUB)
        assertEquals(listOf(kept), queue.forHub(HUB))
        pair(OTHER_HUB)
        assertNull(store.map[KeystoreVault.QR_QUEUE])
        pair(HUB)
        assertEquals(emptyList<QuickReplyEntry>(), queue.forHub(HUB))
        queue.add(HUB, "In-app", "again")!!
        queue.clear()
        assertNull(store.map[KeystoreVault.QR_QUEUE])
    }

    /** A reply typed on a notification shown for one hub is refused once another, or none, is paired. */
    @Test
    fun aReplyForAHubNoLongerPairedIsRefused() {
        assertEquals(HUB, QuickReplyQueue.captureHub(HUB, HUB))
        assertNull(QuickReplyQueue.captureHub(HUB, OTHER_HUB))
        assertNull(QuickReplyQueue.captureHub(HUB, null))
        assertNull(QuickReplyQueue.captureHub(null, HUB))
        assertNull(QuickReplyQueue.captureHub(null, null))
        assertNull(QuickReplyQueue.captureHub("a b", "a b"))
        // As the receiver keeps it: refused, nothing queued.
        val store = MapStore(OTHER_HUB)
        val queue = QuickReplyQueue(store) { 10L }
        assertNull(queue.add(HUB, "In-app", "hello"))
        assertNull(queue.add(null, "In-app", "hello"))
        assertNull(store.map[KeystoreVault.QR_QUEUE])
        assertNull(QuickReplyQueue(MapStore(null)) { 10L }.add(HUB, "In-app", "hello"))
        assertEquals(OTHER_HUB, queue.add(OTHER_HUB, "In-app", "hello")!!.hubId)
    }

    /** The follow-up of a refused reply opens the chat only on the hub still paired: else Pill, as it is. */
    @Test
    fun aRefusedReplyForAnotherHubOpensPillWithoutItsLink() {
        val link = "pill://thread/thr_a"
        assertEquals(link, QuickReplyQueue.followUpLink(link, HUB, HUB))
        assertNull(QuickReplyQueue.followUpLink(link, HUB, OTHER_HUB))
        assertNull(QuickReplyQueue.followUpLink(link, HUB, null))
        assertNull(QuickReplyQueue.followUpLink(link, null, HUB))
        assertNull(QuickReplyQueue.followUpLink(null, HUB, HUB))
        // As the receiver reads the paired hub.
        assertEquals(OTHER_HUB, QuickReplyQueue(MapStore(OTHER_HUB)) { 10L }.pairedHub())
        assertNull(QuickReplyQueue(MapStore(null)) { 10L }.pairedHub())
    }

    /**
     * A reply typed on a locked device before Android 12 keeps nothing, and its follow-up opens the chat only on the
     * hub still paired: a Keystore that cannot be opened or read while locked reads as none paired, so Pill opens as it
     * is rather than on a link it could not check.
     */
    @Test
    fun aLockedKeystoreFollowUpOpensPillWithoutItsLink() {
        val link = "pill://thread/thr_a"
        val paired = QuickReplyQueue.pairedHubOrNull { QuickReplyQueue(MapStore(HUB)) { 10L } }
        assertEquals(HUB, paired)
        assertEquals(link, QuickReplyQueue.followUpLink(link, HUB, paired))
        val other = QuickReplyQueue.pairedHubOrNull { QuickReplyQueue(MapStore(OTHER_HUB)) { 10L } }
        assertNull(QuickReplyQueue.followUpLink(link, HUB, other))
        val unreadable = QuickReplyQueue.pairedHubOrNull { QuickReplyQueue(LockedStore()) { 10L } }
        assertNull(unreadable)
        assertNull(QuickReplyQueue.followUpLink(link, HUB, unreadable))
        val unopened = QuickReplyQueue.pairedHubOrNull { throw IllegalStateException("Keystore locked") }
        assertNull(unopened)
        assertNull(QuickReplyQueue.followUpLink(link, HUB, unopened))
    }
}
