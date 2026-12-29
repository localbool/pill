package dev.pill.app.widgets

import dev.pill.app.DeepLink
import org.json.JSONArray
import org.json.JSONObject

// What the widgets draw (`WidgetSnapshotV1`): written by the web app (`platform/widgetSnapshot.ts`), handed over by
// `PillNative.widgetsSync`, read again here under the same rules before anything is kept or drawn. Pure Kotlin with
// org.json: no android.* (the JVM tests read it against `test-vectors/widget-vectors.json`).

/** The 22 project glyphs the app draws (`GLYPH_DRAWINGS` in the web client's ui.tsx). */
val WIDGET_GLYPHS: Set<String> = setOf(
    "anchor", "arrows", "shield", "house", "folder", "server", "laptop", "page", "gear", "star", "heart",
    "bolt", "flag", "book", "box", "chart", "code", "bag", "leaf", "mountain", "briefcase", "calendar",
)

data class WidgetAsk(
    val id: String,
    val title: String,
    val projectId: String?,
    val projectName: String?,
    val projectIcon: String?,
    val roleName: String?,
    val raisedAt: Long,
    val blocking: Boolean,
)

/** Running threads in one project; `projectId` "" is Home (outside any project). */
data class WidgetLane(val projectId: String, val projectName: String, val projectIcon: String?, val count: Int)

data class WidgetThread(
    val id: String,
    val title: String,
    val projectId: String?,
    val projectName: String?,
    val projectIcon: String?,
    val roleName: String?,
    val startedAt: Long,
    val isDiscussion: Boolean,
)

data class WidgetProject(val id: String, val name: String, val icon: String?)

data class WidgetSnapshot(
    val paired: Boolean = false,
    val updatedAt: Long = 0,
    val waitingCount: Int = 0,
    val blockingCount: Int = 0,
    val noticesCount: Int = 0,
    val asks: List<WidgetAsk> = emptyList(),
    val runningCount: Int = 0,
    val queuedCount: Int = 0,
    val byProject: List<WidgetLane> = emptyList(),
    val threads: List<WidgetThread> = emptyList(),
    val defaultProjectId: String? = null,
    val assistantName: String = ASSISTANT,
    val projects: List<WidgetProject> = emptyList(),
    /**
     * The App lock is on: every title and name came blank (counts, times and ids kept), and the widgets draw the locked
     * bars in their place.
     */
    val redacted: Boolean = false,
) {
    /** What a widget may draw: this snapshot while the app is paired, else the empty one (signed out). */
    fun shown(): WidgetSnapshot = if (paired) this else WidgetSnapshot()

    fun encode(): String {
        fun opt(o: JSONObject, k: String, v: Any?) = if (v != null) o.put(k, v) else o
        val inbox = JSONObject()
            .put("waitingCount", waitingCount).put("blockingCount", blockingCount).put("noticesCount", noticesCount)
            .put("asks", JSONArray(asks.map { a ->
                JSONObject().put("id", a.id).put("title", a.title).also {
                    opt(it, "projectId", a.projectId); opt(it, "projectName", a.projectName)
                    opt(it, "projectIcon", a.projectIcon); opt(it, "roleName", a.roleName)
                }.put("raisedAt", a.raisedAt).put("blocking", a.blocking)
            }))
        val running = JSONObject()
            .put("runningCount", runningCount).put("queuedCount", queuedCount)
            .put("byProject", JSONArray(byProject.map { l ->
                JSONObject().put("projectId", l.projectId).put("projectName", l.projectName).also { opt(it, "projectIcon", l.projectIcon) }.put("count", l.count)
            }))
            .put("threads", JSONArray(threads.map { t ->
                JSONObject().put("id", t.id).put("title", t.title).also {
                    opt(it, "projectId", t.projectId); opt(it, "projectName", t.projectName)
                    opt(it, "projectIcon", t.projectIcon); opt(it, "roleName", t.roleName)
                }.put("startedAt", t.startedAt).put("isDiscussion", t.isDiscussion)
            }))
        val capture = JSONObject()
            .put("defaultProjectId", defaultProjectId ?: JSONObject.NULL)
            .put("assistantName", assistantName)
            .put("projects", JSONArray(projects.map { p -> JSONObject().put("id", p.id).put("name", p.name).also { opt(it, "icon", p.icon) } }))
        return JSONObject().put("v", 1).put("paired", paired).put("updatedAt", updatedAt).put("redacted", redacted)
            .put("inbox", inbox).put("running", running).put("capture", capture).toString()
    }

    companion object {
        const val ASSISTANT = "Assistant"
        const val MAX_TEXT = 120
        const val MAX_COUNT = 1_000_000
        const val MAX_ASKS = 12
        const val MAX_THREADS = 12
        const val MAX_LANES = 24
        const val MAX_PROJECTS = 50
        /** The most a snapshot may be, as handed over. */
        const val MAX_BYTES = 256 * 1024

        /** The snapshot a text holds, under the contract's rules; null when it is not one (bad JSON, `v` not 1). */
        fun decode(raw: String): WidgetSnapshot? {
            if (raw.length > MAX_BYTES) return null
            val root = try {
                JSONObject(raw)
            } catch (_: Exception) {
                return null
            }
            // `v` must be 1 when it is there (a later format is never read as this one); `{}` is an empty snapshot.
            if (root.has("v")) {
                val v = root.opt("v")
                if (v !is Number || v.toDouble() != 1.0) return null
            }
            val inbox = root.optJSONObject("inbox") ?: JSONObject()
            val running = root.optJSONObject("running") ?: JSONObject()
            val capture = root.optJSONObject("capture") ?: JSONObject()

            val asks = objects(inbox.optJSONArray("asks")).mapNotNull { a ->
                val id = safeId(a.opt("id")) ?: return@mapNotNull null
                WidgetAsk(
                    id = id,
                    title = text(a.opt("title")) ?: "",
                    projectId = safeId(a.opt("projectId")),
                    projectName = text(a.opt("projectName")),
                    projectIcon = glyph(a.opt("projectIcon")),
                    roleName = text(a.opt("roleName")),
                    raisedAt = time(a.opt("raisedAt")),
                    blocking = a.opt("blocking") == true,
                )
            }.take(MAX_ASKS)
            val lanes = objects(running.optJSONArray("byProject")).mapNotNull { l ->
                val raw = l.opt("projectId")
                val pid = if (raw == "") "" else safeId(raw) ?: return@mapNotNull null
                WidgetLane(pid, text(l.opt("projectName")) ?: "", glyph(l.opt("projectIcon")), count(l.opt("count")))
            }.take(MAX_LANES)
            val threads = objects(running.optJSONArray("threads")).mapNotNull { t ->
                val id = safeId(t.opt("id")) ?: return@mapNotNull null
                WidgetThread(
                    id = id,
                    title = text(t.opt("title")) ?: "",
                    projectId = safeId(t.opt("projectId")),
                    projectName = text(t.opt("projectName")),
                    projectIcon = glyph(t.opt("projectIcon")),
                    roleName = text(t.opt("roleName")),
                    startedAt = time(t.opt("startedAt")),
                    isDiscussion = t.opt("isDiscussion") == true,
                )
            }.take(MAX_THREADS)
            val projects = objects(capture.optJSONArray("projects")).mapNotNull { p ->
                val id = safeId(p.opt("id")) ?: return@mapNotNull null
                WidgetProject(id, text(p.opt("name")) ?: "", glyph(p.opt("icon")))
            }.take(MAX_PROJECTS)
            val def = safeId(capture.opt("defaultProjectId"))?.takeIf { d -> projects.any { it.id == d } }
            return WidgetSnapshot(
                paired = root.opt("paired") == true,
                updatedAt = time(root.opt("updatedAt")),
                waitingCount = count(inbox.opt("waitingCount")),
                blockingCount = count(inbox.opt("blockingCount")),
                noticesCount = count(inbox.opt("noticesCount")),
                asks = asks,
                runningCount = count(running.opt("runningCount")),
                queuedCount = count(running.opt("queuedCount")),
                byProject = lanes,
                threads = threads,
                defaultProjectId = def,
                assistantName = text(capture.opt("assistantName"))?.takeIf { it.isNotEmpty() } ?: ASSISTANT,
                projects = projects,
                redacted = root.opt("redacted") == true,
            )
        }

        private fun objects(a: JSONArray?): List<JSONObject> {
            if (a == null) return emptyList()
            return (0 until a.length()).mapNotNull { a.opt(it) as? JSONObject }
        }

        /** A count: a JSON number, floored, within [0, MAX_COUNT]; anything else 0. */
        internal fun count(v: Any?): Int {
            if (v !is Number) return 0
            val d = v.toDouble()
            if (d.isNaN()) return 0
            return kotlin.math.floor(d).coerceIn(0.0, MAX_COUNT.toDouble()).toInt()
        }

        /** A time in epoch ms: a JSON number, floored, never below 0; anything else 0. */
        internal fun time(v: Any?): Long {
            if (v !is Number) return 0
            val d = v.toDouble()
            if (d.isNaN() || d <= 0) return 0
            return if (d >= Long.MAX_VALUE.toDouble()) Long.MAX_VALUE else kotlin.math.floor(d).toLong()
        }

        /** A string trimmed (JavaScript's trim) and capped at 120 UTF-16 units, the 120th an ellipsis; null if not a string. */
        internal fun text(v: Any?): String? {
            if (v !is String) return null
            return cap(DeepLink.jsTrim(v))
        }

        fun cap(s: String): String {
            if (s.length <= MAX_TEXT) return s
            var end = MAX_TEXT - 1
            if (Character.isHighSurrogate(s[end - 1])) end--
            return s.substring(0, end) + "\u2026"
        }

        private fun safeId(v: Any?): String? = (v as? String)?.takeIf { DeepLink.isSafeId(it) }

        private fun glyph(v: Any?): String? = (v as? String)?.takeIf { it in WIDGET_GLYPHS }
    }
}

/** Where a Quick capture widget starts its thread: a project, or the Assistant (`projectId` null). */
data class CaptureTarget(val projectId: String?, val name: String, val icon: String?, private val words: WidgetWords = WidgetWords.ENGLISH) {
    /** `New discussion` in a project (the app's word for a project's thread), `New thread` for the Assistant. */
    val label: String get() = if (projectId != null) words.newDiscussion else words.newThread

    companion object {
        /** The per-widget setting: a project id, `assistant`, or null (unset). */
        const val ASSISTANT_SETTING = "assistant"

        /**
         * The widget's destination: its own project while that is still open, the Assistant when it says so, else the
         * snapshot's most recently used project, else the Assistant.
         */
        fun resolve(snapshot: WidgetSnapshot?, setting: String?, words: WidgetWords = WidgetWords.ENGLISH): CaptureTarget {
            // With the App lock on, no name is shown: the destination reads `Pill` (its label still says which kind).
            val locked = snapshot?.redacted == true
            val assistant = CaptureTarget(null, if (locked) LOCKED_NAME else words.assistantNamed(snapshot?.assistantName), null, words)
            if (setting == ASSISTANT_SETTING) return assistant
            val projects = snapshot?.projects.orEmpty()
            val chosen = setting?.let { s -> projects.firstOrNull { it.id == s } }
                ?: snapshot?.defaultProjectId?.let { d -> projects.firstOrNull { it.id == d } }
                ?: return assistant
            return CaptureTarget(chosen.id, if (locked) LOCKED_NAME else chosen.name.ifEmpty { words.project }, if (locked) null else chosen.icon, words)
        }

        /** What a redacted (App lock) widget names its destination. */
        const val LOCKED_NAME = "Pill"

        /**
         * The setting to keep for a Quick capture widget whose setting is unset (placed without its settings screen, or
         * Done pressed without a pick): the project it resolves to now, so it never drifts as the member works elsewhere.
         * Null while there is no project to keep (it stays unset, and becomes the first project there is); an explicit
         * choice (a project, or `assistant`) is never replaced.
         */
        fun settingToPersist(snapshot: WidgetSnapshot?, setting: String?): String? {
            if (setting != null) return null
            return resolve(snapshot, null).projectId
        }
    }
}
