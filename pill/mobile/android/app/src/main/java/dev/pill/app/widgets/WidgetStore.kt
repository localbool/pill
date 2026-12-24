package dev.pill.app.widgets

import android.content.Context
import java.io.File

/**
 * The snapshot the widgets draw, kept in the app's no-backup folder (`pill-widgets/snapshot.json`, never in a backup),
 * and Quick capture's one setting (`project`) by app widget id.
 */
object WidgetStore {
    private const val DIR = "pill-widgets"
    private const val FILE = "snapshot.json"
    private const val PREFS = "pill.widgets"

    private fun file(context: Context): File = File(File(context.noBackupFilesDir, DIR), FILE)

    @Volatile private var cached: Pair<Long, WidgetSnapshot?>? = null

    /**
     * The snapshot kept, read again only when the file changed; null when there is none or it no longer reads. One that
     * says it is not paired (signed out, or written mid sign-out) reads as the empty one: no title, name or count.
     */
    fun read(context: Context): WidgetSnapshot? = readFile(context)?.shown()

    private fun readFile(context: Context): WidgetSnapshot? {
        val f = file(context)
        if (!f.isFile) return null
        val stamp = f.lastModified() xor f.length()
        cached?.let { (s, snap) -> if (s == stamp) return snap }
        val snap = runCatching { WidgetSnapshot.decode(f.readText(Charsets.UTF_8)) }.getOrNull()
        cached = stamp to snap
        return snap
    }

    /** Keeps a snapshot (its re-encoded, checked form), written whole or not at all. */
    @Synchronized
    fun write(context: Context, snapshot: WidgetSnapshot) {
        val f = file(context)
        f.parentFile?.mkdirs()
        val tmp = File(f.parentFile, "$FILE.tmp")
        tmp.writeText(snapshot.encode(), Charsets.UTF_8)
        if (!tmp.renameTo(f)) {
            f.delete()
            if (!tmp.renameTo(f)) {
                tmp.delete()
                throw java.io.IOException("could not keep the widget snapshot")
            }
        }
        cached = null
    }

    /** Signed out or reset: nothing of the hub's is left for the widgets. */
    @Synchronized
    fun clear(context: Context) {
        file(context).delete()
        cached = null
    }

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun project(context: Context, appWidgetId: Int): String? = prefs(context).getString("project.$appWidgetId", null)

    fun save(context: Context, appWidgetId: Int, project: String?) {
        prefs(context).edit().apply {
            if (project != null) putString("project.$appWidgetId", project) else remove("project.$appWidgetId")
            // A color style an earlier build kept (Pill or Wallpaper): gone, there is only Pill's now.
            remove("colors.$appWidgetId")
        }.apply()
    }

    /** Quick capture's destination alone: kept once resolved, or as picked. */
    fun saveProject(context: Context, appWidgetId: Int, project: String) {
        prefs(context).edit().putString("project.$appWidgetId", project).apply()
    }

    /** A widget taken off the home screen: its settings go with it. */
    fun forget(context: Context, appWidgetIds: IntArray) {
        prefs(context).edit().apply {
            for (id in appWidgetIds) {
                remove("project.$id")
                remove("colors.$id")
            }
        }.apply()
    }
}
