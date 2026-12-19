// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.content.Context
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Display
import android.view.WindowManager
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

/**
 * Second-screen output (JS side: mobile/src/second-screen.ts). When an external display is connected (USB-C / DP alt-mode
 * glasses, a monitor), tests run full screen on it in an OutputPresentation while the phone stays the control panel.
 *
 * - status / show / hide; an "outputState" event on every change (display added, removed, changed, Presentation gone).
 * - send: one JSON message to the output page; "outputMessage" events carry the page's messages back.
 * - setMode / revertMode: the Presentation window's preferredDisplayModeId (per window, only while it is shown, like
 *   DisplayModesPlugin for the phone's own window). The keep-or-revert timer runs in JS.
 *
 * With no presentation display nothing is shown and tests run on the phone's screen, which the glasses then mirror.
 */
@CapacitorPlugin(name = "SecondScreen")
class SecondScreenPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private var pres: OutputPresentation? = null
    private var listener: DisplayManager.DisplayListener? = null
    private var originalPreferred = 0

    private val dm: DisplayManager
        get() = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager

    override fun load() {
        val l = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(displayId: Int) = emit("added")
            override fun onDisplayRemoved(displayId: Int) {
                if (pres?.display?.displayId == displayId) dismiss()
                emit("removed")
            }
            override fun onDisplayChanged(displayId: Int) = emit("changed")
        }
        dm.registerDisplayListener(l, main)
        listener = l
    }

    override fun handleOnDestroy() {
        listener?.let { dm.unregisterDisplayListener(it) }
        listener = null
        dismiss()
        super.handleOnDestroy()
    }

    // ---- methods -------------------------------------------------------------------------------------------------

    @PluginMethod
    fun status(call: PluginCall) {
        main.post { call.resolve(state("status")) }
    }

    @PluginMethod
    fun show(call: PluginCall) {
        val wanted = call.getInt("displayId")
        main.post {
            val own = activityDisplayId()
            val candidates = candidates(own)
            val d = if (wanted != null) candidates.firstOrNull { it.displayId == wanted } else candidates.firstOrNull()
            if (d == null) { call.reject("No external display to show the tests on"); return@post }
            val cur = pres
            if (cur != null && cur.isShowing && cur.display.displayId == d.displayId) { call.resolve(state("shown")); return@post }
            dismiss()
            val p = OutputPresentation(activity, d, bridge, { json -> notifyListeners("outputMessage", JSObject().put("json", json)) }, (activity as? MainActivity)?.pads)
            p.setOnDismissListener {
                if (pres === p) { pres = null; emit("dismissed") }
            }
            try {
                p.show()
            } catch (e: WindowManager.InvalidDisplayException) {
                call.reject("The external display refused the output window: ${e.message}")
                return@post
            } catch (e: WindowManager.BadTokenException) {
                call.reject("The output window could not be opened: ${e.message}")
                return@post
            }
            pres = p
            originalPreferred = p.window?.attributes?.preferredDisplayModeId ?: 0
            call.resolve(state("shown"))
        }
    }

    @PluginMethod
    fun hide(call: PluginCall) {
        main.post {
            dismiss()
            call.resolve(state("hidden"))
        }
    }

    @PluginMethod
    fun send(call: PluginCall) {
        val json = call.getString("json")
        if (json == null || json.length > 65_536) { call.reject("json is required (at most 64 KB)"); return }
        main.post {
            pres?.send(json)
            call.resolve()
        }
    }

    @PluginMethod
    fun setMode(call: PluginCall) {
        val modeId = call.getInt("modeId")
        if (modeId == null) { call.reject("modeId is required"); return }
        main.post {
            val p = pres
            if (p == null) { call.reject("The output is not showing"); return@post }
            if (p.display.supportedModes.none { it.modeId == modeId }) { call.reject("mode $modeId is not offered by display ${p.display.displayId}"); return@post }
            applyPreferred(p, modeId)
            waitForMode(call, p, modeId, modeId)
        }
    }

    @PluginMethod
    fun revertMode(call: PluginCall) {
        main.post {
            val p = pres
            if (p == null) { call.reject("The output is not showing"); return@post }
            applyPreferred(p, originalPreferred)
            waitForMode(call, p, originalPreferred, if (originalPreferred == 0) null else originalPreferred)
        }
    }

    // ---- helpers -------------------------------------------------------------------------------------------------

    private fun dismiss() {
        val p = pres ?: return
        pres = null
        try { p.dismiss() } catch (_: Exception) { /* window already gone with its display */ }
    }

    @Suppress("DEPRECATION")
    private fun activityDisplayId(): Int {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) activity.display?.let { return it.displayId }
        return activity.windowManager.defaultDisplay.displayId
    }

    /** Presentation displays other than the one the app itself is on. */
    private fun candidates(own: Int): List<Display> =
        dm.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION).filter { it.displayId != own && it.displayId != Display.DEFAULT_DISPLAY }

    private fun state(reason: String): JSObject {
        val own = activityDisplayId()
        val presIds = DisplayJson.presentationIds(dm)
        val o = JSObject()
        val p = pres
        val showing = p != null && p.isShowing
        o.put("showing", showing)
        o.put("displayId", if (showing) p!!.display.displayId as Any else JSONObject.NULL)
        o.put("display", if (showing) DisplayJson.display(p!!.display, own, presIds) as Any else JSONObject.NULL)
        val arr = JSArray()
        for (d in candidates(own)) arr.put(DisplayJson.display(d, own, presIds))
        o.put("candidates", arr)
        o.put("reason", reason)
        return o
    }

    private fun emit(reason: String) {
        notifyListeners("outputState", state(reason))
    }

    private fun applyPreferred(p: OutputPresentation, modeId: Int) {
        val w = p.window ?: return
        val lp = w.attributes
        lp.preferredDisplayModeId = modeId
        w.attributes = lp
    }

    private fun waitForMode(call: PluginCall, p: OutputPresentation, requested: Int, expect: Int?) {
        val started = System.currentTimeMillis()
        val check = object : Runnable {
            override fun run() {
                val d = p.display
                val done = if (expect == null) System.currentTimeMillis() - started >= 600 else d.mode.modeId == expect
                if (done || System.currentTimeMillis() - started >= 2500) {
                    val out = JSObject()
                    out.put("requestedModeId", requested)
                    out.put("current", DisplayJson.mode(d.mode))
                    out.put("preferredModeId", p.window?.attributes?.preferredDisplayModeId ?: 0)
                    call.resolve(out)
                } else {
                    main.postDelayed(this, 100)
                }
            }
        }
        main.postDelayed(check, 100)
    }
}
