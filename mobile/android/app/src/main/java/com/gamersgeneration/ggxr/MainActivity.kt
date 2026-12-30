// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.BridgeActivity
import com.getcapacitor.WebViewListener

/**
 * The single activity: Capacitor's WebView, full screen (immersive, bars come back on a swipe), landscape (manifest),
 * screen kept on while the app is in front. Test patterns must reach the panel edges, so the cutout area is used too.
 */
class MainActivity : BridgeActivity() {
    /** Gamepad input for the web core (built-in handheld controls and pads the WebView does not expose). Shared with the external display's window. */
    val pads = GamepadBridge { bridge?.webView }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Local plugins must be registered before super.onCreate() builds the bridge.
        registerPlugin(DisplayModesPlugin::class.java)
        registerPlugin(SecondScreenPlugin::class.java)
        registerPlugin(LanClientPlugin::class.java)
        registerPlugin(SystemDisplayPlugin::class.java)
        registerPlugin(PowerPlugin::class.java)
        registerPlugin(MyMediaPlugin::class.java)
        registerPlugin(DistPlugin::class.java)
        super.onCreate(savedInstanceState)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val lp = window.attributes
            lp.layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            else
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            window.attributes = lp
        }
        WindowCompat.setDecorFitsSystemWindows(window, false)
        hideSystemBars()

        // Audio and video tests start from a tap in the launcher, but the test mounts after an await, which can lose the
        // user-activation flag. The app only plays its own bundled files or files the user picked, so allow autoplay.
        bridge?.webView?.settings?.mediaPlaybackRequiresUserGesture = false

        pads.attach(this)
        // The page's receiver (window.__ggxrNativePad) exists once the page has loaded: report the pads already connected.
        bridge?.addWebViewListener(object : WebViewListener() {
            override fun onPageLoaded(webView: WebView?) { pads.resendAll() }
        })

        // Back: a running test or an open dialog closes first (the web side answers true); otherwise the app closes.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = bridge?.webView
                if (wv == null) { finish(); return }
                wv.evaluateJavascript("(typeof window.__ggxrBack === 'function' && window.__ggxrBack()) === true") { r ->
                    if (r != "true") finish()
                }
            }
        })
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars() else pads.releaseAll()
    }

    // Gamepad buttons and sticks go to the web core first and are consumed; phone keys (Back, volume) are never mapped.
    override fun dispatchKeyEvent(event: KeyEvent): Boolean = if (pads.onKey(event)) true else super.dispatchKeyEvent(event)
    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean = if (pads.onMotion(event)) true else super.dispatchGenericMotionEvent(event)

    override fun onDestroy() {
        pads.detach()
        super.onDestroy()
    }

    private fun hideSystemBars() {
        val c = WindowCompat.getInsetsController(window, window.decorView)
        c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        c.hide(WindowInsetsCompat.Type.systemBars())
    }
}
