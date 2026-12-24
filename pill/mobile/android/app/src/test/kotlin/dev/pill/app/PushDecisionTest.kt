package dev.pill.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PushDecisionTest {
    private val hub = "abcdefghijklmnopqrstuvwxyz234567"

    private fun payload(kind: String, collapse: String? = null) =
        PushPayload.parse("{\"v\":1,\"id\":\"ntf_a\",\"kind\":\"$kind\"${collapse?.let { ",\"collapse_id\":\"$it\"" } ?: ""}}")!!

    @Test
    fun ourHubShows() {
        val p = payload("inbox_notice")
        assertEquals(PushDecision.Show(p), PushDecision.decide(hub, hub, "high") { p })
        assertEquals(PushDecision.Show(p), PushDecision.decide(hub, hub, "normal") { p })
        assertEquals(PushDecision.Show(p), PushDecision.decide(hub, hub, null) { p })
    }

    @Test
    fun otherOrMissingHubDropsWithoutOpening() {
        var opened = false
        val open = { opened = true; payload("inbox_notice") }
        assertEquals(PushDecision.Drop, PushDecision.decide("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", hub, "high", open))
        assertEquals(PushDecision.Drop, PushDecision.decide(null, hub, "high", open))
        assertEquals(PushDecision.Drop, PushDecision.decide("", hub, "high", open))
        assertEquals(PushDecision.Drop, PushDecision.decide(hub, null, "high", open))
        assertEquals(PushDecision.Drop, PushDecision.decide(hub.uppercase(), hub, "high", open))
        assertFalse(opened)
    }

    @Test
    fun ourHubButUnreadableFallsBack() {
        assertEquals(PushDecision.Fallback, PushDecision.decide(hub, hub, "high") { null })
        assertEquals(PushDecision.Fallback, PushDecision.decide(hub, hub, "high") { throw PushCryptoException("aead", "x") })
        // A real envelope that does not open (tag flipped) is a fallback, not a drop.
        val bad = Vectors.json.getJSONArray("invalid").getJSONObject(0)
        val d = PushDecision.decide(bad.getString("hub_id"), bad.getString("hub_id"), "high") {
            PushPayload.parse(PushCrypto.open(bad.getString("device_sk"), bad.getString("hub_id"), bad.getString("device_id"), bad.getString("ct")))
        }
        assertEquals(PushDecision.Fallback, d)
    }

    @Test
    fun dismissCancelsByCollapseIdEvenWhenSilent() {
        assertEquals(PushDecision.Dismiss("ask:1"), PushDecision.decide(hub, hub, "silent") { payload("dismiss", "ask:1") })
        assertEquals(PushDecision.Dismiss("ask:1"), PushDecision.decide(hub, hub, "high") { payload("dismiss", "ask:1") })
        assertEquals(PushDecision.Dismiss(null), PushDecision.decide(hub, hub, "high") { payload("dismiss") })
    }

    @Test
    fun silentShowsNoBanner() {
        assertEquals(PushDecision.Drop, PushDecision.decide(hub, hub, "silent") { payload("thread_done") })
    }

    @Test
    fun vectorEnvelopeShows() {
        val v = Vectors.json.getJSONArray("vectors").getJSONObject(0)
        val d = PushDecision.decide(v.getString("hub_id"), v.getString("hub_id"), "high") {
            PushPayload.parse(PushCrypto.open(v.getString("device_sk"), v.getString("hub_id"), v.getString("device_id"), v.getString("ct")))
        }
        assertTrue(d is PushDecision.Show)
        assertEquals("inbox_ask_blocking", (d as PushDecision.Show).payload.kind)
    }
}
