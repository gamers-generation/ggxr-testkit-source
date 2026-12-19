// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.annotation.SuppressLint
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.text.Html
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/**
 * The desktop app's LAN sync pages inside the APK: its phone remote (/remote) or its browser client (/client, a synced
 * second screen). Pairing is the host's own: the PIN is POSTed to /pair as a form (never put in a URL), the host answers
 * with its session cookie and a redirect to "/", and then the chosen page is opened. Those pages talk to the host over its
 * WebSocket with the existing protocol (app/lan/protocol.ts); this activity adds nothing to it.
 *
 * The WebView only goes to the one host:port it was opened for. No JavaScript interface is added. Plain HTTP is allowed
 * for this (network_security_config.xml): the desktop host serves http on the local network only.
 */
class LanClientActivity : ComponentActivity() {
    companion object {
        const val EXTRA_HOST = "host"
        const val EXTRA_PORT = "port"
        const val EXTRA_PIN = "pin"
        const val EXTRA_MODE = "mode"

        private val IPV4 = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")
        private val MDNS = Regex("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.local$")

        /** Same rule as mobile/src/lan-link.ts: private, link-local or CGNAT IPv4, or an mDNS .local name. */
        fun isLanHost(host: String): Boolean {
            if (MDNS.matches(host)) return true
            val m = IPV4.matchEntire(host) ?: return false
            val o = m.groupValues.drop(1).map { it.toInt() }
            if (o.any { it > 255 }) return false
            val a = o[0]
            val b = o[1]
            return a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 169 && b == 254) || (a == 100 && b in 64..127)
        }
    }

    private var web: WebView? = null
    private var pendingPath: String? = null
    private lateinit var origin: String

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val host = intent.getStringExtra(EXTRA_HOST) ?: ""
        val port = intent.getIntExtra(EXTRA_PORT, 0)
        val pin = intent.getStringExtra(EXTRA_PIN) ?: ""
        val mode = intent.getStringExtra(EXTRA_MODE) ?: "remote"
        if (!isLanHost(host) || port !in 1..65535 || !Regex("^\\d{6}$").matches(pin)) { finish(); return }
        origin = "http://$host:$port"
        // The PIN is not kept: drop it from the intent so a recreated activity does not pair again with a stale one.
        intent.removeExtra(EXTRA_PIN)

        if (mode == "client") {
            // Second screen: full screen, landscape, kept on, like the app's own test window.
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            WindowCompat.setDecorFitsSystemWindows(window, false)
            val c = WindowCompat.getInsetsController(window, window.decorView)
            c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            c.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_USER
        }

        val wv = WebView(this)
        wv.setBackgroundColor(Color.BLACK)
        val s = wv.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.allowFileAccess = false
        s.allowContentAccess = false
        s.setSupportMultipleWindows(false)
        CookieManager.getInstance().setAcceptCookie(true)
        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = !sameOrigin(request.url)

            override fun onPageFinished(view: WebView, url: String) {
                // After a good PIN the host redirects to "/": go on to the page the user picked.
                val p = pendingPath
                if (p != null && sameOrigin(Uri.parse(url)) && Uri.parse(url).path.let { it == null || it == "" || it == "/" }) {
                    pendingPath = null
                    view.loadUrl(origin + p)
                }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                showMessage("Could not reach the PC at ${Html.escapeHtml(origin)}", "Check that LAN sync is on in the PC app, that both devices are on the same network, and that a firewall allows the port. (${Html.escapeHtml(error.description?.toString() ?: "")})")
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
                // 401 (wrong PIN) and 429 (locked) come with the host's own PIN page; it stays on screen so the PIN can be typed again.
                if (request.isForMainFrame && errorResponse.statusCode == 401) pendingPath = "/$mode"
            }
        }
        // Android 15+ draws apps edge to edge: keep the remote's page clear of the status and navigation bars.
        val frame = FrameLayout(this)
        frame.setBackgroundColor(Color.BLACK)
        frame.addView(wv, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        if (mode != "client") {
            ViewCompat.setOnApplyWindowInsetsListener(frame) { v, insets ->
                val b = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
                v.setPadding(b.left, b.top, b.right, b.bottom)
                WindowInsetsCompat.CONSUMED
            }
        }
        setContentView(frame)
        web = wv
        pendingPath = "/$mode"
        wv.postUrl("$origin/pair", "pin=$pin".toByteArray(Charsets.UTF_8))

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { finish() }
        })
    }

    private fun sameOrigin(u: Uri): Boolean {
        val o = Uri.parse(origin)
        val port = if (u.port == -1) 80 else u.port
        return u.scheme == "http" && u.host.equals(o.host, ignoreCase = true) && port == o.port
    }

    private fun showMessage(title: String, body: String) {
        web?.loadDataWithBaseURL(null, "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><body style='margin:0;padding:24px;background:#101216;color:#e6e9ef;font:18px/1.5 system-ui,sans-serif'><h1 style='font-size:22px'>$title</h1><p style='color:#9aa4b2'>$body</p><p style='color:#9aa4b2'>Back returns to the app.</p></body>", "text/html", "utf-8", null)
    }

    override fun onDestroy() {
        web?.let { it.stopLoading(); it.destroy() }
        web = null
        super.onDestroy()
    }
}
