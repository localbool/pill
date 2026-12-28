package dev.pill.app

import java.io.File
import java.util.Properties
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The play build carries the notices inside Google's libraries, in its own assets, and reads them out whole. */
class BuildNoticesTest {
    /** What this variant's APK gets as its assets, as the Android build says it to the tests. */
    private val assets = File(Properties().apply { BuildNoticesTest::class.java.getResourceAsStream("/com/android/tools/test_config.properties")!!.use(::load) }.getProperty("android_merged_assets"))

    @Test
    fun readsOutWhatGooglesLibrariesSay() {
        val notice = BuildNotices.read { File(assets, it).inputStream() }.single()
        assertEquals("THIRD_PARTY_NOTICES-google-play-services.txt", notice.file)
        assertEquals("Google Play services and Firebase", notice.name)
        val lines = notice.text.split("\n")
        assertEquals("Upstream third-party open-source notices extracted verbatim from Google Play services and Firebase SDK archives bundled in the Google Play build of Pill.", lines[0])
        assertFalse("\r" in notice.text)
        // Each title is one name or more, a line each, between two rules.
        val rule = "=".repeat(80)
        val titles = notice.text.split("\n$rule\n").drop(1).filterIndexed { i, _ -> i % 2 == 0 }.map { it.split("\n") }
        val names = titles.flatten()
        for (name in listOf("Animal Sniffer", "Apache-2.0", "Checker Framework Annotations", "Dagger", "Error Prone", "FlatBuffers", "Guava JDK5", "J2ObjC", "JSR 305", "Kotlin", "Protocol Buffers for Java", "SafeParcelable library", "apksig")) {
            assertTrue("$name in $names", name in names)
        }
        // A name twice is one that two libraries give different words, and no words are there twice. An indent counts: they are kept as they are.
        val bodies = notice.text.split("\n$rule\n").drop(1).filterIndexed { i, _ -> i % 2 == 1 }
        assertEquals(titles.size, bodies.size)
        assertEquals(bodies.size, bodies.toSet().size)
        assertEquals("the whole Apache License, once under all its names", 1, titles.count { "Dagger" in it && "Error Prone" in it })
        assertEquals(titles.map { it.first().lowercase() }.sorted(), titles.map { it.first().lowercase() })
        for (words in listOf("Copyright (c) 2008 Kohsuke Kawaguchi", "Copyright (c) 2007-2009, JSR305 expert group", "Copyright 2008 Google Inc.  All rights reserved.", "Copyright 2012 The Dagger Authors", "présent contrat")) assertTrue(words, words in notice.text)
    }

    @Test
    fun keepsThemOutOfTheWebClient() {
        val found = assets.walk().filter { it.isFile && "google-play-services" in it.name }.map { it.relativeTo(assets).invariantSeparatorsPath }.toList()
        assertEquals(listOf("play-licenses/${BuildNotices.FILE}"), found)
    }
}
