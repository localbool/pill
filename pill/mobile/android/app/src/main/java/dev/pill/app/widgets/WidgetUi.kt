package dev.pill.app.widgets

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import dev.pill.app.DeepLink
import dev.pill.app.MainActivity
import dev.pill.app.R
import androidx.glance.color.ColorProvider as dayNight

// What the three widgets share: their colors (wiki `ux/widgets` §1), the marks and glyphs (generated from the brand
// files and the app's sprite), text at the spec's sizes, lanes, the chip, and taps that open a `pill://` link in the
// app (MainActivity's VIEW path, which hands it to the page as `appUrlOpen`).

/** Pill's tokens (Ink, Ink 2, Ink 3, Ash, Paper, Paper 2, Graphite) and the half step `#EDEDEA`. */
object PillTokens {
    val INK = Color(0xFF121311)
    val PAPER = Color(0xFFF4F4F1)
    val ASH_DARK = Color(0xFF9FA197)
    val ASH_LIGHT = Color(0xFF5A5C54)
    val LANE_DARK = Color(0xFF2A2B27)
    val LANE_LIGHT = Color(0xFFE7E7E2)
    val REST_DARK = Color(0xFF1D1E1B)
    val REST_LIGHT = Color(0xFFEDEDEA)
}

/** Every color a widget draws with, by role. */
class WidgetColors(
    val ground: ColorProvider,
    val text: ColorProvider,
    val second: ColorProvider,
    val lane: ColorProvider,
    val laneText: ColorProvider,
    val laneSecond: ColorProvider,
    val rest: ColorProvider,
    val hairline: ColorProvider,
    val dictateFill: ColorProvider,
    val dictateInk: ColorProvider,
    val typeFill: ColorProvider,
    val typeInk: ColorProvider,
) {
    companion object {
        /** Pill's Dark and Light, following the phone's own: the only colors a widget wears. */
        val PILL: WidgetColors = with(PillTokens) {
            WidgetColors(
                ground = dayNight(day = PAPER, night = INK),
                text = dayNight(day = INK, night = PAPER),
                second = dayNight(day = ASH_LIGHT, night = ASH_DARK),
                lane = dayNight(day = LANE_LIGHT, night = LANE_DARK),
                laneText = dayNight(day = INK, night = PAPER),
                laneSecond = dayNight(day = ASH_LIGHT, night = ASH_DARK),
                rest = dayNight(day = REST_LIGHT, night = REST_DARK),
                hairline = dayNight(day = INK.copy(alpha = 0.1f), night = PAPER.copy(alpha = 0.1f)),
                dictateFill = dayNight(day = INK, night = PAPER),
                dictateInk = dayNight(day = PAPER, night = INK),
                typeFill = dayNight(day = LANE_LIGHT, night = LANE_DARK),
                typeInk = dayNight(day = INK, night = PAPER),
            )
        }
    }
}

/** The widget's colors: Pill's own Dark and Light, following the phone's (no other style: owner, 21 Dec 2026). */
fun widgetColors(): WidgetColors = WidgetColors.PILL

/** Every word a widget draws, in the phone's language. Read each time it draws: a widget outlives a change of language. */
fun widgetWords(context: Context): WidgetWords = WidgetWords(
    waiting = context.getString(R.string.widget_waiting),
    running = context.getString(R.string.widget_running),
    notices = context.getString(R.string.widget_notices),
    queued = context.getString(R.string.widget_queued),
    blocking = context.getString(R.string.widget_blocking),
    nonBlocking = context.getString(R.string.widget_non_blocking),
    home = context.getString(R.string.widget_home),
    project = context.getString(R.string.widget_project),
    assistant = context.getString(R.string.assistant),
    newThread = context.getString(R.string.widget_new_thread),
    newDiscussion = context.getString(R.string.widget_new_discussion),
    untitledThread = context.getString(R.string.widget_untitled_thread),
    dictate = context.getString(R.string.widget_dictate),
    type = context.getString(R.string.widget_type),
    separator = context.getString(R.string.name_separator),
    now = context.getString(R.string.widget_ago_now),
    minutes = context.getString(R.string.widget_ago_minutes),
    hours = context.getString(R.string.widget_ago_hours),
    days = context.getString(R.string.widget_ago_days),
    weeks = context.getString(R.string.widget_ago_weeks),
    months = context.getString(R.string.widget_ago_months),
    years = context.getString(R.string.widget_ago_years),
)

/** What a widget draws from: the snapshot, its own settings, and the time it is drawn at. */
data class WidgetInput(
    val snapshot: WidgetSnapshot?,
    /** Quick capture's own setting: a project id, `assistant`, or null. */
    val project: String?,
    val now: Long,
) {
    companion object {
        /**
         * The widget's input. `keepDefault` (Quick capture): an unset destination is kept as the project it resolves to
         * now, so a widget placed without its settings screen keeps the project it showed first.
         */
        fun load(context: Context, id: GlanceId, keepDefault: Boolean = false): WidgetInput {
            val appWidgetId = runCatching { GlanceAppWidgetManager(context).getAppWidgetId(id) }.getOrDefault(-1)
            val snapshot = WidgetStore.read(context)
            var project = WidgetStore.project(context, appWidgetId)
            if (keepDefault && appWidgetId >= 0) {
                CaptureTarget.settingToPersist(snapshot, project)?.let {
                    WidgetStore.saveProject(context, appWidgetId, it)
                    project = it
                }
            }
            return WidgetInput(
                snapshot = snapshot,
                project = project,
                now = System.currentTimeMillis(),
            )
        }
    }
}

/** Opens a `pill://` link in the app; a link not built (an unsafe id) opens the app as it was. */
fun openLink(context: Context, link: String?): Action {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link ?: DeepLink.homeLink())).setClass(context, MainActivity::class.java)
    return actionStartActivity(intent)
}

/**
 * Quick capture's Dictate: never a link of its own (a link alone never starts the mic). [WidgetDictateActivity], not
 * exported, keeps a trusted native handoff (`share.intent`) and opens the app at `pill://intent/dictate`.
 */
fun openDictate(context: Context, projectId: String?): Action = actionStartActivity(WidgetDictateActivity.intent(context, projectId))

/** The whole widget: its ground, the system's corner, the 16 dp inset. */
@Composable
fun WidgetFrame(colors: WidgetColors, onClick: Action?, content: @Composable () -> Unit) {
    var m = GlanceModifier.fillMaxSize().appWidgetBackground()
    m = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        m.background(colors.ground).cornerRadius(android.R.dimen.system_app_widget_background_radius)
    } else {
        m.background(ImageProvider(R.drawable.pill_wshape_r16), colorFilter = ColorFilter.tint(colors.ground))
    }
    if (onClick != null) m = m.clickable(onClick)
    Box(modifier = m.padding(WidgetPlan.INSET.dp)) { content() }
}

/** A line of text at the spec's size and weight (Android: system sans, 400 or 500). */
@Composable
fun Words(
    text: String,
    sp: Int,
    color: ColorProvider,
    medium: Boolean = false,
    lines: Int = 1,
    modifier: GlanceModifier = GlanceModifier,
    align: TextAlign? = null,
) {
    Text(
        text = text,
        modifier = modifier,
        style = TextStyle(color = color, fontSize = sp.sp, fontWeight = if (medium) FontWeight.Medium else FontWeight.Normal, textAlign = align),
        maxLines = lines,
    )
}

/** A count at its stepped size: the second text when it is zero. */
@Composable
fun Count(n: Int, size: Int, colors: WidgetColors) {
    Words(WidgetText.countText(n), size, if (n == 0) colors.second else colors.text, medium = true)
}

/** `Notices 4`, `Queued 2`: the label in the second text, the value in the text (the second text when zero). */
@Composable
fun Token(label: String, n: Int, colors: WidgetColors) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Words(label, 12, colors.second)
        Spacer(GlanceModifier.width(4.dp))
        Words(WidgetText.countText(n), 12, if (n == 0) colors.second else colors.text, medium = true)
    }
}

/** The small cut Buddy, the corner mark: 17.3 x 24. */
@Composable
fun CornerMark() {
    Image(ImageProvider(R.drawable.widget_buddy_small), contentDescription = null, modifier = GlanceModifier.size(17.3.dp, 24.dp))
}

/** The full Buddy at `height` (a quiet Inbox). */
@Composable
fun FullBuddy(height: Int) {
    if (height <= 0) return
    Image(
        ImageProvider(R.drawable.widget_buddy_full),
        contentDescription = "Pill",
        modifier = GlanceModifier.size((height * 330f / 466f).dp, height.dp),
    )
}

/** The phone's font scale: every Glance text size (sp) grows with it, so the layout plans with it. */
@Composable
fun fontScale(): Float = LocalContext.current.resources.configuration.fontScale

/**
 * Text, or with the App lock on the locked look in its place: a rounded bar per line, a capital's height, in `bar`
 * (the lane or chip fill), the first `first` of `width`, the rest shorter.
 */
@Composable
fun Line(
    text: String,
    sp: Int,
    color: ColorProvider,
    redacted: Boolean,
    width: Int,
    bar: ColorProvider,
    m: TextMetrics,
    medium: Boolean = false,
    lines: Int = 1,
    first: Float = 0.7f,
    modifier: GlanceModifier = GlanceModifier,
) {
    if (!redacted) {
        Words(text, sp, color, medium = medium, lines = lines, modifier = modifier)
        return
    }
    androidx.glance.layout.Column(modifier = modifier) {
        for (i in 0 until maxOf(1, lines)) {
            val w = maxOf(8, (width * (if (i == 0) first else 0.45f)).toInt())
            Box(modifier = GlanceModifier.height(m.line(sp).dp), contentAlignment = Alignment.CenterStart) {
                Spacer(GlanceModifier.width(w.dp).height(m.cap(sp).dp).fill(R.drawable.pill_wshape_round, bar))
            }
        }
    }
}

/** The drawable of one of the 22 project glyphs. */
fun glyphRes(name: String?): Int? = when (name) {
    "anchor" -> R.drawable.widget_glyph_anchor
    "arrows" -> R.drawable.widget_glyph_arrows
    "shield" -> R.drawable.widget_glyph_shield
    "house" -> R.drawable.widget_glyph_house
    "folder" -> R.drawable.widget_glyph_folder
    "server" -> R.drawable.widget_glyph_server
    "laptop" -> R.drawable.widget_glyph_laptop
    "page" -> R.drawable.widget_glyph_page
    "gear" -> R.drawable.widget_glyph_gear
    "star" -> R.drawable.widget_glyph_star
    "heart" -> R.drawable.widget_glyph_heart
    "bolt" -> R.drawable.widget_glyph_bolt
    "flag" -> R.drawable.widget_glyph_flag
    "book" -> R.drawable.widget_glyph_book
    "box" -> R.drawable.widget_glyph_box
    "chart" -> R.drawable.widget_glyph_chart
    "code" -> R.drawable.widget_glyph_code
    "bag" -> R.drawable.widget_glyph_bag
    "leaf" -> R.drawable.widget_glyph_leaf
    "mountain" -> R.drawable.widget_glyph_mountain
    "briefcase" -> R.drawable.widget_glyph_briefcase
    "calendar" -> R.drawable.widget_glyph_calendar
    else -> null
}

/**
 * A project's icon as the app draws it: its glyph, else the first letter of its name; with the App lock on, a blank
 * tile in `blank` (no letter).
 */
@Composable
fun ProjectGlyph(icon: String?, name: String?, size: Int, tint: ColorProvider, redacted: Boolean = false, blank: ColorProvider = tint) {
    if (redacted) {
        Spacer(GlanceModifier.size(size.dp).fill(R.drawable.pill_wshape_r3, blank))
        return
    }
    val res = glyphRes(icon)
    if (res != null) {
        Image(ImageProvider(res), contentDescription = null, modifier = GlanceModifier.size(size.dp), colorFilter = ColorFilter.tint(tint))
    } else {
        val letter = name?.trim()?.firstOrNull()?.uppercaseChar()?.toString() ?: "?"
        Box(modifier = GlanceModifier.size(size.dp), contentAlignment = Alignment.Center) {
            Words(letter, maxOf(9, (size * 0.78f).toInt()), tint, medium = true, align = TextAlign.Center)
        }
    }
}

/** A tinted rounded fill (lanes, chips, capsule halves). */
fun GlanceModifier.fill(shape: Int, color: ColorProvider): GlanceModifier =
    this.background(ImageProvider(shape), colorFilter = ColorFilter.tint(color))

/** The Blocking chip: 28 tall, 12 inset, in the lane's fill. */
@Composable
fun Chip(label: String, colors: WidgetColors) {
    Box(
        modifier = GlanceModifier.height(28.dp).fill(R.drawable.pill_wshape_round, colors.lane).padding(horizontal = 12.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        Words(label, 12, colors.laneText, medium = true)
    }
}

/** A hairline between Inbox rows: the text at 10%. */
@Composable
fun Hairline(colors: WidgetColors) {
    Spacer(GlanceModifier.fillMaxWidth().height(1.dp).background(colors.hairline))
}

/** An empty lane in the rest fill (a quiet Running widget, or a slot the data does not fill). */
@Composable
fun RestLane(height: Int, radius: Int, colors: WidgetColors) {
    Spacer(GlanceModifier.fillMaxWidth().height(height.dp).fill(radius, colors.rest))
}

/** Each lane after the first sits `gap` below the one before. */
fun GlanceModifier.lanePad(index: Int, gap: Int): GlanceModifier = if (index > 0) this.padding(top = gap.dp) else this

/** Roughly how many characters of `sp` text fit in `width` dp (system sans averages about 0.55 em). */
fun charsFor(width: Int, sp: Int): Int = maxOf(4, (width / (sp * 0.55f)).toInt())


/**
 * The count and its word as the plan placed them: the word over the count (`gap` apart), beside it on one baseline, or
 * left out.
 */
@Composable
fun CountView(n: Int, block: CountBlock, word: String, colors: WidgetColors, m: TextMetrics) {
    if (block.inline) {
        Row(verticalAlignment = Alignment.Bottom) {
            Count(n, block.size, colors)
            Spacer(GlanceModifier.width(block.gap.dp))
            // On the count's baseline: lifted by the difference in the two lines' descents (about 0.27 em with padding).
            val lift = maxOf(0f, (block.size - 13) * 0.27f * maxOf(1f, m.fontScale))
            Words(word, 13, colors.second, modifier = GlanceModifier.padding(bottom = lift.dp))
        }
    } else {
        androidx.glance.layout.Column {
            Count(n, block.size, colors)
            if (block.word) {
                if (block.gap > 0) Spacer(GlanceModifier.height(block.gap.dp))
                Words(word, 13, colors.second)
            }
        }
    }
}
