// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.hardware.display.DisplayManager
import android.os.Build
import android.view.Display
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject

/** Display -> JSON in the shape of mobile/src/display-modes.ts (NativeDisplay, NativeMode). Shared by both plugins. */
object DisplayJson {
    fun presentationIds(dm: DisplayManager): Set<Int> =
        dm.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION).map { it.displayId }.toSet()

    fun displays(dm: DisplayManager, activityDisplayId: Int): JSArray {
        val pres = presentationIds(dm)
        val arr = JSArray()
        for (d in dm.displays) arr.put(display(d, activityDisplayId, pres))
        return arr
    }

    fun display(d: Display, activityDisplayId: Int, pres: Set<Int>): JSObject {
        val o = JSObject()
        o.put("displayId", d.displayId)
        o.put("name", d.name ?: "Display ${d.displayId}")
        o.put("isActivityDisplay", d.displayId == activityDisplayId)
        o.put("isDefault", d.displayId == Display.DEFAULT_DISPLAY)
        o.put("isPresentation", pres.contains(d.displayId))
        o.put("flags", d.flags)
        o.put("state", when (d.state) {
            Display.STATE_ON, Display.STATE_VR -> "on"
            Display.STATE_OFF -> "off"
            Display.STATE_DOZE, Display.STATE_DOZE_SUSPEND -> "doze"
            else -> "unknown"
        })
        o.put("current", mode(d.mode))
        val modes = JSArray()
        for (m in d.supportedModes) modes.put(mode(m))
        o.put("modes", modes)
        o.put("hdrTypes", hdrTypes(d))
        o.put("hdr", hdrLuminance(d))
        o.put("wideColorGamut", d.isWideColorGamut)
        o.put("densityDpi", densityDpi(d))
        productInfo(d)?.let { o.put("product", it) }
        return o
    }

    /** EDID identity (Android 12+, Display.getDeviceProductInfo): maker PnP id, product id, name, model or manufacture
     *  year, and how the display is connected. Null for most built-in panels and virtual displays. */
    private fun productInfo(d: Display): JSObject? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
        val p = try { d.deviceProductInfo } catch (_: Exception) { null } ?: return null
        val o = JSObject()
        p.name?.let { o.put("name", it) }
        o.put("manufacturerPnpId", p.manufacturerPnpId)
        o.put("productId", p.productId)
        if (p.modelYear > 0) o.put("modelYear", p.modelYear)
        if (p.manufactureYear > 0) o.put("manufactureYear", p.manufactureYear)
        if (p.manufactureWeek > 0) o.put("manufactureWeek", p.manufactureWeek)
        o.put("connection", when (p.connectionToSinkType) {
            android.hardware.display.DeviceProductInfo.CONNECTION_TO_SINK_BUILT_IN -> "built-in"
            android.hardware.display.DeviceProductInfo.CONNECTION_TO_SINK_DIRECT -> "direct"
            android.hardware.display.DeviceProductInfo.CONNECTION_TO_SINK_TRANSITIVE -> "through another device"
            else -> "unknown"
        })
        return o
    }

    /** HDR luminance the display reports (cd/m2). Only finite, positive values are passed on. */
    @Suppress("DEPRECATION")
    private fun hdrLuminance(d: Display): JSObject {
        val o = JSObject()
        val c = try { d.hdrCapabilities } catch (_: Exception) { null } ?: return o
        fun put(k: String, v: Float) { if (v.isFinite() && v > 0f) o.put(k, v.toDouble()) }
        put("maxLuminance", c.desiredMaxLuminance)
        put("maxAverageLuminance", c.desiredMaxAverageLuminance)
        put("minLuminance", c.desiredMinLuminance)
        return o
    }

    @Suppress("DEPRECATION")
    private fun densityDpi(d: Display): Int = try {
        val m = android.util.DisplayMetrics()
        d.getRealMetrics(m)
        m.densityDpi
    } catch (_: Exception) { 0 }

    fun mode(m: Display.Mode): JSObject {
        val o = JSObject()
        o.put("modeId", m.modeId)
        o.put("width", m.physicalWidth)
        o.put("height", m.physicalHeight)
        o.put("refreshRate", m.refreshRate.toDouble())
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val alt = JSArray()
            for (r in m.alternativeRefreshRates) alt.put(r.toDouble())
            o.put("alternativeRefreshRates", alt)
        }
        // Android 14+: HDR types per mode (some displays offer HDR only in some modes).
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val h = JSArray()
            for (t in m.supportedHdrTypes) h.put(hdrName(t))
            o.put("hdrTypes", h)
        }
        return o
    }

    @Suppress("DEPRECATION")
    private fun hdrTypes(d: Display): JSArray {
        val arr = JSArray()
        val types = d.hdrCapabilities?.supportedHdrTypes ?: IntArray(0)
        for (t in types) arr.put(hdrName(t))
        return arr
    }

    private fun hdrName(t: Int): String = when (t) {
        Display.HdrCapabilities.HDR_TYPE_DOLBY_VISION -> "Dolby Vision"
        Display.HdrCapabilities.HDR_TYPE_HDR10 -> "HDR10"
        Display.HdrCapabilities.HDR_TYPE_HLG -> "HLG"
        Display.HdrCapabilities.HDR_TYPE_HDR10_PLUS -> "HDR10+"
        else -> "type $t"
    }
}
