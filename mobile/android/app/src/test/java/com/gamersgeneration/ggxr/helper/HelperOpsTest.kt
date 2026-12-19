// SPDX-License-Identifier: GPL-3.0-only
package com.gamersgeneration.ggxr.helper

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class HelperOpsTest {
    private fun one(op: String, vararg kv: Pair<String, String>) = HelperOps.build(op, mapOf(*kv)).single()

    private fun refused(op: String, vararg kv: Pair<String, String>) {
        try { HelperOps.build(op, mapOf(*kv)); fail("allowed: $op ${kv.toList()}") } catch (_: IllegalArgumentException) { }
    }

    @Test fun allowedOperationsBuildExactArgv() {
        assertEquals(listOf("dumpsys", "display"), one("dumpsys-display"))
        assertEquals(listOf("cmd", "display", "set-user-preferred-display-mode", "1920", "1080", "60"),
            one("user-mode-set", "width" to "1920", "height" to "1080", "refresh" to "60"))
        assertEquals(listOf("cmd", "display", "set-user-preferred-display-mode", "3840", "2160", "59.94", "2"),
            one("user-mode-set", "width" to "3840", "height" to "2160", "refresh" to "59.94", "display" to "2"))
        assertEquals(listOf("cmd", "display", "clear-user-preferred-display-mode"), one("user-mode-clear"))
        assertEquals(listOf("cmd", "display", "get-user-preferred-display-mode", "2"), one("user-mode-get", "display" to "2"))
        assertEquals(listOf("wm", "size", "1280x720", "-d", "2"), one("wm-size-set", "display" to "2", "size" to "1280x720"))
        assertEquals(listOf("wm", "size", "reset", "-d", "0"), one("wm-size-reset", "display" to "0"))
        assertEquals(listOf("wm", "size", "-d", "7"), one("wm-size-get", "display" to "7"))
        assertEquals(listOf("wm", "density", "320", "-d", "2"), one("wm-density-set", "display" to "2", "density" to "320"))
        assertEquals(listOf("wm", "density", "reset", "-d", "2"), one("wm-density-reset", "display" to "2"))
        assertEquals(listOf("settings", "put", "global", "force_desktop_mode_on_external_displays", "1"),
            one("setting-put", "key" to "force_desktop_mode_on_external_displays", "value" to "1"))
        assertEquals(listOf("settings", "delete", "global", "enable_freeform_support"), one("setting-delete", "key" to "enable_freeform_support"))
        assertEquals(listOf("settings", "get", "secure", "mirror_built_in_display"), one("setting-get", "key" to "mirror_built_in_display"))
        // Leading zeros are normalised, never passed through
        assertEquals(listOf("wm", "size", "reset", "-d", "2"), one("wm-size-reset", "display" to "0002"))
    }

    @Test fun probeIsFixedAndReadOnly() {
        val p = HelperOps.build("probe", emptyMap())
        assertTrue(p.contains(listOf("cmd", "display", "help")))
        assertTrue(p.contains(listOf("cmd", "window", "help")))
        for (argv in p) assertTrue(argv.toString(), argv[0] in setOf("getprop", "cmd", "settings") && "put" !in argv && "delete" !in argv)
        assertEquals(3 + HelperOps.SETTINGS.size, p.size)
    }

    @Test fun refusesAnythingElse() {
        refused("shell")
        refused("exec", "cmd" to "reboot")
        refused("")
        refused("DUMPSYS-DISPLAY")
        refused("dumpsys-display", "extra" to "1")
        refused("probe", "x" to "y")
        // display ids
        refused("wm-size-reset", "display" to "1;reboot")
        refused("wm-size-reset", "display" to "-1")
        refused("wm-size-reset", "display" to "99999")
        refused("wm-size-reset", "display" to " 2")
        refused("wm-size-reset")
        // sizes
        refused("wm-size-set", "display" to "2", "size" to "1280x720;rm")
        refused("wm-size-set", "display" to "2", "size" to "100x100")
        refused("wm-size-set", "display" to "2", "size" to "1280*720")
        refused("wm-size-set", "display" to "2", "size" to "99999x720")
        refused("wm-size-set", "display" to "2", "size" to "1280x720", "flags" to "--user 0")
        // density
        refused("wm-density-set", "display" to "2", "density" to "10")
        refused("wm-density-set", "display" to "2", "density" to "2000")
        refused("wm-density-set", "display" to "2", "density" to "320dpi")
        // user mode
        refused("user-mode-set", "width" to "1920", "height" to "1080")
        refused("user-mode-set", "width" to "1920", "height" to "1080", "refresh" to "60 && reboot")
        refused("user-mode-set", "width" to "1920", "height" to "1080", "refresh" to "0")
        refused("user-mode-set", "width" to "1920", "height" to "1080", "refresh" to "1e3")
        refused("user-mode-set", "width" to "19", "height" to "1080", "refresh" to "60")
        // settings
        refused("setting-put", "key" to "adb_enabled", "value" to "0")
        refused("setting-put", "key" to "install_non_market_apps", "value" to "1")
        refused("setting-put", "key" to "enable_freeform_support", "value" to "2")
        refused("setting-put", "key" to "enable_freeform_support", "value" to "1; reboot")
        refused("setting-put", "key" to "enable_freeform_support")
        refused("setting-get", "key" to "android_id")
        refused("setting-delete", "key" to "../enable_freeform_support")
    }

    @Test fun tokenComparison() {
        val t = "a".repeat(64)
        assertTrue(HelperOps.tokenMatches(t, t))
        assertFalse(HelperOps.tokenMatches(t, t.dropLast(1)))
        assertFalse(HelperOps.tokenMatches(t, t + "a"))
        assertFalse(HelperOps.tokenMatches(t, "b" + t.drop(1)))
        assertFalse(HelperOps.tokenMatches("", ""))
    }
}
