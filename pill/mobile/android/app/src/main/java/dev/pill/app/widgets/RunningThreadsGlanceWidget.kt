package dev.pill.app.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.provideContent
import androidx.glance.currentState
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition
import dev.pill.app.DeepLink
import dev.pill.app.R

/**
 * Running threads (wiki `ux/widgets` §4): threads at work across your projects. The count (or a quiet widget) opens
 * Home, a thread lane its thread, a project lane its project. Times running are redrawn each minute while any runs
 * (`WidgetTicker`).
 */
class RunningThreadsGlanceWidget(private val preview: WidgetInput? = null) : GlanceAppWidget() {
    override val sizeMode: SizeMode = SizeMode.Exact
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            currentState<Preferences>()
            val input = preview ?: WidgetInput.load(context, id)
            RunningContent(input)
        }
    }
}

@Composable
fun RunningContent(input: WidgetInput) {
    val context = LocalContext.current
    val size = LocalSize.current
    val s = input.snapshot
    val words = widgetWords(context)
    val plan = WidgetPlan.plan(WidgetKind.RUNNING, size.width.value, size.height.value, s, fontScale(), words)
    val m = plan.metrics
    val colors = widgetColors()
    val locked = s?.redacted == true
    val running = s?.runningCount ?: 0
    val threads = if (running > 0) s?.threads.orEmpty() else emptyList()
    val lanes = if (running > 0) s?.byProject.orEmpty() else emptyList()
    WidgetFrame(colors, openLink(context, DeepLink.homeLink())) {
        when (plan.sizeClass) {
            WidgetSizeClass.NARROW_BAR -> Row(modifier = GlanceModifier.fillMaxSize()) {
                CountView(running, plan.count, words.running, colors, m)
                Spacer(GlanceModifier.defaultWeight())
                if (plan.showMark) CornerMark()
            }
            WidgetSizeClass.BAR -> Row(modifier = GlanceModifier.fillMaxSize()) {
                CountView(running, plan.count, words.running, colors, m)
                Spacer(GlanceModifier.width(18.dp))
                Column(modifier = GlanceModifier.defaultWeight().fillMaxHeight(), verticalAlignment = Alignment.Bottom) {
                    Lanes(threads, plan, input.now, colors, locked, words, glyph = 15, insetStart = 9, insetEnd = 12)
                }
                Spacer(GlanceModifier.width(10.dp))
                CornerMark()
            }
            WidgetSizeClass.SMALL -> Column(modifier = GlanceModifier.fillMaxSize()) {
                HeadRow(running, plan, colors, word = words.running) { if (plan.showMark) CornerMark() }
                Spacer(GlanceModifier.defaultWeight())
                Column(modifier = GlanceModifier.fillMaxWidth()) {
                    for (i in 0 until plan.lanes) {
                        val l = lanes.getOrNull(i)
                        Column(modifier = GlanceModifier.fillMaxWidth().lanePad(i, plan.laneGap)) {
                            if (l != null) ProjectLane(l, plan, colors, locked, words) else RestLane(plan.laneHeight, R.drawable.pill_wshape_r8, colors)
                        }
                    }
                }
            }
            WidgetSizeClass.MEDIUM -> Row(modifier = GlanceModifier.fillMaxSize()) {
                Column(modifier = GlanceModifier.width(plan.leadingWidth.dp).fillMaxHeight()) {
                    CountView(running, plan.count, words.running, colors, m)
                }
                Spacer(GlanceModifier.width(18.dp))
                Column(modifier = GlanceModifier.defaultWeight().fillMaxHeight()) {
                    Row(modifier = GlanceModifier.fillMaxWidth().height(maxOf(WidgetPlan.MARK_H, m.line(12)).dp), verticalAlignment = Alignment.CenterVertically) {
                        Token(words.queued, s?.queuedCount ?: 0, colors)
                        Spacer(GlanceModifier.defaultWeight())
                        CornerMark()
                    }
                    Spacer(GlanceModifier.defaultWeight())
                    Lanes(threads, plan, input.now, colors, locked, words, glyph = 15, insetStart = 9, insetEnd = 12)
                }
            }
            WidgetSizeClass.LARGE -> Column(modifier = GlanceModifier.fillMaxSize()) {
                Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                    CountView(running, plan.count, words.running, colors, m)
                    Spacer(GlanceModifier.defaultWeight())
                    Column(modifier = GlanceModifier.padding(bottom = baselineLift(plan, m).dp)) { Token(words.queued, s?.queuedCount ?: 0, colors) }
                    Spacer(GlanceModifier.width(10.dp))
                    Column(modifier = GlanceModifier.height(maxOf(plan.count.height, WidgetPlan.MARK_H).dp)) { CornerMark() }
                }
                Spacer(GlanceModifier.defaultWeight())
                Lanes(threads, plan, input.now, colors, locked, words, glyph = 17, insetStart = 14, insetEnd = 16)
            }
        }
    }
}

@Composable
private fun Lanes(threads: List<WidgetThread>, plan: WidgetPlan, now: Long, colors: WidgetColors, locked: Boolean, words: WidgetWords, glyph: Int, insetStart: Int, insetEnd: Int) {
    val radius = if (plan.laneHeight >= 48) R.drawable.pill_wshape_r12 else R.drawable.pill_wshape_r8
    Column(modifier = GlanceModifier.fillMaxWidth()) {
        for (i in 0 until plan.lanes) {
            val t = threads.getOrNull(i)
            if (t != null) ThreadLane(t, i, plan, now, colors, locked, words, glyph, insetStart, insetEnd)
            else Column(modifier = GlanceModifier.fillMaxWidth().lanePad(i, plan.laneGap)) { RestLane(plan.laneHeight, radius, colors) }
        }
    }
}

/** A project lane: glyph 13, name, count. A Home lane opens Home. */
@Composable
private fun ProjectLane(l: WidgetLane, plan: WidgetPlan, colors: WidgetColors, locked: Boolean, words: WidgetWords) {
    val context = LocalContext.current
    // The app names Home's lane in English: its id says which it is.
    val name = if (l.projectId.isEmpty()) words.home else l.projectName.ifEmpty { words.home }
    val link = if (l.projectId.isEmpty()) DeepLink.homeLink() else DeepLink.projectLink(l.projectId)
    Row(
        modifier = GlanceModifier.fillMaxWidth().height(plan.laneHeight.dp).fill(R.drawable.pill_wshape_r8, colors.lane)
            .padding(start = 10.dp, end = 12.dp).clickable(openLink(context, link)),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ProjectGlyph(l.projectIcon, name, 13, colors.laneText, locked, colors.rest)
        Spacer(GlanceModifier.width(7.dp))
        Line(
            name, 13, colors.laneText, locked, plan.availWidth - 70, colors.rest, plan.metrics,
            first = 0.45f, modifier = GlanceModifier.defaultWeight(),
        )
        Spacer(GlanceModifier.width(8.dp))
        Words(WidgetText.countText(l.count), 12, colors.laneSecond)
    }
}

/** A thread lane: glyph, title (over `project, role` in Large), time running. */
@Composable
private fun ThreadLane(t: WidgetThread, index: Int, plan: WidgetPlan, now: Long, colors: WidgetColors, locked: Boolean, words: WidgetWords, glyph: Int, insetStart: Int, insetEnd: Int) {
    val context = LocalContext.current
    val m = plan.metrics
    val large = plan.laneHeight >= 48
    val width = plan.availWidth - insetStart - insetEnd - glyph - 60 - if (plan.sizeClass == WidgetSizeClass.MEDIUM || plan.sizeClass == WidgetSizeClass.BAR) plan.leadingWidth + 18 else 0
    Column(modifier = GlanceModifier.fillMaxWidth().lanePad(index, plan.laneGap)) {
        Row(
            modifier = GlanceModifier.fillMaxWidth().height(plan.laneHeight.dp)
                .fill(if (large) R.drawable.pill_wshape_r12 else R.drawable.pill_wshape_r8, colors.lane)
                .padding(start = insetStart.dp, end = insetEnd.dp)
                .clickable(openLink(context, DeepLink.threadLink(t.id, t.projectId, t.isDiscussion))),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ProjectGlyph(t.projectIcon, t.projectName ?: words.home, glyph, colors.laneText, locked, colors.rest)
            Spacer(GlanceModifier.width(if (large) 11.dp else 7.dp))
            if (large) {
                Column(modifier = GlanceModifier.defaultWeight()) {
                    Line(t.title.ifEmpty { words.untitledThread }, 14, colors.laneText, locked, width, colors.rest, m, medium = true)
                    Line(
                        WidgetText.projectRole(t.projectName ?: words.home, t.roleName, charsFor(width, 12), words.separator), 12, colors.laneSecond, locked,
                        width, colors.rest, m, first = 0.45f,
                    )
                }
            } else {
                Line(t.title.ifEmpty { words.untitledThread }, 13, colors.laneText, locked, width, colors.rest, m, medium = true, modifier = GlanceModifier.defaultWeight())
            }
            Spacer(GlanceModifier.width(8.dp))
            Words(WidgetText.shortAgo(t.startedAt, now, words), 12, colors.laneSecond)
        }
    }
}
