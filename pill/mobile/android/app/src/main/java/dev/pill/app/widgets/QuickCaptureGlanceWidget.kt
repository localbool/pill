package dev.pill.app.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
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
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition
import dev.pill.app.DeepLink
import dev.pill.app.R

/**
 * Quick capture (wiki `ux/widgets` §4 and §5): speak or type a new thread in the project this widget is set to (or
 * the Assistant). Dictate opens the new thread's composer with dictation started; Type opens the composer.
 */
class QuickCaptureGlanceWidget(private val preview: WidgetInput? = null) : GlanceAppWidget() {
    override val sizeMode: SizeMode = SizeMode.Exact
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            currentState<Preferences>()
            val input = preview ?: WidgetInput.load(context, id, keepDefault = true)
            CaptureContent(input)
        }
    }
}

@Composable
fun CaptureContent(input: WidgetInput) {
    val context = LocalContext.current
    val size = LocalSize.current
    val words = widgetWords(context)
    val target = CaptureTarget.resolve(input.snapshot, input.project, words)
    val plan = WidgetPlan.plan(WidgetKind.CAPTURE, size.width.value, size.height.value, input.snapshot, fontScale(), words)
    val colors = widgetColors()
    val type = openLink(context, DeepLink.newThreadLink(target.projectId))
    WidgetFrame(colors, type) {
        when (plan.sizeClass) {
            WidgetSizeClass.NARROW_BAR -> Capsule(target, GlanceModifier.fillMaxSize(), glyph = 24, words = false, nudge = 0, seam = plan.capsuleSeam, colors = colors)
            WidgetSizeClass.BAR -> Row(modifier = GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                Image(ImageProvider(R.drawable.widget_buddy_small), contentDescription = null, modifier = GlanceModifier.size(20.2.dp, 28.dp))
                Spacer(GlanceModifier.width(12.dp))
                Column(modifier = GlanceModifier.defaultWeight()) {
                    Words(target.name, 18, colors.text, medium = true)
                    if (plan.showMeta) {
                        Spacer(GlanceModifier.height(2.dp))
                        Words(target.label, 13, colors.second)
                    }
                }
                Spacer(GlanceModifier.width(12.dp))
                Capsule(
                    target, GlanceModifier.width(plan.capsuleWidth.dp).height(plan.capsuleHeight.dp), glyph = 22, words = false, nudge = 0,
                    seam = plan.capsuleSeam, colors = colors,
                )
            }
            else -> Column(modifier = GlanceModifier.fillMaxSize()) {
                val medium = plan.sizeClass != WidgetSizeClass.SMALL
                // Only the name shares its line with the corner mark: the label under it (`New discussion`) has the
                // whole width, so a narrow 2x2 never cuts it short.
                Box(modifier = GlanceModifier.fillMaxWidth(), contentAlignment = Alignment.TopEnd) {
                    Column(modifier = GlanceModifier.fillMaxWidth()) {
                        Words(target.name, if (medium) 22 else 18, colors.text, medium = true, modifier = GlanceModifier.padding(end = (17.3f + 10f).dp))
                        Spacer(GlanceModifier.height(2.dp))
                        Words(target.label, 13, colors.second)
                    }
                    CornerMark()
                }
                Spacer(GlanceModifier.defaultWeight())
                if (plan.capsuleHeight > 0) {
                    Capsule(
                        target,
                        GlanceModifier.fillMaxWidth().height(plan.capsuleHeight.dp),
                        glyph = if (medium) 22 else 24,
                        words = medium,
                        nudge = if (medium) 0 else 3,
                        seam = plan.capsuleSeam,
                        colors = colors,
                    )
                }
            }
        }
    }
}

/**
 * The capsule: Dictate leading (the bright half), Type trailing, two equal halves with the brand capsule's seam between
 * them (7% of the height), outer ends round, inner ends square. `nudge` moves each glyph toward the middle; `words` adds
 * `Dictate` and `Type` beside the glyphs, 8 apart.
 */
@Composable
private fun Capsule(target: CaptureTarget, modifier: GlanceModifier, glyph: Int, words: Boolean, nudge: Int, seam: Float, colors: WidgetColors) {
    val context = LocalContext.current
    val says = widgetWords(context)
    Row(modifier = modifier) {
        Half(
            GlanceModifier.defaultWeight().fillMaxHeight().fill(R.drawable.pill_wshape_half_left, colors.dictateFill)
                .clickable(openDictate(context, target.projectId)).padding(start = (2 * nudge).dp),
            R.drawable.widget_glyph_mic, says.dictate, glyph, words, colors.dictateInk,
        )
        if (seam > 0f) Spacer(GlanceModifier.width(seam.dp))
        Half(
            GlanceModifier.defaultWeight().fillMaxHeight().fill(R.drawable.pill_wshape_half_right, colors.typeFill)
                .clickable(openLink(context, DeepLink.newThreadLink(target.projectId))).padding(end = (2 * nudge).dp),
            R.drawable.widget_glyph_compose, says.type, glyph, words, colors.typeInk,
        )
    }
}

@Composable
private fun Half(modifier: GlanceModifier, icon: Int, word: String, glyph: Int, words: Boolean, ink: androidx.glance.unit.ColorProvider) {
    Box(modifier = modifier, contentAlignment = Alignment.Center) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Image(ImageProvider(icon), contentDescription = word, modifier = GlanceModifier.size(glyph.dp), colorFilter = ColorFilter.tint(ink))
            if (words) {
                Spacer(GlanceModifier.width(8.dp))
                Words(word, 15, ink, medium = true)
            }
        }
    }
}
