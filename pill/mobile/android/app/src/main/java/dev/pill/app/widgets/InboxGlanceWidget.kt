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
import androidx.glance.layout.Box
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

/**
 * Inbox (wiki `ux/widgets` §4): the Asks waiting on you and the one on top. Taps open: the count (or a quiet Inbox) the
 * Inbox, an Ask that Ask. Never answers anything.
 */
class InboxGlanceWidget(private val preview: WidgetInput? = null) : GlanceAppWidget() {
    override val sizeMode: SizeMode = SizeMode.Exact
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            // Read so a new snapshot (`PillWidgets.refresh` stamps the state) draws again in a running session.
            currentState<Preferences>()
            val input = preview ?: WidgetInput.load(context, id)
            InboxContent(input)
        }
    }
}

@Composable
fun InboxContent(input: WidgetInput) {
    val context = LocalContext.current
    val size = LocalSize.current
    val s = input.snapshot
    val words = widgetWords(context)
    val plan = WidgetPlan.plan(WidgetKind.INBOX, size.width.value, size.height.value, s, fontScale(), words)
    val m = plan.metrics
    val colors = widgetColors()
    val locked = s?.redacted == true
    val waiting = s?.waitingCount ?: 0
    val top = s?.asks?.firstOrNull()?.takeUnless { plan.buddyHeight > 0 || waiting == 0 }
    WidgetFrame(colors, openLink(context, DeepLink.inboxListLink())) {
        when (plan.sizeClass) {
            WidgetSizeClass.NARROW_BAR, WidgetSizeClass.BAR -> Row(modifier = GlanceModifier.fillMaxSize()) {
                CountView(waiting, plan.count, words.waiting, colors, m)
                if (plan.sizeClass == WidgetSizeClass.BAR && top != null) {
                    Spacer(GlanceModifier.width(18.dp))
                    val width = plan.availWidth - plan.count.width - 18 - 10 - WidgetPlan.MARK_W
                    Column(
                        modifier = GlanceModifier.defaultWeight().fillMaxHeight().clickable(openLink(context, DeepLink.askLink(top.id, top.projectId))),
                        verticalAlignment = Alignment.Bottom,
                    ) {
                        if (plan.showMeta) MetaLine(top, input.now, width, colors, locked, m, words)
                        if (plan.titleLines > 0) {
                            Spacer(GlanceModifier.height(4.dp))
                            Line(top.title, 14, colors.text, locked, width, colors.lane, m, medium = true, lines = plan.titleLines)
                        }
                    }
                    Spacer(GlanceModifier.width(10.dp))
                } else {
                    Spacer(GlanceModifier.defaultWeight())
                }
                if (plan.buddyHeight > 0) {
                    Column(modifier = GlanceModifier.fillMaxHeight(), verticalAlignment = Alignment.Bottom) { FullBuddy(plan.buddyHeight) }
                } else if (plan.showMark) {
                    CornerMark()
                }
            }
            WidgetSizeClass.SMALL -> Column(modifier = GlanceModifier.fillMaxSize()) {
                HeadRow(waiting, plan, colors, word = words.waiting) { if (plan.showMark) CornerMark() }
                Spacer(GlanceModifier.defaultWeight())
                if (top == null) {
                    if (plan.buddyHeight > 0) {
                        Row(modifier = GlanceModifier.fillMaxWidth()) {
                            Spacer(GlanceModifier.defaultWeight())
                            FullBuddy(plan.buddyHeight)
                        }
                    }
                } else if (plan.showMeta) {
                    Column(modifier = GlanceModifier.fillMaxWidth().clickable(openLink(context, DeepLink.askLink(top.id, top.projectId)))) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            ProjectGlyph(top.projectIcon, top.projectName, 14, colors.second, locked, colors.lane)
                            Spacer(GlanceModifier.width(5.dp))
                            Line(top.projectName ?: words.home, 12, colors.second, locked, plan.availWidth - 60, colors.lane, m, first = 0.45f, modifier = GlanceModifier.defaultWeight())
                            Spacer(GlanceModifier.width(6.dp))
                            Words(WidgetText.shortAgo(top.raisedAt, input.now, words), 12, colors.second)
                        }
                        if (plan.titleLines > 0) {
                            Spacer(GlanceModifier.height(3.dp))
                            Line(top.title, 14, colors.text, locked, plan.availWidth, colors.lane, m, medium = true, lines = plan.titleLines)
                        }
                        if (plan.showChip) {
                            Spacer(GlanceModifier.height(7.dp))
                            Chip(words.blocking, colors)
                        }
                    }
                    if (plan.rows > 0) {
                        Spacer(GlanceModifier.height(10.dp))
                        Column(modifier = GlanceModifier.fillMaxWidth()) {
                            s!!.asks.drop(1).take(plan.rows).forEach { a ->
                                Column(
                                    modifier = GlanceModifier.fillMaxWidth().height(plan.rowHeight.dp).clickable(openLink(context, DeepLink.askLink(a.id, a.projectId))),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Hairline(colors)
                                    Spacer(GlanceModifier.height(10.dp))
                                    MetaLine(a, input.now, plan.availWidth, colors, locked, m, words)
                                    Spacer(GlanceModifier.height(2.dp))
                                    Line(a.title, 14, colors.text, locked, plan.availWidth, colors.lane, m, medium = true, lines = 2)
                                }
                            }
                        }
                    }
                }
            }
            WidgetSizeClass.MEDIUM -> Row(modifier = GlanceModifier.fillMaxSize()) {
                Column(modifier = GlanceModifier.width(plan.leadingWidth.dp).fillMaxHeight()) {
                    CountView(waiting, plan.count, words.waiting, colors, m)
                    Spacer(GlanceModifier.defaultWeight())
                    if (plan.showToken) Token(words.notices, s?.noticesCount ?: 0, colors)
                }
                Spacer(GlanceModifier.width(18.dp))
                if (top == null) {
                    Box(modifier = GlanceModifier.defaultWeight().fillMaxHeight(), contentAlignment = Alignment.BottomEnd) { FullBuddy(plan.buddyHeight) }
                } else {
                    val width = plan.availWidth - plan.leadingWidth - 18
                    Column(modifier = GlanceModifier.defaultWeight().fillMaxHeight()) {
                        Column(modifier = GlanceModifier.fillMaxWidth().clickable(openLink(context, DeepLink.askLink(top.id, top.projectId)))) {
                            Row(modifier = GlanceModifier.fillMaxWidth().height(maxOf(WidgetPlan.MARK_H, m.line(12)).dp), verticalAlignment = Alignment.CenterVertically) {
                                Line(
                                    WidgetText.projectRole(top.projectName, top.roleName, charsFor(width - 28, 12), words.separator), 12, colors.second, locked,
                                    width - 28, colors.lane, m, first = 0.45f, modifier = GlanceModifier.defaultWeight(),
                                )
                                Spacer(GlanceModifier.width(10.dp))
                                CornerMark()
                            }
                            if (plan.titleLines > 0) {
                                Spacer(GlanceModifier.height(8.dp))
                                Line(top.title, 18, colors.text, locked, width, colors.lane, m, medium = true, lines = plan.titleLines)
                            }
                            if (plan.rows > 0) {
                                Spacer(GlanceModifier.height(10.dp))
                                ChipRow(top, input.now, colors, words)
                            }
                        }
                        Spacer(GlanceModifier.defaultWeight())
                        if (plan.rows > 0) {
                            val next = s!!.asks[1]
                            Column(modifier = GlanceModifier.fillMaxWidth().clickable(openLink(context, DeepLink.askLink(next.id, next.projectId)))) {
                                Hairline(colors)
                                Spacer(GlanceModifier.height(10.dp))
                                MetaLine(next, input.now, width, colors, locked, m, words)
                                Spacer(GlanceModifier.height(2.dp))
                                Line(next.title, 14, colors.text, locked, width, colors.lane, m, medium = true)
                            }
                        } else if (plan.showChip) {
                            ChipRow(top, input.now, colors, words)
                        }
                    }
                }
            }
            WidgetSizeClass.LARGE -> Column(modifier = GlanceModifier.fillMaxSize()) {
                Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                    CountView(waiting, plan.count, words.waiting, colors, m)
                    Spacer(GlanceModifier.defaultWeight())
                    Box(modifier = GlanceModifier.padding(bottom = baselineLift(plan, m).dp)) { Token(words.notices, s?.noticesCount ?: 0, colors) }
                    if (plan.showMark) {
                        Spacer(GlanceModifier.width(10.dp))
                        Column(modifier = GlanceModifier.height(maxOf(plan.count.height, WidgetPlan.MARK_H).dp)) { CornerMark() }
                    }
                }
                Spacer(GlanceModifier.defaultWeight())
                if (top == null) {
                    if (plan.buddyHeight > 0) {
                        Row(modifier = GlanceModifier.fillMaxWidth()) {
                            Spacer(GlanceModifier.defaultWeight())
                            FullBuddy(plan.buddyHeight)
                        }
                    }
                } else {
                    LargeList(s!!.asks, plan, input.now, colors, locked, words)
                }
            }
        }
    }
}

/** How far a 12 sp token sits above the bottom of the count's line, to share its baseline. */
fun baselineLift(plan: WidgetPlan, m: TextMetrics): Float = maxOf(0f, (plan.count.size - 12) * 0.27f * maxOf(1f, m.fontScale))

/** `project, role` and the age on one line (the age trailing). */
@Composable
private fun MetaLine(a: WidgetAsk, now: Long, width: Int, colors: WidgetColors, locked: Boolean, m: TextMetrics, words: WidgetWords) {
    Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Line(
            WidgetText.projectRole(a.projectName ?: words.home, a.roleName, charsFor(width - 40, 12), words.separator), 12, colors.second, locked,
            width - 40, colors.lane, m, first = 0.45f, modifier = GlanceModifier.defaultWeight(),
        )
        Spacer(GlanceModifier.width(8.dp))
        Words(WidgetText.shortAgo(a.raisedAt, now, words), 12, colors.second)
    }
}

/** Medium's bottom row: the Blocking chip leading (when the Ask blocks), the age trailing. */
@Composable
private fun ChipRow(a: WidgetAsk, now: Long, colors: WidgetColors, words: WidgetWords) {
    Row(modifier = GlanceModifier.fillMaxWidth().height(WidgetPlan.CHIP_H.dp), verticalAlignment = Alignment.CenterVertically) {
        if (a.blocking) Chip(words.blocking, colors)
        Spacer(GlanceModifier.defaultWeight())
        Words(WidgetText.shortAgo(a.raisedAt, now, words), 12, colors.second)
    }
}

/** Large: Blocking, then Non-blocking, each a head over rows with a hairline between, as many whole rows as fit. */
@Composable
private fun LargeList(asks: List<WidgetAsk>, plan: WidgetPlan, now: Long, colors: WidgetColors, locked: Boolean, words: WidgetWords) {
    val context = LocalContext.current
    val m = plan.metrics
    val blocking = asks.filter { it.blocking }
    val other = asks.filter { !it.blocking }
    val shownBlocking = blocking.take(minOf(plan.rows, blocking.size))
    val shownOther = other.take(plan.rows - shownBlocking.size)
    Column(modifier = GlanceModifier.fillMaxWidth()) {
        for ((g, group) in listOf(words.blocking to shownBlocking, words.nonBlocking to shownOther).withIndex()) {
            val (label, rows) = group
            if (rows.isEmpty()) continue
            val total = if (g == 0) blocking.size else other.size
            Column(modifier = GlanceModifier.fillMaxWidth().padding(top = if (g == 1 && shownBlocking.isNotEmpty()) 10.dp else 0.dp)) {
                Row(modifier = GlanceModifier.height(maxOf(16, m.line(12)).dp), verticalAlignment = Alignment.CenterVertically) {
                    Words(label, 12, colors.second, medium = true)
                    Spacer(GlanceModifier.width(4.dp))
                    Words(WidgetText.countText(total), 12, colors.second)
                }
                // One column per row (its hairline inside): never more than ten children in a container.
                rows.take(9).forEachIndexed { i, a ->
                    Column(modifier = GlanceModifier.fillMaxWidth().clickable(openLink(context, DeepLink.askLink(a.id, a.projectId)))) {
                        if (i > 0) Hairline(colors)
                        Column(modifier = GlanceModifier.fillMaxWidth().height(plan.rowHeight.dp), verticalAlignment = Alignment.CenterVertically) {
                            MetaLine(a, now, plan.availWidth, colors, locked, m, words)
                            Spacer(GlanceModifier.height(2.dp))
                            Line(a.title, 14, colors.text, locked, plan.availWidth, colors.lane, m, medium = true)
                        }
                    }
                }
            }
        }
    }
}

/** The head row of a Small: the count and its word on one baseline (7 apart), what trails it (the corner mark) at the end. */
@Composable
fun HeadRow(n: Int, plan: WidgetPlan, colors: WidgetColors, word: String, trailing: @Composable () -> Unit) {
    Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        CountView(n, plan.count, word, colors, plan.metrics)
        Spacer(GlanceModifier.defaultWeight())
        trailing()
    }
}
