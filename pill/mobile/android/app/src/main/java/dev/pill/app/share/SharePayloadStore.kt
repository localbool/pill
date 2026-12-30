package dev.pill.app.share

import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.util.Base64
import java.util.Locale
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * What "Share to Pill" keeps for the app to take, and the rules both sides of it follow (Wave N6, the same as iOS's
 * `ShareFileStore` and `PendingShare`): the pending share's JSON (`share.pending`), the synced destinations
 * (`share.targets`), and the files staged on disk under `cacheDir/pill-share-inbox/<batchId>/<fileId>-<name>`, never in
 * the vault; and the projects' pictures, on disk too (`noBackupFilesDir/pill-share-icons/<64 hex>`). Pure Kotlin and `org.json`: no android.* imports, so all of it is tested on the JVM.
 */
object SharePayloadStore {
    /** The folder under `cacheDir` the staged files live in. */
    const val INBOX = "pill-share-inbox"

    /** At most this many files in one share, this many bytes each, and this many in all. */
    const val MAX_FILES = 10
    const val MAX_FILE_BYTES = 50L * 1024 * 1024
    const val MAX_BATCH_BYTES = 100L * 1024 * 1024

    /** The most bytes one `shareFileReadChunk` hands back. */
    const val MAX_READ = 512 * 1024

    /** Files are copied this many bytes at a time, never held whole. */
    const val COPY_CHUNK = 64 * 1024

    /** A batch left behind longer than this is swept. */
    const val STALE_MS = 60L * 60 * 1000

    /** The batch the waiting `share.pending` names is swept only after this long (Pill may be opened much later). */
    const val KEPT_STALE_MS = 24L * 60 * 60 * 1000

    /** A shared title or text is cut to this many UTF-16 units; a longer link is dropped (as iOS). */
    const val MAX_TEXT = 100_000

    /** The most synced projects kept, and the longest name kept for one (or for the assistant). */
    const val MAX_TARGETS = 200
    const val MAX_TARGET_NAME = 120

    /**
     * A file's name as kept: at most this many characters and UTF-8 bytes, its ending kept, so `<36-char id>-<name>`
     * stays within a file system's 255 bytes even for names in CJK or emoji (as iOS).
     */
    const val MAX_NAME_CHARS = 120
    const val MAX_NAME_BYTES = 180

    private val UUID_RE = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
    private val SAFE_ID = Regex("[A-Za-z0-9][A-Za-z0-9_-]{0,127}")
    private val NAME_DROP = Regex("[\\u0000-\\u001f\\u007f-\\u009f\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]")
    private val NAME_SWAP = Regex("[<>:\"|?*]")
    private val LONE_URL = Regex("https?://\\S+", RegexOption.IGNORE_CASE)

    /** A batch's or a file's id: a lowercase UUID, as this side makes them. */
    fun isUuid(s: String?): Boolean = s != null && UUID_RE.matches(s)

    fun isSafeId(s: String?): Boolean = s != null && SAFE_ID.matches(s)

    fun newId(): String = UUID.randomUUID().toString().lowercase(Locale.ROOT)

    /**
     * A shared file's name as it is staged: its last part only, no control or bidi characters, `_` for what Windows
     * refuses, no leading dot, at most `MAX_NAME_CHARS` characters (and `MAX_NAME_BYTES` UTF-8 bytes) with its ending kept; `file`
     * when nothing is left.
     */
    fun cleanName(raw: String?): String {
        val last = (raw ?: "").split('/', '\\').lastOrNull { it.isNotBlank() } ?: ""
        var out = last.replace(NAME_DROP, "").replace(NAME_SWAP, "_").trim().trimStart('.', ' ', '\t')
        val dot = out.lastIndexOf('.')
        val ext = if (dot > 0 && out.length - dot <= 16) out.substring(dot) else ""
        var stem = out.substring(0, out.length - ext.length)
        fun over() = (stem + ext).codePointCount(0, (stem + ext).length) > MAX_NAME_CHARS || (stem + ext).toByteArray(Charsets.UTF_8).size > MAX_NAME_BYTES
        while (stem.isNotEmpty() && over()) {
            val cut = if (stem.length >= 2 && Character.isSurrogatePair(stem[stem.length - 2], stem[stem.length - 1])) 2 else 1
            stem = stem.substring(0, stem.length - cut)
        }
        out = stem + ext
        return out.ifEmpty { "file" }
    }

    /** Cut to `units` UTF-16 units, never splitting a surrogate pair. */
    fun cap(text: String, units: Int = MAX_TEXT): String {
        if (text.length <= units) return text
        val end = if (Character.isHighSurrogate(text[units - 1])) units - 1 else units
        return text.substring(0, end)
    }

    /** What kind of thing a tile shows: its glyph, and how it is read out ([KindWords]). */
    enum class Kind { PHOTO, FILE, AUDIO, LINK, TEXT }

    /** The kinds as words, never in capitals, in the phone's language (`strings.xml`); the defaults are the English table's. */
    data class KindWords(
        val photo: String = "Photo",
        val file: String = "File",
        val audio: String = "Audio",
        val link: String = "Link",
        val text: String = "Text",
        /** Between a tile's parts as it is read out. */
        val separator: String = ", ",
    ) {
        fun of(kind: Kind): String = when (kind) {
            Kind.PHOTO -> photo
            Kind.FILE -> file
            Kind.AUDIO -> audio
            Kind.LINK -> link
            Kind.TEXT -> text
        }

        companion object {
            val ENGLISH = KindWords()
        }
    }

    /** A shared file's kind, from its MIME type. */
    fun kindOf(mime: String?): Kind {
        val m = mime?.lowercase(Locale.ROOT) ?: ""
        return when {
            m.startsWith("image/") -> Kind.PHOTO
            m.startsWith("audio/") -> Kind.AUDIO
            else -> Kind.FILE
        }
    }

    /** One tile of what came in: its kind, its name, and one fact under it. Sentence case, no mid-dots. */
    data class Tile(val kind: Kind, val name: String, val fact: String, private val words: KindWords = KindWords.ENGLISH) {
        /** Read out as one element: `Photo, IMG_2041.HEIC, 2.4 MB`. */
        val spoken: String get() = listOf(words.of(kind), name, fact).joinToString(words.separator)
    }

    /** A file's tile: its name, then its size (`1.2 MB`), or `File` when its provider gave none. */
    fun fileTile(mime: String?, name: String, size: Long?, words: KindWords = KindWords.ENGLISH): Tile {
        val kind = kindOf(mime)
        return Tile(kind, name, size?.let { formatSize(it) } ?: words.of(kind), words)
    }

    /** A link's tile: the page's title, then its host; with no title, the host, then `Link`. */
    fun linkTile(url: String, title: String?, words: KindWords = KindWords.ENGLISH): Tile {
        val host = hostOf(url)
        val t = title?.trim()?.takeIf { it.isNotEmpty() }
        return if (t != null) Tile(Kind.LINK, t, host, words) else Tile(Kind.LINK, host, words.link, words)
    }

    /** Words' tile: their first line that is not blank (held to 200 characters), then `Text`. */
    fun textTile(text: String, words: KindWords = KindWords.ENGLISH): Tile {
        val first = text.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() } ?: text.trim()
        return Tile(Kind.TEXT, cap(first, 200), words.text, words)
    }

    /** A link's host without `www.`, or the link itself cut short. */
    fun hostOf(url: String): String {
        val host = runCatching { java.net.URI(url.trim()).host }.getOrNull()
        return if (!host.isNullOrEmpty()) host.removePrefix("www.") else cap(url.trim(), 40)
    }

    /** A size as a chip shows it, rounded as iOS's `ShareInbox.sizeToken`: `512 B`, `340 KB`, `1.2 MB`, `2 MB`. */
    fun formatSize(bytes: Long): String {
        val units = arrayOf("B", "KB", "MB", "GB")
        var value = maxOf(0L, bytes).toDouble()
        var unit = 0
        while (value >= 1024 && unit < units.size - 1) {
            value /= 1024
            unit++
        }
        if (unit == 0) return "${value.toLong()} B"
        val rounded = if (value < 10) Math.round(value * 10) / 10.0 else Math.round(value).toDouble()
        val text = if (rounded == Math.floor(rounded)) rounded.toLong().toString() else String.format(Locale.ROOT, "%.1f", rounded)
        return "$text ${units[unit]}"
    }

    /** A content authority as the system resolves it: any `<userId>@` prefix dropped, lowercase. */
    fun normalizeAuthority(authority: String): String = authority.substringAfterLast('@').lowercase(Locale.ROOT)

    /**
     * Whether a content authority is one of Pill's own (its package, or under it), however it is written: with a user
     * prefix (`10@dev.pill.app.fileprovider`) or in another case. Such an item is never read as shared in.
     */
    fun isOwnAuthority(authority: String, packageName: String): Boolean {
        val a = normalizeAuthority(authority)
        val own = packageName.lowercase(Locale.ROOT)
        return a == own || a.startsWith("$own.")
    }

    /**
     * Shared words as Pill keeps them: a lone web address is the share's link, apart from free text (browsers share a
     * page as its bare URL). Returns (text, url).
     */
    fun splitText(raw: String?): Pair<String?, String?> {
        val text = raw?.trim()?.let { cap(it) }?.takeIf { it.isNotEmpty() } ?: return null to null
        return if (LONE_URL.matches(text)) null to text else text to null
    }

    // ---------------------------------------------------------------------------------------------- destinations

    sealed class Destination {
        object Assistant : Destination()
        data class Project(val id: String, val name: String?) : Destination()

        fun toJson(): JSONObject = when (this) {
            Assistant -> JSONObject().put("kind", "assistant")
            is Project -> JSONObject().put("kind", "project").put("id", id).also { o -> name?.let { o.put("name", it) } }
        }

        companion object {
            /** A destination as kept, or null when it is not one (a project's id must be a safe id). */
            fun fromJson(o: JSONObject?): Destination? {
                if (o == null) return null
                return when (o.opt("kind")) {
                    "assistant" -> Assistant
                    "project" -> {
                        val id = o.opt("id") as? String
                        if (!isSafeId(id)) return null
                        val name = (o.opt("name") as? String)?.trim()?.take(MAX_TARGET_NAME)?.takeIf { it.isNotEmpty() }
                        Project(id!!, name)
                    }
                    else -> null
                }
            }
        }
    }

    /**
     * One project a share may go to; `glyph`, its built-in glyph (one of `GLYPHS`) or capsule (`CAPSULES`); `picture`, where
     * its picture is kept (`sha256:<64 hex>`), its bytes on disk (`keepIcons`). Neither, or the picture not there: its letter.
     */
    data class Target(val id: String, val name: String, val glyph: String? = null, val picture: String? = null)

    /** The 22 project glyphs the app draws (`GLYPH_DRAWINGS`, client/app/src/ui.tsx): the only names kept. */
    val GLYPHS: Set<String> = setOf(
        "anchor", "arrows", "shield", "house", "folder", "server", "laptop", "page", "gear", "star", "heart",
        "bolt", "flag", "book", "box", "chart", "code", "bag", "leaf", "mountain", "briefcase", "calendar",
    )

    /** The capsules a project's icon can be (`CAPSULES`, client/app/src/craft/capsules.ts), drawn in full colour. */
    val CAPSULES: Set<String> = setOf(
        "capsule_moss", "capsule_porcelain", "capsule_cobalt", "capsule_butter", "capsule_ink", "capsule_lilac", "capsule_plum", "capsule_celadon",
    )

    /** The destinations the app last synced (`share.targets`). */
    data class Targets(val assistantName: String, val projects: List<Target>, val updatedAt: Long) {
        fun toJson(): JSONObject {
            val list = JSONArray()
            for (p in projects) list.put(JSONObject().put("id", p.id).put("name", p.name).apply {
                p.glyph?.let { put("glyph", it) }
                p.picture?.let { put("picture", it) }
            })
            return JSONObject().put("assistantName", assistantName).put("projects", list).put("updatedAt", updatedAt)
        }

        companion object {
            const val DEFAULT_ASSISTANT = "Assistant"

            /**
             * Destinations from what the page (or the vault) gave: projects with a safe id and a name (trimmed, cut to
             * 120 characters), the first of any repeated id, at most 200; anything else dropped.
             */
            fun from(assistantName: String?, projects: JSONArray?, updatedAt: Long): Targets {
                val name = assistantName?.trim()?.take(MAX_TARGET_NAME)?.takeIf { it.isNotEmpty() } ?: DEFAULT_ASSISTANT
                val out = ArrayList<Target>()
                val seen = HashSet<String>()
                if (projects != null) {
                    for (i in 0 until projects.length()) {
                        if (out.size >= MAX_TARGETS) break
                        val p = projects.optJSONObject(i) ?: continue
                        val id = p.opt("id") as? String
                        val n = (p.opt("name") as? String)?.trim()?.take(MAX_TARGET_NAME) ?: ""
                        if (!isSafeId(id) || n.isEmpty() || !seen.add(id!!)) continue
                        // A glyph this build cannot draw (or none, or not a string) leaves the letter.
                        val glyph = (p.opt("glyph") as? String)?.takeIf { it in GLYPHS || it in CAPSULES }
                        val picture = (p.opt("picture") as? String)?.takeIf { iconName(it) != null }
                        out.add(Target(id, n, glyph, picture))
                    }
                }
                return Targets(name, out, updatedAt)
            }

            /** Kept destinations, or null when there are none or they cannot be read. */
            fun parse(raw: String?): Targets? {
                if (raw.isNullOrEmpty()) return null
                val o = runCatching { JSONObject(raw) }.getOrNull() ?: return null
                return from(o.opt("assistantName") as? String, o.optJSONArray("projects"), o.optLong("updatedAt", 0L))
            }
        }
    }

    // ------------------------------------------------------------------------------------------ projects' pictures

    /** The folder under `noBackupFilesDir` the projects' pictures live in. */
    const val ICONS = "pill-share-icons"

    /** The most bytes one picture may hold, and the most taken in one call: one for each project kept. */
    const val MAX_ICON_BYTES = 64 * 1024
    const val MAX_ICONS = MAX_TARGETS

    private val PICTURE = Regex("sha256:([0-9a-f]{64})")

    fun iconsRoot(noBackupFilesDir: File): File = File(noBackupFilesDir, ICONS)

    /** A picture's file name: the 64 hex digits of `sha256:<64 hex>`, in lower case; null for anything else. */
    fun iconName(picture: String?): String? = picture?.let { PICTURE.matchEntire(it)?.groupValues?.get(1) }

    /**
     * Keeps the pictures given (base64, by `sha256:<64 hex>`) that `targets` name, and forgets every other one there. One
     * that is not a small picture is left out; the rest are still kept. Each is written whole or not at all: the share
     * sheet may be reading it.
     */
    fun syncIcons(root: File, pictures: JSONObject?, targets: Targets) {
        val named = targets.projects.mapNotNullTo(LinkedHashSet()) { it.picture }
        if (pictures != null) {
            for (picture in named.filter { pictures.has(it) }.take(MAX_ICONS)) {
                val name = iconName(picture) ?: continue
                val bytes = decodeIcon(pictures.opt(picture) as? String) ?: continue
                try {
                    if (!root.isDirectory && !root.mkdirs()) break
                    val part = File(root, "$name.part")
                    part.writeBytes(bytes)
                    if (!part.renameTo(File(root, name))) part.delete()
                } catch (_: IOException) {
                    // Not kept (the disk is full): the letter shows.
                }
            }
        }
        val keep = named.mapNotNullTo(HashSet()) { iconName(it) }
        root.listFiles()?.forEach { if (it.name !in keep) it.deleteRecursively() }
    }

    /** Where a project's picture is, when it is there. */
    fun iconFile(root: File, picture: String?): File? = iconName(picture)?.let { File(root, it) }?.takeIf { it.isFile }

    /** Signed out: every picture goes, and the folder. */
    fun clearIcons(root: File) {
        root.deleteRecursively()
    }

    /** The bytes of a picture as it was sent: base64 of 1 to `MAX_ICON_BYTES`, a PNG, JPEG, GIF or WebP by its first bytes. */
    fun decodeIcon(base64: String?): ByteArray? {
        // Too long is refused before it is decoded.
        if (base64 == null || base64.length > (MAX_ICON_BYTES + 2) / 3 * 4) return null
        val bytes = try {
            Base64.getDecoder().decode(base64)
        } catch (_: IllegalArgumentException) {
            return null
        }
        return bytes.takeIf { it.size in 1..MAX_ICON_BYTES && isRaster(it) }
    }

    private fun isRaster(b: ByteArray): Boolean {
        fun has(at: Int, vararg want: Int) = b.size >= at + want.size && want.indices.all { b[at + it] == want[it].toByte() }
        fun says(at: Int, want: String) = has(at, *IntArray(want.length) { want[it].code })
        return has(0, 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A) || has(0, 0xFF, 0xD8, 0xFF) ||
            says(0, "GIF87a") || says(0, "GIF89a") || (says(0, "RIFF") && says(8, "WEBP"))
    }

    // --------------------------------------------------------------------------------------- recents and the grid

    /** The most project ids `share.recents` keeps. */
    const val MAX_RECENTS = 8

    /**
     * The projects last shared to on this phone, newest first (`share.recents`, native only, wiped with
     * `share.targets` on sign-out): safe ids, each once, at most `MAX_RECENTS`. Unreadable is none.
     */
    fun parseRecents(raw: String?): List<String> {
        if (raw.isNullOrEmpty()) return emptyList()
        val arr = runCatching { JSONObject(raw).optJSONArray("ids") }.getOrNull() ?: return emptyList()
        val out = LinkedHashSet<String>()
        for (i in 0 until arr.length()) {
            val id = arr.opt(i) as? String
            if (isSafeId(id)) out.add(id!!)
            if (out.size >= MAX_RECENTS) break
        }
        return out.toList()
    }

    /** The recents with `id` first (an earlier mention moves up, the oldest falls off), as kept JSON. */
    fun recordRecent(raw: String?, id: String): String {
        val ids = (listOf(id).filter { isSafeId(it) } + parseRecents(raw).filter { it != id }).take(MAX_RECENTS)
        return JSONObject().put("ids", JSONArray(ids)).toString()
    }

    /** The grid's projects after the Assistant, and whether `All projects` ends it (iOS `SharePlaces.grid`). */
    data class Grid(val projects: List<Target>, val showsAllProjects: Boolean) {
        val hidden: Boolean get() = projects.isEmpty() && !showsAllProjects
    }

    /**
     * Up to six places (four in one column) show as built. Past that: the Assistant, four projects (two in one column)
     * and `All projects`: the one chosen from the list in this sheet, then the recents (newest first), then the app's
     * order, each once, and only those still synced.
     */
    fun gridPlaces(all: List<Target>, recents: List<String>, picked: String?, oneColumn: Boolean): Grid {
        val fits = if (oneColumn) 4 else 6
        if (1 + all.size <= fits) return Grid(all, false)
        val slots = if (oneColumn) 2 else 4
        val byId = LinkedHashMap<String, Target>()
        for (t in all) byId.putIfAbsent(t.id, t)
        val shown = LinkedHashMap<String, Target>()
        for (id in listOfNotNull(picked) + recents + all.map { it.id }) {
            if (shown.size >= slots) break
            val t = byId[id] ?: continue
            shown.putIfAbsent(id, t)
        }
        return Grid(shown.values.toList(), true)
    }

    /** A name folded for search: accents removed (NFD, marks dropped), lower-cased. */
    private fun fold(s: String): String =
        java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFD).replace(MARKS, "").lowercase(Locale.ROOT)

    private val MARKS = Regex("\\p{Mn}+")

    /** Whether a name holds what was typed, anywhere: case, accents and spaces at either end aside. Nothing typed: all. */
    fun matches(name: String, query: String): Boolean {
        val q = fold(query.trim())
        return q.isEmpty() || fold(name).contains(q)
    }

    // -------------------------------------------------------------------------------------------- pending share

    /** A file staged for the app: its id, its clean name, its type and its size in bytes. */
    data class StagedFile(val id: String, val name: String, val mime: String, val size: Long)

    /** What was shared (`share.pending`). */
    data class Pending(
        val title: String? = null,
        val text: String? = null,
        val url: String? = null,
        val destination: Destination? = null,
        val batchId: String? = null,
        val files: List<StagedFile> = emptyList(),
    ) {
        val isEmpty: Boolean get() = title == null && text == null && url == null && files.isEmpty()

        fun toJson(): JSONObject {
            val o = JSONObject()
            title?.let { o.put("title", it) }
            text?.let { o.put("text", it) }
            url?.let { o.put("url", it) }
            destination?.let { o.put("destination", it.toJson()) }
            if (batchId != null && files.isNotEmpty()) {
                o.put("batchId", batchId)
                val list = JSONArray()
                for (f in files) list.put(JSONObject().put("id", f.id).put("name", f.name).put("mime", f.mime).put("size", f.size))
                o.put("files", list)
            }
            return o
        }

        companion object {
            /** A kept share, held to the same rules it was written under; null when nothing usable is left. */
            fun parse(raw: String?): Pending? {
                if (raw.isNullOrEmpty()) return null
                val o = runCatching { JSONObject(raw) }.getOrNull() ?: return null
                fun str(k: String) = (o.opt(k) as? String)?.takeIf { it.isNotEmpty() }
                val batch = (o.opt("batchId") as? String)?.takeIf { isUuid(it) }
                val files = ArrayList<StagedFile>()
                val list = o.optJSONArray("files")
                if (batch != null && list != null) {
                    for (i in 0 until list.length()) {
                        if (files.size >= MAX_FILES) break
                        val f = list.optJSONObject(i) ?: continue
                        val id = f.opt("id") as? String
                        val size = f.optLong("size", -1L)
                        if (!isUuid(id) || size < 0 || size > MAX_FILE_BYTES) continue
                        files.add(StagedFile(id!!, cleanName(f.opt("name") as? String), (f.opt("mime") as? String)?.takeIf { it.isNotEmpty() } ?: "application/octet-stream", size))
                    }
                }
                val url = str("url")?.takeIf { it.length <= MAX_TEXT }
                val p = Pending(
                    title = str("title")?.let { cap(it) },
                    text = str("text")?.let { cap(it) },
                    url = url,
                    destination = Destination.fromJson(o.optJSONObject("destination")),
                    batchId = if (files.isEmpty()) null else batch,
                    files = files,
                )
                return if (p.isEmpty) null else p
            }
        }
    }

    // --------------------------------------------------------------------------------------------- staged files

    /** The inbox under a cache folder. */
    fun inboxRoot(cacheDir: File): File = File(cacheDir, INBOX)

    /** A new batch's folder, made. */
    fun newBatch(root: File): Pair<String, File> {
        val id = newId()
        val dir = File(root, id)
        if (!dir.mkdirs() && !dir.isDirectory) throw IOException("No folder for the share")
        return id to dir
    }

    /** Why a file was not staged. */
    enum class Skip { TOO_MANY, TOO_LARGE, UNREADABLE }

    /** How staging one file went: staged, or skipped and why. */
    sealed class StageResult {
        data class Staged(val file: StagedFile) : StageResult()
        data class Skipped(val why: Skip) : StageResult()
    }

    /**
     * Copies one file into a batch, `COPY_CHUNK` bytes at a time, stopping (and taking back what was written) once it
     * passes `MAX_FILE_BYTES` or what is left of the batch's `budget`. `budget` is what the batch may still take.
     */
    fun stage(batchDir: File, name: String?, mime: String?, input: InputStream, budget: Long): StageResult {
        val limit = minOf(MAX_FILE_BYTES, budget)
        if (limit <= 0) return StageResult.Skipped(Skip.TOO_LARGE)
        val id = newId()
        val clean = cleanName(name)
        val file = File(batchDir, "$id-$clean")
        var written = 0L
        try {
            FileOutputStream(file).use { out ->
                val buf = ByteArray(COPY_CHUNK)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    written += n
                    if (written > limit) {
                        out.close()
                        file.delete()
                        return StageResult.Skipped(Skip.TOO_LARGE)
                    }
                    out.write(buf, 0, n)
                }
            }
        } catch (_: IOException) {
            file.delete()
            return StageResult.Skipped(Skip.UNREADABLE)
        }
        return StageResult.Staged(StagedFile(id, clean, mime?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() } ?: "application/octet-stream", written))
    }

    /** A staged file by its batch and id, found by its name's `<id>-` start: never a path the page gave. */
    fun find(root: File, batchId: String?, id: String?): File? {
        if (!isUuid(batchId) || !isUuid(id)) return null
        val dir = File(root, batchId!!)
        return dir.listFiles()?.firstOrNull { it.isFile && it.name.startsWith("$id-") }
    }

    /** One piece of a staged file: its bytes, whether it is the last, and the whole file's size. */
    class Chunk(val bytes: ByteArray, val eof: Boolean, val size: Long)

    /**
     * Reads `length` bytes (at most `MAX_READ`) from `offset` of a staged file. Throws `IllegalArgumentException` for
     * a bad id, offset or length, and `FileNotFoundException` when there is no such file.
     */
    fun readChunk(root: File, batchId: String?, id: String?, offset: Long, length: Int): Chunk {
        require(isUuid(batchId) && isUuid(id)) { "not a staged file's id" }
        require(offset >= 0) { "offset must not be negative" }
        require(length in 1..MAX_READ) { "length must be 1 to $MAX_READ" }
        val file = find(root, batchId, id) ?: throw FileNotFoundException("no such staged file")
        RandomAccessFile(file, "r").use { raf ->
            val size = raf.length()
            if (offset >= size) return Chunk(ByteArray(0), true, size)
            raf.seek(offset)
            val want = minOf(length.toLong(), size - offset).toInt()
            val buf = ByteArray(want)
            var got = 0
            while (got < want) {
                val n = raf.read(buf, got, want - got)
                if (n < 0) break
                got += n
            }
            val bytes = if (got == want) buf else buf.copyOf(got)
            return Chunk(bytes, offset + got >= size, size)
        }
    }

    /** Removes a batch at once (nothing when it is gone, or the id is not one). */
    fun release(root: File, batchId: String?): Boolean {
        if (!isUuid(batchId)) return false
        val dir = File(root, batchId!!)
        if (dir.exists()) dir.deleteRecursively()
        return true
    }

    /**
     * Removes batches older than `STALE_MS` (and anything in the inbox that is not a batch); one in `keeping` (the batch
     * the waiting `share.pending` names) only once older than `KEPT_STALE_MS`.
     */
    fun sweep(root: File, nowMs: Long, keeping: Set<String> = emptySet()) {
        val cutoff = nowMs - STALE_MS
        val keptCutoff = nowMs - KEPT_STALE_MS
        root.listFiles()?.forEach { entry ->
            val limit = if (entry.name in keeping) keptCutoff else cutoff
            if (!isUuid(entry.name) || !entry.isDirectory || entry.lastModified() < limit) entry.deleteRecursively()
        }
    }

    /** The batch a kept `share.pending` names, for the sweep to keep: empty when none. */
    fun waitingBatch(raw: String?): Set<String> = Pending.parse(raw)?.batchId?.let { setOf(it) } ?: emptySet()
}
