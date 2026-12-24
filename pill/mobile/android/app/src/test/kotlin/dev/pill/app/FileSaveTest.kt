package dev.pill.app

import java.net.URL
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Saving a file (`fileSaveFromUrl`, `fileSaveBegin` … `fileSaveFinish`): only the hub's address, and clean names. */
class FileSaveTest {
    private val ticket = "a".repeat(64)

    @Test
    fun onlyTheHubsFileAddressIsFetched() {
        assertNotNull(streamUrl("https://pill.example/files/stream/$ticket"))
        assertNotNull(streamUrl("http://127.0.0.1:7777/files/stream/$ticket"))
        assertNotNull(streamUrl("https://hub.tail/hub/files/stream/$ticket"))
        for (bad in listOf(
            null,
            "https://pill.example/files/stream/",
            "https://pill.example/files/stream/XYZ",
            "https://pill.example/files/other/$ticket",
            "https://pill.example/files/stream/$ticket?x=1",
            "https://pill.example/files/stream/$ticket#x",
            "https://user:pw@pill.example/files/stream/$ticket",
            "https://pill.example/a/../files/stream/$ticket",
            "file:///files/stream/$ticket",
            "content://dev.pill.app.fileprovider/files/stream/$ticket",
            "not a url",
        )) assertNull(bad, streamUrl(bad))
    }

    @Test
    fun redirectsStayOnTheSameOrigin() {
        assertTrue(sameOrigin(URL("https://pill.example/a"), URL("https://PILL.example:443/b")))
        assertTrue(sameOrigin(URL("http://127.0.0.1:7777/a"), URL("http://127.0.0.1:7777/b")))
        assertFalse(sameOrigin(URL("https://pill.example/a"), URL("http://pill.example/a")))
        assertFalse(sameOrigin(URL("https://pill.example/a"), URL("https://evil.example/a")))
        assertFalse(sameOrigin(URL("http://127.0.0.1:7777/a"), URL("http://127.0.0.1:7778/a")))
    }

    @Test
    fun namesAreCleanedAsThePageCleansThem() {
        assertEquals("passwd", cleanFileName("../../etc/passwd"))
        assertEquals("report.pdf", cleanFileName("C:\\Users\\me\\report.pdf"))
        assertEquals("ingnp.exe", cleanFileName("in\u202Egnp.exe"))
        assertEquals("badname.txt", cleanFileName("bad\u0000\u0007name.txt"))
        assertEquals("env", cleanFileName(".env"))
        assertEquals("file", cleanFileName("..."))
        assertEquals("file", cleanFileName(""))
        assertEquals("file", cleanFileName(null))
        assertEquals("a_b___c____.txt", cleanFileName("a<b>:\"c\"|?*.txt"))
        val long = cleanFileName("x".repeat(400) + ".mp4")
        assertEquals(MAX_NAME_CHARS, long.length)
        assertTrue(long.endsWith(".mp4"))
        // Three bytes a character: held to what the file system takes, its ending kept.
        val wide = cleanFileName("文".repeat(150) + ".pdf")
        assertTrue(wide.toByteArray(Charsets.UTF_8).size <= MAX_NAME_BYTES)
        assertTrue(wide.endsWith(".pdf"))
    }

    @Test
    fun typesAreOnlyTypes() {
        assertEquals("application/pdf", cleanMime("application/pdf"))
        assertEquals("text/csv", cleanMime("Text/CSV; charset=utf-8"))
        assertEquals("application/octet-stream", cleanMime(""))
        assertEquals("application/octet-stream", cleanMime(null))
        assertEquals("application/octet-stream", cleanMime("text/html\r\nX: y"))
        assertEquals("application/octet-stream", cleanMime("nonsense"))
    }

    @Test
    fun aShareTakesTheFilesOwnTypeWhereThePageSaysOne() {
        val xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        assertEquals(xlsx, shareMimeOf(xlsx, "application/octet-stream"))
        assertEquals("text/plain", shareMimeOf("Text/Plain; charset=utf-8", "application/octet-stream"))
        assertEquals("application/pdf", shareMimeOf(null, "application/pdf"))
        assertEquals("application/octet-stream", shareMimeOf("nonsense", "application/pdf"))
    }
}
