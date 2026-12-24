package dev.pill.app.widgets

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.datastore.preferences.core.longPreferencesKey
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** The three widgets, redrawn together when the snapshot changes. */
object PillWidgets {
    private val STAMP = longPreferencesKey("pill.widgets.drawn")
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Keeps a snapshot the page handed over (`widgetsSync`): false when it is not one. */
    fun sync(context: Context, text: String): Boolean {
        val snapshot = WidgetSnapshot.decode(text) ?: return false
        WidgetStore.write(context, snapshot)
        refresh(context)
        return true
    }

    /** Signed out: the widgets draw their quiet state, with nothing of the hub's left. */
    fun clear(context: Context) {
        WidgetStore.clear(context)
        refresh(context)
    }

    /** Redraws every placed widget, and starts or stops the minute ticker. */
    fun refresh(context: Context, only: Class<out GlanceAppWidget>? = null) {
        val app = context.applicationContext
        scope.launch {
            redraw(app, only)
            WidgetTicker.sync(app)
        }
    }

    /** Redraws one widget (its settings changed). */
    fun refreshOne(context: Context, appWidgetId: Int) {
        val app = context.applicationContext
        scope.launch {
            val manager = GlanceAppWidgetManager(app)
            val id = runCatching { manager.getGlanceIdBy(appWidgetId) }.getOrNull() ?: return@launch
            for (w in widgets()) {
                if (manager.getGlanceIds(w.javaClass).contains(id)) stampAndUpdate(app, w, id)
            }
        }
    }

    suspend fun redraw(context: Context, only: Class<out GlanceAppWidget>? = null) {
        val manager = GlanceAppWidgetManager(context)
        for (w in widgets()) {
            if (only != null && w.javaClass != only) continue
            for (id in manager.getGlanceIds(w.javaClass)) stampAndUpdate(context, w, id)
        }
    }

    private suspend fun stampAndUpdate(context: Context, widget: GlanceAppWidget, id: androidx.glance.GlanceId) {
        runCatching {
            // A new stamp is a new state: a session already running draws again (it reads the snapshot afresh).
            updateAppWidgetState(context, id) { it[STAMP] = System.nanoTime() }
            widget.update(context, id)
        }
    }

    private fun widgets(): List<GlanceAppWidget> = listOf(InboxGlanceWidget(), RunningThreadsGlanceWidget(), QuickCaptureGlanceWidget())
}

/**
 * Redraws Running threads each minute while a thread runs (Glance has no timeline of its own): an inexact alarm
 * (`setWindow`, no exact-alarm permission, no foreground service), set only while the snapshot counts a running thread,
 * a Running threads widget is placed and the snapshot is under an hour old (`shouldTick`); cancelled otherwise, after a
 * reboot or an update too (`onUpdate` asks again).
 */
object WidgetTicker {
    private const val PERIOD_MS = 60_000L
    private const val WINDOW_MS = 15_000L

    private fun pending(context: Context, create: Boolean): PendingIntent? {
        val intent = Intent(context, WidgetRefreshReceiver::class.java).setAction(WidgetRefreshReceiver.ACTION)
        val flags = PendingIntent.FLAG_IMMUTABLE or if (create) PendingIntent.FLAG_UPDATE_CURRENT else PendingIntent.FLAG_NO_CREATE
        return PendingIntent.getBroadcast(context, 0, intent, flags)
    }

    /** How long after the newest word from the app the ticking stops: the app may be gone, its threads long done. */
    const val STALE_MS = 60 * 60_000L

    /**
     * Whether it should tick: a running thread, a Running threads widget on a home screen, and a snapshot no older than
     * an hour (by its own time or its newest thread's start, whichever is later). Pure, for the tests.
     */
    fun shouldTick(snapshot: WidgetSnapshot?, now: Long, placed: Boolean): Boolean {
        if (!placed || snapshot == null || snapshot.runningCount <= 0) return false
        val newest = maxOf(snapshot.updatedAt, snapshot.threads.maxOfOrNull { it.startedAt } ?: 0L)
        // A time far ahead of this clock (a bad row) is no heartbeat either; a little skew is.
        return kotlin.math.abs(now - newest) <= STALE_MS
    }

    fun wanted(context: Context): Boolean {
        val snapshot = WidgetStore.read(context) ?: return false
        if (snapshot.runningCount <= 0) return false
        val ids = AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, RunningThreadsWidgetReceiver::class.java))
        return shouldTick(snapshot, System.currentTimeMillis(), ids.isNotEmpty())
    }

    fun sync(context: Context) {
        val alarms = context.getSystemService(AlarmManager::class.java) ?: return
        if (wanted(context)) {
            val p = pending(context, create = true) ?: return
            alarms.setWindow(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + PERIOD_MS, WINDOW_MS, p)
        } else {
            pending(context, create = false)?.let {
                alarms.cancel(it)
                it.cancel()
            }
        }
    }
}

/** The minute tick: Running threads redrawn, the next tick set (or not). */
class WidgetRefreshReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION) return
        val done = goAsync()
        val app = context.applicationContext
        CoroutineScope(Dispatchers.Default).launch {
            try {
                PillWidgets.redraw(app, RunningThreadsGlanceWidget::class.java)
                WidgetTicker.sync(app)
            } finally {
                done.finish()
            }
        }
    }

    companion object {
        const val ACTION = "dev.pill.app.widgets.TICK"
    }
}

class InboxWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = InboxGlanceWidget()

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        WidgetStore.forget(context, appWidgetIds)
    }
}

class RunningThreadsWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = RunningThreadsGlanceWidget()

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        WidgetTicker.sync(context)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        WidgetStore.forget(context, appWidgetIds)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        WidgetTicker.sync(context)
    }
}

class QuickCaptureWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = QuickCaptureGlanceWidget()

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        WidgetStore.forget(context, appWidgetIds)
    }
}
