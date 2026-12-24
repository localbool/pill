package dev.pill.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * A full-screen camera that returns the first QR code it reads (`EXTRA_TEXT`), or nothing when cancelled. Decoding is
 * ZXing on the device; no frame leaves the phone. The caller holds the camera permission before starting it.
 */
class QrScanActivity : AppCompatActivity() {
    private var analysisExecutor: ExecutorService? = null
    private var preview: Preview? = null
    private var analysis: ImageAnalysis? = null
    private val done = AtomicBoolean(false)
    private val reader = MultiFormatReader().apply {
        setHints(
            mapOf(
                DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
                DecodeHintType.TRY_HARDER to true,
            ),
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Before the camera starts. The manifest keeps orientation and size changes here, so turning upright never
        // restarts the scanner.
        applyOrientationLock()
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_qr_scan)
        setResult(RESULT_CANCELED)

        val cancel = findViewById<View>(R.id.qr_cancel)
        cancel.setOnClickListener { finish() }
        // Edge to edge: keep Cancel above the navigation bar.
        val baseMargin = (cancel.layoutParams as ViewGroup.MarginLayoutParams).bottomMargin
        ViewCompat.setOnApplyWindowInsetsListener(cancel) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            (v.layoutParams as ViewGroup.MarginLayoutParams).bottomMargin = baseMargin + bars.bottom
            v.requestLayout()
            insets
        }

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            finish()
            return
        }
        analysisExecutor = Executors.newSingleThreadExecutor()
        val future = ProcessCameraProvider.getInstance(this)
        future.addListener({
            // Cancelled or gone before the camera was ready: nothing to bind, and nothing to finish again.
            if (isFinishing || isDestroyed) return@addListener
            try {
                bind(future.get(), findViewById(R.id.qr_preview))
            } catch (_: Exception) {
                if (!isFinishing && !isDestroyed) finish()
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun bind(provider: ProcessCameraProvider, previewView: PreviewView) {
        val preview = Preview.Builder().build()
        preview.setSurfaceProvider(previewView.surfaceProvider)
        val analysis = ImageAnalysis.Builder()
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .build()
        this.preview = preview
        this.analysis = analysis
        analysis.setAnalyzer(analysisExecutor!!) { image ->
            val text = try {
                if (done.get()) null else decode(image)
            } finally {
                image.close()
            }
            if (text != null) found(text)
        }
        provider.unbindAll()
        provider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
    }

    /** The luminance (Y) plane is all a QR decoder needs. */
    private fun decode(image: ImageProxy): String? {
        val plane = image.planes[0]
        val rowStride = plane.rowStride
        val width = image.width
        val height = image.height
        val data = ByteArray(rowStride * height)
        val buffer = plane.buffer
        buffer.rewind()
        buffer.get(data, 0, minOf(buffer.remaining(), data.size))
        val source = PlanarYUVLuminanceSource(data, rowStride, height, 0, 0, width, height, false)
        // Light-on-dark codes (dark-mode screens) read only once inverted.
        return tryDecode(source) ?: tryDecode(source.invert())
    }

    private fun tryDecode(source: LuminanceSource): String? = try {
        reader.decodeWithState(BinaryBitmap(HybridBinarizer(source))).text
    } catch (_: ReaderException) {
        null
    } finally {
        reader.reset()
    }

    private fun found(text: String) {
        if (!done.compareAndSet(false, true)) return
        runOnUiThread {
            setResult(RESULT_OK, Intent().putExtra(EXTRA_TEXT, text))
            finish()
        }
    }

    // Turning or folding (kept here by the manifest): the lock is checked again, and the camera told the new rotation.
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyOrientationLock()
        val rotation = findViewById<View>(R.id.qr_preview)?.display?.rotation ?: return
        preview?.targetRotation = rotation
        analysis?.targetRotation = rotation
    }

    override fun onDestroy() {
        super.onDestroy()
        analysisExecutor?.shutdown()
    }

    companion object {
        const val EXTRA_TEXT = "dev.pill.app.extra.QR_TEXT"
    }
}
