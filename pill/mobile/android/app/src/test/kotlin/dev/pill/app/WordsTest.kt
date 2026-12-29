package dev.pill.app

import dev.pill.app.share.SharePayloadStore
import dev.pill.app.widgets.CaptureTarget
import dev.pill.app.widgets.TextMetrics
import dev.pill.app.widgets.WidgetFixtures
import dev.pill.app.widgets.WidgetKind
import dev.pill.app.widgets.WidgetPlan
import dev.pill.app.widgets.WidgetSizeClass
import dev.pill.app.widgets.WidgetState
import dev.pill.app.widgets.WidgetText
import dev.pill.app.widgets.WidgetWords
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/**
 * The app's words in its three languages, read from the tables themselves: the English defaults of the pure classes are
 * the English table's, a value put into Chinese gets its space, and the widgets' layout holds in Chinese.
 */
class WordsTest {
    private val now = 1_797_791_400_000L

    /** A language's `<string>`s as Android reads them: outer quotes kept what is inside, `\'` an apostrophe. */
    private fun table(dir: String): Map<String, String> = listOf("strings.xml", "widget_strings.xml").flatMap { f ->
        val file = listOf(File(dir, f), File("app/$dir", f)).first { it.exists() }
        val all = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file).getElementsByTagName("string")
        (0 until all.length).map { all.item(it) }.map { it.attributes.getNamedItem("name").nodeValue to it.textContent.removeSurrounding("\"").replace("\\'", "'") }
    }.toMap()

    private val english = table("src/main/res/values")
    private val simplified = table("src/chinese/res/values-zh-rCN")
    private val traditional = table("src/chinese/res/values-zh-rTW")

    /** As `widgetWords` (WidgetUi.kt) reads them. */
    private fun widgetWords(t: Map<String, String>) = WidgetWords(
        waiting = t.getValue("widget_waiting"), running = t.getValue("widget_running"), notices = t.getValue("widget_notices"),
        queued = t.getValue("widget_queued"), blocking = t.getValue("widget_blocking"), nonBlocking = t.getValue("widget_non_blocking"),
        home = t.getValue("widget_home"), project = t.getValue("widget_project"), assistant = t.getValue("assistant"),
        newThread = t.getValue("widget_new_thread"), newDiscussion = t.getValue("widget_new_discussion"),
        untitledThread = t.getValue("widget_untitled_thread"), dictate = t.getValue("widget_dictate"), type = t.getValue("widget_type"),
        separator = t.getValue("name_separator"), now = t.getValue("widget_ago_now"), minutes = t.getValue("widget_ago_minutes"),
        hours = t.getValue("widget_ago_hours"), days = t.getValue("widget_ago_days"), weeks = t.getValue("widget_ago_weeks"),
        months = t.getValue("widget_ago_months"), years = t.getValue("widget_ago_years"),
    )

    @Test
    fun theEnglishDefaultsAreTheEnglishTable() {
        assertEquals(WidgetWords.ENGLISH, widgetWords(english))
        assertEquals(
            SharePayloadStore.KindWords.ENGLISH,
            SharePayloadStore.KindWords(
                english.getValue("share_kind_photo"), english.getValue("share_kind_file"), english.getValue("share_kind_audio"),
                english.getValue("share_kind_link"), english.getValue("share_kind_text"), english.getValue("name_separator"),
            ),
        )
        assertEquals("Assistant", english["assistant"])
        val page = OauthCapture.PageWords.ENGLISH
        assertEquals(english["html_lang"], page.lang)
        assertEquals(english["sign_in_received"] to english["sign_in_return"], page.received)
        assertEquals(english["sign_in_cancelled"] to english["sign_in_return"], page.cancelled)
        assertEquals(english["sign_in_failed"] to english["sign_in_failed_line"], page.failed)
        assertEquals(PushPayload.APPROVE, english["action_approve"])
        assertEquals(PushPayload.DECLINE, english["action_decline"])
        assertEquals(PushPayload.REPLY, english["action_reply"])
        assertEquals(PushPayload.MESSAGE, english["reply_placeholder"])
    }

    @Test
    fun aValueInChineseGetsASpaceBesideLatinAndDigitsAlone() {
        assertEquals("搜索 12 个项目", Say.fill("搜索%1\$s个项目", "12"))
        assertEquals("999+ 个等待中", Say.fill("%1\$s个等待中", "999+"))
        assertEquals("到 Pill", Say.fill("到%1\$s", "Pill"))
        assertEquals("到发布检查", Say.fill("到%1\$s", "发布检查"))
        assertEquals("到“Pill”", Say.fill("到“%1\$s”", "Pill"))
        // A name's bidi marks are looked through.
        assertEquals("到 \u2068Pill\u2069", Say.fill("到%1\$s", "\u2068Pill\u2069"))
        // English is left as it is written, a name with a placeholder in it too.
        assertEquals("Search 12 projects", Say.fill("Search %1\$s projects", "12"))
        assertEquals("12m", Say.fill("%1\$sm", "12"))
        assertEquals(" in %1\$s", Say.fill(" in %1\$s", "%1\$s"))
        assertEquals("b, a", Say.fill("%2\$s, %1\$s", "a", "b"))
    }

    @Test
    fun saveReadsWholeInEachLanguage() {
        fun save(t: Map<String, String>, place: String) = t.getValue("share_save") + Say.fill(t.getValue("share_save_place"), place)
        assertEquals("Save draft in Pill", save(english, "Pill"))
        assertEquals("保存草稿到 Pill", save(simplified, "Pill"))
        assertEquals("儲存草稿到發布檢查", save(traditional, "發布檢查"))
    }

    @Test
    fun theClockAndNamesInChinese() {
        val cn = widgetWords(simplified)
        val tw = widgetWords(traditional)
        fun ago(ms: Long, w: WidgetWords) = WidgetText.shortAgo(now - ms, now, w)
        val minute = 60_000L
        val day = 24 * 60 * minute
        assertEquals(listOf("刚刚", "12 分钟", "3 小时", "2 天", "3 周", "4 个月", "1 年"), listOf(5L, 12 * minute, 180 * minute, 2 * day, 21 * day, 121 * day, 366 * day).map { ago(it, cn) })
        assertEquals(listOf("剛剛", "12 分鐘", "3 小時", "2 天", "3 週", "4 個月", "1 年"), listOf(5L, 12 * minute, 180 * minute, 2 * day, 21 * day, 121 * day, 366 * day).map { ago(it, tw) })
        assertEquals("pill、Workhorse", WidgetText.projectRole("pill", "Workhorse", 40, cn.separator))
        // A Chinese name takes twice the room: it shortens first, the role whole.
        assertEquals("发布检查…、Hive", WidgetText.projectRole("发布检查与上线安排", "Hive", 15, cn.separator))
        // The app writes the Assistant's default name in English; a name given to it is kept.
        val busy = WidgetFixtures.busy(now)
        assertEquals("助手", CaptureTarget.resolve(busy, CaptureTarget.ASSISTANT_SETTING, cn).name)
        assertEquals("Robin", CaptureTarget.resolve(busy.copy(assistantName = "Robin"), CaptureTarget.ASSISTANT_SETTING, cn).name)
        assertEquals("新增對話串", CaptureTarget.resolve(busy, CaptureTarget.ASSISTANT_SETTING, tw).label)
        assertEquals("新增討論", CaptureTarget.resolve(busy, null, tw).label)
    }

    @Test
    fun theWidgetsFitInChinese() {
        for (t in listOf(simplified, traditional)) {
            val words = widgetWords(t)
            assertTrue(words.cjk)
            for (scale in listOf(1.0f, 1.3f)) for (kind in WidgetKind.entries) for (state in WidgetState.entries) {
                for (w in listOf(174, 249, 250, 269, 299, 300, 364)) for (h in listOf(102, 139, 140, 146, 220, 299, 300, 338)) {
                    val p = WidgetPlan.plan(kind, w.toFloat(), h.toFloat(), WidgetFixtures.of(state, now), scale, words)
                    val at = "$kind $state ${w}x$h @$scale"
                    assertTrue("$at: content ${p.contentHeight} > ${p.availHeight}", p.contentHeight <= p.availHeight)
                    if (kind == WidgetKind.CAPTURE) continue
                    assertTrue("$at: count ${p.count.width} wide", p.count.width <= p.availWidth && p.count.size >= 16)
                    if (p.sizeClass == WidgetSizeClass.NARROW_BAR || p.sizeClass == WidgetSizeClass.BAR) assertTrue("$at: word dropped", p.count.word)
                    val line = Math.ceil(13 * 1.45 * scale).toInt()
                    if (p.lanes > 0) assertTrue("$at: lane", p.laneHeight >= line)
                }
            }
        }
        assertFalse(WidgetWords.ENGLISH.cjk)
        assertEquals(TextMetrics(1f).line(40), TextMetrics(1f, cjk = true).figures(40))
        assertEquals(39, TextMetrics(1f, cjk = true).width("等待中", 13))
    }

    @Test
    fun theSignInPageSaysItsLanguage() {
        val t = traditional
        val words = OauthCapture.PageWords(
            t.getValue("html_lang"), t.getValue("sign_in_received") to t.getValue("sign_in_return"),
            t.getValue("sign_in_cancelled") to t.getValue("sign_in_return"), t.getValue("sign_in_failed") to t.getValue("sign_in_failed_line"),
        )
        val (head, body) = String(OauthCapture.completion("code=x&state=y", words), Charsets.UTF_8).split("\r\n\r\n", limit = 2)
        assertTrue(body.contains("<html lang=\"zh-Hant\">") && body.contains("<h1>已收到登入資訊</h1>"))
        assertTrue("the length is in bytes", head.contains("Content-Length: ${body.toByteArray(Charsets.UTF_8).size}\r\n"))
        assertTrue(String(OauthCapture.refusal(400, words), Charsets.UTF_8).contains("<h1>登入失敗</h1>"))
    }
}
