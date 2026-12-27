package dev.pill.app.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.view.WindowInsetsCompat
import dev.pill.app.R

/**
 * Quick capture's one setting, Pill's own screen (Wave N7b; the system offers none on Android): its Project (any open
 * project, or the Assistant). Opened as the widget is placed and from its Reconfigure; backing out keeps the default.
 * The widgets wear Pill's Dark and Light only (owner, 21 Dec 2026): Inbox and Running threads have no settings.
 */
class WidgetConfigActivity : Activity() {
    private var appWidgetId = AppWidgetManager.INVALID_APPWIDGET_ID
    private var capture = false
    private var preview = false
    private var night = false
    private var snapshot: WidgetSnapshot? = null
    private var project: String? = null
    private lateinit var list: LinearLayout

    private val inkColor get() = if (night) 0xFF121311.toInt() else 0xFFF4F4F1.toInt()
    private val textColor get() = if (night) 0xFFF4F4F1.toInt() else 0xFF121311.toInt()
    private val secondColor get() = if (night) 0xFF9FA197.toInt() else 0xFF5A5C54.toInt()
    private val cardColor get() = if (night) 0xFF1C1D1A.toInt() else 0xFFFFFFFF.toInt()
    private val borderColor get() = if (night) 0xFF2A2B27.toInt() else 0xFFE7E7E2.toInt()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        preview = intent.getBooleanExtra(EXTRA_PREVIEW, false) && WidgetDebug.enabled
        appWidgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (!preview && appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish()
            return
        }
        // Placed even when backed out of: the defaults are a whole setting.
        if (!preview) setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId))
        night = when (intent.getStringExtra(EXTRA_THEME)) {
            "dark" -> true
            "light" -> false
            else -> (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        }
        val provider = if (preview) null else AppWidgetManager.getInstance(this).getAppWidgetInfo(appWidgetId)?.provider?.className
        capture = if (preview) true else provider == QuickCaptureWidgetReceiver::class.java.name
        snapshot = if (preview) WidgetFixtures.busy(System.currentTimeMillis()) else WidgetStore.read(this)
        project = if (preview) null else WidgetStore.project(this, appWidgetId)
        // Any other widget has nothing to set (an older placement's Reconfigure): placed as it is.
        if (!capture) {
            finish()
            return
        }
        window.setBackgroundDrawable(ColorDrawable(inkColor))
        systemBars(window, night)
        render(provider)
    }

    private fun dp(v: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

    private fun label(s: String, sp: Float, color: Int, medium: Boolean = false): TextView = TextView(this).apply {
        text = s
        setTextColor(color)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
        typeface = Typeface.create("sans-serif-medium".takeIf { medium } ?: "sans-serif", Typeface.NORMAL)
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
    }

    private fun render(provider: String?) {
        val root = ScrollView(this).apply { setBackgroundColor(inkColor); isFillViewport = true }
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20f), dp(24f), dp(20f), dp(24f))
        }
        root.addView(column, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val title = getString(R.string.widget_capture_name)
        column.addView(label(title, 22f, textColor, medium = true))
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        column.addView(list, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8f) })
        fill()
        val done = label(getString(R.string.widget_config_done), 15f, inkColor, medium = true).apply {
            gravity = Gravity.CENTER
            background = GradientDrawable().apply { setColor(textColor); cornerRadius = dp(999f).toFloat() }
            setOnClickListener { save() }
            contentDescription = getString(R.string.widget_config_done)
        }
        column.addView(done, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52f)).apply { topMargin = dp(28f) })
        // Edge to edge (Android 15 and up): the system bars' insets as padding, the ground behind them.
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(root)
    }

    /** The sections, drawn again after each pick. */
    private fun fill() {
        list.removeAllViews()
        if (capture) {
            section(getString(R.string.widget_config_project))
            val chosen = CaptureTarget.resolve(snapshot, project).projectId ?: CaptureTarget.ASSISTANT_SETTING
            val words = widgetWords(this)
            val assistantName = words.assistantNamed(snapshot?.assistantName)
            row(assistantName, null, null, chosen == CaptureTarget.ASSISTANT_SETTING) { project = CaptureTarget.ASSISTANT_SETTING; fill() }
            for (p in snapshot?.projects.orEmpty()) {
                row(p.name.ifEmpty { words.project }, p.icon, p.name, chosen == p.id) { project = p.id; fill() }
            }
        }
    }

    private fun section(name: String) {
        list.addView(label(name, 13f, secondColor), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(20f)
            bottomMargin = dp(8f)
        })
    }

    private fun row(name: String, icon: String?, letterOf: String?, selected: Boolean, glyphless: Boolean = false, pick: () -> Unit) {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14f), 0, dp(16f), 0)
            background = GradientDrawable().apply {
                setColor(cardColor)
                cornerRadius = dp(12f).toFloat()
                setStroke(dp(1f), if (selected) textColor else borderColor)
            }
            isClickable = true
            isFocusable = true
            setOnClickListener { pick() }
            contentDescription = name
            isSelected = selected
        }
        if (!glyphless) {
            val res = glyphRes(icon)
            val mark: View = if (res != null) {
                ImageView(this).apply {
                    setImageResource(res)
                    imageTintList = ColorStateList.valueOf(textColor)
                }
            } else if (letterOf == null) {
                // The Assistant: Glossy Buddy's small cut.
                ImageView(this).apply { setImageResource(R.drawable.widget_buddy_small) }
            } else {
                label(letterOf.trim().firstOrNull()?.uppercaseChar()?.toString() ?: "?", 14f, textColor, medium = true).apply { gravity = Gravity.CENTER }
            }
            row.addView(FrameLayout(this).apply { addView(mark, FrameLayout.LayoutParams(dp(18f), dp(18f), Gravity.CENTER)) }, LinearLayout.LayoutParams(dp(22f), dp(22f)))
            row.addView(View(this), LinearLayout.LayoutParams(dp(12f), 1))
        }
        row.addView(label(name, 15f, textColor, medium = selected), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (selected) {
            row.addView(label("\u2713", 16f, textColor, medium = true))
        }
        list.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52f)).apply { topMargin = dp(8f) })
    }

    private fun save() {
        if (!preview) {
            // Quick capture keeps a destination, never "whatever is most recent": a pick as made, else the project it
            // resolves to now (unset only while there is no project).
            val keep = project ?: CaptureTarget.settingToPersist(snapshot, null)
            WidgetStore.save(this, appWidgetId, keep)
            PillWidgets.refreshOne(this, appWidgetId)
        }
        finish()
    }

    companion object {
        /**
         * Edge to edge, the screen's own ground behind the bars, and their icons readable on it: dark icons on Light,
         * light icons on Dark.
         */
        @Suppress("DEPRECATION")
        fun systemBars(window: android.view.Window, night: Boolean) {
            WindowCompat.setDecorFitsSystemWindows(window, false)
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
            WindowInsetsControllerCompat(window, window.decorView).apply {
                isAppearanceLightStatusBars = !night
                isAppearanceLightNavigationBars = !night
            }
        }

        const val EXTRA_PREVIEW = "dev.pill.app.widgets.PREVIEW"
        const val EXTRA_THEME = "dev.pill.app.widgets.THEME"
    }
}
