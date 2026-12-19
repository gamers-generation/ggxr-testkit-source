// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

/**
 * One battery reading for the Estimated power section (JS side: mobile/src/power.ts). Raw values only: the unit and sign
 * handling lives in core/power/readings.ts. Reads the sticky ACTION_BATTERY_CHANGED intent without keeping a receiver,
 * so nothing runs between calls. No permission is needed, and reading a public setting does not need one either.
 */
@CapacitorPlugin(name = "Power")
class PowerPlugin : Plugin() {
    @PluginMethod
    fun readBattery(call: PluginCall) {
        val filter = IntentFilter(Intent.ACTION_BATTERY_CHANGED)
        val i = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)
            context.registerReceiver(null, filter, Context.RECEIVER_NOT_EXPORTED)
        else context.registerReceiver(null, filter)
        val bm = context.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val now = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW) ?: Int.MIN_VALUE
        val volts = i?.getIntExtra(BatteryManager.EXTRA_VOLTAGE, -1) ?: -1
        val out = JSObject()
        out.put("present", i?.getBooleanExtra(BatteryManager.EXTRA_PRESENT, false) ?: false)
        out.put("status", i?.getIntExtra(BatteryManager.EXTRA_STATUS, BatteryManager.BATTERY_STATUS_UNKNOWN) ?: BatteryManager.BATTERY_STATUS_UNKNOWN)
        out.put("plugged", i?.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1) ?: -1)
        out.put("currentNow", if (now == Int.MIN_VALUE) JSONObject.NULL else now)
        out.put("voltage", if (volts <= 0) JSONObject.NULL else volts)
        out.put("brightness", brightness() ?: JSONObject.NULL)
        out.put("autoBrightness", systemInt(Settings.System.SCREEN_BRIGHTNESS_MODE) == Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC)
        call.resolve(out)
    }

    /** The brightness setting as a percentage of 255; some phones use a larger range, which counts as "not known". */
    private fun brightness(): Double? {
        val v = systemInt(Settings.System.SCREEN_BRIGHTNESS) ?: return null
        return if (v in 0..255) v * 100.0 / 255.0 else null
    }

    private fun systemInt(name: String): Int? =
        try { Settings.System.getInt(context.contentResolver, name) } catch (e: Settings.SettingNotFoundException) { null }
}
