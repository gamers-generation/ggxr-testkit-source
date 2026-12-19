// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.os.Build
import android.provider.Settings
import com.gamersgeneration.ggxr.adb.AdbConnection
import com.gamersgeneration.ggxr.adb.AdbException
import com.gamersgeneration.ggxr.adb.AdbKeyStore
import com.gamersgeneration.ggxr.adb.AdbMdns
import com.gamersgeneration.ggxr.adb.AdbPairing
import com.gamersgeneration.ggxr.helper.HelperOps
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * System-level display controls through the app's own helper (JS side: mobile/src/system-display.ts).
 *
 * 1. pair: `adb pair` with this phone's Wireless debugging (Android 11+) using the 6-digit code. Pure Kotlin
 *    (adb/Spake2.kt, adb/AdbWire.kt) on the platform TLS (Conscrypt via android.net.ssl.SSLSockets); no native library.
 * 2. start: connects to 127.0.0.1:<Wireless debugging port> with the stored key and starts the helper
 *    (helper/HelperMain.kt, a class in this APK's dex) with app_process as the shell user, with a per-launch token.
 * 3. run: one allowlisted operation (helper/HelperOps.kt, checked here and again in the helper).
 * 4. stop: closes the stream; the helper exits on end of input.
 *
 * The plugin never runs anything but the fixed helper launch line. Keep-or-revert and the "reset display" journal live in
 * JS (mobile/src/sysdisplay.ts), which records every original value before a change.
 */
@CapacitorPlugin(name = "SystemDisplay")
class SystemDisplayPlugin : Plugin() {
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "ggxr-sysdisplay").apply { isDaemon = true } }
    private var conn: AdbConnection? = null
    private var helperInfo: JSONObject? = null
    private var connectPort = 0
    private val replies = LinkedBlockingQueue<JSONObject>()
    private val lineBuf = ByteArrayOutputStream()
    private var nextId = 1

    private val keys by lazy { AdbKeyStore(context) }

    override fun handleOnDestroy() {
        stopHelper("destroyed")
        worker.shutdown()
        super.handleOnDestroy()
    }

    // ---- methods -------------------------------------------------------------------------------------------------

    @PluginMethod
    fun capabilities(call: PluginCall) {
        val o = JSObject()
        val sdk = Build.VERSION.SDK_INT
        o.put("sdkInt", sdk)
        o.put("release", Build.VERSION.RELEASE ?: "")
        o.put("wirelessDebuggingSupported", sdk >= Build.VERSION_CODES.R)
        o.put("developerOptions", readGlobal(Settings.Global.DEVELOPMENT_SETTINGS_ENABLED))
        // Hidden key; some releases do not let apps read it, then the answer is null (unknown).
        o.put("wirelessDebuggingOn", readGlobal("adb_wifi_enabled"))
        o.put("hasKey", keys.exists)
        o.put("helperRunning", conn?.closed == false)
        helperInfo?.let { o.put("helper", JSObject.fromJSONObject(it)) }
        o.put("connectPort", connectPort)
        call.resolve(o)
    }

    @PluginMethod
    fun discover(call: PluginCall) {
        val what = call.getString("what") ?: "connect"
        val timeout = (call.getInt("timeoutMs") ?: 6000).coerceIn(500, 20000).toLong()
        worker.execute {
            val port = AdbMdns.find(context, if (what == "pairing") AdbMdns.PAIRING else AdbMdns.CONNECT, timeout)
            call.resolve(JSObject().put("port", port ?: JSONObject.NULL))
        }
    }

    @PluginMethod
    fun pair(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) { call.reject("Pairing needs Android 11 or newer."); return }
        val code = call.getString("code")?.trim() ?: ""
        val given = call.getInt("port")
        worker.execute {
            try {
                val port = given ?: AdbMdns.find(context, AdbMdns.PAIRING, 8000)
                    ?: throw AdbException("Could not find the pairing port. Open \"Pair device with pairing code\" and type the port shown there.")
                checkPort(port)
                AdbPairing.pair(keys.loadOrCreate(), port, code)
                call.resolve(JSObject().put("paired", true))
            } catch (e: AdbException) { call.reject(e.message) } catch (e: Exception) { call.reject("Pairing failed: ${e.message}") }
        }
    }

    @PluginMethod
    fun start(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) { call.reject("The helper needs Android 11 or newer (Wireless debugging)."); return }
        val given = call.getInt("port")
        worker.execute {
            try {
                if (conn?.closed == false) { call.resolve(state()); return@execute }
                if (!keys.exists) throw AdbException("Pair with Wireless debugging first.")
                val port = given ?: AdbMdns.find(context, AdbMdns.CONNECT, 6000)
                    ?: throw AdbException("Could not find Wireless debugging. Is it on? Type the port from the Wireless debugging screen (IP address and port).")
                checkPort(port)
                launch(port)
                call.resolve(state())
            } catch (e: AdbException) { stopHelper("failed"); call.reject(e.message) } catch (e: Exception) { stopHelper("failed"); call.reject("Could not start the helper: ${e.message}") }
        }
    }

    @PluginMethod
    fun run(call: PluginCall) {
        val op = call.getString("op") ?: ""
        val argsObj = call.getObject("args") ?: JSObject()
        val args = HashMap<String, String>()
        for (k in argsObj.keys()) args[k] = argsObj.get(k).toString()
        try { HelperOps.build(op, args) } catch (e: IllegalArgumentException) { call.reject("Refused: ${e.message}"); return }
        worker.execute {
            try {
                val c = conn
                if (c == null || c.closed) throw AdbException("The helper is not running.")
                val id = nextId++
                val req = JSONObject().put("id", id).put("op", op).put("args", JSONObject(args as Map<*, *>))
                c.write((req.toString() + "\n").toByteArray(Charsets.UTF_8))
                val reply = awaitReply(id, 30_000) ?: throw AdbException("The helper did not answer.")
                call.resolve(JSObject.fromJSONObject(reply))
            } catch (e: AdbException) { call.reject(e.message) } catch (e: Exception) { call.reject("Helper error: ${e.message}") }
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        worker.execute {
            stopHelper("stopped")
            call.resolve(state())
        }
    }

    @PluginMethod
    fun forgetKey(call: PluginCall) {
        worker.execute {
            stopHelper("stopped")
            keys.forget()
            call.resolve(JSObject().put("hasKey", false))
        }
    }

    // ---- helpers -------------------------------------------------------------------------------------------------

    private fun checkPort(port: Int) { if (port !in 1..65535) throw AdbException("Port must be between 1 and 65535.") }

    private fun launch(port: Int) {
        val apk = context.applicationInfo.sourceDir
        if (!Regex("^/[A-Za-z0-9._/=+~,-]+\\.apk$").matches(apk)) throw AdbException("Unexpected APK path; the helper cannot start.")
        val tokenBytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val token = tokenBytes.joinToString("") { "%02x".format(it) }
        val c = AdbConnection.connect(keys.loadOrCreate(), port)
        replies.clear()
        synchronized(lineBuf) { lineBuf.reset() }
        conn = c
        connectPort = port
        val cmd = "GGXR_TOKEN=$token CLASSPATH='$apk' app_process /system/bin --nice-name=ggxr-helper com.gamersgeneration.ggxr.helper.HelperMain"
        c.open(cmd, ::onData) { if (conn === c) { conn = null; helperInfo = null; emit("closed") } }
        c.write(("{\"hello\":\"$token\"}\n").toByteArray(Charsets.UTF_8))
        val hello = awaitReply(null, 15_000) ?: throw AdbException("The helper did not start. This phone may block app_process for the shell user.")
        if (!hello.optBoolean("ready")) throw AdbException("The helper refused to start: ${hello.optString("error")}")
        helperInfo = hello
        emit("started")
    }

    private fun onData(b: ByteArray) {
        synchronized(lineBuf) {
            lineBuf.write(b)
            val all = lineBuf.toByteArray()
            var start = 0
            for (i in all.indices) {
                if (all[i] == '\n'.code.toByte()) {
                    val line = String(all, start, i - start, Charsets.UTF_8)
                    start = i + 1
                    // Lines without the prefix are app_process / VM noise on the same stream: ignored.
                    if (line.startsWith("GGXR1 ")) try { replies.offer(JSONObject(line.substring(6))) } catch (_: Exception) { }
                }
            }
            lineBuf.reset()
            if (start < all.size) {
                if (all.size - start > 4 * 1024 * 1024) return // runaway line: drop it
                lineBuf.write(all, start, all.size - start)
            }
        }
    }

    /** The reply with this id (or the hello reply, which has none, when id is null). */
    private fun awaitReply(id: Int?, timeoutMs: Long): JSONObject? {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (true) {
            val left = deadline - System.currentTimeMillis()
            if (left <= 0) return null
            val r = replies.poll(left, TimeUnit.MILLISECONDS) ?: return null
            if (id == null && !r.has("id")) return r
            if (id != null && r.optInt("id", -1) == id) return r
            if (conn?.closed != false) return null
        }
    }

    private fun stopHelper(reason: String) {
        val c = conn ?: return
        conn = null
        helperInfo = null
        try { c.write("{\"op\":\"exit\"}\n".toByteArray()) } catch (_: Exception) { }
        c.close()
        emit(reason)
    }

    private fun state(): JSObject {
        val o = JSObject().put("running", conn?.closed == false).put("connectPort", connectPort)
        helperInfo?.let { o.put("helper", JSObject.fromJSONObject(it)) }
        return o
    }

    private fun emit(reason: String) {
        notifyListeners("helperState", state().put("reason", reason))
    }

    private fun readGlobal(key: String): Any = try {
        Settings.Global.getInt(context.contentResolver, key) == 1
    } catch (_: Exception) { JSONObject.NULL }
}
