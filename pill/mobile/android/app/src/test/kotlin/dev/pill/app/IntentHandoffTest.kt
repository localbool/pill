package dev.pill.app

import dev.pill.app.share.SharePayloadStore.Destination
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A widget's Dictate handoff (`share.intent`), as iOS keeps a Shortcut's (PillCore `IntentHandoffTests`). */
class IntentHandoffTest {
    private class MapStore : IntentHandoff.Store {
        val map = HashMap<String, String>()
        override fun get(key: String): String? = map[key]
        override fun set(key: String, value: String) {
            map[key] = value
        }
        override fun delete(key: String) {
            map.remove(key)
        }
    }

    @Test
    fun takenOnceWithinFiveMinutes() {
        val store = MapStore()
        val handoff = IntentHandoff(IntentHandoff.Action.ASK, "  Plan my week  ", Destination.Project("prj_1", "Pill"), 1_000)
        handoff.save(store)
        assertTrue(store.map.containsKey(KeystoreVault.SHARE_INTENT))
        assertEquals("Plan my week", handoff.prompt)
        assertEquals(handoff, IntentHandoff.take(store, 1_000 + 60_000))
        assertNull("taken once", IntentHandoff.take(store, 1_000 + 60_000))
        assertFalse(store.map.containsKey(KeystoreVault.SHARE_INTENT))
    }

    @Test
    fun aStaleOneIsDroppedAndStillTaken() {
        val store = MapStore()
        IntentHandoff(IntentHandoff.Action.DICTATE, createdAt = 0).save(store)
        assertNull(IntentHandoff.take(store, IntentHandoff.TTL_MS + 1))
        assertFalse("taken even when stale", store.map.containsKey(KeystoreVault.SHARE_INTENT))
        IntentHandoff(IntentHandoff.Action.DICTATE, createdAt = 10 * 60_000L).save(store)
        assertNull("stamped well ahead of the clock", IntentHandoff.take(store, 0))
        IntentHandoff(IntentHandoff.Action.DICTATE, createdAt = 60_000L).save(store)
        assertEquals("a minute ahead is fine", IntentHandoff.Action.DICTATE, IntentHandoff.take(store, 0)?.action)
        IntentHandoff(IntentHandoff.Action.DICTATE, createdAt = 0).save(store)
        assertEquals("five minutes exactly is fine", IntentHandoff.Action.DICTATE, IntentHandoff.take(store, IntentHandoff.TTL_MS)?.action)
    }

    @Test
    fun anUnreadableOneIsTakenAndNothingIsHandedOver() {
        val store = MapStore()
        for (raw in listOf("not json", "{}", "{\"action\":\"pair\",\"createdAt\":0}", "{\"action\":\"dictate\"}", "{\"action\":\"dictate\",\"createdAt\":\"x\"}")) {
            store.map[KeystoreVault.SHARE_INTENT] = raw
            assertNull(raw, IntentHandoff.take(store, 0))
            assertFalse(raw, store.map.containsKey(KeystoreVault.SHARE_INTENT))
        }
        assertNull("nothing waiting", IntentHandoff.take(store, 0))
    }

    @Test
    fun theLinkNeverCarriesThePrompt() {
        assertEquals("pill://intent/ask", IntentHandoff(IntentHandoff.Action.ASK, "secret words", createdAt = 0).link())
        assertEquals("pill://intent/ask?project=prj_1", IntentHandoff(IntentHandoff.Action.ASK, destination = Destination.Project("prj_1", "P"), createdAt = 0).link())
        assertEquals("pill://intent/dictate?project=prj_2", IntentHandoff(IntentHandoff.Action.DICTATE, destination = Destination.Project("prj_2", null), createdAt = 0).link())
        assertEquals("pill://intent/dictate", IntentHandoff(IntentHandoff.Action.DICTATE, destination = Destination.Assistant, createdAt = 0).link())
        assertEquals("pill://intent/inbox", IntentHandoff(IntentHandoff.Action.INBOX, destination = Destination.Project("prj_1", null), createdAt = 0).link())
        assertNull(IntentHandoff(IntentHandoff.Action.ASK, "   ", createdAt = 0).prompt)
        assertNull(IntentHandoff(IntentHandoff.Action.DICTATE, "x", createdAt = 0).prompt)
        assertNull(IntentHandoff(IntentHandoff.Action.INBOX, destination = Destination.Assistant, createdAt = 0).destination)
        assertEquals(IntentHandoff.MAX_PROMPT, IntentHandoff(IntentHandoff.Action.ASK, "a".repeat(IntentHandoff.MAX_PROMPT + 5), createdAt = 0).prompt?.length)
    }

    @Test
    fun aReadThatFailsOrIsKeptForNowStillDeletesTheHandoff() {
        // The vault keeping a value it cannot open now (`VaultRead.Keep` reads as null) still lets it go.
        val kept = MapStore()
        val keptForNow = object : IntentHandoff.Store by kept {
            override fun get(key: String): String? = null
        }
        kept.map[KeystoreVault.SHARE_INTENT] = IntentHandoff.dictate("prj_1", 0).toJson().toString()
        assertNull(IntentHandoff.take(keptForNow, 0))
        assertFalse("deleted though unread", kept.map.containsKey(KeystoreVault.SHARE_INTENT))
        // A read that throws: the error goes on, and the handoff is gone all the same.
        val throws = MapStore()
        val failing = object : IntentHandoff.Store by throws {
            override fun get(key: String): String? = throw IllegalStateException("keystore busy")
        }
        throws.map[KeystoreVault.SHARE_INTENT] = IntentHandoff.dictate(null, 0).toJson().toString()
        try {
            IntentHandoff.take(failing, 0)
            throw AssertionError("the read's error is not swallowed")
        } catch (e: IllegalStateException) {
            assertEquals("keystore busy", e.message)
        }
        assertFalse("deleted though the read threw", throws.map.containsKey(KeystoreVault.SHARE_INTENT))
    }

    @Test
    fun aWidgetsDictateGoesToASafeProjectElseNowhereNamed() {
        val toProject = IntentHandoff.dictate("prj_1", 5)
        assertEquals(IntentHandoff.Action.DICTATE, toProject.action)
        assertEquals(Destination.Project("prj_1", null), toProject.destination)
        assertEquals("pill://intent/dictate?project=prj_1", toProject.link())
        assertEquals(5L, toProject.createdAt)
        for (bad in listOf(null, "", "../x", "a b", "prj/1", "_x", "a".repeat(129))) {
            val h = IntentHandoff.dictate(bad, 0)
            // No destination: Home's new thread, never the Assistant's In-app chat (a Shortcut's default).
            assertNull(bad.toString(), h.destination)
            assertEquals(bad.toString(), "pill://intent/dictate", h.link())
        }
        // Its link reads as the web app reads a Shortcut's, never as a widget's or a notification's.
        assertFalse(DeepLink.isWidgetLink(toProject.link()))
        assertFalse(DeepLink.isNotificationLink(toProject.link()))
    }

    @Test
    fun theJsIsTheContracts() {
        val d = IntentHandoff(IntentHandoff.Action.ASK, "hi", Destination.Project("prj_1", "P"), 7).toJs()
        assertEquals("ask", d.getString("action"))
        assertEquals("hi", d.getString("prompt"))
        assertEquals("project", d.getJSONObject("destination").getString("kind"))
        assertEquals("prj_1", d.getJSONObject("destination").getString("id"))
        assertFalse("createdAt stays native", d.has("createdAt"))
        val dictate = IntentHandoff.dictate(null, 0).toJs()
        assertEquals("dictate", dictate.getString("action"))
        assertFalse(dictate.has("prompt"))
        assertFalse("a widget's Dictate with no project names no place", dictate.has("destination"))
        assertEquals("project", IntentHandoff.dictate("prj_1", 0).toJs().getJSONObject("destination").getString("kind"))
        // Kept, it reads back the same.
        val kept = IntentHandoff(IntentHandoff.Action.ASK, "hi", Destination.Project("prj_1", "P"), 7)
        assertEquals(kept, IntentHandoff.parse(kept.toJson().toString()))
        assertEquals(7L, JSONObject(kept.toJson().toString()).getLong("createdAt"))
    }

    @Test
    fun theKeyIsNativeOnly() {
        assertEquals("share.intent", KeystoreVault.SHARE_INTENT)
        assertTrue(KeystoreVault.isValidKey(KeystoreVault.SHARE_INTENT))
        assertTrue("the web can neither read nor forge one", KeystoreVault.isNativeOnly(KeystoreVault.SHARE_INTENT))
    }
}
