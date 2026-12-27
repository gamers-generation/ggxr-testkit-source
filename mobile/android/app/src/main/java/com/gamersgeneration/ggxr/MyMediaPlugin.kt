// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.io.RandomAccessFile
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * "My media" on the phone (JS side: mobile/src/my-media.ts). Files are chosen in the system picker
 * (ACTION_OPEN_DOCUMENT: the app gets access to just those files, so no storage permission) and copied into app-private
 * storage, where they survive restarts and no other app can read them. Nothing here touches the network.
 */
@CapacitorPlugin(name = "MyMedia")
class MyMediaPlugin : Plugin() {
    private val worker = Executors.newSingleThreadExecutor()
    private val cancel = AtomicBoolean(false)
    private val copying = AtomicBoolean(false)

    private val root: File get() = File(context.filesDir, "my-media")

    @PluginMethod
    fun list(call: PluginCall) {
        worker.execute {
            for (kind in MyMediaStore.KINDS) File(root, kind).mkdirs()
            MyMediaStore.cleanParts(root)
            val files = JSArray()
            for (e in MyMediaStore.files(root)) {
                files.put(
                    JSObject().put("kind", e.kind).put("name", e.file.name).put("path", e.file.absolutePath)
                        .put("bytes", e.file.length()).put("mtime", e.file.lastModified()),
                )
            }
            call.resolve(JSObject().put("files", files).put("usedBytes", MyMediaStore.usedBytes(root)))
        }
    }

    @PluginMethod
    fun pick(call: PluginCall) {
        if (copying.get()) { call.reject("A copy is already running."); return }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("video/*", "audio/*", "application/ogg", "application/x-matroska"))
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        try {
            startActivityForResult(call, intent, "picked")
        } catch (e: android.content.ActivityNotFoundException) {
            call.reject("This device has no file picker.")
        }
    }

    @ActivityCallback
    private fun picked(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val data = result.data
        val uris = ArrayList<Uri>()
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            val clip = data.clipData
            if (clip != null) for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri) else data.data?.let { uris.add(it) }
        }
        if (uris.isEmpty() || !copying.compareAndSet(false, true)) {
            call.resolve(JSObject().put("added", JSArray()).put("errors", JSArray()).put("cancelled", true))
            return
        }
        cancel.set(false)
        worker.execute {
            val added = JSArray()
            val errors = JSArray()
            try {
                for ((index, uri) in uris.withIndex()) {
                    if (cancel.get()) break
                    var name = "file"
                    try {
                        val (display, size) = describe(uri)
                        name = MyMediaStore.safeName(display)
                        val input = context.contentResolver.openInputStream(uri) ?: throw java.io.IOException("could not open the file")
                        var shown = 0L
                        input.use {
                            root.mkdirs()
                            val out = MyMediaStore.copy(it, root, name, size, root.usableSpace, { cancel.get() }) { done ->
                                val now = System.currentTimeMillis()
                                if (now - shown >= 150) {
                                    shown = now
                                    notifyListeners(
                                        "progress",
                                        JSObject().put("name", name).put("done", done).put("total", maxOf(size, 0L))
                                            .put("index", index).put("count", uris.size),
                                    )
                                }
                            }
                            added.put(out.name)
                        }
                    } catch (e: MyMediaStore.Cancelled) {
                        break
                    } catch (e: MyMediaStore.Refused) {
                        errors.put(e.message)
                    } catch (e: Exception) {
                        errors.put("$name: ${e.message ?: "could not be copied"}")
                    }
                }
            } finally {
                copying.set(false)
                call.resolve(JSObject().put("added", added).put("errors", errors).put("cancelled", cancel.get()))
            }
        }
    }

    /** Display name and size (-1 when the provider does not say). */
    private fun describe(uri: Uri): Pair<String, Long> {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val name = c.getString(0)
                val size = if (c.isNull(1)) -1L else c.getLong(1)
                if (!name.isNullOrBlank()) return name to size
            }
        }
        return (uri.lastPathSegment ?: "file") to -1L
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        cancel.set(true)
        call.resolve()
    }

    /** A piece of one file, for reading its headers. */
    @PluginMethod
    fun read(call: PluginCall) {
        val kind = call.getString("kind") ?: ""
        val name = call.getString("name") ?: ""
        val offset = call.data.optLong("offset", -1L)
        val length = call.data.optInt("length", -1)
        if (offset < 0 || length < 0 || length > 32 * 1024 * 1024) { call.reject("bad request"); return }
        worker.execute {
            val file = MyMediaStore.resolve(root, kind, name)
            if (file == null) { call.reject("no such file"); return@execute }
            try {
                RandomAccessFile(file, "r").use { f ->
                    val buffer = ByteArray(minOf(length.toLong(), maxOf(0L, f.length() - offset)).toInt())
                    f.seek(offset)
                    f.readFully(buffer)
                    call.resolve(JSObject().put("data", Base64.encodeToString(buffer, Base64.NO_WRAP)))
                }
            } catch (e: java.io.IOException) {
                call.reject("could not read the file")
            }
        }
    }

    /** The page has already asked the user to confirm. */
    @PluginMethod
    fun remove(call: PluginCall) {
        val kind = call.getString("kind") ?: ""
        val name = call.getString("name") ?: ""
        worker.execute {
            call.resolve(JSObject().put("removed", MyMediaStore.resolve(root, kind, name)?.delete() == true))
        }
    }

    override fun handleOnDestroy() {
        cancel.set(true)
        worker.shutdown()
        super.handleOnDestroy()
    }
}
