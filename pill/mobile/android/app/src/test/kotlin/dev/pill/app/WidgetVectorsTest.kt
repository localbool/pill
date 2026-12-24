package dev.pill.app

import dev.pill.app.widgets.CaptureTarget
import dev.pill.app.widgets.WidgetSizeClass
import dev.pill.app.widgets.WidgetSnapshot
import dev.pill.app.widgets.WidgetText
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The widget parity vectors (`pill/mobile/test-vectors/widget-vectors.json`), found by walking up. */
object WidgetVectors {
    val json: JSONObject by lazy {
        var dir: File? = File("").absoluteFile
        while (dir != null) {
            for (candidate in listOf(File(dir, "test-vectors"), File(dir, "mobile/test-vectors"))) {
                val f = File(candidate, "widget-vectors.json")
                if (f.isFile) return@lazy JSONObject(f.readText(Charsets.UTF_8))
            }
            dir = dir.parentFile
        }
        throw IllegalStateException("widget-vectors.json not found above ${File("").absolutePath}")
    }
}

class WidgetVectorsTest {
    private val v = WidgetVectors.json

    @Test
    fun linksReadAsTheWebClientReadsThem() {
        val links = v.getJSONArray("links")
        assertTrue(links.length() >= 40)
        for (i in 0 until links.length()) {
            val l = links.getJSONObject(i)
            val raw = l.getString("raw")
            assertEquals("isNotificationLink($raw)", l.getBoolean("notification"), DeepLink.isNotificationLink(raw))
            assertEquals("isWidgetLink($raw)", l.getBoolean("widget"), DeepLink.isWidgetLink(raw))
        }
    }

    @Test
    fun buildersWriteTheCanonicalLinkOfEachTarget() {
        val links = v.getJSONArray("links")
        var built = 0
        for (i in 0 until links.length()) {
            val l = links.getJSONObject(i)
            val t = l.optJSONObject("target") ?: continue
            val id = t.optString("id", "")
            val project = if (t.has("project")) t.getString("project") else null
            val link = when (t.getString("kind")) {
                "inboxList" -> DeepLink.inboxListLink()
                "home" -> DeepLink.homeLink()
                "project" -> DeepLink.projectLink(id)
                "new" -> DeepLink.newThreadLink(project)
                "inbox" -> DeepLink.askLink(id, project)
                "thread" -> DeepLink.threadLink(id, project)
                "discussion" -> DeepLink.threadLink(id, project, discussion = true)
                else -> continue
            }
            assertNotNull(l.getString("raw"), link)
            assertTrue("$link is a widget link", DeepLink.isWidgetLink(link!!))
            // The canonical form: lower-case scheme and kind, no trailing slash.
            val raw = l.getString("raw")
            val rest = raw.substring(7)
            val head = rest.takeWhile { it != '/' && it != '?' }
            val canonical = ("pill://" + DeepLink.asciiLower(head) + rest.substring(head.length)).replace("/?", "?").removeSuffix("/")
            assertEquals(canonical, link)
            built++
        }
        assertTrue(built >= 12)
    }

    @Test
    fun buildersRefuseAnUnsafeId() {
        assertNull(DeepLink.projectLink("../x"))
        assertNull(DeepLink.askLink("ask_1", "a b"))
        assertNull(DeepLink.threadLink("_x"))
        assertNull(DeepLink.newThreadLink(""))
        assertEquals("pill://new", DeepLink.newThreadLink(null))
        assertEquals("pill://discussion/thr_1?project=prj_1", DeepLink.threadLink("thr_1", "prj_1", discussion = true))
    }

    /** No bare `pill://dictate`: a widget's Dictate is a trusted native handoff, and no Shortcut link is a widget's. */
    @Test
    fun noBareDictateAndNoIntentLinkIsAWidgetLink() {
        for (link in listOf("pill://dictate", "pill://dictate?project=prj_1", "PILL://DICTATE", "pill://dictate/")) {
            assertFalse(link, DeepLink.isWidgetLink(link))
            assertFalse(link, DeepLink.isNotificationLink(link))
        }
        for (link in listOf("pill://intent/dictate", "pill://intent/dictate?project=prj_1", "pill://intent/ask", "pill://intent/inbox", "pill://share")) {
            assertFalse(link, DeepLink.isWidgetLink(link))
        }
    }

    @Test
    fun shortAgoMatchesTheApp() {
        val cases = v.getJSONArray("shortAgo")
        assertTrue(cases.length() >= 20)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            assertEquals("shortAgo(${c.getLong("at")}, ${c.getLong("now")})", c.getString("out"), WidgetText.shortAgo(c.getLong("at"), c.getLong("now")))
        }
    }

    @Test
    fun countsStepDownByDigits() {
        val cases = v.getJSONArray("countSize")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val family = WidgetText.CountFamily.valueOf(c.getString("family").uppercase())
            val n = c.getInt("count")
            assertEquals("countText($n)", c.getString("text"), WidgetText.countText(n))
            assertEquals("countSize(${family.name}, $n)", c.getInt("size"), WidgetText.countSize(family, n))
        }
    }

    @Test
    fun sizeClassesFollowTheThresholds() {
        val cases = v.getJSONArray("sizeClass")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val w = c.getDouble("w").toFloat()
            val h = c.getDouble("h").toFloat()
            assertEquals("${w}x$h", c.getString("class"), WidgetSizeClass.of(w, h).id)
        }
    }

    @Test
    fun snapshotsDecodeUnderTheContract() {
        val cases = v.getJSONArray("snapshots")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val name = c.getString("name")
            val s = WidgetSnapshot.decode(c.getString("json"))
            if (c.isNull("expect")) {
                assertNull(name, s)
                continue
            }
            val e = c.getJSONObject("expect")
            assertNotNull(name, s)
            s!!
            assertEquals(name, e.getBoolean("paired"), s.paired)
            assertEquals(name, e.getInt("waiting"), s.waitingCount)
            assertEquals(name, e.getInt("blocking"), s.blockingCount)
            assertEquals(name, e.getInt("notices"), s.noticesCount)
            assertEquals(name, e.getInt("asks"), s.asks.size)
            assertEquals(name, e.getInt("running"), s.runningCount)
            assertEquals(name, e.getInt("queued"), s.queuedCount)
            assertEquals(name, e.getInt("lanes"), s.byProject.size)
            assertEquals(name, e.getInt("threads"), s.threads.size)
            assertEquals(name, e.getInt("projects"), s.projects.size)
            assertEquals(name, if (e.isNull("defaultProjectId")) null else e.getString("defaultProjectId"), s.defaultProjectId)
            assertEquals(name, if (e.isNull("firstAskTitle")) null else e.getString("firstAskTitle"), s.asks.firstOrNull()?.title)
            assertEquals(name, e.optBoolean("redacted", false), s.redacted)
            // Times, where the case says (floored, never below 0, Long.MAX_VALUE at and above 2^63 - 1).
            if (e.has("updatedAt")) assertEquals(name, e.getLong("updatedAt"), s.updatedAt)
            if (e.has("firstAskRaisedAt")) assertEquals(name, e.getLong("firstAskRaisedAt"), s.asks[0].raisedAt)
            if (e.has("secondAskRaisedAt")) assertEquals(name, e.getLong("secondAskRaisedAt"), s.asks[1].raisedAt)
            if (e.has("firstThreadStartedAt")) assertEquals(name, e.getLong("firstThreadStartedAt"), s.threads[0].startedAt)
            // App lock: blank names are kept as entries, never dropped.
            if (s.redacted) {
                assertTrue(name, s.asks.all { it.title.isEmpty() } && s.projects.all { it.name.isEmpty() })
                assertEquals(name, "Pill", CaptureTarget.resolve(s, null).name)
            }
            // What is kept is the checked form, and it reads back the same.
            assertEquals(name, s, WidgetSnapshot.decode(s.encode()))
        }
    }

    @Test
    fun captureGoesToTheChosenProjectElseTheMostRecentElseTheAssistant() {
        val busy = WidgetSnapshot.decode(v.getJSONArray("snapshots").getJSONObject(0).getString("json"))!!
        assertEquals("prj_pill", CaptureTarget.resolve(busy, null).projectId)
        assertEquals("New discussion", CaptureTarget.resolve(busy, null).label)
        assertEquals("prj_site", CaptureTarget.resolve(busy, "prj_site").projectId)
        assertEquals("pill.dev site", CaptureTarget.resolve(busy, "prj_site").name)
        // A project no longer open: as if unset.
        assertEquals("prj_pill", CaptureTarget.resolve(busy, "prj_gone").projectId)
        val assistant = CaptureTarget.resolve(busy, CaptureTarget.ASSISTANT_SETTING)
        assertNull(assistant.projectId)
        assertEquals("Assistant", assistant.name)
        assertEquals("New thread", assistant.label)
        assertNull(CaptureTarget.resolve(WidgetSnapshot.decode("{}"), null).projectId)
        assertNull(CaptureTarget.resolve(null, null).projectId)
    }
}
