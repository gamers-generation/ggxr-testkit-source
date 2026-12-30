// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.content.Intent
import android.net.Uri
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Update check and public media pack (JS side: mobile/src/dist.ts, which finds and checks the release). Requests happen
 * only when the page asks for one: after the user pressed a button or turned the daily check on. GitHub only.
 */
@CapacitorPlugin(name = "Dist")
class DistPlugin : Plugin() {
    private val worker = Executors.newSingleThreadExecutor()
    private val json = Executors.newSingleThreadExecutor()
    private val busy = AtomicBoolean(false)
    private val agent: String by lazy { "HPDL/${context.packageManager.getPackageInfo(context.packageName, 0).versionName}" }
    private val pack by lazy { PackDownload(java.io.File(context.filesDir, "packs"), agent) }

    @PluginMethod
    fun info(call: PluginCall) {
        call.resolve(JSObject().put("version", context.packageManager.getPackageInfo(context.packageName, 0).versionName))
    }

    @PluginMethod
    fun getText(call: PluginCall) {
        val url = call.getString("url") ?: ""
        json.execute {
            try {
                call.resolve(JSObject().put("text", PackDownload(java.io.File(context.filesDir, "packs"), agent).text(url)))
            } catch (e: Exception) { call.reject(message(e)) }
        }
    }

    private fun state(): JSObject {
        val i = pack.installed()
        val o = JSObject().put("dir", pack.dir.absolutePath).put("busy", busy.get()).put("free", context.filesDir.usableSpace)
        if (i != null) o.put("version", i.version).put("bytes", i.bytes)
        if (!busy.get()) o.put("partial", pack.partialBytes())
        return o
    }

    @PluginMethod
    fun packState(call: PluginCall) { json.execute { call.resolve(state()) } }

    @PluginMethod
    fun installPack(call: PluginCall) {
        val version = call.getString("version") ?: ""
        val items = try { parse(call) } catch (e: Exception) { call.reject("The pack list is not valid."); return }
        if (!busy.compareAndSet(false, true)) { call.reject("A download is already running."); return }
        pack.reset()
        worker.execute {
            var shown = 0L
            var error: String? = null
            var cancelled = false
            try {
                pack.install(version, items) { done, total, file ->
                    val now = System.currentTimeMillis()
                    if (now - shown >= 250) {
                        shown = now
                        notifyListeners("packProgress", JSObject().put("done", done).put("total", total).put("file", file))
                    }
                }
            } catch (e: PackDownload.Cancelled) { cancelled = true } catch (e: Exception) { error = message(e) } finally { busy.set(false) }
            if (error != null) call.reject(error) else call.resolve(state().put("cancelled", cancelled))
        }
    }

    private fun parse(call: PluginCall): List<PackDownload.Item> {
        val files = call.getArray("files")
        return (0 until files.length()).map { n ->
            val f = files.getJSONObject(n)
            val parts = f.getJSONArray("parts")
            PackDownload.Item(
                f.getString("path"), f.getLong("size"), f.getString("sha256"),
                (0 until parts.length()).map { p -> parts.getJSONObject(p).let { PackDownload.Part(it.getString("url"), it.getLong("size")) } },
            )
        }
    }

    @PluginMethod
    fun cancelPack(call: PluginCall) { pack.cancel(); call.resolve() }

    /** The page has already asked the user to confirm. */
    @PluginMethod
    fun removePack(call: PluginCall) {
        if (busy.get()) { call.reject("A download is running."); return }
        worker.execute { pack.remove(); call.resolve(state()) }
    }

    /** A page on github.com, in the user's browser. */
    @PluginMethod
    fun openPage(call: PluginCall) {
        val url = try { URL(call.getString("url") ?: "") } catch (e: Exception) { null }
        if (url == null || !PackDownload.isGitHub(url) || url.host != "github.com") { call.reject("not a GitHub page"); return }
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url.toString())).addCategory(Intent.CATEGORY_BROWSABLE))
            call.resolve()
        } catch (e: android.content.ActivityNotFoundException) { call.reject("This device has no browser.") }
    }

    private fun message(e: Exception): String = when (e) {
        is java.net.UnknownHostException, is java.net.ConnectException -> "No connection to GitHub. Check that this device is online."
        is java.net.SocketTimeoutException -> "GitHub did not answer in time."
        else -> e.message ?: "The download failed."
    }

    override fun handleOnDestroy() {
        pack.cancel()
        worker.shutdown()
        json.shutdown()
        super.handleOnDestroy()
    }
}
