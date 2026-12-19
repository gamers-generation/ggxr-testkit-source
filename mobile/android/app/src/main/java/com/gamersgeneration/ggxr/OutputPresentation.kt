// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.annotation.SuppressLint
import android.app.Presentation
import android.content.Context
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Display
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.Bridge

/**
 * The test output on an external display: a Presentation (its own window on that display, at that display's resolution
 * and density) holding a second WebView that loads output.html from the app's own assets.
 *
 * - Assets come from Capacitor's local server (the same https://localhost origin as the phone's WebView), through
 *   shouldInterceptRequest. Navigation to anything else is refused, so the page can only be our own bundle.
 * - The page talks back through one JavaScript interface, `GGXROutput.post(json)`, which only forwards the string to the
 *   phone's WebView (the JS side validates it). Phone -> page goes through evaluateJavascript (send()).
 */
class OutputPresentation(
    outer: Context,
    display: Display,
    private val bridge: Bridge,
    private val onMessage: (String) -> Unit,
    private val pads: GamepadBridge? = null,
) : Presentation(outer, display) {
    private val main = Handler(Looper.getMainLooper())
    var webView: WebView? = null
        private set
    private val base: String = bridge.localUrl.trimEnd('/')

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window?.let { w ->
            w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            WindowCompat.setDecorFitsSystemWindows(w, false)
            val c = WindowCompat.getInsetsController(w, w.decorView)
            c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            c.hide(WindowInsetsCompat.Type.systemBars())
        }
        val wv = WebView(context)
        wv.setBackgroundColor(Color.BLACK)
        val s = wv.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.allowFileAccess = false
        s.allowContentAccess = false
        s.setSupportMultipleWindows(false)
        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                bridge.localServer.shouldInterceptRequest(request)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                !request.url.toString().startsWith("$base/")
        }
        wv.addJavascriptInterface(Outbound(), "GGXROutput")
        setContentView(wv)
        wv.loadUrl("$base/output.html")
        webView = wv
    }

    /** One JSON message to the page (output-protocol ToOutput). */
    fun send(json: String) {
        webView?.evaluateJavascript("window.__ggxrOutput&&window.__ggxrOutput(${org.json.JSONObject.quote(json)})", null)
    }

    // If a pad's events land on this window (it has focus), they still drive the phone's control panel.
    override fun dispatchKeyEvent(event: KeyEvent): Boolean = if (pads?.onKey(event) == true) true else super.dispatchKeyEvent(event)
    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean = if (pads?.onMotion(event) == true) true else super.dispatchGenericMotionEvent(event)
    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) pads?.releaseAll()
    }

    override fun onStop() {
        webView?.let { it.stopLoading(); it.removeJavascriptInterface("GGXROutput"); it.destroy() }
        webView = null
        super.onStop()
    }

    private inner class Outbound {
        @JavascriptInterface
        fun post(json: String) {
            if (json.length > 65_536) return
            main.post { onMessage(json) }
        }
    }
}
