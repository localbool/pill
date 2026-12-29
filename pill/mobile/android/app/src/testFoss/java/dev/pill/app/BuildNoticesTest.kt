package dev.pill.app

import java.io.File
import java.util.Properties
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The foss build has nothing of Google's proprietary libraries, and so no notices from inside them. */
class BuildNoticesTest {
    @Test
    fun hasNone() {
        assertTrue(BuildNotices.read { throw AssertionError("asked for $it") }.isEmpty())
        val config = Properties().apply { BuildNoticesTest::class.java.getResourceAsStream("/com/android/tools/test_config.properties")!!.use(::load) }
        val assets = File(config.getProperty("android_merged_assets"))
        val found = assets.walk().filter { it.isFile && ("play-services" in it.name || "extracted verbatim from Google" in it.readText()) }.toList()
        assertEquals(emptyList<File>(), found)
        assertEquals(false, File(assets, "play-licenses").exists())
    }
}
