package dev.pill.app.share

import android.animation.ArgbEvaluator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.ContentResolver
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.icu.text.BreakIterator
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.transition.ChangeBounds
import android.transition.Fade
import android.transition.TransitionManager
import android.transition.TransitionSet
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.text.SpannableString
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.view.animation.AccelerateInterpolator
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.widget.TextViewCompat
import dev.pill.app.BuildConfig
import dev.pill.app.APPEARANCE_FOLLOWS_SYSTEM
import dev.pill.app.APPEARANCE_MODE
import dev.pill.app.APPEARANCE_PREFS
import dev.pill.app.KeystoreVault
import dev.pill.app.MainActivity
import dev.pill.app.R
import dev.pill.app.Say
import dev.pill.app.appearanceIsLight
import dev.pill.app.applyOrientationLock
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * "Share to Pill" from another app (Wave N6; build spec waves/active #41744): a Pill Dark/Light bottom sheet as tall as
 * its content over the app the person shared from, with no section labels, borders or dividers. A grabber, a header
 * (Glossy Buddy's small cut, `Share to Pill`, `3 items`, a close circle; pulled down it dismisses), what came in as a
 * lane of tiles (a photo is a bare thumbnail; anything else a glyph, a name and one fact), tokens when something was left
 * out, a note, the places in two columns (the Assistant, then each project the app last synced, `share.targets`), and
 * one strong capsule: `Save draft in <place>`. On Save it shows `Saving` while the files are copied into the app's cache
 * (`SharePayloadStore`, never the vault), the share is kept as `share.pending`, and Pill opens on `pill://share`, where
 * it becomes a draft that is never sent by itself. Not paired, nothing to share, or files unavailable: a message sheet
 * (title, one line, the full Glossy Buddy, Close). Only `content://` items another app grants are read: never a
 * `file://` path, never one of Pill's own.
 */
class ShareTargetActivity : ComponentActivity() {
    private val io: ExecutorService = Executors.newSingleThreadExecutor()
    private val thumbs: ExecutorService = Executors.newFixedThreadPool(2)
    private val main = Handler(Looper.getMainLooper())
    private val vault by lazy { KeystoreVault.get(this) }

    private lateinit var palette: Palette
    private lateinit var root: FrameLayout
    private lateinit var sheet: LinearLayout

    /** What came in: the words, and the files offered (before the caps). */
    private var title: String? = null
    private var text: String? = null
    private var url: String? = null
    private var candidates: List<Candidate> = emptyList()
    private var skippedUpFront = 0
    /** How many files were offered at all, readable or not. */
    private var offeredFiles = 0

    private var targets: SharePayloadStore.Targets? = null
    /** Project ids last shared to on this phone, newest first (`share.recents`). */
    private var recents: List<String> = emptyList()
    /** The projects' pictures, by where each is kept: those that are there and can be read. */
    private var pictures: Map<String, Bitmap> = emptyMap()
    /** The capsules drawn so far, by drawable: each read once, however many places have it and however often they are drawn. */
    private val capsules = HashMap<Int, Bitmap?>()
    /** The project chosen from `All projects` in this sheet: it takes the grid's second cell. */
    private var picked: String? = null
    /** What is typed in the list's search field. */
    private var query = ""
    /** The note's text, kept across the list and a redraw. */
    private var noteDraft = ""
    private var destination: SharePayloadStore.Destination = SharePayloadStore.Destination.Assistant
    private var note: EditText? = null
    private var cta: TextView? = null
    private var tokensRow: LinearLayout? = null
    /** What the sheet shows now, to draw it again in a new palette (`onConfigurationChanged`). */
    private var shown: Shown = Shown.Loading
    /** Debug builds only: the share sheet's visual preview (`openDebugPreview`), forced to one theme and state. */
    private var previewLight: Boolean? = null
    private var previewState: String = "several"
    private val lanes = ArrayList<Lane>()
    @Volatile private var saving = false
    /** The last save failed: said as a `Couldn't save` token. */
    private var failed = false

    /** One file offered: where to read it, and what its provider says of it (`sample`: the debug preview's picture). */
    private class Candidate(val uri: Uri, val name: String, val mime: String, val size: Long?, val sample: Bitmap? = null)

    private sealed class Shown {
        object Loading : Shown()
        data class Message(val title: Int, val line: Int) : Shown()
        object Sheet : Shown()
        /** Every project, with a search field (#43189 section D). */
        object AllProjects : Shown()
    }

    /** One place's lane and the parts its choice recolours (`glyph`: a tinted one, never a picture or a capsule). */
    private class Lane(
        val destination: SharePayloadStore.Destination,
        val view: View,
        val fill: GradientDrawable,
        val name: TextView,
        val glyph: ImageView?,
        val letter: TextView?,
        val letterFill: GradientDrawable?,
        var animator: ValueAnimator? = null,
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        // A translucent activity may not ask for an orientation on Android 8.0 itself (it throws there); from 8.1 on it may.
        if (Build.VERSION.SDK_INT != Build.VERSION_CODES.O) applyOrientationLock()
        super.onCreate(savedInstanceState)
        if (BuildConfig.DEBUG) previewLight = debugPreviewTheme(intent)
        palette = if (isLight()) Palette.LIGHT else Palette.DARK
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
        applyBarContrast()
        window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        @Suppress("DEPRECATION")
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        buildFrame()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            // From the list, Back returns to the sheet: nothing in the list cancels the share.
            override fun handleOnBackPressed() = if (shown == Shown.AllProjects) closeList() else cancel()
        })
        if (BuildConfig.DEBUG && previewLight != null) {
            openDebugPreview()
            return
        }
        readIncoming(intent)
        // The vault (Keystore) and each item's name and size are read off the main thread.
        io.execute {
            val paired = runCatching { isPaired() }.getOrDefault(true)
            val synced = runCatching { SharePayloadStore.Targets.parse(vault.get(KeystoreVault.SHARE_TARGETS)) }.getOrNull()
            val lastShared = runCatching { SharePayloadStore.parseRecents(vault.get(KeystoreVault.SHARE_RECENTS)) }.getOrDefault(emptyList())
            val icons = synced?.let(::readPictures).orEmpty()
            val described = describe(pendingUris)
            main.post {
                if (isFinishing || isDestroyed) return@post
                targets = synced
                recents = lastShared
                pictures = icons
                candidates = described
                val noWords = title == null && text == null && url == null
                when {
                    !paired -> showMessage(MESSAGE_NOT_PAIRED)
                    noWords && candidates.isEmpty() && offeredFiles > 0 -> showMessage(MESSAGE_FILES_UNAVAILABLE)
                    noWords && candidates.isEmpty() -> showMessage(MESSAGE_NOTHING)
                    else -> showSheet()
                }
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (Build.VERSION.SDK_INT != Build.VERSION_CODES.O) applyOrientationLock()
        // Dark or Light, the width (560 at 600 dp and wider) or the font scale (one column at 1.3) changed (the manifest
        // keeps `uiMode` here): drawn again, the note, the place and a save under way kept.
        palette = if (isLight()) Palette.LIGHT else Palette.DARK
        if (!::root.isInitialized) return
        applyBarContrast()
        buildFrame(animate = false)
        when (val now = shown) {
            Shown.Loading -> {}
            is Shown.Message -> showMessage(now)
            Shown.Sheet -> showSheet()
            Shown.AllProjects -> showList()
        }
    }

    /**
     * The status bar's icons light in both themes (they sit on the scrim); the navigation bar's by the sheet's theme:
     * dark on the Light sheet, light on the Dark.
     */
    private fun applyBarContrast() {
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = palette == Palette.LIGHT
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        thumbs.shutdownNow()
        // A save under way still finishes (`shutdown`, not `shutdownNow`).
        io.shutdown()
    }

    // ------------------------------------------------------------------------------------------------ what came in

    private var pendingUris: List<Uri> = emptyList()

    /** The words and items another app sent; every foreign extra read on its own, so one that fails costs only itself. */
    private fun readIncoming(intent: Intent?) {
        if (intent == null) return
        val action = intent.action
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return
        val (words, link) = SharePayloadStore.splitText(runCatching { intent.getCharSequenceExtra(Intent.EXTRA_TEXT) }.getOrNull()?.toString())
        text = words
        url = link
        title = runCatching { intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT) ?: intent.getCharSequenceExtra(Intent.EXTRA_TITLE) }
            .getOrNull()?.toString()?.trim()?.take(1_000)?.takeIf { it.isNotEmpty() }
        val uris = LinkedHashSet<Uri>()
        if (action == Intent.ACTION_SEND) {
            runCatching { IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java) }.getOrNull()?.let { uris.add(it) }
        } else {
            runCatching { IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java) }.getOrNull()?.let { uris.addAll(it.filterNotNull()) }
        }
        runCatching { intent.clipData }.getOrNull()?.let { clip ->
            for (i in 0 until clip.itemCount) clip.getItemAt(i)?.uri?.let { uris.add(it) }
        }
        pendingUris = uris.filter { readable(it) }.take(MOST_CONSIDERED)
        skippedUpFront = uris.size - pendingUris.size
        offeredFiles = uris.size
    }

    /**
     * Only a `content://` item of another app's: never a `file://` path, nor anything of Pill's own providers, however
     * its authority is written (a `<userId>@` prefix, another case: `SharePayloadStore.normalizeAuthority`).
     */
    private fun readable(uri: Uri): Boolean {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) return false
        val raw = uri.authority ?: return false
        if (SharePayloadStore.isOwnAuthority(raw, packageName)) return false
        val authority = SharePayloadStore.normalizeAuthority(raw)
        @Suppress("DEPRECATION")
        val owner = runCatching { packageManager.resolveContentProvider(authority, 0)?.packageName }.getOrNull()
        return owner != packageName
    }

    /** Each item's name, type and size, as its provider says them. */
    private fun describe(uris: List<Uri>): List<Candidate> = uris.mapNotNull { uri ->
        runCatching {
            var name: String? = null
            var size: Long? = null
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (n >= 0 && !c.isNull(n)) name = c.getString(n)
                    val s = c.getColumnIndex(OpenableColumns.SIZE)
                    if (s >= 0 && !c.isNull(s)) size = c.getLong(s).takeIf { it >= 0 }
                }
            }
            val mime = contentResolver.getType(uri) ?: intent?.type?.takeIf { !it.contains('*') } ?: "application/octet-stream"
            Candidate(uri, SharePayloadStore.cleanName(name ?: uri.lastPathSegment), mime, size)
        }.getOrNull()
    }

    /**
     * Each synced project's picture, read once down to its size. It was sent at 80 a side: one that says it is far larger is
     * not read at all, since few bytes can unpack to a great many.
     */
    private fun readPictures(synced: SharePayloadStore.Targets): Map<String, Bitmap> {
        val root = SharePayloadStore.iconsRoot(noBackupFilesDir)
        val out = HashMap<String, Bitmap>()
        for (picture in synced.projects.mapNotNullTo(LinkedHashSet()) { it.picture }) {
            val file = SharePayloadStore.iconFile(root, picture) ?: continue
            val bitmap = runCatching {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(file.path, bounds)
                if (bounds.outWidth !in 1..1024 || bounds.outHeight !in 1..1024) return@runCatching null
                var sample = 1
                while (minOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxOf(80, dp(20))) sample *= 2
                BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
            }.getOrNull() ?: continue
            // Drawn smaller than it is kept on most screens: smooth, never jagged.
            bitmap.setHasMipMap(true)
            out[picture] = bitmap
        }
        return out
    }

    /** Whether Pill on this device is paired: the hub's device token, or a push registration's hub. */
    private fun isPaired(): Boolean =
        !vault.get(HUB_TOKEN).isNullOrEmpty() || !vault.get(KeystoreVault.PUSH_HUB_ID).isNullOrEmpty()

    /**
     * The files that fit, in order: at most `MAX_FILES`, none known to be over `MAX_FILE_BYTES`, the known sizes within
     * `MAX_BATCH_BYTES` (an unknown size is held to what is left when it is copied). The rest are counted as skipped.
     */
    private fun planned(): Pair<List<Candidate>, Int> {
        val keep = ArrayList<Candidate>()
        var budget = SharePayloadStore.MAX_BATCH_BYTES
        var skipped = skippedUpFront
        for (c in candidates) {
            val size = c.size
            if (keep.size >= SharePayloadStore.MAX_FILES || (size != null && (size > SharePayloadStore.MAX_FILE_BYTES || size > budget))) {
                skipped++
                continue
            }
            keep.add(c)
            if (size != null) budget -= size
        }
        return keep to skipped
    }

    // -------------------------------------------------------------------------------------------------- saving

    private fun save() {
        if (saving) return
        saving = true
        failed = false
        drawSave()
        drawTokens()
        val chosen = destination
        val written = note?.text?.toString()?.trim().orEmpty()
        val (files, _) = planned()
        if (BuildConfig.DEBUG && previewLight != null) {
            // The visual preview keeps, stages and opens nothing.
            finish()
            return
        }
        val app = applicationContext
        io.execute {
            val ok = runCatching { stageAndKeep(chosen, written, files) }.getOrDefault(false)
            main.post {
                if (ok) {
                    // Kept: Pill opens on it even if this sheet went meanwhile (from the application's context then).
                    val gone = isDestroyed || isFinishing
                    val from = if (gone) app else this
                    from.startActivity(
                        Intent(Intent.ACTION_VIEW, Uri.parse(SHARE_LINK), from, MainActivity::class.java)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                    )
                    if (!gone) finish()
                } else if (!isDestroyed) {
                    // Said as a token beside the others; Save is offered again.
                    saving = false
                    failed = true
                    drawSave()
                    drawTokens()
                }
            }
        }
    }

    /** Copies the files in, keeps the share for Pill to take, and lets go of any earlier share's files it replaces. */
    private fun stageAndKeep(chosen: SharePayloadStore.Destination, written: String, files: List<Candidate>): Boolean {
        val root = SharePayloadStore.inboxRoot(cacheDir)
        // The batch a share still waiting names is kept a day, not an hour: Pill may not have taken it yet.
        val waiting = runCatching { SharePayloadStore.waitingBatch(vault.get(KeystoreVault.SHARE_PENDING)) }.getOrDefault(emptySet())
        SharePayloadStore.sweep(root, System.currentTimeMillis(), waiting)
        val staged = ArrayList<SharePayloadStore.StagedFile>()
        var batchId: String? = null
        if (files.isNotEmpty()) {
            val (id, dir) = SharePayloadStore.newBatch(root)
            var budget = SharePayloadStore.MAX_BATCH_BYTES
            for (c in files) {
                val room = budget
                val result = runCatching {
                    contentResolver.openInputStream(c.uri)?.use { input -> SharePayloadStore.stage(dir, c.name, c.mime, input, room) }
                }.getOrNull() ?: continue
                if (result is SharePayloadStore.StageResult.Staged) {
                    staged.add(result.file)
                    budget -= result.file.size
                }
            }
            if (staged.isEmpty()) SharePayloadStore.release(root, id) else batchId = id
        }
        // The note leads the words, apart from what was shared by a blank line.
        val words = listOfNotNull(written.takeIf { it.isNotEmpty() }, text).joinToString("\n\n").takeIf { it.isNotEmpty() }?.let { SharePayloadStore.cap(it) }
        val pending = SharePayloadStore.Pending(title, words, url, chosen, batchId, staged)
        if (pending.isEmpty) return false
        val earlier = runCatching { SharePayloadStore.Pending.parse(vault.get(KeystoreVault.SHARE_PENDING)) }.getOrNull()
        return try {
            vault.set(KeystoreVault.SHARE_PENDING, pending.toJson().toString())
            // A save to a project is the newest recent (`share.recents`); the Assistant never is.
            if (chosen is SharePayloadStore.Destination.Project) {
                runCatching { vault.set(KeystoreVault.SHARE_RECENTS, SharePayloadStore.recordRecent(vault.get(KeystoreVault.SHARE_RECENTS), chosen.id)) }
            }
            earlier?.batchId?.let { if (it != batchId) SharePayloadStore.release(root, it) }
            true
        } catch (_: Exception) {
            batchId?.let { SharePayloadStore.release(root, it) }
            false
        }
    }

    private fun cancel() {
        if (saving) return
        finish()
    }

    // ---------------------------------------------------------------------------------------------------- views

    /** The tones by role (section 4). */
    private data class Palette(
        val sheet: Int,
        val items: Int,
        val control: Int,
        val strong: Int,
        val onStrong: Int,
        val onStrongSecond: Int,
        val text: Int,
        val second: Int,
        val scrim: Int,
        /** A letter tile's fill, and the chosen lane's. */
        val letterTile: Int,
        val letterTileChosen: Int,
    ) {
        companion object {
            val DARK = Palette(
                0xFF121311.toInt(), 0xFF1D1E1B.toInt(), 0xFF2A2B27.toInt(), 0xFFF4F4F1.toInt(), 0xFF121311.toInt(), 0xFF5A5C54.toInt(),
                0xFFF4F4F1.toInt(), 0xFF9FA197.toInt(), 0x99000000.toInt(), 0x1AF4F4F1, 0x1A121311,
            )
            val LIGHT = Palette(
                0xFFF4F4F1.toInt(), 0xFFFFFFFF.toInt(), 0xFFE7E7E2.toInt(), 0xFF121311.toInt(), 0xFFF4F4F1.toInt(), 0xFF9FA197.toInt(),
                0xFF121311.toInt(), 0xFF5A5C54.toInt(), 0x66000000, 0x14121311, 0x24F4F4F1,
            )
        }
    }

    /** Light or Dark: the debug preview's forced theme, else the one the app last showed. */
    private fun isLight(): Boolean = previewLight ?: savedAppearanceIsLight()

    /** The theme the app last showed (as `MainActivity` reads it), else the phone's own. */
    private fun savedAppearanceIsLight(): Boolean {
        val prefs = getSharedPreferences(APPEARANCE_PREFS, MODE_PRIVATE)
        val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val mode = prefs.getString(APPEARANCE_MODE, null) ?: return !night
        return appearanceIsLight(mode, prefs.getBoolean(APPEARANCE_FOLLOWS_SYSTEM, false), night)
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).roundToInt()
    private fun dpf(v: Float): Float = v * resources.displayMetrics.density

    /** A flat fill with rounded corners: never a stroke. */
    private fun rounded(fill: Int, radius: Float): GradientDrawable = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dpf(radius)
    }

    /** A fill with its ripple masked to the same shape. */
    private fun pressable(fill: Drawable, radius: Float, ripple: Int): Drawable =
        RippleDrawable(ColorStateList.valueOf(ripple), fill, rounded(Color.WHITE, radius))

    /** A colour at an alpha (0 to 1). */
    private fun alpha(color: Int, a: Float): Int = (color and 0x00FFFFFF) or ((a * 255).roundToInt() shl 24)

    private val sansRegular: Typeface by lazy { Typeface.create("sans-serif", Typeface.NORMAL) }
    private val sansMedium: Typeface by lazy { Typeface.create("sans-serif-medium", Typeface.NORMAL) }

    /** A line of text in sp, its line height set, in the system sans (regular or medium). */
    private fun label(words: CharSequence, sizeSp: Float, lineSp: Float, color: Int, medium: Boolean = false): TextView = TextView(this).apply {
        text = words
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
        TextViewCompat.setLineHeight(this, TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, lineSp, resources.displayMetrics).roundToInt())
        includeFontPadding = false
        setTextColor(color)
        typeface = if (medium) sansMedium else sansRegular
        isAllCaps = false
    }

    private fun glyph(res: Int, sizeDp: Int, tint: Int): ImageView = ImageView(this).apply {
        setImageResource(res)
        imageTintList = ColorStateList.valueOf(tint)
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp))
    }

    /**
     * A project's icon in its own colours, centred in the glyph's 18 box, the same chosen or not: its picture (20 x 20,
     * cropped to a square, its corners the app's 22.5%) or its capsule (24 x 24, whole: with the clear space around it, the
     * capsule itself is as tall as a picture). Null when it has neither here: its glyph or its letter shows.
     */
    private fun ownIcon(t: SharePayloadStore.Target?): ImageView? {
        val picture = t?.picture?.let { pictures[it] }
        val capsule = if (picture == null) ShareGlyphs.capsule(t?.glyph)?.let(::capsuleBitmap) else null
        if (picture == null && capsule == null) return null
        return ImageView(this).apply {
            if (picture != null) {
                setImageBitmap(picture)
                scaleType = ImageView.ScaleType.CENTER_CROP
                outlineProvider = object : ViewOutlineProvider() {
                    override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, dpf(4.5f))
                }
                clipToOutline = true
                layoutParams = tileParams()
            } else {
                setImageBitmap(capsule)
                scaleType = ImageView.ScaleType.FIT_CENTER
                layoutParams = LinearLayout.LayoutParams(dp(24), dp(24)).apply {
                    marginStart = -dp(3)
                    marginEnd = -dp(3)
                }
            }
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
    }

    /** A capsule at its own 120, not scaled up for the screen and down again; null when it cannot be read. */
    private fun capsuleBitmap(res: Int): Bitmap? = capsules.getOrPut(res) {
        BitmapFactory.decodeResource(resources, res, BitmapFactory.Options().apply { inScaled = false })?.apply { setHasMipMap(true) }
    }

    /** A 20 x 20 icon's place: centred in the 18 box a glyph takes. */
    private fun tileParams() = LinearLayout.LayoutParams(dp(20), dp(20)).apply {
        marginStart = -dp(1)
        marginEnd = -dp(1)
    }

    /** Glossy Buddy as supplied (`share_buddy_*`), at a height in dp, its own proportions kept. */
    private fun buddy(full: Boolean, heightDp: Float): ImageView = ImageView(this).apply {
        setImageResource(if (full) ShareGlyphs.BUDDY_FULL else ShareGlyphs.BUDDY_SMALL)
        scaleType = ImageView.ScaleType.FIT_CENTER
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        val ratio = if (full) 330f / 466f else 360f / 500f
        layoutParams = LinearLayout.LayoutParams(dpf(heightDp * ratio).roundToInt(), dpf(heightDp).roundToInt())
    }

    /** As tall as its content; the list (`full`) reaches 24 under the status bar. 560 wide at 600 dp and wider. */
    private fun sheetParams(full: Boolean = false): FrameLayout.LayoutParams {
        val wide = resources.configuration.screenWidthDp >= 600
        return FrameLayout.LayoutParams(
            if (wide) dp(560) else ViewGroup.LayoutParams.MATCH_PARENT,
            if (full) ViewGroup.LayoutParams.MATCH_PARENT else ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL,
        )
    }

    private var bottomInset = 0

    /** The scrim and the sheet (its top corners 28); what it holds comes once what was shared is read. */
    private fun buildFrame(animate: Boolean = true) {
        root = FrameLayout(this).apply {
            setBackgroundColor(palette.scrim)
            // A tap above the sheet cancels; above the list it returns to the sheet.
            setOnClickListener { if (shown == Shown.AllProjects) closeList() else cancel() }
        }
        sheet = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            isClickable = true
            background = GradientDrawable().apply {
                setColor(palette.sheet)
                val r = dpf(28f)
                cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
            }
            // The parts carry the 20 inset, so the tile lane can run under the edges.
            setPadding(0, dp(12), 0, dp(12))
        }
        root.addView(sheet, sheetParams(full = shown == Shown.AllProjects))
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            // The sheet stops 24 below the status bar, and sits on the navigation bar's inset (or the keyboard).
            v.setPadding(bars.left, bars.top + dp(24), bars.right, 0)
            bottomInset = maxOf(bars.bottom, ime.bottom)
            sheet.setPadding(0, dp(12), 0, dp(12) + bottomInset)
            insets
        }
        if (animate && ValueAnimator.areAnimatorsEnabled()) {
            root.alpha = 0f
            sheet.translationY = dpf(48f)
            root.animate().alpha(1f).setDuration(180).start()
            sheet.animate().translationY(0f).setDuration(220).setInterpolator(DecelerateInterpolator()).start()
        }
    }

    /** The handle: 32 x 4, corner 2, the text colour at 20%, centred. */
    private fun grabber(): View = View(this).apply {
        background = rounded(alpha(palette.text, 0.2f), 2f)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(dp(32), dp(4)).apply { gravity = Gravity.CENTER_HORIZONTAL }
    }

    /** One strong capsule, 56 tall, corner 28: Save, or Close on a message. */
    private fun capsule(words: CharSequence, onTap: () -> Unit): TextView = label(words, 16f, 24f, palette.onStrong, medium = true).apply {
        gravity = Gravity.CENTER
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        minHeight = dp(56)
        setPadding(dp(24), 0, dp(24), 0)
        isClickable = true
        isFocusable = true
        background = pressable(rounded(palette.strong, 28f), 28f, alpha(palette.onStrong, 0.12f))
        setOnClickListener { onTap() }
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56)).apply {
            marginStart = dp(20)
            marginEnd = dp(20)
        }
    }

    // ------------------------------------------------------------------------------------------------- messages

    /** Not paired, nothing to share, files unavailable: the words, the full Glossy Buddy, and Close (the one way out). */
    private fun showMessage(message: Shown.Message) {
        shown = message
        sheet.removeAllViews()
        lanes.clear()
        cta = null
        note = null
        tokensRow = null
        sheet.addView(grabber())
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), 0, dp(24), 0)
        }
        val words = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            ViewCompat.setAccessibilityLiveRegion(this, ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE)
        }
        words.addView(label(getString(message.title), 22f, 28f, palette.text, medium = true).apply { ViewCompat.setAccessibilityHeading(this, true) })
        words.addView(label(getString(message.line), 14f, 20f, palette.second), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4) })
        row.addView(words, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(12) })
        row.addView(buddy(full = true, heightDp = 67.8f))
        sheet.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(20) })
        sheet.addView(capsule(getString(R.string.share_close)) { finish() }.apply {
            (layoutParams as LinearLayout.LayoutParams).topMargin = dp(24)
        })
    }

    // ---------------------------------------------------------------------------------------------------- sheet

    /** Header, then tiles, tokens, note and places (scrolling together when they do not fit), then Save, which stays. */
    private fun showSheet() {
        shown = Shown.Sheet
        sheet.removeAllViews()
        sheet.layoutParams = sheetParams()
        lanes.clear()

        val top = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        top.addView(grabber())
        top.addView(header(), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)).apply { topMargin = dp(4) })
        draggable(top) { cancel() }
        sheet.addView(top)

        val body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val tiles = tiles()
        if (tiles.isNotEmpty()) body.addView(itemsView(tiles), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(12)
            // One tile sits inside the 20 insets; several run under the edges (the lane carries its own 20 of padding).
            if (tiles.size == 1) {
                marginStart = dp(20)
                marginEnd = dp(20)
            }
        })
        tokensRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(20), 0, dp(20), 0)
            // `Couldn't save`, when it comes, is read out.
            ViewCompat.setAccessibilityLiveRegion(this, ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE)
        }
        body.addView(tokensRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(10) })
        drawTokens()
        body.addView(noteView(), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(12)
            marginStart = dp(20)
            marginEnd = dp(20)
        })
        val oneColumn = resources.configuration.fontScale >= 1.3f
        val grid = SharePayloadStore.gridPlaces(targets?.projects.orEmpty(), recents, picked, oneColumn)
        // At most three rows: the Assistant, the grid's projects, and `All projects` (null) with seven or more places.
        val cells: List<Pair<SharePayloadStore.Destination, SharePayloadStore.Target?>?> =
            listOf<Pair<SharePayloadStore.Destination, SharePayloadStore.Target?>?>(SharePayloadStore.Destination.Assistant to null) +
                grid.projects.map { SharePayloadStore.Destination.Project(it.id, it.name) to it } +
                (if (grid.showsAllProjects) listOf(null) else emptyList())
        if (!grid.hidden) body.addView(placesView(cells, if (oneColumn) 1 else 2), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(12)
            marginStart = dp(20)
            marginEnd = dp(20)
        })
        val scroll = ScrollView(this).apply {
            isFillViewport = false
            isVerticalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
            addView(body)
        }
        // Weighted, so many places shrink it to the screen with Save still on it (the sheet stops 24 below the bar).
        sheet.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        cta = capsule("") { save() }.apply {
            (layoutParams as LinearLayout.LayoutParams).topMargin = dp(16)
        }
        sheet.addView(cta)
        val synced = targets?.projects.orEmpty()
        if (destination is SharePayloadStore.Destination.Project && synced.none { it.id == (destination as SharePayloadStore.Destination.Project).id }) {
            destination = SharePayloadStore.Destination.Assistant
        }
        select(destination, animate = false)
    }

    private fun header(): View {
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), 0, dp(12), 0)
        }
        header.addView(buddy(full = false, heightDp = 28f))
        // The title and the count on one baseline.
        val words = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            isBaselineAligned = true
        }
        words.addView(label(getString(R.string.share_title), 16f, 24f, palette.text, medium = true).apply {
            maxLines = 1
            ViewCompat.setAccessibilityHeading(this, true)
        })
        val count = tiles().size
        if (count >= 2) words.addView(label(Say.fill(getString(R.string.share_items), "$count"), 14f, 20f, palette.second).apply { maxLines = 1 }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(8) })
        header.addView(words, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(10) })
        // Close: a 32 circle in the control tone at the trailing inset, its target 48 x 48.
        val close = FrameLayout(this).apply {
            isClickable = true
            isFocusable = true
            contentDescription = getString(R.string.share_close)
            setOnClickListener { cancel() }
        }
        val circle = FrameLayout(this).apply {
            background = pressable(rounded(palette.control, 16f), 16f, alpha(palette.text, 0.12f))
            isDuplicateParentStateEnabled = true
        }
        circle.addView(ImageView(this).apply {
            setImageResource(ShareGlyphs.CLOSE)
            imageTintList = ColorStateList.valueOf(palette.text)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, FrameLayout.LayoutParams(dp(16), dp(16), Gravity.CENTER))
        close.addView(circle, FrameLayout.LayoutParams(dp(32), dp(32), Gravity.CENTER))
        header.addView(close, LinearLayout.LayoutParams(dp(48), dp(48)))
        return header
    }

    /**
     * Pulling the grabber line down past 96 dp, or flinging it, `pulled` (the sheet: cancels; the list: back to the sheet);
     * less springs back.
     */
    @SuppressLint("ClickableViewAccessibility")
    private fun draggable(handle: View, pulled: () -> Unit) {
        var startY = 0f
        var tracker: VelocityTracker? = null
        /** The event in screen coordinates, for the tracker: the header moves with the finger, its own do not. */
        fun track(e: MotionEvent) {
            val screen = MotionEvent.obtain(e).apply { setLocation(e.rawX, e.rawY) }
            tracker?.addMovement(screen)
            screen.recycle()
        }
        handle.setOnTouchListener { _, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    startY = e.rawY
                    tracker?.recycle()
                    tracker = VelocityTracker.obtain()
                    track(e)
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    track(e)
                    if (!saving) sheet.translationY = maxOf(0f, e.rawY - startY)
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    track(e)
                    tracker?.computeCurrentVelocity(1000)
                    val velocity = tracker?.yVelocity ?: 0f
                    tracker?.recycle()
                    tracker = null
                    val pull = sheet.translationY
                    val far = !saving && e.actionMasked == MotionEvent.ACTION_UP && (pull > dpf(96f) || (velocity > dpf(1000f) && pull > dpf(8f)))
                    if (far && shown == Shown.AllProjects) {
                        sheet.translationY = 0f
                        pulled()
                    } else if (far) {
                        sheet.animate().translationY(sheet.height.toFloat()).setDuration(180).setInterpolator(AccelerateInterpolator())
                            .withEndAction { pulled() }.start()
                    } else {
                        sheet.animate().translationY(0f).setDuration(240).setInterpolator(OvershootInterpolator(0.8f)).start()
                    }
                    true
                }
                else -> false
            }
        }
    }

    // --------------------------------------------------------------------------------------------------- tiles

    /** One tile: its words, its glyph, and a photo (then the tile is the picture alone). */
    private class TileView(val tile: SharePayloadStore.Tile, val glyph: Int, val picture: Uri?, val sample: Bitmap?, val cutsInMiddle: Boolean) {
        val isPhoto: Boolean get() = picture != null || sample != null
    }

    private fun tiles(): List<TileView> {
        val (files, _) = planned()
        val out = ArrayList<TileView>()
        val words = SharePayloadStore.KindWords(
            photo = getString(R.string.share_kind_photo),
            file = getString(R.string.share_kind_file),
            audio = getString(R.string.share_kind_audio),
            link = getString(R.string.share_kind_link),
            text = getString(R.string.share_kind_text),
            separator = getString(R.string.name_separator),
        )
        for (c in files) {
            val tile = SharePayloadStore.fileTile(c.mime, c.name, c.size, words)
            val photo = tile.kind == SharePayloadStore.Kind.PHOTO
            out.add(TileView(tile, glyphOf(tile.kind), if (photo && c.sample == null) c.uri else null, if (photo) c.sample else null, cutsInMiddle = true))
        }
        url?.let { out.add(TileView(SharePayloadStore.linkTile(it, title, words), ShareGlyphs.LINK, null, null, cutsInMiddle = false)) }
        text?.let { out.add(TileView(SharePayloadStore.textTile(it, words), ShareGlyphs.WORDS, null, null, cutsInMiddle = false)) }
        if (url == null && text == null) title?.let { out.add(TileView(SharePayloadStore.textTile(it, words), ShareGlyphs.WORDS, null, null, cutsInMiddle = false)) }
        return out
    }

    private fun glyphOf(kind: SharePayloadStore.Kind): Int = when (kind) {
        SharePayloadStore.Kind.PHOTO -> ShareGlyphs.IMG
        SharePayloadStore.Kind.AUDIO -> ShareGlyphs.MIC
        SharePayloadStore.Kind.LINK -> ShareGlyphs.LINK
        SharePayloadStore.Kind.TEXT -> ShareGlyphs.WORDS
        SharePayloadStore.Kind.FILE -> ShareGlyphs.DOC
    }

    /** Several: one lane of tiles, 8 apart, running under both edges. One: the same tile at full width. */
    private fun itemsView(tiles: List<TileView>): View {
        if (tiles.size == 1) return oneTile(tiles[0])
        val strip = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(20), 0, dp(20), 0)
        }
        tiles.forEachIndexed { i, t ->
            val params = if (t.isPhoto) LinearLayout.LayoutParams(dp(64), dp(64)) else LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            strip.addView(tileView(t), params.apply {
                gravity = Gravity.CENTER_VERTICAL
                if (i > 0) marginStart = dp(8)
            })
        }
        return HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            clipToPadding = false
            overScrollMode = View.OVER_SCROLL_NEVER
            addView(strip)
        }
    }

    private fun photo(t: TileView, sizeDp: Int, radius: Float): ImageView = ImageView(this).apply {
        scaleType = ImageView.ScaleType.CENTER_CROP
        background = rounded(palette.items, radius)
        outlineProvider = ViewOutlineProvider.BACKGROUND
        clipToOutline = true
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        layoutParams = LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp))
        if (t.sample != null) setImageBitmap(t.sample) else t.picture?.let { loadThumb(it, this, sizeDp) }
    }

    private fun tileView(t: TileView): View {
        if (t.isPhoto) return photo(t, 64, 14f).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
            contentDescription = t.tile.spoken
        }
        val tile = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(64)
            setPadding(dp(14), dp(8), dp(16), dp(8))
            background = rounded(palette.items, 14f)
            contentDescription = t.tile.spoken
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        }
        tile.addView(glyph(t.glyph, 20, palette.second))
        val words = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
        // At most 232 wide: 14 + glyph 20 + 10 + words + 16.
        val most = dp(232 - 14 - 20 - 10 - 16)
        words.addView(label(t.tile.name, 14f, 20f, palette.text, medium = true).apply {
            maxLines = 1
            isSingleLine = true
            maxWidth = most
            ellipsize = if (t.cutsInMiddle) TextUtils.TruncateAt.MIDDLE else TextUtils.TruncateAt.END
        })
        words.addView(label(t.tile.fact, 12f, 16f, palette.second).apply {
            maxLines = 1
            isSingleLine = true
            maxWidth = most
            ellipsize = TextUtils.TruncateAt.END
            fontFeatureSettings = "tnum"
        })
        tile.addView(words, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(10) })
        return tile
    }

    private fun oneTile(t: TileView): View {
        val tile = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(72)
            setPadding(dp(if (t.isPhoto) 12 else 14), dp(12), dp(16), dp(12))
            background = rounded(palette.items, 16f)
            contentDescription = t.tile.spoken
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        }
        tile.addView(if (t.isPhoto) photo(t, 48, 10f) else glyph(t.glyph, 22, palette.second))
        val words = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
        words.addView(label(t.tile.name, 16f, 22f, palette.text, medium = true).apply {
            maxLines = 2
            ellipsize = if (t.cutsInMiddle) TextUtils.TruncateAt.MIDDLE else TextUtils.TruncateAt.END
        })
        words.addView(label(t.tile.fact, 12f, 16f, palette.second).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            fontFeatureSettings = "tnum"
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(2) })
        tile.addView(words, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(12) })
        return tile
    }

    // -------------------------------------------------------------------------------------------------- tokens

    /** What was left out, as capsules: `Skipped 2`, `Files unavailable`, `Couldn't save`. None: no row. */
    private fun drawTokens() {
        val row = tokensRow ?: return
        row.removeAllViews()
        val (_, skipped) = planned()
        val unavailable = offeredFiles > 0 && candidates.isEmpty()
        val tokens = ArrayList<Pair<String, String?>>()
        if (skipped > 0 && !unavailable) tokens.add(getString(R.string.share_skipped) to "$skipped")
        if (unavailable) tokens.add(getString(R.string.share_files_unavailable) to null)
        if (failed) tokens.add(getString(R.string.share_not_saved) to null)
        tokens.forEachIndexed { i, (words, value) ->
            row.addView(token(words, value), LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { if (i > 0) marginStart = dp(8) })
        }
        // Gone with nothing in it, its 10 of space with it.
        row.visibility = if (tokens.isEmpty()) View.GONE else View.VISIBLE
    }

    private fun token(words: String, value: String?): View {
        val token = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(28)
            setPadding(dp(12), dp(4), dp(12), dp(4))
            background = rounded(palette.control, 14f)
            contentDescription = listOfNotNull(words, value).joinToString(" ")
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        }
        token.addView(label(words, 12f, 16f, if (value == null) palette.text else palette.second, medium = true).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        })
        if (value != null) token.addView(label(value, 12f, 16f, palette.text, medium = true).apply {
            fontFeatureSettings = "tnum"
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(6) })
        return token
    }

    // ---------------------------------------------------------------------------------------------------- note

    private fun noteView(): EditText = EditText(this).apply {
        hint = getString(R.string.share_add_note)
        setHintTextColor(palette.second)
        setTextColor(palette.text)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        TextViewCompat.setLineHeight(this, TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 24f, resources.displayMetrics).roundToInt())
        typeface = sansRegular
        includeFontPadding = false
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        minHeight = dp(48)
        maxLines = 4
        gravity = Gravity.CENTER_VERTICAL or Gravity.START
        // A pill with no stroke and no underline: the fill replaces the platform's background.
        background = rounded(palette.items, 24f)
        setPadding(dp(18), dp(12), dp(18), dp(12))
        contentDescription = getString(R.string.share_note)
        setText(noteDraft)
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) { noteDraft = s?.toString().orEmpty() }
        })
        note = this
    }

    // -------------------------------------------------------------------------------------------------- places

    /** Two equal columns (one at a font scale of 1.3 and up), 8 apart: the Assistant first, `All projects` (null) last. */
    private fun placesView(cells: List<Pair<SharePayloadStore.Destination, SharePayloadStore.Target?>?>, columns: Int): View {
        val grid = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            contentDescription = getString(R.string.share_where)
        }
        cells.chunked(columns).forEachIndexed { r, pair ->
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            pair.forEachIndexed { c, cell ->
                val view = if (cell == null) allProjectsLane() else lane(cell.first, cell.second)
                row.addView(view, LinearLayout.LayoutParams(0, dp(48), 1f).apply { if (c > 0) marginStart = dp(8) })
            }
            // A last row of one keeps its lane at a column's width.
            if (pair.size < columns) row.addView(View(this), LinearLayout.LayoutParams(0, dp(48), 1f).apply { marginStart = dp(8) })
            grid.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { if (r > 0) topMargin = dp(8) })
        }
        return grid
    }

    /** The grid's last cell with seven or more places (#43189 section C): the items tone, never strong; no count. */
    private fun allProjectsLane(): View = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(14), 0, dp(14), 0)
        background = pressable(rounded(palette.items, 24f), 24f, alpha(palette.text, 0.12f))
        isClickable = true
        isFocusable = true
        contentDescription = getString(R.string.share_all_projects)
        setOnClickListener { if (!saving) openList() }
        addView(glyph(ShareGlyphs.SEARCH, 18, palette.second))
        addView(label(getString(R.string.share_all_projects), 14f, 20f, palette.text, medium = true).apply {
            maxLines = 1
            isSingleLine = true
            ellipsize = TextUtils.TruncateAt.END
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(8) })
    }

    // ---------------------------------------------------------------------------------------------------- list

    /** Rows of the list, each with its project. */
    private val rows = ArrayList<Pair<SharePayloadStore.Target, View>>()
    private var noMatches: TextView? = null
    private var rowsScroll: ScrollView? = null
    private var searchField: EditText? = null
    private var clearButton: View? = null
    /** The match count last read out (-1: none yet in this list), so only a change is announced. */
    private var announcedMatches = -1

    /**
     * The sheet's top travels to its tallest (240 ms, ease-out; back 200 ms) while, at the same time, its content fades
     * out in 100 ms and in over 160 ms (#43189 section H). Together, never one after another. Animations off: none.
     */
    private fun morph(toList: Boolean) {
        if (!ValueAnimator.areAnimatorsEnabled()) return
        val set = TransitionSet().setOrdering(TransitionSet.ORDERING_TOGETHER)
            .addTransition(ChangeBounds().setDuration(if (toList) 240 else 200).setInterpolator(DecelerateInterpolator()))
            .addTransition(Fade(Fade.OUT).setDuration(100))
            .addTransition(Fade(Fade.IN).setDuration(160).setStartDelay(60L))
        TransitionManager.beginDelayedTransition(root, set)
    }

    private fun openList() {
        // The note's keyboard goes down first, so it never carries over to the search field.
        hideIme()
        morph(toList = true)
        showList()
    }

    /** Back to the sheet as it was: Back, system Back, a pull on the grabber line, or a tap on the scrim. */
    private fun closeList() {
        hideIme()
        announcedMatches = -1
        morph(toList = false)
        showSheet()
    }

    /** A row chosen: it takes the grid's second cell, chosen, and the sheet comes back with the note untouched. */
    private fun pick(t: SharePayloadStore.Target) {
        picked = t.id
        destination = SharePayloadStore.Destination.Project(t.id, t.name)
        query = ""
        closeList()
    }

    private fun hideIme() {
        WindowInsetsControllerCompat(window, window.decorView).hide(WindowInsetsCompat.Type.ime())
    }

    /** Every project, in the app's order, under Back and a search field; no Buddy, title, Close or Save. */
    @SuppressLint("ClickableViewAccessibility")
    private fun showList() {
        shown = Shown.AllProjects
        sheet.removeAllViews()
        sheet.layoutParams = sheetParams(full = true)
        lanes.clear()
        rows.clear()
        cta = null
        note = null
        tokensRow = null

        val top = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            // The grabber line (with the 4 under it) is what a pull takes.
            setPadding(0, 0, 0, dp(4))
        }
        top.addView(grabber())
        draggable(top) { closeList() }
        sheet.addView(top)

        val all = targets?.projects.orEmpty()
        val back = searchLine(all.size)
        val noneFound = label(getString(R.string.share_no_matches), 14f, 20f, palette.second).apply {
            visibility = View.GONE
            ViewCompat.setAccessibilityLiveRegion(this, ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE)
        }
        noMatches = noneFound
        sheet.addView(noneFound, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(28)
            marginStart = dp(20)
            marginEnd = dp(20)
        })
        val list = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(12), 0, 0)
        }
        for (t in all) {
            val row = row(t)
            rows.add(t to row)
            list.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginStart = dp(6)
                marginEnd = dp(6)
            })
        }
        val scroll = ScrollView(this).apply {
            isVerticalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
            addView(list)
            // Dragging the list lowers the keyboard.
            setOnTouchListener { _, e ->
                if (e.actionMasked == MotionEvent.ACTION_MOVE) hideIme()
                false
            }
        }
        rowsScroll = scroll
        sheet.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        filter(announce = false)
        // Focus on Back for a screen reader, the keyboard down.
        back.post { back.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null) }
    }

    /** Back and the search field on one line, 48 tall, inside the 20 insets. Returns Back. */
    private fun searchLine(count: Int): View {
        val line = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), 0, dp(20), 0)
        }
        val back = circleButton(ShareGlyphs.BACK, circle = 32, glyph = 16, tint = palette.second, words = getString(R.string.share_back)) { closeList() }
        // The circle at the 20 inset; its 48 target reaches 8 past it (and 2 + 8 = 10 to the field).
        line.addView(back, LinearLayout.LayoutParams(dp(48), dp(48)).apply { marginStart = -dp(8) })
        val field = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(48)
            setPadding(dp(14), 0, dp(8), 0)
            background = rounded(palette.items, 24f)
        }
        field.addView(glyph(ShareGlyphs.SEARCH, 18, palette.second))
        val input = EditText(this).apply {
            hint = Say.fill(getString(R.string.share_search_count), "$count")
            setHintTextColor(palette.second)
            setTextColor(palette.text)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            TextViewCompat.setLineHeight(this, TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 24f, resources.displayMetrics).roundToInt())
            typeface = sansRegular
            includeFontPadding = false
            background = null
            isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            imeOptions = EditorInfo.IME_ACTION_SEARCH
            setPadding(0, dp(12), 0, dp(12))
            contentDescription = getString(R.string.share_search)
            setText(query)
            setSelection(query.length)
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    query = s?.toString().orEmpty()
                    filter(announce = true)
                }
            })
            // Search: with exactly one match, it is chosen; otherwise the keyboard goes down.
            setOnEditorActionListener { _, action, _ ->
                if (action != EditorInfo.IME_ACTION_SEARCH) return@setOnEditorActionListener false
                val found = rows.filter { SharePayloadStore.matches(it.first.name, query) }
                if (found.size == 1) pick(found[0].first) else hideIme()
                true
            }
        }
        searchField = input
        field.addView(input, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(8) })
        val clear = circleButton(ShareGlyphs.CLEAR, circle = 28, glyph = 12, tint = palette.second, words = getString(R.string.share_clear)) {
            input.setText("")
            input.requestFocus()
        }
        clearButton = clear
        // A 28 circle at the field's trailing end, its target 48.
        field.addView(clear, LinearLayout.LayoutParams(dp(48), dp(48)).apply { marginEnd = -dp(10) })
        line.addView(field, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(2) })
        sheet.addView(line, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)))
        return back
    }

    /** A circle in the control tone holding a glyph, inside a 48 dp target. */
    private fun circleButton(res: Int, circle: Int, glyph: Int, tint: Int, words: String, onTap: () -> Unit): View {
        val target = FrameLayout(this).apply {
            isClickable = true
            isFocusable = true
            contentDescription = words
            setOnClickListener { onTap() }
        }
        val disc = FrameLayout(this).apply {
            background = pressable(rounded(palette.control, circle / 2f), circle / 2f, alpha(palette.text, 0.12f))
            isDuplicateParentStateEnabled = true
        }
        disc.addView(ImageView(this).apply {
            setImageResource(res)
            imageTintList = ColorStateList.valueOf(tint)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, FrameLayout.LayoutParams(dp(glyph), dp(glyph), Gravity.CENTER))
        target.addView(disc, FrameLayout.LayoutParams(dp(circle), dp(circle), Gravity.CENTER))
        return target
    }

    /** One project, 48 tall: its glyph on the 20 inset, the whole name. Held: a control ripple; chosen: a strong capsule. */
    private fun row(t: SharePayloadStore.Target): View {
        val chosen = (destination as? SharePayloadStore.Destination.Project)?.id == t.id
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(48)
            setPadding(dp(14), 0, dp(14), 0)
            // An icon wider than the 18 box reaches into the padding: drawn whole, never cut at it.
            clipToPadding = false
            isClickable = true
            isFocusable = true
            contentDescription = t.name
            isSelected = chosen
            ViewCompat.setStateDescription(this, if (chosen) getString(R.string.share_selected) else null)
            background = if (chosen) {
                pressable(rounded(palette.strong, 24f), 24f, alpha(palette.onStrong, 0.12f))
            } else {
                RippleDrawable(ColorStateList.valueOf(palette.control), null, rounded(Color.WHITE, 24f))
            }
            setOnClickListener { pick(t) }
        }
        val own = ownIcon(t)
        val res = ShareGlyphs.glyph(t.glyph)
        if (own != null) {
            row.addView(own)
        } else if (res != null) {
            row.addView(glyph(res, 18, if (chosen) palette.onStrong else palette.second))
        } else {
            row.addView(letterTile(t.name, chosen), tileParams())
        }
        row.addView(label(t.name, 16f, 24f, if (chosen) palette.onStrong else palette.text).apply {
            maxLines = 1
            isSingleLine = true
            ellipsize = TextUtils.TruncateAt.END
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(12) })
        return row
    }

    /** Rows that hold what is typed, in the app's order; `No matches` when none. Announced as it changes. */
    private fun filter(announce: Boolean) {
        var n = 0
        for ((t, row) in rows) {
            val on = SharePayloadStore.matches(t.name, query)
            row.visibility = if (on) View.VISIBLE else View.GONE
            if (on) n++
        }
        noMatches?.visibility = if (n == 0) View.VISIBLE else View.GONE
        rowsScroll?.visibility = if (n == 0) View.GONE else View.VISIBLE
        clearButton?.visibility = if (query.isEmpty()) View.GONE else View.VISIBLE
        // Read out only when the count changes, not on every keystroke that leaves it as it was.
        if (announce && n != announcedMatches) {
            @Suppress("DEPRECATION")
            searchField?.announceForAccessibility(if (n == 0) getString(R.string.share_no_matches) else if (n == 1) getString(R.string.share_one_match) else Say.fill(getString(R.string.share_matches), "$n"))
        }
        announcedMatches = n
    }

    private fun destinationName(d: SharePayloadStore.Destination): String = when (d) {
        SharePayloadStore.Destination.Assistant -> targets?.assistantName?.takeIf { it != SharePayloadStore.Targets.DEFAULT_ASSISTANT } ?: getString(R.string.assistant)
        is SharePayloadStore.Destination.Project -> d.name ?: getString(R.string.share_project)
    }

    private fun lane(d: SharePayloadStore.Destination, target: SharePayloadStore.Target?): View {
        val fill = rounded(palette.control, 24f)
        val lane = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), 0, dp(14), 0)
            // As a row's: its icon is drawn whole.
            clipToPadding = false
            background = pressable(fill, 24f, alpha(palette.text, 0.12f))
            isClickable = true
            isFocusable = true
            setOnClickListener { if (!saving) select(d, animate = true) }
        }
        val name = destinationName(d)
        val own = ownIcon(target)
        val res = if (d == SharePayloadStore.Destination.Assistant) ShareGlyphs.BUBBLE else ShareGlyphs.glyph(target?.glyph)
        var glyphView: ImageView? = null
        var letter: TextView? = null
        var letterFill: GradientDrawable? = null
        if (own != null) {
            // In its own colours, chosen or not: `paint` never has it.
            lane.addView(own)
        } else if (res != null) {
            glyphView = glyph(res, 18, palette.second)
            lane.addView(glyphView)
        } else {
            // The letter tile: 20 x 20 centred in the glyph's 18 box, corner 4.5.
            letter = letterTile(name, chosen = false)
            letterFill = letter.background as GradientDrawable
            lane.addView(letter, tileParams())
        }
        val words = label(name, 14f, 20f, palette.text, medium = true).apply {
            maxLines = 1
            isSingleLine = true
            ellipsize = TextUtils.TruncateAt.END
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        lane.addView(words, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = dp(8) })
        lane.contentDescription = name
        lanes.add(Lane(d, lane, fill, words, glyphView, letter, letterFill))
        return lane
    }

    /** The letter tile: 20 x 20 dp, corner 4.5, the name's first letter at a fixed 12 (it never outgrows its tile). */
    private fun letterTile(name: String, chosen: Boolean): TextView =
        label(firstLetter(name), 12f, 16f, if (chosen) palette.onStrong else palette.text, medium = true).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_DIP, 12f)
            TextViewCompat.setLineHeight(this, dp(16))
            gravity = Gravity.CENTER
            background = rounded(if (chosen) palette.letterTileChosen else palette.letterTile, 4.5f)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }

    /** A name's first whole character (a grapheme: an emoji or an accented letter is never cut in half), upper-cased. */
    private fun firstLetter(name: String): String {
        val text = name.trim()
        if (text.isEmpty()) return "P"
        val breaks = BreakIterator.getCharacterInstance().apply { setText(text) }
        val end = breaks.next().takeIf { it != BreakIterator.DONE } ?: text.length
        return text.substring(0, end).uppercase()
    }

    /**
     * The place chosen: its lane in the strong tone, its name and glyph on-strong; the rest in the control tone. No tick
     * and no change of weight, so nothing moves; the colours cross-fade in 120 ms.
     */
    private fun select(d: SharePayloadStore.Destination, animate: Boolean) {
        destination = d
        for (lane in lanes) {
            val on = lane.destination == d
            val wasOn = lane.view.isSelected
            lane.view.isSelected = on
            ViewCompat.setStateDescription(lane.view, if (on) getString(R.string.share_selected) else null)
            val from = colors(wasOn)
            val to = colors(on)
            lane.animator?.cancel()
            if (animate && wasOn != on && ValueAnimator.areAnimatorsEnabled()) {
                val argb = ArgbEvaluator()
                lane.animator = ValueAnimator.ofFloat(0f, 1f).apply {
                    duration = 120
                    addUpdateListener { a ->
                        val f = a.animatedFraction
                        paint(lane, IntArray(4) { argb.evaluate(f, from[it], to[it]) as Int })
                    }
                    start()
                }
            } else {
                paint(lane, to)
            }
        }
        drawSave()
    }

    /** A lane's fill, words, glyph and letter-tile colours, chosen or not. */
    private fun colors(on: Boolean): IntArray = if (on) {
        intArrayOf(palette.strong, palette.onStrong, palette.onStrong, palette.letterTileChosen)
    } else {
        intArrayOf(palette.control, palette.text, palette.second, palette.letterTile)
    }

    private fun paint(lane: Lane, c: IntArray) {
        lane.fill.setColor(c[0])
        lane.name.setTextColor(c[1])
        lane.glyph?.imageTintList = ColorStateList.valueOf(c[2])
        lane.letter?.setTextColor(c[1])
        lane.letterFill?.setColor(c[3])
    }

    // ---------------------------------------------------------------------------------------------------- save

    /** `Save draft` on-strong, ` in <place>` in the second on-strong colour (the half that shortens); `Saving` while copying. */
    private fun drawSave() {
        val cta = cta ?: return
        if (saving) {
            cta.text = getString(R.string.share_saving)
            cta.setTextColor(palette.second)
            cta.background = rounded(palette.control, 28f)
            cta.isEnabled = false
            cta.contentDescription = getString(R.string.share_saving)
            return
        }
        val place = destinationName(destination)
        val lead = getString(R.string.share_save)
        val whole = lead + Say.fill(getString(R.string.share_save_place), place)
        val words = SpannableString(whole)
        words.setSpan(ForegroundColorSpan(palette.onStrongSecond), lead.length, words.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        cta.text = words
        cta.setTextColor(palette.onStrong)
        cta.background = pressable(rounded(palette.strong, 28f), 28f, alpha(palette.onStrong, 0.12f))
        cta.isEnabled = true
        cta.contentDescription = whole
    }

    /** A small preview, decoded at a fraction of its size, off the main thread. */
    private fun loadThumb(uri: Uri, into: ImageView, sizeDp: Int) {
        val target = dp(sizeDp) * 2
        thumbs.execute {
            val bitmap: Bitmap? = runCatching {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching null
                var sample = 1
                while (bounds.outWidth / (sample * 2) >= target && bounds.outHeight / (sample * 2) >= target) sample *= 2
                val opts = BitmapFactory.Options().apply { inSampleSize = sample }
                contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
            }.getOrNull()
            if (bitmap != null) main.post { if (!isDestroyed) into.setImageBitmap(bitmap) }
        }
    }

    // ------------------------------------------------------------------------------- debug-only visual preview

    /**
     * Debug builds only (every caller sits behind `BuildConfig.DEBUG`, so a release build drops it): the theme the
     * visual preview was asked for (`MainActivity` on `pill://debug-share-preview?theme=dark|light&state=...`), or null.
     */
    private fun debugPreviewTheme(intent: Intent?): Boolean? {
        if (!BuildConfig.DEBUG) return null
        val theme = runCatching { intent?.getStringExtra(EXTRA_DEBUG_PREVIEW) }.getOrNull() ?: return null
        previewState = runCatching { intent?.getStringExtra(EXTRA_DEBUG_PREVIEW_STATE) }.getOrNull()?.takeIf { it in DEBUG_PREVIEW_STATES } ?: "several"
        return theme == "light"
    }

    /**
     * The real sheet over the build spec's sample (section 12, and #43189 section K), for visual sign-off where an
     * emulator cannot pair (Run Cloud cannot reach a private hub). `several`: the dusk photo, `Quarterly-Report.pdf`
     * 1.2 MB, pill.dev with no title, six places. `one`: a titled link, Design System chosen, a note. `saving`: `one`
     * as Save copies. `message`: Pair Pill first. `fifty`: the `one` link with 50 projects; `fifty-all` the list;
     * `fifty-search` `ops` typed, keyboard up; `fifty-none` `zzz`; `fifty-chosen` Zebra Ops chosen from the list, with
     * a note; `fifty-capsule` Security (the ink capsule, the hardest to see on the strong tone) in its place, and
     * `fifty-capsule-all` the list with it chosen. Nothing is read from the vault, staged, kept or opened.
     */
    private fun openDebugPreview() {
        if (!BuildConfig.DEBUG) return
        // One of every kind of icon: a capsule, the glyph `star`, a letter, and two pictures (`leaf` with nothing behind it).
        val places = listOf("Pill" to "capsule_moss", "Design System" to "star", "Mobile" to null, "Website" to "picture_dusk", "Research" to "picture_leaf")
        targets = SharePayloadStore.Targets("Assistant", places.mapIndexed { i, (n, icon) -> sampleTarget("prj_preview_$i", n, icon) }, 0L)
        pictures = SAMPLE_PICTURES.indices.associate { samplePictureAt(it) to samplePicture(SAMPLE_PICTURES[it]) }
        when (previewState) {
            "message" -> showMessage(MESSAGE_NOT_PAIRED)
            "one", "saving" -> {
                url = "https://ridgeline.example/blue-hour"
                title = "Blue hour on the ridge: a field guide to shooting after sunset"
                destination = SharePayloadStore.Destination.Project("prj_preview_1", "Design System")
                noteDraft = "Mood reference for the dark theme."
                showSheet()
                if (previewState == "saving") {
                    saving = true
                    drawSave()
                }
            }
            "fifty", "fifty-all", "fifty-search", "fifty-none", "fifty-chosen", "fifty-capsule", "fifty-capsule-all" -> {
                url = "https://ridgeline.example/blue-hour"
                title = "Blue hour on the ridge: a field guide to shooting after sunset"
                val fifty = FIFTY.mapIndexed { i, (n, icon) -> sampleTarget("prj_fifty_$i", n, icon) }
                targets = SharePayloadStore.Targets("Assistant", fifty, 0L)
                val chosen = when (previewState) {
                    "fifty-chosen" -> "Zebra Ops"
                    "fifty-capsule", "fifty-capsule-all" -> "Security"
                    else -> null
                }
                if (chosen != null) {
                    val project = fifty.first { it.name == chosen }
                    picked = project.id
                    destination = SharePayloadStore.Destination.Project(project.id, project.name)
                    noteDraft = "Mood reference for the dark theme."
                }
                query = when (previewState) {
                    "fifty-search" -> "ops"
                    "fifty-none" -> "zzz"
                    else -> ""
                }
                if (previewState in setOf("fifty-all", "fifty-search", "fifty-none", "fifty-capsule-all")) showList() else showSheet()
                if (previewState == "fifty-search") {
                    searchField?.let { field ->
                        field.requestFocus()
                        field.post { WindowInsetsControllerCompat(window, field).show(WindowInsetsCompat.Type.ime()) }
                    }
                }
            }
            else -> {
                url = "https://pill.dev"
                candidates = listOf(
                    Candidate(Uri.EMPTY, "IMG_2041.HEIC", "image/heic", 2_516_582L, samplePhoto(dp(128))),
                    Candidate(Uri.EMPTY, "Quarterly-Report.pdf", "application/pdf", 1_258_291L),
                )
                showSheet()
            }
        }
    }

    /** A sample place: `icon` a glyph, a capsule, `picture_` and one of `SAMPLE_PICTURES`, or null (its letter). */
    private fun sampleTarget(id: String, name: String, icon: String?): SharePayloadStore.Target {
        val i = if (icon != null && icon.startsWith("picture_")) SAMPLE_PICTURES.indexOf(icon.removePrefix("picture_")) else -1
        return if (i >= 0) SharePayloadStore.Target(id, name, picture = samplePictureAt(i)) else SharePayloadStore.Target(id, name, icon)
    }

    /** A made-up hash for a sample picture, ending in its place in the list. */
    private fun samplePictureAt(i: Int): String = "sha256:" + "0".repeat(63) + i

    /** A sample picture, 80 a side as the page sends one, drawn as iOS's `DebugSharePreview.picture`. */
    private fun samplePicture(name: String): Bitmap {
        if (name == "dusk") return samplePhoto(80).apply { setHasMipMap(true) }
        val bitmap = Bitmap.createBitmap(80, 80, Bitmap.Config.ARGB_8888)
        val canvas = android.graphics.Canvas(bitmap)
        val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
        fun rect(hex: Int, x: Float, y: Float, w: Float, h: Float) = canvas.drawRect(x, y, x + w, y + h, paint.apply { color = Color.BLACK or hex })
        fun disc(hex: Int, x: Float, y: Float, r: Float) = canvas.drawCircle(x, y, r, paint.apply { color = Color.BLACK or hex })
        fun peak(hex: Int, left: Float, top: Float, topY: Float, right: Float) = canvas.drawPath(
            android.graphics.Path().apply {
                moveTo(left, 80f)
                lineTo(top, topY)
                lineTo(right, 80f)
                close()
            },
            paint.apply { color = Color.BLACK or hex },
        )
        when (name) {
            "orbit" -> {
                rect(0x24409E, 0f, 0f, 80f, 80f)
                disc(0xF2F5FF, 40f, 40f, 25f)
                disc(0x24409E, 40f, 40f, 17f)
                disc(0x8FD0FF, 58f, 22f, 9f)
            }
            "tiles" -> {
                rect(0x2B9C8A, 0f, 0f, 40f, 40f)
                rect(0xF0C75E, 40f, 0f, 40f, 40f)
                rect(0x34325E, 0f, 40f, 40f, 40f)
                rect(0xD9607A, 40f, 40f, 40f, 40f)
            }
            // Nothing behind it: the lane shows around it.
            "leaf" -> {
                disc(0x3FA66B, 30f, 46f, 26f)
                disc(0x8FD18A, 54f, 30f, 20f)
            }
            "peak" -> {
                rect(0xDCE9F2, 0f, 0f, 80f, 80f)
                peak(0x5B7C99, 2f, 34f, 22f, 66f)
                peak(0x2E4A62, 34f, 58f, 40f, 82f)
            }
            else -> {
                rect(0x7A4FC2, 0f, 0f, 80f, 80f)
                disc(0xB89AF0, 20f, 74f, 34f)
                disc(0xE6DAFF, 66f, 82f, 32f)
            }
        }
        bitmap.setHasMipMap(true)
        return bitmap
    }

    /** A crisp sample photo, drawn here (no asset): a dusk sky over two hills. */
    private fun samplePhoto(side: Int): Bitmap {
        val bitmap = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
        val canvas = android.graphics.Canvas(bitmap)
        val f = side.toFloat()
        val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
        paint.shader = android.graphics.LinearGradient(0f, f, 0f, 0f, 0xFFFA9E61.toInt(), 0xFF5C4D9E.toInt(), android.graphics.Shader.TileMode.CLAMP)
        canvas.drawRect(0f, 0f, f, f, paint)
        paint.shader = null
        paint.color = 0xFFFFEDBF.toInt()
        canvas.drawOval(f * 0.58f, f * 0.22f, f * 0.78f, f * 0.42f, paint)
        paint.color = 0xFF29333D.toInt()
        canvas.drawOval(-f * 0.3f, f * 0.62f, f * 0.8f, f * 1.42f, paint)
        paint.color = 0xFF1A2129.toInt()
        canvas.drawOval(f * 0.35f, f * 0.7f, f * 1.35f, f * 1.4f, paint)
        return bitmap
    }

    companion object {
        /** Debug builds only: the visual preview's theme (`dark` or `light`), set by `MainActivity`. */
        const val EXTRA_DEBUG_PREVIEW = "dev.pill.app.debugSharePreview"
        /** Debug builds only: the visual preview's state, one of `DEBUG_PREVIEW_STATES`. */
        const val EXTRA_DEBUG_PREVIEW_STATE = "dev.pill.app.debugSharePreviewState"
        val DEBUG_PREVIEW_STATES = setOf("several", "one", "saving", "message", "fifty", "fifty-all", "fifty-search", "fifty-none", "fifty-chosen", "fifty-capsule", "fifty-capsule-all")

        /** Debug preview only: the sample pictures (`samplePicture`), the same as iOS's. */
        private val SAMPLE_PICTURES = listOf("dusk", "orbit", "tiles", "leaf", "peak", "wave")

        /**
         * Debug preview only: the fifty projects of #43189 section K, in the app's order, with their icons: a glyph, a capsule,
         * a sample picture (`picture_` and one of `SAMPLE_PICTURES`), or none, a letter.
         */
        private val FIFTY: List<Pair<String, String?>> = listOf(
            "Pill" to "capsule_moss", "Design System" to "star", "Mobile" to null,
            "Billing Engine" to "picture_orbit", "Observability & Incident Response" to "bolt",
            "API" to "capsule_cobalt", "Docs" to "book", "Website" to "picture_dusk", "Growth" to "capsule_butter",
            "Support" to "picture_tiles", "Infrastructure" to "server", "Security" to "capsule_ink",
            "Finance" to "bag", "Legal" to null, "Research" to "picture_leaf", "Hiring" to "capsule_lilac",
            "Brand" to "picture_peak", "Partners" to null, "Data Platform" to "capsule_porcelain",
            "Analytics" to "chart", "Onboarding" to null, "Payments" to "capsule_plum", "Discovery" to null,
            "Notifications" to "picture_wave", "Localization" to null, "Accessibility" to "capsule_celadon",
            "Performance" to null, "Release Train" to "flag", "QA Lab" to null, "Customer Stories" to "heart",
            "Sales Ops" to null, "People Ops" to null, "Investor Updates" to null, "Compliance" to null,
            "Vendor Review" to null, "Office Move" to "box", "Newsletter" to null, "Zebra Ops" to "picture_dusk",
            "Field Notes" to "picture_tiles", "Personal Finance" to null, "Tax Returns" to null,
            "House Renovation" to "house", "Travel" to "mountain", "Reading List" to null, "Side Projects" to null,
            "Archive" to null, "Experiments" to null, "Playground" to null, "Conference Talks" to "calendar",
            "Everything Else" to null,
        )
        /** Debug builds only: the link `MainActivity` turns into the visual preview (never forwarded to the page). */
        const val DEBUG_PREVIEW_HOST = "debug-share-preview"

        private val MESSAGE_NOT_PAIRED = Shown.Message(R.string.share_not_paired, R.string.share_not_paired_line)
        private val MESSAGE_NOTHING = Shown.Message(R.string.share_nothing, R.string.share_nothing_line)
        private val MESSAGE_FILES_UNAVAILABLE = Shown.Message(R.string.share_files_unavailable, R.string.share_files_unavailable_line)

        /** The link Pill opens on to take the share (`getPendingShare`). */
        const val SHARE_LINK = "pill://share"
        /** The web client's device token in the vault (`HUB_TOKEN`): only whether it is there is read. */
        const val HUB_TOKEN = "hub.token"
        /** The most items read from one share before the caps (the rest counted as skipped). */
        private const val MOST_CONSIDERED = 50
    }
}
