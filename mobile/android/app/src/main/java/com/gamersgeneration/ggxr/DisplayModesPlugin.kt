// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.content.Context
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Display
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Display modes for the GGXR Test Kit (JS side: mobile/src/display-modes.ts).
 *
 * - getModes: Display.getSupportedModes() of the display this activity is on, the current mode, HDR types.
 * - setMode: window.attributes.preferredDisplayModeId = modeId. This is a per-window request: Android applies it while
 *   this app is in front and drops it when the app closes, so nothing persists and no permission is needed.
 *   The 15 s keep-or-revert runs in JS; revertMode puts back the value the window had at startup (normally 0 = none).
 * - listDisplays: every display DisplayManager knows (USB-C / DP-alt-mode glasses show up as external displays),
 *   flagged when it is in DISPLAY_CATEGORY_PRESENTATION (usable for a future Presentation second-screen output).
 * - "displaysChanged" event on add / remove / change.
 */
@CapacitorPlugin(name = "DisplayModes")
class DisplayModesPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private var originalPreferred = 0
    private var listener: DisplayManager.DisplayListener? = null

    private val dm: DisplayManager
        get() = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager

    override fun load() {
        main.post { originalPreferred = activity.window.attributes.preferredDisplayModeId }
        val l = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(displayId: Int) = emitDisplays()
            override fun onDisplayRemoved(displayId: Int) = emitDisplays()
            override fun onDisplayChanged(displayId: Int) = emitDisplays()
        }
        dm.registerDisplayListener(l, main)
        listener = l
    }

    override fun handleOnDestroy() {
        listener?.let { dm.unregisterDisplayListener(it) }
        listener = null
        super.handleOnDestroy()
    }

    // ---- methods -------------------------------------------------------------------------------------------------

    /**
     * Ask the system to leave edge swipes to the page (Touchscreen test), or give them back. Android 10+; the system may
     * honour only part of a long edge, and the home gesture can never be excluded.
     */
    @PluginMethod
    fun setEdgeExclusion(call: PluginCall) {
        val on = call.getBoolean("on") == true
        main.post {
            val view = bridge.webView
            if (view != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                view.systemGestureExclusionRects = if (on) listOf(Rect(0, 0, view.width, view.height)) else emptyList()
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun getModes(call: PluginCall) {
        main.post {
            val d = activityDisplay()
            val out = JSObject()
            out.put("display", DisplayJson.display(d, d.displayId, DisplayJson.presentationIds(dm)))
            out.put("preferredModeId", activity.window.attributes.preferredDisplayModeId)
            out.put("originalPreferredModeId", originalPreferred)
            out.put("sdkInt", Build.VERSION.SDK_INT)
            call.resolve(out)
        }
    }

    @PluginMethod
    fun setMode(call: PluginCall) {
        val modeId = call.getInt("modeId")
        if (modeId == null) { call.reject("modeId is required"); return }
        main.post {
            val d = activityDisplay()
            if (d.supportedModes.none { it.modeId == modeId }) {
                call.reject("mode $modeId is not offered by display ${d.displayId}")
                return@post
            }
            applyPreferred(modeId)
            waitForMode(call, modeId, modeId)
        }
    }

    @PluginMethod
    fun revertMode(call: PluginCall) {
        main.post {
            applyPreferred(originalPreferred)
            // 0 = "no preference": the system picks, so there is no exact mode to wait for.
            waitForMode(call, originalPreferred, if (originalPreferred == 0) null else originalPreferred)
        }
    }

    @PluginMethod
    fun listDisplays(call: PluginCall) {
        main.post { call.resolve(JSObject().put("displays", displaysJson())) }
    }

    // ---- helpers -------------------------------------------------------------------------------------------------

    private fun applyPreferred(modeId: Int) {
        val w = activity.window
        val lp = w.attributes
        lp.preferredDisplayModeId = modeId
        w.attributes = lp
    }

    /** Resolves once the activity's display reports `expect` (or after ~2.5 s: some panels need a moment, some refuse). */
    private fun waitForMode(call: PluginCall, requested: Int, expect: Int?) {
        val started = System.currentTimeMillis()
        val check = object : Runnable {
            override fun run() {
                val d = activityDisplay()
                val done = if (expect == null) System.currentTimeMillis() - started >= 600 else d.mode.modeId == expect
                if (done || System.currentTimeMillis() - started >= 2500) {
                    val out = JSObject()
                    out.put("requestedModeId", requested)
                    out.put("current", DisplayJson.mode(d.mode))
                    out.put("preferredModeId", activity.window.attributes.preferredDisplayModeId)
                    call.resolve(out)
                } else {
                    main.postDelayed(this, 100)
                }
            }
        }
        main.postDelayed(check, 100)
    }

    private fun emitDisplays() {
        notifyListeners("displaysChanged", JSObject().put("displays", displaysJson()))
    }

    @Suppress("DEPRECATION")
    private fun activityDisplay(): Display {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            activity.display?.let { return it }
        }
        return activity.windowManager.defaultDisplay
    }

    private fun displaysJson(): JSArray = DisplayJson.displays(dm, activityDisplay().displayId)
}