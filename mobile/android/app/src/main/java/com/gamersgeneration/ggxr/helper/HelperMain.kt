// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr.helper

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.FileDescriptor
import java.io.FileOutputStream
import java.io.InputStreamReader
import java.io.PrintStream
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

/**
 * The display helper. Started by the app over its own Wireless debugging connection as
 *   GGXR_TOKEN=<per-launch token> CLASSPATH=<this APK> app_process /system/bin --nice-name=ggxr-helper com.gamersgeneration.ggxr.helper.HelperMain
 * so it runs as the shell user (uid 2000), which may change display settings that apps cannot.
 *
 * Channel: the adb exec stream itself (stdin = requests, stdout = replies), one JSON object per line. Nothing listens on
 * a socket, so no other app can reach it. The first line must be {"hello":"<token>"} with the token from the launch
 * environment, compared in constant time; anything else ends the process.
 *
 * Every request goes through [HelperOps.build] (the allowlist); commands run with ProcessBuilder argv (no shell),
 * 15 s timeout, 1 MB output cap. The helper exits when stdin closes (the app closed the stream, the panel closed or the
 * app died), on {"op":"exit"}, or after 10 minutes without a request.
 */
object HelperMain {
    private const val PREFIX = "GGXR1 "
    private const val IDLE_MS = 10 * 60 * 1000L
    private const val MAX_OUT = 1024 * 1024
    @Volatile private var lastActive = System.currentTimeMillis()

    @JvmStatic
    fun main(args: Array<String>) {
        val out = PrintStream(FileOutputStream(FileDescriptor.out), true, "UTF-8")
        val token = System.getenv("GGXR_TOKEN")
        if (token == null || token.length < 32) { reply(out, JSONObject().put("ok", false).put("error", "no token")); exitProcess(2) }

        Thread({
            while (true) {
                try { Thread.sleep(30_000) } catch (_: InterruptedException) { }
                if (System.currentTimeMillis() - lastActive > IDLE_MS) exitProcess(0)
            }
        }, "ggxr-helper-idle").apply { isDaemon = true; start() }

        val input = BufferedReader(InputStreamReader(System.`in`, Charsets.UTF_8))
        val hello = try { JSONObject(input.readLine() ?: exitProcess(0)) } catch (_: Exception) { exitProcess(3) }
        if (!HelperOps.tokenMatches(token, hello.optString("hello"))) { reply(out, JSONObject().put("ok", false).put("error", "bad token")); exitProcess(3) }
        reply(out, JSONObject().put("ok", true).put("ready", true).put("protocol", HelperOps.PROTOCOL)
            .put("uid", android.os.Process.myUid()).put("sdk", android.os.Build.VERSION.SDK_INT))

        while (true) {
            val line = input.readLine() ?: break
            lastActive = System.currentTimeMillis()
            if (line.length > 4096) { reply(out, JSONObject().put("ok", false).put("error", "request too long")); continue }
            val req = try { JSONObject(line) } catch (_: Exception) { reply(out, JSONObject().put("ok", false).put("error", "bad json")); continue }
            val id = req.optInt("id", 0)
            val op = req.optString("op")
            if (op == "exit") { reply(out, JSONObject().put("id", id).put("ok", true)); break }
            val a = HashMap<String, String>()
            val ja = req.optJSONObject("args")
            if (ja != null) for (k in ja.keys()) a[k] = ja.get(k).toString()
            val cmds = try { HelperOps.build(op, a) } catch (e: IllegalArgumentException) {
                reply(out, JSONObject().put("id", id).put("ok", false).put("error", "refused: ${e.message}")); continue
            }
            val results = JSONArray()
            for (argv in cmds) results.put(run(argv))
            reply(out, JSONObject().put("id", id).put("ok", true).put("results", results))
        }
        exitProcess(0)
    }

    private fun reply(out: PrintStream, o: JSONObject) {
        synchronized(out) { out.print(PREFIX); out.print(o.toString()); out.print('\n'); out.flush() }
    }

    private fun run(argv: List<String>): JSONObject {
        val o = JSONObject().put("argv", JSONArray(argv))
        try {
            val p = ProcessBuilder(argv).redirectErrorStream(true).start()
            p.outputStream.close()
            val buf = ByteArrayOutputStream()
            var truncated = false
            val reader = Thread {
                val b = ByteArray(8192)
                val s = p.inputStream
                while (true) {
                    val n = try { s.read(b) } catch (_: Exception) { -1 }
                    if (n < 0) break
                    if (buf.size() + n <= MAX_OUT) buf.write(b, 0, n) else truncated = true
                }
            }
            reader.start()
            if (!p.waitFor(15, TimeUnit.SECONDS)) { p.destroyForcibly(); o.put("timeout", true) }
            reader.join(2000)
            o.put("exit", try { p.exitValue() } catch (_: Exception) { -1 })
            o.put("out", buf.toString("UTF-8"))
            o.put("truncated", truncated)
        } catch (e: Exception) {
            o.put("exit", -1).put("out", "").put("error", e.javaClass.simpleName + ": " + (e.message ?: ""))
        }
        return o
    }
}
