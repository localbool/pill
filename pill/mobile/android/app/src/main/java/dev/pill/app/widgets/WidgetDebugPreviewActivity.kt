package dev.pill.app.widgets

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.datastore.preferences.core.emptyPreferences
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.compose
import dev.pill.app.BuildConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * DEBUG only: every widget, drawn by its real Glance code (`GlanceAppWidget.compose` to RemoteViews, applied here) at
 * the mock's spans, in Dark or Light, busy, quiet, full or locked (App lock on), in Pill's colors: what Step 3 screenshots on
 * an emulator. `screen=config` opens the settings screen instead. Finishes at once in a release build.
 *
 * Each widget is composed off the main thread (`Dispatchers.Default`) and only its RemoteViews applied on it, so
 * switching states quickly never stalls the app; a new link (`onNewIntent`) cancels the drawing still under way.
 */
class WidgetDebugPreviewActivity : Activity() {
    private val scope = MainScope()
    private var drawing: Job? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!BuildConfig.DEBUG) {
            finish()
            return
        }
        render(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (BuildConfig.DEBUG) render(intent)
    }

    private fun render(intent: Intent) {
        drawing?.cancel()
        val dark = intent.getStringExtra(EXTRA_THEME) != "light"
        if (intent.getStringExtra(EXTRA_SCREEN) == "config") {
            startActivity(
                Intent(this, WidgetConfigActivity::class.java)
                    .putExtra(WidgetConfigActivity.EXTRA_PREVIEW, true)
                    .putExtra(WidgetConfigActivity.EXTRA_THEME, if (dark) "dark" else "light"),
            )
            finish()
            return
        }
        val stateName = intent.getStringExtra(EXTRA_STATE)
        val state = when (stateName) {
            "quiet" -> WidgetState.QUIET
            "full" -> WidgetState.FULL
            else -> WidgetState.BUSY
        }
        val themed = themedContext(dark)
        // A flat stand-in wallpaper, so each widget's own ground and corners read against it.
        val wallpaper = if (dark) 0xFF33342F.toInt() else 0xFFD4D4CE.toInt()
        val label = if (dark) 0xFFF4F4F1.toInt() else 0xFF121311.toInt()
        window.setBackgroundDrawable(ColorDrawable(wallpaper))
        WidgetConfigActivity.systemBars(window, dark)

        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16f), dp(16f), dp(16f), dp(32f))
        }
        val scroll = ScrollView(this).apply {
            setBackgroundColor(wallpaper)
            addView(column, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(scroll)

        val now = System.currentTimeMillis()
        // `state=locked`: busy with the App lock on (every name and title as a bar).
        val snapshot = if (stateName == "locked") WidgetFixtures.locked(now) else WidgetFixtures.of(state, now)
        val input = WidgetInput(snapshot, null, now)
        val widgets: List<Triple<String, GlanceAppWidget, List<Pair<Int, Int>>>> = listOf(
            Triple("Inbox", InboxGlanceWidget(input), SPANS),
            Triple("Running threads", RunningThreadsGlanceWidget(input), SPANS),
            Triple("Quick capture", QuickCaptureGlanceWidget(input), SPANS.filter { it.second < 300 }),
        )
        drawing = scope.launch {
            for ((name, widget, spans) in widgets) {
                column.addView(heading(name, label), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(20f) })
                for ((w, h) in spans) {
                    val frame = FrameLayout(this@WidgetDebugPreviewActivity).apply { contentDescription = "$name ${span(w, h)}" }
                    runCatching {
                        // Composed off the main thread; only the RemoteViews are applied here, on it.
                        val views = withContext(Dispatchers.Default) { widget.compose(themed, size = DpSize(w.dp, h.dp), state = emptyPreferences()) }
                        ensureActive()
                        frame.addView(views.apply(themed, frame), FrameLayout.LayoutParams(dp(w.toFloat()), dp(h.toFloat())))
                    }.onFailure { e ->
                        if (e is CancellationException) throw e
                        frame.addView(TextView(this@WidgetDebugPreviewActivity).apply { text = "${span(w, h)}: ${e.javaClass.simpleName}: ${e.message}"; setTextColor(label) })
                    }
                    column.addView(caption(span(w, h), label), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12f) })
                    column.addView(frame, LinearLayout.LayoutParams(dp(w.toFloat()), dp(h.toFloat())).apply { topMargin = dp(6f) })
                }
            }
            val settings = heading("Widget settings", label).apply {
                setPadding(dp(16f), dp(14f), dp(16f), dp(14f))
                background = android.graphics.drawable.GradientDrawable().apply { setStroke(dp(1f), label); cornerRadius = dp(999f).toFloat() }
                gravity = Gravity.CENTER
                setOnClickListener {
                    startActivity(
                        Intent(this@WidgetDebugPreviewActivity, WidgetConfigActivity::class.java)
                            .putExtra(WidgetConfigActivity.EXTRA_PREVIEW, true)
                            .putExtra(WidgetConfigActivity.EXTRA_THEME, if (dark) "dark" else "light"),
                    )
                }
            }
            column.addView(settings, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(28f) })
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    /** This context with Dark or Light forced: day/night colors resolve to it, as on a phone set that way. */
    private fun themedContext(dark: Boolean): Context {
        val config = Configuration(resources.configuration)
        config.uiMode = (config.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
            (if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
        return createConfigurationContext(config)
    }

    private fun span(w: Int, h: Int): String = "${if (w > 250) 4 else 2}x${when { h > 300 -> 3; h > 150 -> 2; else -> 1 }}  $w x $h"

    private fun dp(v: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

    private fun heading(s: String, color: Int) = TextView(this).apply {
        text = s
        setTextColor(color)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }

    private fun caption(s: String, color: Int) = TextView(this).apply {
        text = s
        setTextColor(color)
        alpha = 0.7f
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
    }

    companion object {
        const val EXTRA_THEME = "dev.pill.app.widgets.preview.THEME"
        const val EXTRA_STATE = "dev.pill.app.widgets.preview.STATE"
        const val EXTRA_SCREEN = "dev.pill.app.widgets.preview.SCREEN"

        /** The mock's bounds (wiki §4): 2x1, 4x1, 2x2, 4x2, 4x3. */
        val SPANS = listOf(174 to 102, 364 to 102, 174 to 220, 364 to 220, 364 to 338)
    }
}
