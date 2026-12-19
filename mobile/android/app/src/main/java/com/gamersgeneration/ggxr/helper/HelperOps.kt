// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr.helper

/**
 * The helper's allowlist. Every request is an operation name plus string arguments; this turns it into the exact argv
 * lists to run (no shell, no string concatenation into a command line), or refuses it with IllegalArgumentException.
 * Nothing outside this table can run. Pure Kotlin (no android.*), shared by the helper process (which enforces it) and the
 * app (which checks before sending), and covered by JVM unit tests.
 *
 * Operations:
 * - probe: Android version, `cmd display help`, `cmd window help`, and the current value of every allowed setting.
 * - dumpsys-display: `dumpsys display` (read only).
 * - user-mode-get / user-mode-set / user-mode-clear: `cmd display get-/set-/clear-user-preferred-display-mode`
 *   (Android 13+; system wide and persistent; without a display id it is the global preferred mode).
 * - wm-size-get / wm-size-set / wm-size-reset and wm-density-get / -set / -reset: `wm size|density ... -d <display>`.
 * - setting-get / setting-put / setting-delete: only the keys in [SETTINGS], only the values listed there.
 */
object HelperOps {
    const val PROTOCOL = 1

    class SettingSpec(val namespace: String, val values: Set<String>)

    /** Display-related developer settings, by their real Settings key. All take effect only where the device supports
     *  them; several need a reboot (the UI says which). */
    val SETTINGS: Map<String, SettingSpec> = linkedMapOf(
        // Settings.Global.DEVELOPMENT_FORCE_DESKTOP_MODE_ON_EXTERNAL_DISPLAYS ("Force desktop mode"), Android 10+
        "force_desktop_mode_on_external_displays" to SettingSpec("global", setOf("0", "1")),
        // Settings.Global.DEVELOPMENT_ENABLE_FREEFORM_WINDOWS_SUPPORT ("Enable freeform windows"), Android 7+
        "enable_freeform_support" to SettingSpec("global", setOf("0", "1")),
        // Settings.Global.DEVELOPMENT_FORCE_RESIZABLE_ACTIVITIES ("Force activities to be resizable"), Android 7+
        "force_resizable_activities" to SettingSpec("global", setOf("0", "1")),
        // Settings.Secure.MIRROR_BUILT_IN_DISPLAY (connected display: mirror = 1, extend = 0), Android 16+ only. The app
        // offers it only when the phone already has a value for it.
        "mirror_built_in_display" to SettingSpec("secure", setOf("0", "1")),
    )

    val OPS: Set<String> = setOf(
        "probe", "dumpsys-display",
        "user-mode-get", "user-mode-set", "user-mode-clear",
        "wm-size-get", "wm-size-set", "wm-size-reset",
        "wm-density-get", "wm-density-set", "wm-density-reset",
        "setting-get", "setting-put", "setting-delete",
    )

    private val DISPLAY = Regex("^[0-9]{1,5}$")
    private val DIM = Regex("^[0-9]{2,5}$")
    private val RATE = Regex("^[0-9]{1,4}(\\.[0-9]{1,4})?$")
    private val SIZE = Regex("^([0-9]{2,5})x([0-9]{2,5})$")
    private val DENSITY = Regex("^[0-9]{2,4}$")

    /** argv lists for one request. Throws IllegalArgumentException with a short reason when refused. */
    fun build(op: String, args: Map<String, String>): List<List<String>> {
        if (op !in OPS) throw IllegalArgumentException("operation not allowed: ${op.take(40)}")
        return when (op) {
            "probe" -> { only(args); probe() }
            "dumpsys-display" -> { only(args); listOf(listOf("dumpsys", "display")) }
            "user-mode-get" -> { only(args, "display"); listOf(listOf("cmd", "display", "get-user-preferred-display-mode") + optDisplay(args)) }
            "user-mode-clear" -> { only(args, "display"); listOf(listOf("cmd", "display", "clear-user-preferred-display-mode") + optDisplay(args)) }
            "user-mode-set" -> {
                only(args, "width", "height", "refresh", "display")
                val w = dim(args, "width"); val h = dim(args, "height"); val r = rate(args)
                listOf(listOf("cmd", "display", "set-user-preferred-display-mode", w, h, r) + optDisplay(args))
            }
            "wm-size-get" -> { only(args, "display"); listOf(listOf("wm", "size", "-d", display(args))) }
            "wm-size-reset" -> { only(args, "display"); listOf(listOf("wm", "size", "reset", "-d", display(args))) }
            "wm-size-set" -> { only(args, "display", "size"); listOf(listOf("wm", "size", size(args), "-d", display(args))) }
            "wm-density-get" -> { only(args, "display"); listOf(listOf("wm", "density", "-d", display(args))) }
            "wm-density-reset" -> { only(args, "display"); listOf(listOf("wm", "density", "reset", "-d", display(args))) }
            "wm-density-set" -> { only(args, "display", "density"); listOf(listOf("wm", "density", density(args), "-d", display(args))) }
            "setting-get" -> { only(args, "key"); val (k, s) = setting(args); listOf(listOf("settings", "get", s.namespace, k)) }
            "setting-delete" -> { only(args, "key"); val (k, s) = setting(args); listOf(listOf("settings", "delete", s.namespace, k)) }
            "setting-put" -> {
                only(args, "key", "value")
                val (k, s) = setting(args)
                val v = args["value"] ?: throw IllegalArgumentException("value is required")
                if (v !in s.values) throw IllegalArgumentException("value not allowed for $k")
                listOf(listOf("settings", "put", s.namespace, k, v))
            }
            else -> throw IllegalArgumentException("operation not allowed")
        }
    }

    fun probe(): List<List<String>> {
        val out = mutableListOf(
            listOf("getprop", "ro.build.version.sdk"),
            listOf("cmd", "display", "help"),
            listOf("cmd", "window", "help"),
        )
        for ((k, s) in SETTINGS) out.add(listOf("settings", "get", s.namespace, k))
        return out
    }

    private fun only(args: Map<String, String>, vararg allowed: String) {
        for (k in args.keys) if (k !in allowed) throw IllegalArgumentException("argument not allowed: ${k.take(40)}")
    }

    private fun display(args: Map<String, String>): String {
        val d = args["display"] ?: throw IllegalArgumentException("display is required")
        if (!DISPLAY.matches(d) || d.toInt() > 65535) throw IllegalArgumentException("bad display id")
        return d.toInt().toString()
    }

    private fun optDisplay(args: Map<String, String>): List<String> = if (args.containsKey("display")) listOf(display(args)) else emptyList()

    private fun dim(args: Map<String, String>, key: String): String {
        val v = args[key] ?: throw IllegalArgumentException("$key is required")
        if (!DIM.matches(v) || v.toInt() !in 64..16384) throw IllegalArgumentException("bad $key")
        return v.toInt().toString()
    }

    private fun rate(args: Map<String, String>): String {
        val v = args["refresh"] ?: throw IllegalArgumentException("refresh is required")
        if (!RATE.matches(v) || v.toDouble() < 1.0 || v.toDouble() > 1000.0) throw IllegalArgumentException("bad refresh rate")
        return v
    }

    private fun size(args: Map<String, String>): String {
        val v = args["size"] ?: throw IllegalArgumentException("size is required")
        val m = SIZE.matchEntire(v) ?: throw IllegalArgumentException("bad size")
        val w = m.groupValues[1].toInt(); val h = m.groupValues[2].toInt()
        if (w !in 200..16384 || h !in 200..16384) throw IllegalArgumentException("bad size")
        return "${w}x$h"
    }

    private fun density(args: Map<String, String>): String {
        val v = args["density"] ?: throw IllegalArgumentException("density is required")
        if (!DENSITY.matches(v) || v.toInt() !in 72..1000) throw IllegalArgumentException("bad density")
        return v.toInt().toString()
    }

    private fun setting(args: Map<String, String>): Pair<String, SettingSpec> {
        val k = args["key"] ?: throw IllegalArgumentException("key is required")
        val s = SETTINGS[k] ?: throw IllegalArgumentException("setting not allowed: ${k.take(60)}")
        return k to s
    }

    /** Constant-time token comparison. */
    fun tokenMatches(expected: String, given: String): Boolean {
        val a = expected.toByteArray(); val b = given.toByteArray()
        var diff = a.size xor b.size
        for (i in 0 until maxOf(a.size, b.size)) diff = diff or ((a.getOrElse(i) { 0 }.toInt()) xor (b.getOrElse(i) { 0 }.toInt()))
        return diff == 0 && a.isNotEmpty()
    }
}
