// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.content.Intent
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * "Connect to PC" (JS side: mobile/src/connect.ts). Opens LanClientActivity on the desktop app's LAN sync host, which pairs
 * with the PIN and shows the host's own /remote or /client page. The address is checked here again (local network only).
 */
@CapacitorPlugin(name = "LanClient")
class LanClientPlugin : Plugin() {
    @PluginMethod
    fun open(call: PluginCall) {
        val host = call.getString("host")?.lowercase() ?: ""
        val port = call.getInt("port") ?: 0
        val pin = call.getString("pin") ?: ""
        val mode = call.getString("mode") ?: ""
        if (!LanClientActivity.isLanHost(host)) { call.reject("Not a local network address"); return }
        if (port !in 1..65535) { call.reject("Bad port"); return }
        if (!Regex("^\\d{6}$").matches(pin)) { call.reject("The PIN must be 6 digits"); return }
        if (mode != "remote" && mode != "client") { call.reject("mode must be remote or client"); return }
        val i = Intent(context, LanClientActivity::class.java)
            .putExtra(LanClientActivity.EXTRA_HOST, host)
            .putExtra(LanClientActivity.EXTRA_PORT, port)
            .putExtra(LanClientActivity.EXTRA_PIN, pin)
            .putExtra(LanClientActivity.EXTRA_MODE, mode)
        activity.startActivity(i)
        call.resolve()
    }
}
