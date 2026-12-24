package dev.pill.app

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient
import java.io.ByteArrayInputStream

/**
 * Capacitor's web view client, with one guard before it: a plain `http` request to anywhere but this machine, the
 * local network or the tailnet ([AllowedCleartextHosts]) is answered here with an empty 403 and never leaves the
 * phone. The page is `https://localhost`, so the web view lets plain http through only because [MainActivity] opens
 * mixed content, and only beside this guard. Everything else goes to Capacitor as before.
 */
class CleartextGuardClient(bridge: Bridge) : BridgeWebViewClient(bridge) {
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        val url = request.url
        if (!AllowedCleartextHosts.allowsRequest(url.scheme, url.host)) return refused()
        return super.shouldInterceptRequest(view, request)
    }

    private fun refused(): WebResourceResponse =
        WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
}
