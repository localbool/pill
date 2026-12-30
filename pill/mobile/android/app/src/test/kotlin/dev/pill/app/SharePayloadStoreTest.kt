package dev.pill.app

import dev.pill.app.share.SharePayloadStore
import dev.pill.app.share.SharePayloadStore.Destination
import dev.pill.app.share.SharePayloadStore.Pending
import dev.pill.app.share.SharePayloadStore.StageResult
import dev.pill.app.share.SharePayloadStore.StagedFile
import dev.pill.app.share.SharePayloadStore.Targets
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.nio.file.Files
import org.json.JSONArray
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

/** Wave N6 "Share to Pill": the staged files, the kept share and the synced destinations, as iOS keeps them too. */
class SharePayloadStoreTest {
    private lateinit var cache: File
    private lateinit var root: File

    @Before
    fun setUp() {
        cache = Files.createTempDirectory("pill-share-test").toFile()
        root = SharePayloadStore.inboxRoot(cache)
    }

    @After
    fun tearDown() {
        cache.deleteRecursively()
    }

    /** A stream of `size` bytes that never holds them all. */
    private fun bytes(size: Long): InputStream = object : InputStream() {
        var left = size
        override fun read(): Int = if (left-- > 0) 7 else -1
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (left <= 0) return -1
            val n = minOf(len.toLong(), left).toInt()
            java.util.Arrays.fill(b, off, off + n, 7)
            left -= n
            return n
        }
    }

    @Test
    fun capsMatchTheContract() {
        assertEquals(10, SharePayloadStore.MAX_FILES)
        assertEquals(52_428_800L, SharePayloadStore.MAX_FILE_BYTES)
        assertEquals(104_857_600L, SharePayloadStore.MAX_BATCH_BYTES)
        assertEquals(524_288, SharePayloadStore.MAX_READ)
        assertEquals(65_536, SharePayloadStore.COPY_CHUNK)
        assertEquals(3_600_000L, SharePayloadStore.STALE_MS)
        assertEquals("pill-share-inbox", root.name)
    }

    @Test
    fun namesAreCleanedToABasename() {
        assertEquals("report.pdf", SharePayloadStore.cleanName("/sdcard/Download/report.pdf"))
        assertEquals("evil.sh", SharePayloadStore.cleanName("..\\..\\evil.sh"))
        assertEquals("passwd", SharePayloadStore.cleanName("../../etc/passwd"))
        assertEquals("hidden", SharePayloadStore.cleanName(".hidden"))
        assertEquals("a_b_.txt", SharePayloadStore.cleanName("a<b>.txt"))
        assertEquals("rtlfdp.exe", SharePayloadStore.cleanName("rtl\u202Efdp.exe"))
        assertEquals("tab.txt", SharePayloadStore.cleanName("tab\u0009.txt"))
        assertEquals("file", SharePayloadStore.cleanName(null))
        assertEquals("file", SharePayloadStore.cleanName("   "))
        assertEquals("file", SharePayloadStore.cleanName("/"))
        val long = SharePayloadStore.cleanName("x".repeat(400) + ".m4a")
        assertEquals(SharePayloadStore.MAX_NAME_CHARS, long.length)
        assertTrue(long.endsWith(".m4a"))
    }

    @Test
    fun idsAreLowercaseUuids() {
        assertTrue(SharePayloadStore.isUuid("0f8fad5b-d9cb-469f-a165-70867728950e"))
        assertTrue(SharePayloadStore.isUuid(SharePayloadStore.newId()))
        for (bad in listOf(null, "", "0F8FAD5B-D9CB-469F-A165-70867728950E", "../0f8fad5b-d9cb-469f-a165-70867728950e", "0f8fad5b-d9cb-469f-a165-70867728950e/", "0f8fad5bd9cb469fa16570867728950e")) {
            assertFalse(bad.toString(), SharePayloadStore.isUuid(bad))
        }
    }

    @Test
    fun textAndLinksSplitAsBrowsersShareThem() {
        assertEquals(null to "https://pill.dev/a?b=1", SharePayloadStore.splitText("  https://pill.dev/a?b=1 \n"))
        assertEquals("see https://pill.dev" to null, SharePayloadStore.splitText("see https://pill.dev"))
        assertEquals(null to null, SharePayloadStore.splitText("   "))
        assertEquals(SharePayloadStore.MAX_TEXT, SharePayloadStore.splitText("a".repeat(200_000)).first!!.length)
        // A surrogate pair is never split by the cap.
        val emoji = "a".repeat(SharePayloadStore.MAX_TEXT - 1) + "\uD83D\uDE00"
        assertEquals(SharePayloadStore.MAX_TEXT - 1, SharePayloadStore.cap(emoji).length)
    }

    @Test
    fun chipsSayKindAndSize() {
        assertEquals(SharePayloadStore.Kind.PHOTO, SharePayloadStore.kindOf("image/heic"))
        assertEquals(SharePayloadStore.Kind.FILE, SharePayloadStore.kindOf("application/pdf"))
        assertEquals(SharePayloadStore.Kind.AUDIO, SharePayloadStore.kindOf("audio/mp4"))
        assertEquals(SharePayloadStore.Kind.FILE, SharePayloadStore.kindOf("text/plain"))
        assertEquals(SharePayloadStore.Kind.FILE, SharePayloadStore.kindOf(null))
        assertEquals("512 B", SharePayloadStore.formatSize(512))
        assertEquals("340 KB", SharePayloadStore.formatSize(340 * 1024L))
        assertEquals("1.2 MB", SharePayloadStore.formatSize((1.2 * 1024 * 1024).toLong()))
        assertEquals("48 MB", SharePayloadStore.formatSize(48L * 1024 * 1024))
    }

    @Test
    fun stagingCopiesUnderTheCapsAndReadsBackInPieces() {
        val (batch, dir) = SharePayloadStore.newBatch(root)
        val payload = ByteArray(700_000) { (it % 251).toByte() }
        val staged = SharePayloadStore.stage(dir, "../photo.jpg", "image/jpeg; q=1", ByteArrayInputStream(payload), SharePayloadStore.MAX_BATCH_BYTES)
        assertTrue(staged is StageResult.Staged)
        val file = (staged as StageResult.Staged).file
        assertEquals("photo.jpg", file.name)
        assertEquals("image/jpeg", file.mime)
        assertEquals(700_000L, file.size)
        assertTrue(SharePayloadStore.isUuid(file.id))
        assertEquals("${file.id}-photo.jpg", SharePayloadStore.find(root, batch, file.id)!!.name)

        val first = SharePayloadStore.readChunk(root, batch, file.id, 0, SharePayloadStore.MAX_READ)
        assertEquals(SharePayloadStore.MAX_READ, first.bytes.size)
        assertFalse(first.eof)
        assertEquals(700_000L, first.size)
        val rest = SharePayloadStore.readChunk(root, batch, file.id, SharePayloadStore.MAX_READ.toLong(), SharePayloadStore.MAX_READ)
        assertEquals(700_000 - SharePayloadStore.MAX_READ, rest.bytes.size)
        assertTrue(rest.eof)
        assertArrayEquals(payload, first.bytes + rest.bytes)
        val past = SharePayloadStore.readChunk(root, batch, file.id, 900_000, 10)
        assertEquals(0, past.bytes.size)
        assertTrue(past.eof)
    }

    @Test
    fun aFileOverItsCapOrTheBatchsIsSkippedAndTakenBack() {
        val (_, dir) = SharePayloadStore.newBatch(root)
        val big = SharePayloadStore.stage(dir, "big.mov", "video/mp4", bytes(SharePayloadStore.MAX_FILE_BYTES + 1), SharePayloadStore.MAX_BATCH_BYTES)
        assertEquals(StageResult.Skipped(SharePayloadStore.Skip.TOO_LARGE), big)
        val overBudget = SharePayloadStore.stage(dir, "a.pdf", "application/pdf", bytes(2_000), 1_000)
        assertEquals(StageResult.Skipped(SharePayloadStore.Skip.TOO_LARGE), overBudget)
        assertEquals(StageResult.Skipped(SharePayloadStore.Skip.TOO_LARGE), SharePayloadStore.stage(dir, "a.pdf", "application/pdf", bytes(1), 0))
        // Nothing half-written is left behind.
        assertEquals(0, dir.listFiles()!!.size)
        val exact = SharePayloadStore.stage(dir, "a.pdf", "application/pdf", bytes(SharePayloadStore.MAX_FILE_BYTES), SharePayloadStore.MAX_BATCH_BYTES)
        assertTrue(exact is StageResult.Staged)
    }

    @Test
    fun readsRefuseBadIdsLengthsAndMissingFiles() {
        val (batch, dir) = SharePayloadStore.newBatch(root)
        val file = (SharePayloadStore.stage(dir, "a.txt", "text/plain", bytes(10), 100) as StageResult.Staged).file
        for ((b, id) in listOf(batch to "../${file.id}", "../$batch" to file.id, batch to file.id.uppercase())) {
            try {
                SharePayloadStore.readChunk(root, b, id, 0, 10)
                fail("$b/$id")
            } catch (_: IllegalArgumentException) {
            }
        }
        for (len in listOf(0, -1, SharePayloadStore.MAX_READ + 1)) {
            try {
                SharePayloadStore.readChunk(root, batch, file.id, 0, len)
                fail("length $len")
            } catch (_: IllegalArgumentException) {
            }
        }
        try {
            SharePayloadStore.readChunk(root, batch, file.id, -1, 10)
            fail("negative offset")
        } catch (_: IllegalArgumentException) {
        }
        try {
            SharePayloadStore.readChunk(root, batch, SharePayloadStore.newId(), 0, 10)
            fail("missing")
        } catch (_: FileNotFoundException) {
        }
        assertNull(SharePayloadStore.find(root, batch, null))
    }

    @Test
    fun releaseAndSweepLetBatchesGo() {
        val (keep, keepDir) = SharePayloadStore.newBatch(root)
        val (old, oldDir) = SharePayloadStore.newBatch(root)
        val (gone, _) = SharePayloadStore.newBatch(root)
        SharePayloadStore.stage(keepDir, "a.txt", "text/plain", bytes(5), 100)
        val now = System.currentTimeMillis()
        assertTrue(oldDir.setLastModified(now - SharePayloadStore.STALE_MS - 60_000))
        File(root, "stray.txt").writeText("x")
        SharePayloadStore.sweep(root, now)
        assertTrue(File(root, keep).isDirectory)
        assertFalse(File(root, old).exists())
        assertFalse(File(root, "stray.txt").exists())
        assertTrue(SharePayloadStore.release(root, gone))
        assertFalse(File(root, gone).exists())
        // Gone already, or not an id: nothing outside the inbox is ever touched.
        assertTrue(SharePayloadStore.release(root, gone))
        assertFalse(SharePayloadStore.release(root, ".."))
        assertTrue(cache.isDirectory)
    }

    @Test
    fun targetsKeepSafeIdsAndNamedProjectsOnly() {
        val projects = JSONArray()
            .put(JSONObject().put("id", "prj_1").put("name", "  Launch  "))
            .put(JSONObject().put("id", "../x").put("name", "Bad"))
            .put(JSONObject().put("id", "prj_2").put("name", "   "))
            .put(JSONObject().put("id", "prj_1").put("name", "Again"))
            .put(JSONObject().put("id", "prj_3").put("name", "n".repeat(300)))
            .put("not an object")
        val t = Targets.from("  ", projects, 42)
        assertEquals("Assistant", t.assistantName)
        assertEquals(listOf("prj_1", "prj_3"), t.projects.map { it.id })
        assertEquals("Launch", t.projects[0].name)
        assertEquals(SharePayloadStore.MAX_TARGET_NAME, t.projects[1].name.length)
        val many = JSONArray().also { a -> repeat(250) { a.put(JSONObject().put("id", "p$it").put("name", "P$it")) } }
        assertEquals(SharePayloadStore.MAX_TARGETS, Targets.from("Ava", many, 1).projects.size)
        val round = Targets.parse(t.toJson().toString())!!
        assertEquals(t, round)
        assertEquals(42L, JSONObject(t.toJson().toString()).getLong("updatedAt"))
        assertNull(Targets.parse(null))
        assertNull(Targets.parse("{not json"))
    }

    private val png = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3)
    private fun at(digit: String) = "sha256:" + digit.repeat(64)
    private fun b64(bytes: ByteArray) = java.util.Base64.getEncoder().encodeToString(bytes)
    private fun pictured(vararg pictures: String?) = Targets.from(
        null,
        JSONArray().apply { pictures.forEachIndexed { i, p -> put(JSONObject().put("id", "prj_$i").put("name", "P$i").apply { p?.let { put("picture", it) } }) } },
        1,
    )

    @Test
    fun picturesThePlacesNameAreKeptAndTheRestForgotten() {
        val icons = SharePayloadStore.iconsRoot(cache)
        fun kept() = icons.list().orEmpty().sorted()
        assertEquals("pill-share-icons", icons.name)
        val sent = JSONObject().put(at("a"), b64(png)).put(at("b"), b64(png)).put(at("c"), b64(png))
        SharePayloadStore.syncIcons(icons, sent, pictured(at("a"), at("b"), null))
        assertEquals("one no project names is not kept", listOf("a".repeat(64), "b".repeat(64)), kept())
        assertArrayEquals(png, SharePayloadStore.iconFile(icons, at("a"))!!.readBytes())
        // Named still, sent no more: kept. Named no more, or left half written: gone.
        File(icons, "b".repeat(64) + ".part").writeBytes(png)
        SharePayloadStore.syncIcons(icons, null, pictured(at("b")))
        assertEquals(listOf("b".repeat(64)), kept())
        assertNull(SharePayloadStore.iconFile(icons, at("a")))
        SharePayloadStore.clearIcons(icons)
        assertFalse(icons.exists())
        SharePayloadStore.clearIcons(icons)
    }

    @Test
    fun onlyASmallPictureUnderAHashIsKept() {
        val icons = SharePayloadStore.iconsRoot(cache)
        for (bad in listOf("sha256:" + "A".repeat(64), "sha256:" + "a".repeat(63), "a".repeat(64), "sha256:../" + "a".repeat(61), at("a") + "\n", "sha512:" + "a".repeat(64), "")) {
            assertNull(bad, SharePayloadStore.iconName(bad))
            assertNull(bad, pictured(bad).projects[0].picture)
        }
        val most = png + ByteArray(SharePayloadStore.MAX_ICON_BYTES - png.size)
        val sent = JSONObject().put(at("a"), b64(most + byteArrayOf(0))).put(at("b"), b64(most)).put(at("c"), b64("<svg/>".toByteArray())).put(at("d"), "").put(at("e"), "not base64!").put(at("f"), 7)
        SharePayloadStore.syncIcons(icons, sent, pictured(at("a"), at("b"), at("c"), at("d"), at("e"), at("f")))
        assertEquals(listOf("b".repeat(64)), icons.list().orEmpty().toList())
        for (head in listOf("GIF87a", "GIF89a", "RIFF1234WEBP")) assertNotNull(head, SharePayloadStore.decodeIcon(b64(head.toByteArray())))
        assertNotNull(SharePayloadStore.decodeIcon(b64(byteArrayOf(-1, 0xD8.toByte(), -1, 0xE0.toByte()))))
        for (head in listOf("GIF8", "RIFF1234WAVE", "RIFF")) assertNull(head, SharePayloadStore.decodeIcon(b64(head.toByteArray())))
    }

    @Test
    fun aPicturesHashAndACapsulesNameAreKept() {
        assertEquals(8, SharePayloadStore.CAPSULES.size)
        val projects = JSONArray()
            .put(JSONObject().put("id", "prj_1").put("name", "One").put("picture", at("a")))
            .put(JSONObject().put("id", "prj_2").put("name", "Two").put("glyph", "capsule_moss"))
            .put(JSONObject().put("id", "prj_3").put("name", "Three").put("glyph", "capsule_rust").put("picture", 7))
        val t = Targets.from(null, projects, 1)
        assertEquals(listOf(at("a"), null, null), t.projects.map { it.picture })
        assertEquals(listOf(null, "capsule_moss", null), t.projects.map { it.glyph })
        assertEquals(t, Targets.parse(t.toJson().toString()))
        assertFalse("no picture, no key", t.toJson().getJSONArray("projects").getJSONObject(1).has("picture"))
    }

    @Test
    fun aGlyphIsKeptOnlyWhenTheAppDrawsIt() {
        assertEquals(22, SharePayloadStore.GLYPHS.size)
        val projects = JSONArray()
            .put(JSONObject().put("id", "prj_1").put("name", "Design System").put("glyph", "star"))
            .put(JSONObject().put("id", "prj_2").put("name", "Two").put("glyph", "rocket"))
            .put(JSONObject().put("id", "prj_3").put("name", "Three").put("glyph", 7))
            .put(JSONObject().put("id", "prj_4").put("name", "Four"))
        val t = Targets.from(null, projects, 1)
        assertEquals(listOf("star", null, null, null), t.projects.map { it.glyph })
        val json = t.toJson()
        assertEquals("star", json.getJSONArray("projects").getJSONObject(0).getString("glyph"))
        assertFalse("no glyph, no key", json.getJSONArray("projects").getJSONObject(3).has("glyph"))
        assertEquals(t, Targets.parse(json.toString()))
        // Synced before glyphs were: still read, letters for all.
        val old = Targets.parse("""{"assistantName":"A","projects":[{"id":"prj_1","name":"One"}],"updatedAt":3}""")!!
        assertEquals(listOf(SharePayloadStore.Target("prj_1", "One")), old.projects)
    }

    @Test
    fun recentsAreNewestFirstAtMostEightAndSafe() {
        var raw: String? = null
        for (i in 0 until 10) raw = SharePayloadStore.recordRecent(raw, "prj_$i")
        raw = SharePayloadStore.recordRecent(raw, "prj_5")
        assertEquals(listOf("prj_5", "prj_9", "prj_8", "prj_7", "prj_6", "prj_4", "prj_3", "prj_2"), SharePayloadStore.parseRecents(raw))
        assertEquals(listOf("prj_5", "prj_9", "prj_8", "prj_7", "prj_6", "prj_4", "prj_3", "prj_2"), SharePayloadStore.parseRecents(SharePayloadStore.recordRecent(raw, "../x")))
        assertEquals(emptyList<String>(), SharePayloadStore.parseRecents(null))
        assertEquals(emptyList<String>(), SharePayloadStore.parseRecents("{not json"))
        assertEquals(listOf("prj_1"), SharePayloadStore.parseRecents("""{"ids":["../x","prj_1","prj_1",7]}"""))
        assertEquals("share.recents", KeystoreVault.SHARE_RECENTS)
    }

    @Test
    fun theGridShowsAtMostThreeRows() {
        fun targets(n: Int) = (0 until n).map { SharePayloadStore.Target("prj_$it", "P$it") }
        fun ids(g: SharePayloadStore.Grid) = g.projects.map { it.id }
        assertTrue(SharePayloadStore.gridPlaces(targets(0), emptyList(), null, false).hidden)
        val five = SharePayloadStore.gridPlaces(targets(5), listOf("prj_4"), null, false)
        assertEquals(listOf("prj_0", "prj_1", "prj_2", "prj_3", "prj_4"), ids(five))
        assertFalse(five.showsAllProjects)
        val six = SharePayloadStore.gridPlaces(targets(6), emptyList(), null, false)
        assertEquals(listOf("prj_0", "prj_1", "prj_2", "prj_3"), ids(six))
        assertTrue(six.showsAllProjects)
        assertEquals(listOf("prj_37", "prj_7", "prj_40", "prj_0"), ids(SharePayloadStore.gridPlaces(targets(50), listOf("prj_7", "prj_gone", "prj_40", "prj_7"), "prj_37", false)))
        assertEquals(listOf("prj_0", "prj_1", "prj_2"), ids(SharePayloadStore.gridPlaces(targets(3), emptyList(), null, true)))
        val big = SharePayloadStore.gridPlaces(targets(4), listOf("prj_3"), null, true)
        assertEquals(listOf("prj_3", "prj_0"), ids(big))
        assertTrue(big.showsAllProjects)
    }

    @Test
    fun searchMatchesAnywhereIgnoringCaseAccentsAndOuterSpaces() {
        assertTrue(SharePayloadStore.matches("Sales Ops", "ops"))
        assertTrue(SharePayloadStore.matches("Café Résumé", "  cafe RESUME "))
        assertTrue(SharePayloadStore.matches("Anything", "   "))
        assertFalse(SharePayloadStore.matches("Zebra Ops", "zzz"))
    }

    @Test
    fun tilesSayANameAndOneFactWithNoMidDotsOrCapitals() {
        val photo = SharePayloadStore.fileTile("image/heic", "IMG_2041.HEIC", 2_516_582L)
        assertEquals(SharePayloadStore.Tile(SharePayloadStore.Kind.PHOTO, "IMG_2041.HEIC", "2.4 MB"), photo)
        assertEquals("Photo, IMG_2041.HEIC, 2.4 MB", photo.spoken)
        assertEquals("1.2 MB", SharePayloadStore.fileTile("application/pdf", "Quarterly-Report.pdf", 1_258_291L).fact)
        assertEquals("File", SharePayloadStore.fileTile("application/zip", "a.zip", null).fact)
        assertEquals(SharePayloadStore.Tile(SharePayloadStore.Kind.LINK, "pill.dev", "Link"), SharePayloadStore.linkTile("https://pill.dev", null))
        assertEquals(SharePayloadStore.Tile(SharePayloadStore.Kind.LINK, "Blue hour", "ridgeline.example"), SharePayloadStore.linkTile("https://www.ridgeline.example/blue-hour", "  Blue hour "))
        assertEquals(SharePayloadStore.Tile(SharePayloadStore.Kind.TEXT, "First words", "Text"), SharePayloadStore.textTile("\n  First words \nsecond"))
        assertEquals(200, SharePayloadStore.textTile("a".repeat(500)).name.length)
        for (tile in listOf(photo, SharePayloadStore.linkTile("https://pill.dev", null), SharePayloadStore.textTile("hi"))) {
            assertFalse(tile.fact.contains("·") || tile.name.contains("·"))
            assertTrue("no capitals for kinds: ${tile.fact}", tile.fact != tile.fact.uppercase() || tile.fact.any { it.isDigit() })
        }
    }

    @Test
    fun pendingShareRoundTripsWithDestinationAndFiles() {
        val batch = SharePayloadStore.newId()
        val file = StagedFile(SharePayloadStore.newId(), "memo.m4a", "audio/mp4", 1234)
        val p = Pending("Title", "Note\n\nWords", "https://pill.dev", Destination.Project("prj_1", "Launch"), batch, listOf(file))
        val json = p.toJson()
        assertEquals("project", json.getJSONObject("destination").getString("kind"))
        assertEquals(batch, json.getString("batchId"))
        assertEquals(1234L, json.getJSONArray("files").getJSONObject(0).getLong("size"))
        assertEquals(p, Pending.parse(json.toString()))
        assertEquals(Destination.Assistant, Pending.parse(Pending(text = "x", destination = Destination.Assistant).toJson().toString())!!.destination)
        // Files without a batch are not kept, nor a batch without files.
        assertFalse(Pending(text = "x", batchId = batch).toJson().has("batchId"))
    }

    @Test
    fun aKeptShareIsHeldToTheRulesItWasWrittenUnder() {
        val ok = SharePayloadStore.newId()
        val raw = JSONObject()
            .put("destination", JSONObject().put("kind", "project").put("id", "../etc"))
            .put("batchId", ok)
            .put(
                "files",
                JSONArray()
                    .put(JSONObject().put("id", "../x").put("name", "a").put("mime", "text/plain").put("size", 1))
                    .put(JSONObject().put("id", ok).put("name", "../../b.pdf").put("mime", "application/pdf").put("size", 10))
                    .put(JSONObject().put("id", ok).put("name", "c").put("mime", "x").put("size", SharePayloadStore.MAX_FILE_BYTES + 1)),
            )
        val p = Pending.parse(raw.toString())
        assertNotNull(p)
        assertNull(p!!.destination)
        assertEquals(listOf("b.pdf"), p.files.map { it.name })
        assertNull(Pending.parse(JSONObject().put("destination", JSONObject().put("kind", "assistant")).toString()))
        assertNull(Pending.parse("not json"))
        assertNull(Pending.parse(null))
        // An older share (words only) still reads.
        assertEquals(Pending(text = "hello"), Pending.parse("{\"text\":\"hello\"}"))
        assertNull(Pending.parse(JSONObject().put("url", "h".repeat(SharePayloadStore.MAX_TEXT + 1)).toString()))
    }

    @Test
    fun intentAndShareLinksNeverRideOnANotification() {
        for (link in listOf("pill://share", "pill://intent/ask", "pill://intent/dictate?project=prj_1", "pill://intent/inbox", "PILL://INTENT/ask")) {
            assertFalse(link, DeepLink.isNotificationLink(link))
        }
        assertTrue(DeepLink.isNotificationLink("pill://thread/thr_1"))
    }

    // ---------------------------------------------------------------------------------- Wave N6 Step 4

    @Test
    fun ownProviderIsRefusedHoweverItsAuthorityIsWritten() {
        val pkg = "dev.pill.app"
        for (a in listOf("0@dev.pill.app.fileprovider", "10@dev.pill.app.fileprovider", "dev.pill.app", "DEV.PILL.APP.FileProvider", "dev.pill.app.fileprovider", "7@dev.pill.app")) {
            assertTrue(a, SharePayloadStore.isOwnAuthority(a, pkg))
        }
        for (a in listOf("com.google.android.apps.photos.contentprovider", "10@com.android.providers.media.documents", "media", "dev.pill.application", "dev.pill.appx.fileprovider")) {
            assertFalse(a, SharePayloadStore.isOwnAuthority(a, pkg))
        }
        assertEquals("dev.pill.app.fileprovider", SharePayloadStore.normalizeAuthority("10@Dev.Pill.App.FileProvider"))
        assertEquals("media", SharePayloadStore.normalizeAuthority("media"))
    }

    @Test
    fun theWaitingSharesBatchIsKeptADayOthersAnHour() {
        val (waiting, waitingDir) = SharePayloadStore.newBatch(root)
        val (orphan, orphanDir) = SharePayloadStore.newBatch(root)
        val (ancient, ancientDir) = SharePayloadStore.newBatch(root)
        val now = System.currentTimeMillis()
        assertTrue(waitingDir.setLastModified(now - 3 * SharePayloadStore.STALE_MS))
        assertTrue(orphanDir.setLastModified(now - 3 * SharePayloadStore.STALE_MS))
        assertTrue(ancientDir.setLastModified(now - SharePayloadStore.KEPT_STALE_MS - 60_000))
        val pending = Pending(text = "t", batchId = waiting, files = listOf(StagedFile(SharePayloadStore.newId(), "a.txt", "text/plain", 1)))
        val keeping = SharePayloadStore.waitingBatch(pending.toJson().toString())
        assertEquals(setOf(waiting), keeping)
        SharePayloadStore.sweep(root, now, keeping + ancient)
        assertTrue("the waiting share keeps its files past the hour", File(root, waiting).isDirectory)
        assertFalse(File(root, orphan).exists())
        assertFalse("kept a day at most", File(root, ancient).exists())
        assertEquals(emptySet<String>(), SharePayloadStore.waitingBatch(null))
        assertEquals(emptySet<String>(), SharePayloadStore.waitingBatch("{\"text\":\"words only\"}"))
    }

    @Test
    fun longCjkAndEmojiNamesStayWithinAFileSystemsBytes() {
        for (raw in listOf("報告書".repeat(80) + ".pdf", "😀".repeat(100) + ".heic", "한국어파일이름".repeat(30), "x".repeat(400) + ".m4a")) {
            val name = SharePayloadStore.cleanName(raw)
            val bytes = name.toByteArray(Charsets.UTF_8).size
            assertTrue("$name is $bytes bytes", bytes <= SharePayloadStore.MAX_NAME_BYTES)
            assertTrue((SharePayloadStore.newId() + "-" + name).toByteArray(Charsets.UTF_8).size <= 255)
            val whole = name.indices.all { i ->
                val c = name[i]
                when {
                    Character.isHighSurrogate(c) -> i + 1 < name.length && Character.isLowSurrogate(name[i + 1])
                    Character.isLowSurrogate(c) -> i > 0 && Character.isHighSurrogate(name[i - 1])
                    else -> true
                }
            }
            assertTrue("never a split surrogate: $name", whole)
            assertEquals("cleaned once is cleaned", name, SharePayloadStore.cleanName(name))
        }
        assertTrue(SharePayloadStore.cleanName("報告書".repeat(80) + ".pdf").endsWith(".pdf"))
        assertTrue(SharePayloadStore.cleanName("😀".repeat(100) + ".heic").endsWith(".heic"))
        // Staged with such a name, the file is really written.
        val (_, dir) = SharePayloadStore.newBatch(root)
        val result = SharePayloadStore.stage(dir, "報告書".repeat(80) + ".pdf", "application/pdf", bytes(3), 100)
        assertTrue(result is StageResult.Staged)
    }

    @Test
    fun sizesAreRoundedAsIosRoundsThem() {
        assertEquals("0 B", SharePayloadStore.formatSize(-1))
        assertEquals("1 KB", SharePayloadStore.formatSize(1024))
        assertEquals("1.5 KB", SharePayloadStore.formatSize(1536))
        assertEquals("1.3 MB", SharePayloadStore.formatSize((1.25 * 1024 * 1024).toLong()))
        assertEquals("2 MB", SharePayloadStore.formatSize(2L * 1024 * 1024))
        assertEquals("10 MB", SharePayloadStore.formatSize((9.97 * 1024 * 1024).toLong()))
        assertEquals("1.2 MB", SharePayloadStore.formatSize(1_258_291))
        assertEquals("2 GB", SharePayloadStore.formatSize(2L * 1024 * 1024 * 1024))
    }
}
